import { traceFlow, type FlowTrace } from "./flow-trace.ts";
import { flowClock, type FlowClock } from "./ar-flow.ts";
import { routeStops, waterLayer, type WaterDisplay } from "./water-table.ts";
import { mountCaptureView } from "./capture-view.ts";
import type { studyTable } from "./study-table.ts";
import { escape, rows, fmt } from "./markup.ts";
import { contains, groundValue, inRing } from "./model.ts";
import type { ViewState, Units } from "./view.ts";
import type { Sample } from "./ar-math.ts";
import type { Ring, XY } from "./types.ts";

export const thresholds = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 1, 5, 10, 25, 100, 500];
export function thresholdChoices(v: ViewState): [string, string][] {
  const t = v.water.threshold;
  // Avoid offering sub-acre choices below one sample on regional grids.
  const values = Array.from(new Set([...thresholds, t]))
    .filter((n) => n === t || n >= 0.25 || n >= v.water.step ** 2 / 43560)
    .sort((a, b) => a - b);
  return values.map((n) => [String(n), v.u.format(n, "acres", n < 0.1 ? 3 : 2)]);
}

function change(trace: FlowTrace, u: Units) {
  const a = trace.heights[0],
    b = trace.heights.at(-1);
  if (a == null || b == null || trace.points.length < 2) return "Unknown";
  return (b > a ? "+" : "") + u.format(b - a, "ft", 1);
}

export function probeReport(v: ViewState) {
  const trace = traceFlow(v.water, v.probe, (x, y) => v.ground(x, y, v.site.dataset));
  if (!trace) return "";
  const { u } = v;
  return (
    `<p>Nearest path · ${u.format(trace.offset, "ft")} from probe${trace.partial ? " · incomplete catchment" : ""}</p>` +
    rows([
      ["Upstream here", u.format(trace.acres, "acres", 3)],
      ["To visible end", u.format(trace.distances.at(-1)!, "ft")],
      ["Ground change", change(trace, u)],
    ])
  );
}

function profile(trace: FlowTrace) {
  const { heights, distances } = trace;
  const max = distances.at(-1)!;
  const known = heights.filter((z): z is number => z != null);
  if (!max || known.length < 2) return "";
  const min = Math.min(...known),
    range = Math.max(0.01, Math.max(...known) - min);
  let path = "";
  for (const [i, z] of heights.entries())
    if (z != null) {
      const x = (300 * distances[i]) / max,
        y = 60 - (54 * (z - min)) / range;
      path += (heights[i - 1] == null ? "M" : "L") + x.toFixed(2) + " " + y.toFixed(2);
    }
  return `<div class="wf-chart"><svg viewBox="0 0 300 68" preserveAspectRatio="none" aria-hidden="true">
   <path d="M0 6H300M0 33H300M0 60H300" stroke="#437476" stroke-dasharray="3 3"/>
   <path d="${path}" stroke="#f7b95c" stroke-width="2.5" fill="none"/>
   <path class="wf-cursor" d="M0 0V68" stroke="white" stroke-width="3"/>
  </svg><input aria-label="Position along route" type="range" min="0" max="1000" step="1"></div>`;
}

export type TraceStart = "longest" | "probe" | XY;

export interface FlowChecks {
  canShareCheck(): boolean;
  onCheckAccess(change: () => void): () => void;
  prepareCheck(point: XY, location: string, signal: AbortSignal): Promise<string>;
  prepareOutline?(path: XY[], label: string, signal: AbortSignal): Promise<string>;
}
export interface FlowActions {
  showOnMap(point: XY): void;
  checks?: () => FlowChecks | undefined;
}

// A clipped channel can begin or end on the normally excluded edge of the
// half-open polygon. Keep its actual intersection, without nudging the probe.
export function tracePointOnStudy(point: XY, boundary: Ring) {
  if (!point.every(Number.isFinite)) return false;
  if (inRing(point, boundary)) return true;
  const [x, y] = point;
  for (let i = 0, j = boundary.length - 1; i < boundary.length; j = i++) {
    const [a, b] = boundary[j],
      dx = boundary[i][0] - a,
      dy = boundary[i][1] - b;
    const t = Math.max(0, Math.min(1, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(x - a - dx * t, y - b - dy * t) < 1e-6) return true;
  }
  return false;
}

// A cross-section stop can be a snapped point in the middle of a link.
// Never substitute the study probe, a camera position or the nearest grid node.
export function traceEvidence(v: ViewState, trace: FlowTrace, index: number) {
  const point = trace.points[index];
  if (!point || !tracePointOnStudy(point, v.site.boundary)) return;
  const elevation = trace.heights[index];
  const slope = Number.isFinite(elevation) ? groundValue(v.data.terrain?.slopePct, ...point) : null;
  const soil = v.data.soils.units.find((unit) => contains(point, unit.rings));
  // Soil unit publishers precede supplementary flood and texture sources.
  const survey = soil && v.data.soils.sources[0];
  return {
    point,
    elevation,
    slope,
    soil: soil?.symbol || soil?.name,
    soilDate: survey?.date,
    groundDate: v.site.dataset?.source?.date,
  };
}

// Keep the table's choice of trace, playback clock and camera independent
// from storm time, map edits, private capture state and room placement.
export function flowInspector(
  state: () => ViewState,
  sample: Sample,
  panel: HTMLElement,
  stage: HTMLElement,
  refresh: () => void,
  threshold: (n: number) => void,
  start?: TraceStart,
  actions?: FlowActions,
) {
  const units = state().u;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const clock = flowClock(reduce.matches);
  let origin: TraceStart = start ?? "longest";
  let surface: WaterDisplay["surface"] = start ? "route" : "network";
  let active: WaterDisplay | undefined;
  let station = 0;
  let basinStart = false;
  let transport = () => {};
  let viewer: ReturnType<typeof mountCaptureView> | undefined;
  let stops: ReturnType<typeof routeStops> | undefined;
  const checks = actions?.checks?.();
  const lifetime = new AbortController();
  const unwatch = checks?.onCheckAccess(accessChanged);
  let sending = false;
  let feedback: { point: XY; text: string } | undefined;
  function accessChanged() {
    const pin = panel.querySelector<HTMLButtonElement>("[data-wf-check]");
    if (pin) pin.hidden = !checks?.canShareCheck();
  }
  function motion() {
    if (clock.playing === reduce.matches) clock.toggle();
    transport();
    viewer?.screen();
  }
  reduce.addEventListener("change", motion);
  function selection() {
    const v = state();
    return traceFlow(v.water, origin === "probe" ? v.probe : origin, (x, y) => sample(x, y)?.[2] ?? NaN);
  }
  function controls() {
    const v = state(),
      { u, water } = v;
    const options = thresholdChoices(v)
      .map(
        ([id, label]) =>
          `<option value="${escape(id)}" ${+id === water.threshold ? "selected" : ""}>${escape(label)}</option>`,
      )
      .join("");
    const thresholdPicker = `<label>Minimum upstream area<select id="wf-threshold">${options}</select></label>`;
    const trace = selection();
    if (!trace)
      return (
        thresholdPicker +
        "<p>No continuous flow paths at this threshold. Try a smaller upstream area or check the elevation grid.</p>"
      );
    const buttons = [
      ["network", "Network"],
      ["route", "Trace"],
      ["basin", "Catchment"],
    ]
      .map(
        ([id, name]) =>
          `<button type="button" data-flow-view="${id}" aria-pressed="${surface === id}">${name}</button>`,
      )
      .join("");
    const title =
      origin === "probe"
        ? "Nearest to probe"
        : origin === "longest"
          ? "Longest visible route"
          : "Selected route";
    const total = trace.distances.at(-1)!;
    const chart = profile(trace);
    const gallons = ((basinStart ? trace.acres : trace.endAcres) * 43560 * v.rain * 48) / 77;
    const volume = u.isMetric() ? fmt(gallons * 0.003785411784, 1) + " m³" : fmt(gallons, 0) + " gal";
    return `<section class="wf-controls">
      <div class="wf-switch" role="group" aria-label="Flow analysis">${buttons}</div>
      ${
        surface === "network"
          ? "<p>Tap a blue line or choose Trace to see where runoff goes. Pale blue marks incomplete catchments.</p>"
          : `
        <h3>${title}</h3>
        ${origin === "probe" ? `<p>Snapped ${u.format(trace.offset, "ft")} from probe</p>` : ""}
        <div class="wf-profile">
          <div>Ground profile <strong>${u.format(total, "ft")}</strong></div>
          ${chart}
          <output id="wf-reading"></output>
        </div>
        <div id="wf-location" hidden>
          <div id="wf-evidence"></div>
          <div class="sm-actions">
            <button type="button" class="button" data-wf-map>Show on map</button>
            <button type="button" class="button" data-wf-check aria-haspopup="dialog" hidden>Prepare check pin</button>
          </div>
          <output id="wf-check-status" role="status"></output>
        </div>
        ${rows([
          ["Ground change", change(trace, u)],
          ["Upstream at start", u.format(trace.acres, "acres", 3)],
          ["At last link", u.format(trace.endAcres, "acres", 3)],
        ])}
        ${trace.partial ? '<p class="wf-edge">Partial catchment · terrain ends or has gaps.</p>' : ""}
        ${
          surface === "basin"
            ? `<p>Teal marks land feeding the ${basinStart ? "start" : "last link"}. The view clips to the outline. Totals can include land beyond it.</p>
        <button class="button" type="button" data-wf-basin>Show catchment at ${basinStart ? "last link" : "start"}</button>
        <p><strong>${volume}</strong> of rain over that area at ${u.format(v.rain, "in", 2)}, before any losses. Change rainfall in Landscape → Water.</p>`
            : ""
        }
        <div class="sm-actions"><button class="button" type="button" data-wf="longest">Longest route</button>
        <button class="button" type="button" data-wf="probe">From probe</button></div>
        ${!chart ? "<p>At the visible end. Select a point farther upstream.</p>" : ""}`
      }
        ${thresholdPicker}
        <p>Filled terrain · ${u.format(water.step, "ft")} grid. Wider paths have more land upstream. Motion shows direction only.</p>
        <details><summary>How to check a route</summary><p>Gold follows the visible route. Move along the profile, or select First person for eye-height stops. The final stop looks back upstream. Openings mark gaps in the elevation data. A filled depression can send flow across rising ground. The last link may end at the study edge or a gap. After rain, check for ponding and culvert diversions. Depth, velocity and infiltration remain unknown.</p>
        <p>Show on map moves the Landscape probe to the selected stop. Until then the probe stays in place. In a joined project, editors and owners can prepare a check pin and review their note before sharing.</p></details>
      </section>`;
  }
  function inspect(index: number) {
    const location = panel.querySelector<HTMLElement>("#wf-location");
    if (!location || !active) return;
    const evidence = traceEvidence(state(), active.trace, index);
    location.hidden = !evidence;
    if (!evidence) return;
    const { point, elevation, slope, soil, soilDate, groundDate } = evidence;
    const [x, y] = point;
    const position = units.format(x, "ft", 1) + " east · " + units.format(y, "ft", 1) + " south";
    location.querySelector("#wf-evidence")!.innerHTML = rows([
      ["At cursor", position],
      ["Terrain slope", slope == null ? "Unknown" : fmt(slope, 1) + "%"],
      ["Soil unit", soil || "Unknown"],
      ["Soil map date", soilDate || "Unknown"],
      ["Ground date", groundDate || "Unknown"],
    ]);
    const map = location.querySelector<HTMLButtonElement>("[data-wf-map]")!;
    const pin = location.querySelector<HTMLButtonElement>("[data-wf-check]")!;
    const status = location.querySelector<HTMLOutputElement>("#wf-check-status")!;
    if (feedback?.point[0] !== x || feedback.point[1] !== y) feedback = undefined;
    status.textContent = feedback?.text ?? "";
    map.hidden = !actions;
    map.onclick = () => actions?.showOnMap([...point]);
    accessChanged();
    pin.disabled = sending || !Number.isFinite(elevation);
    pin.onclick = async () => {
      if (sending || !checks?.canShareCheck() || !Number.isFinite(elevation)) return;
      sending = pin.disabled = true;
      try {
        const text = await checks.prepareCheck([...point], position, lifetime.signal);
        feedback = { point, text };
      } finally {
        sending = false;
        // A room update may have replaced the panel while the pin was sent.
        if (!lifetime.signal.aborted) inspect(station);
      }
    };
  }
  function select(index: number, look = false) {
    if (!active) return;
    const { trace } = active;
    station = active.station = index;
    const reading = panel.querySelector<HTMLOutputElement>("#wf-reading");
    const slider = panel.querySelector<HTMLInputElement>(".wf-chart input");
    const u = units;
    const d = trace.distances[index],
      fraction = d / (trace.distances.at(-1)! || 1),
      z = trace.heights[index];
    if (reading)
      reading.textContent = `${u.format(d, "ft")} along · ${z == null ? "Unknown ground" : u.format(z, "ft") + " elev."} · ${u.format(trace.areas[index], "acres", 3)} upstream`;
    inspect(index);
    if (slider) {
      slider.value = String(Math.round(1000 * fraction));
      slider.setAttribute("aria-valuetext", reading?.textContent ?? "");
      panel.querySelector(".wf-cursor")?.setAttribute("transform", `translate(${300 * fraction},0)`);
    }
    if (look && viewer?.pose().mode === "camera" && stops?.stations.length)
      viewer.stationView(stops.indexes.indexOf(index));
    else viewer?.screen();
  }
  function bind() {
    const picker = panel.querySelector<HTMLSelectElement>("#wf-threshold");
    if (!picker) return;
    picker.onchange = () => {
      station = 0;
      threshold(+picker.value);
    };
    for (const button of panel.querySelectorAll<HTMLButtonElement>("[data-flow-view]"))
      button.onclick = () => {
        surface = button.dataset.flowView as WaterDisplay["surface"];
        refresh();
      };
    for (const button of panel.querySelectorAll<HTMLButtonElement>("[data-wf]"))
      button.onclick = () => {
        origin = button.dataset.wf as TraceStart;
        station = 0;
        refresh();
      };
    const slider = panel.querySelector<HTMLInputElement>(".wf-chart input");
    const basin = panel.querySelector<HTMLButtonElement>("[data-wf-basin]");
    if (basin)
      basin.onclick = () => {
        basinStart = !basinStart;
        refresh();
      };
    if (slider)
      slider.onkeydown = (e) => {
        if (!active || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
        e.preventDefault();
        const delta = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : -1;
        select(Math.max(0, Math.min(active.trace.points.length - 1, station + delta)), true);
      };
    if (slider)
      slider.oninput = () => {
        if (!active) return;
        const d = active.trace.distances;
        const target = (slider.valueAsNumber * d.at(-1)!) / 1000;
        let i = d.findIndex((n) => n >= target);
        if (i < 0) i = d.length - 1;
        if (i > 0 && target - d[i - 1] < d[i] - target) i--;
        select(i, true);
      };
    if (active) select(active.station);
  }
  function prepare(model: ReturnType<typeof studyTable>, relief: boolean) {
    const trace = selection();
    if (!trace) return;
    station = Math.min(station, trace.points.length - 1);
    const display = (active = { trace, clock, water: state().water, surface, station, relief, basinStart });
    const route = (stops = routeStops(trace, model.frame));
    if (surface !== "network" && route.stations.length) model.stations = route.stations;
    return waterLayer(
      model,
      display,
      (hit) => {
        origin = hit;
        station = 0;
        if (surface === "network") surface = "route";
        refresh();
      },
      (i) => {
        if (surface !== "network" && route.indexes[i] != null) select(route.indexes[i]);
      },
    );
  }
  function connect(current: ReturnType<typeof mountCaptureView>) {
    viewer = current;
    transport = attachFlowPlayback(stage, clock, current);
    select(station);
    if (surface !== "network" && stops?.stations.length) {
      stage.querySelector<HTMLButtonElement>('[data-view="camera"]')!.onclick = () =>
        current.stationView(stops!.indexes.indexOf(station));
      if (current.pose().mode === "camera") current.stationView(stops.indexes.indexOf(station));
    }
  }
  return {
    controls,
    prepare,
    connect,
    bind,
    detach() {
      viewer = undefined;
      active = undefined;
      stops = undefined;
      transport = () => {};
    },
    destroy() {
      lifetime.abort();
      unwatch?.();
      reduce.removeEventListener("change", motion);
    },
  };
}

export function attachFlowPlayback(
  stage: HTMLElement,
  clock: FlowClock,
  current: ReturnType<typeof mountCaptureView>,
) {
  function transport() {
    const b = stage.querySelector<HTMLButtonElement>("[data-wf-play]"),
      speed = stage.querySelector<HTMLButtonElement>("[data-wf-speed]");
    if (b && speed) {
      b.textContent = clock.playing ? "Ⅱ  Pause" : "▶  Play";
      b.setAttribute("aria-label", clock.playing ? "Pause water motion" : "Play water motion");
      speed.textContent = clock.speed + "×";
      speed.setAttribute("aria-label", "Change water speed, now " + clock.speed + "×");
    }
  }
  const tools = document.createElement("div");
  tools.className = "wf-playback";
  tools.innerHTML =
    '<button type="button" data-wf-play></button><button type="button" data-wf-speed></button>';
  stage.querySelector(".capture-window")!.append(tools);
  tools.querySelector<HTMLButtonElement>("[data-wf-play]")!.onclick = () => {
    clock.toggle();
    transport();
    current.screen();
  };
  tools.querySelector<HTMLButtonElement>("[data-wf-speed]")!.onclick = () => {
    clock.faster();
    transport();
  };
  transport();
  return transport;
}
