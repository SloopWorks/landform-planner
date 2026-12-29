import { flowClock } from "./ar-flow.ts";
import type { Sample } from "./ar-math.ts";
import { mountCaptureView } from "./capture-view.ts";
import { attachFlowPlayback } from "./flow-inspector.ts";
import { traceFlow } from "./flow-trace.ts";
import { escape, rows } from "./markup.ts";
import { studyTable } from "./study-table.ts";
import { routeStops, waterLayer, type WaterDisplay } from "./water-table.ts";
import type { Water } from "./analysis.ts";
import type { Site } from "./model.ts";
import type { Units } from "./view.ts";
import type { XY } from "./types.ts";

type Sampler = (x: number, y: number) => number;
interface StormFrame {
  minutes: number;
  duration: number;
  intensity: number;
  infiltration: number;
  radius: number | null;
  hold: boolean;
  // Volumes are cubic feet. Depth is in feet at the selected solver step.
  applied: number;
  infiltrated: number;
  discharged: number;
  unknown: number;
  depth: Float64Array;
  depthAt: Sampler;
}
interface Scenario extends Water {
  site: Site;
  units: Units;
  grading: boolean;
  edited: boolean;
  watersheds: boolean;
  storm: StormFrame | null;
  raw: Sampler;
  elevation: Sampler;
  raster: { canvas: HTMLCanvasElement; left: number; top: number; width: number; height: number };
}

function budget(frame: StormFrame, step: number, u: Units) {
  const volume = (n: number) => u.format(n / 43560, "ac-ft", u.isMetric() ? 2 : 4);
  const stored = frame.depth.reduce((a, b) => a + b, 0) * step * step;
  const maximum = frame.depth.reduce((a, b) => Math.max(a, b), 0);
  const parts: [string, number, string][] = [
    ["Stored on surface", stored, "#1479ad"],
    ["Infiltrated", frame.infiltrated, "#287552"],
    ["Discharged", frame.discharged, "#685992"],
    ["To unknown terrain", frame.unknown, "#80520d"],
  ];
  const scale = frame.applied > 0 ? 100 / frame.applied : 0;
  return `<h3>Water budget at ${frame.minutes} min</h3>
    <p>Applied rain <strong>${volume(frame.applied)}</strong></p>
    <div class="ew-budget" aria-hidden="true">${parts
      .map(([, v, color]) => `<span style="background:${color};width:${v * scale}%"></span>`)
      .join("")}</div>
    <dl>${parts
      .map(
        ([name, v, color]) =>
          `<div><dt><i style="background:${color}"></i>${name}</dt><dd>${volume(v)}</dd></div>`,
      )
      .join("")}</dl>
    <p>Maximum simulated depth <strong>${u.format(maximum * 12, "in", 3)}</strong>. Darker blue shows more stored water.</p>
    <details><summary>Storm assumptions</summary>${rows([
      ["Rain rate", u.format(frame.intensity, "in/hr", 2)],
      ["Rain duration", frame.duration + " min"],
      ["Infiltration rate", u.format(frame.infiltration, "in/hr", 2)],
      ["Rain area", frame.radius === null ? "Whole field" : u.format(frame.radius, "ft") + " radius"],
      ["Field edge", frame.hold ? "Held" : "Open"],
    ])}</details>`;
}

// Preview one published field frame. The solver and its timeline stay paused
// in the field workbench. This view never reads study drainage or saves state.
export function openFlowScenario(input: Scenario) {
  const { site, raw, elevation, raster, storm, units: u, step, links, threshold } = input;
  const water = { step, links, threshold };
  const root = document.createElement("dialog");
  root.className = "site-model sm-water ew-flow-frame";
  root.setAttribute("aria-labelledby", "ew-frame-title");
  const title = storm ? `Storm runoff · ${storm.minutes} min` : "Field drainage";
  const surface = input.grading ? "Grading design" : site.dataset ? "Existing ground" : "Simulated ground";
  root.innerHTML = `<header><div><h2 id="ew-frame-title">${title}</h2>
    <p>${escape(site.name)} · ${surface}${input.edited ? " with edits" : ""}</p></div>
    <button class="button" type="button" autofocus>Close</button></header>
    <div class="sm-body">
      <section class="sm-preview" aria-label="Field design preview">
        <div class="sm-stage"></div><div class="sm-caption" role="status"></div>
      </section>
      <section class="sm-tools" aria-label="Field flow analysis"><div class="sm-panel">
        ${
          storm
            ? `<p><strong>${storm.minutes < storm.duration ? "Rain period" : "After rain"}</strong> · Time is paused. Close to change the minute.</p>
          ${budget(storm, step, u)}`
            : `<h3>Potential drainage</h3>
           <p>${input.watersheds ? "Colors group nearby outlets. Gray marks unknown terrain downstream." : "Blue marks depression storage deeper than " + u.format(0.1, "ft", 3) + "."} Wider paths have more land upstream.</p>
           <p>A storm has not been applied. Water depth is unknown.</p>`
        }
        <p class="ew-flow-help"></p>
        <p>${u.format(step, "ft", 2)} model grid · ${u.format(threshold, "acres", 3)} terrain area threshold. Buried pipe transfers are excluded from the lines.</p>
        <p>Check ponding, culverts and outlets in the field before design work.</p>
      </div></section>
    </div>`;
  const stage = root.querySelector<HTMLElement>(".sm-stage")!;
  const caption = root.querySelector<HTMLElement>(".sm-caption")!;
  const help = root.querySelector<HTMLElement>(".ew-flow-help")!;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const clock = flowClock(reduce.matches);
  let viewer: ReturnType<typeof mountCaptureView> | undefined;
  let transport = () => {};
  function motion() {
    if (clock.playing === reduce.matches) clock.toggle();
    transport();
    viewer?.screen();
  }
  const close = () => root.close();
  root.querySelector("button")!.onclick = close;
  root.onclose = () => {
    viewer?.destroy();
    reduce.removeEventListener("change", motion);
    window.removeEventListener("pagehide", close);
    root.remove();
  };
  reduce.addEventListener("change", motion);
  window.addEventListener("pagehide", close);
  document.body.append(root);
  root.showModal();
  try {
    // Depth colors come from the exact step's field bitmap. Sample positions
    // stay on modeled ground and require coverage even under a grading plane.
    const ground: Sampler = (x, y) => (Number.isFinite(raw(x, y)) ? elevation(x, y) : NaN);
    const sample: Sample = (x, y) => {
      const z = ground(x, y);
      if (Number.isFinite(z)) return [x, y, z];
      return undefined;
    };
    // Give each field center exactly one mesh vertex. Resampling the
    // nearest-cell elevation on a finer grid would create artificial steps.
    const { canvas, left, top, width, height } = raster;
    const box = { left, top, width, height, columns: canvas.width, rows: canvas.height };
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("The field raster could not be displayed.");
    const model = studyTable(site, sample, box, ctx.getImageData(0, 0, box.columns, box.rows).data);
    function inspect(probe: XY | "longest") {
      const trace = traceFlow(water, probe, ground);
      const stops = trace && routeStops(trace, model.frame);
      if (!trace || !stops?.stations.length) {
        if (viewer) {
          caption.textContent = "No route ahead. Tap farther upstream.";
          return;
        }
        viewer = mountCaptureView(stage, model, { study: true });
        caption.textContent = storm
          ? "No visible surface transfers at this minute and detail."
          : "No visible surface paths at this detail.";
        help.textContent =
          "These are virtual overview positions. Try Fine detail or select another storm minute.";
        return;
      }
      model.stations = stops.stations;
      const display: WaterDisplay = {
        water,
        trace,
        clock,
        station: stops.indexes[0],
        relief: false,
        surface: "route",
        uniformWidth: !!storm,
      };
      const read = (i: number) => {
        const n = (display.station = stops.indexes[i]);
        const z = trace.heights[n];
        const depth = storm?.depthAt(...trace.points[n]);
        caption.textContent = [
          u.format(trace.distances[n], "ft") + " along",
          z == null ? "Ground unknown" : u.format(z, "ft", 2) + " modeled ground",
          storm
            ? depth != null && Number.isFinite(depth)
              ? u.format(depth * 12, "in", 3) + " simulated depth"
              : "Depth unknown"
            : u.format(trace.areas[n], "acres", 3) + " upstream",
          n === trace.points.length - 1 ? "Looking upstream" : "",
        ]
          .filter(Boolean)
          .join(" · ");
      };
      const layer = waterLayer(model, display, inspect, read);
      const pose = viewer?.pose();
      viewer?.destroy();
      viewer = mountCaptureView(stage, model, {
        study: true,
        layer,
        pose: pose && { ...pose, station: 0 },
      });
      transport = attachFlowPlayback(stage, clock, viewer);
      help.textContent =
        (storm
          ? "Lines show each source cell’s strongest visible surface transfer in the last simulated minute. "
          : "") +
        "Pulses show direction only. Tap a line to select a route in gold. Choose First person to step along it." +
        (trace.partial ? " Some downstream terrain is unknown." : "");
      read(0);
    }
    inspect("longest");
  } catch (error) {
    caption.textContent = error instanceof Error ? error.message : "Field preview unavailable.";
  }
  return root;
}
