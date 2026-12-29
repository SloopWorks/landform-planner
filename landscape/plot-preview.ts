import { overviewDate } from "./imagery-date.ts";
import type { Sample } from "./ar-math.ts";
import type { ARPath } from "../shared/ar-contract.ts";
import type { ViewState } from "./view.ts";
import type { XY } from "./types.ts";
import { planPlot, type Plot } from "./plot-plan.ts";
import { propertyFrame } from "./property-frame.ts";
import { viewport, type ToScreen } from "./landmark-viewport.ts";
import { planImage } from "./landmark-images.ts";
import type { Orthophoto } from "./ortho-panel.ts";
import { studyTable, comparisonFlow } from "./study-table.ts";
import { mountCaptureView } from "./capture-view.ts";
import { attachFlowPlayback, type FlowChecks } from "./flow-inspector.ts";
import { flowClock } from "./ar-flow.ts";

const sizes = [
  [3, 2.4],
  [4.8, 3.6],
  [6, 4.8],
];
const styles = [
  { label: "Limestone", base: [206, 190, 157], w: 0.6, d: 0.4 },
  { label: "Slate", base: [93, 111, 123], w: 0.5, d: 0.3 },
  { label: "Clay brick", base: [172, 98, 69], w: 0.24, d: 0.12 },
];
const shell = `<header class="lm-header"><div><h2 id="plot-title">Patio preview</h2><p>Proposal · Existing terrain</p></div>
  <button type="button" class="button" id="plot-close">Done</button></header>
<div class="lm-work">
 <section class="lm-views">
  <div class="plot-tools">
    <button type="button" id="plot-map">Map</button><button type="button" id="plot-table">3D table</button>
    <div class="lm-zoom"><button id="plot-fit">Fit site</button><button id="plot-zoom">Fit patio</button></div>
  </div>
  <div class="lm-picture"><canvas tabindex="0" aria-label="Choose the patio center. Pan by dragging. Use arrow keys and Enter to choose, plus and minus to zoom."></canvas></div>
  <div class="sm-stage" hidden></div>
  <p class="lm-tip" id="plot-credit"></p>
 </section>
 <div class="lm-side"><div class="lm-content">
  <h3>Choose a footprint</h3>
  <p>Start at the study probe or tap the map to set the center. Grid north is up. Check features and clearances on site.</p>
  <div class="plot-options" aria-label="Sizes in metres">${sizes.map(([w, h], i) => `<button type="button" data-size="${i}">${w} × ${h} m</button>`).join("")}</div>
  <div class="lm-two"><label>Width (m)<input id="plot-width" type="number" step=".1" min=".5" max="30"></label>
    <label>Depth (m)<input id="plot-depth" type="number" step=".1" min=".5" max="30"></label></div>
  <label>Rotation from north <output id="plot-direction">0°</output><input type="range" id="plot-rotate" min="0" max="359" value="0"></label>
  <div class="plot-options" aria-label="Finish">
    ${styles.map((style, i) => `<button type="button" data-finish="${i}"><i style="background:rgb(${style.base.join(",")})"></i>${style.label}</button>`).join("")}
  </div>
  <p id="plot-note" role="status"></p>
  <div id="plot-result" class="lm-metrics"></div>
  <label class="lm-line" id="plot-flow-label"><input type="checkbox" id="plot-flow">Show study runoff in 3D</label>
  <p class="lm-minor" id="plot-limits"></p>
  <button class="button primary" id="plot-share" type="button" hidden>Review shared outline</button>
  <p class="lm-minor">Only the outline and label can be shared. The local preview clears when you close it. Survey the grade, drainage and services before construction.</p>
 </div></div>
</div>`;

// The texture is illustrative. All dimensions and quantities come from the
// projected footprint. Ground samples remain unchanged, including under it.
function paint(
  ctx: CanvasRenderingContext2D,
  p: ToScreen,
  k: number,
  plot: Plot,
  finish: number,
  path: XY[],
  marked: boolean,
) {
  const style = styles[finish],
    angle = (plot.bearing * Math.PI) / 180;
  const w = plot.widthM,
    h = plot.depthM;
  const [x, y] = p(plot.center);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(k, k);
  ctx.fillStyle = "#665f56";
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.beginPath();
  ctx.rect(-w / 2, -h / 2, w, h);
  ctx.clip();
  const seam = Math.min(0.028, Math.max(0.012, 1 / k));
  let state = 31;
  if (style.d * k < 2) {
    ctx.fillStyle = "rgb(" + style.base.join(",") + ")";
    ctx.fillRect(-w / 2, -h / 2, w, h);
  } else
    for (let j = 0; j * style.d < h; j++) {
      for (let i = -(j % 2) / 2; i * style.w < w; i++) {
        state = (state * 16807) % 2147483647;
        const offset = (state % 31) - 15;
        ctx.fillStyle = "rgb(" + style.base.map((v) => v + offset).join(",") + ")";
        ctx.fillRect(
          i * style.w - w / 2 + seam / 2,
          j * style.d - h / 2 + seam / 2,
          style.w - seam,
          style.d - seam,
        );
      }
    }
  ctx.restore();
  ctx.beginPath();
  for (const xy of path) ctx.lineTo(...p(xy));
  ctx.strokeStyle = "#143737";
  ctx.lineWidth = marked ? 5 : 3;
  ctx.stroke();
  ctx.strokeStyle = "#ffdc82";
  ctx.lineWidth = marked ? 2 : 1;
  ctx.stroke();
  if (marked) {
    ctx.fillStyle = "#103938";
    ctx.strokeStyle = "#fffff8";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
  }
}

export function openPlot(
  v: ViewState,
  sample: Sample,
  local: Orthophoto | undefined,
  paths: ARPath[] | undefined,
  checks: FlowChecks | undefined,
  done: () => void,
) {
  const site = v.site,
    d = site.dataset,
    frame = propertyFrame(d);
  if (!frame || !d) throw Error("Open a study with a known survey frame.");
  const unit = frame.localMetres,
    w = d.width,
    h = d.height;
  const dialog = document.createElement("dialog");
  dialog.className = "lm-editor plot-editor";
  dialog.setAttribute("aria-labelledby", "plot-title");
  dialog.innerHTML = shell;
  document.body.append(dialog);
  dialog.showModal();
  const q = (key: string) => dialog.querySelector<HTMLInputElement>("#plot-" + key)!;
  const stage = dialog.querySelector<HTMLElement>(".sm-stage")!,
    map = dialog.querySelector<HTMLElement>(".lm-picture")!;
  const signal = new AbortController();
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const clock = flowClock(reduced.matches);
  let center: XY = [...v.probe],
    finish = 0,
    table = false,
    sharing = false;
  let surface = local?.canvas,
    credit = local ? [local.source, local.date ?? "Date unknown"].join(" · ") : "Preparing study…";
  let viewer: ReturnType<typeof mountCaptureView> | undefined;
  let proposal: ReturnType<typeof planPlot> | undefined;
  let plot: Plot;
  const show = (text: string) => {
    q("note").textContent = text;
  };
  const view = viewport({
    canvas: map.querySelector("canvas")!,
    width: w,
    height: h,
    draw(ctx, p, k) {
      if (surface) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(surface, ...p([0, 0]), w * k, h * k);
      }
      ctx.beginPath();
      for (const xy of site.boundary) ctx.lineTo(...p(xy));
      ctx.closePath();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#d2ffe5";
      ctx.stroke();
      if (proposal) paint(ctx, p, k / unit, plot, finish, proposal.path, true);
      else {
        const [x, y] = p(center);
        ctx.beginPath();
        ctx.arc(x, y, 8, 0, Math.PI * 2);
        ctx.strokeStyle = "#ffc595";
        ctx.lineWidth = 3;
        ctx.stroke();
      }
    },
    choose(xy) {
      center = xy;
      update();
    },
  });
  function canShare() {
    q("share").hidden = !checks?.prepareOutline || !checks.canShareCheck();
    q("share").disabled = !proposal || sharing;
  }
  const unwatch = checks?.onCheckAccess(canShare);
  function resetViewer() {
    viewer?.destroy();
    viewer = undefined;
    stage.replaceChildren();
  }
  function renderTable() {
    if (!proposal) return;
    const pose = viewer?.pose();
    resetViewer();
    const side = (Math.hypot(plot.widthM, plot.depthM) * 1.85) / unit;
    const size = 320;
    const box = {
      left: center[0] - side / 2,
      top: center[1] - side / 2,
      width: side,
      height: side,
      columns: size,
      rows: size,
    };
    const base = document.createElement("canvas");
    base.width = base.height = size;
    const ctx = base.getContext("2d")!;
    const k = size / side;
    const p: ToScreen = ([x, y]) => [(x - box.left) * k, (y - box.top) * k];
    if (surface) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(surface, ...p([0, 0]), w * k, h * k);
    }
    paint(ctx, p, k / unit, plot, finish, proposal.path, false);
    const model = studyTable(site, sample, box, ctx.getImageData(0, 0, size, size).data);
    const flowData = paths && q("flow").checked ? comparisonFlow(model.frame, paths, sample) : undefined;
    const flow = flowData?.length
      ? { vertices: flowData, spacing: (model.span * 0.105) / unit, clock }
      : undefined;
    viewer = mountCaptureView(stage, model, { study: true, pose, flow });
    if (flow) attachFlowPlayback(stage, clock, viewer);
    q("credit").textContent =
      credit +
      " · " +
      (flow
        ? "Study flow · Before construction · Visible through surface"
        : flowData
          ? "No study channels in this crop"
          : "Preview follows existing terrain");
  }
  function render() {
    table = table && !!proposal;
    q("table").disabled = !proposal;
    for (const id of ["map", "table"]) q(id).setAttribute("aria-pressed", String((id === "table") === table));
    map.hidden = table;
    stage.hidden = !table;
    q("zoom").hidden = q("fit").hidden = table;
    q("zoom").disabled = !proposal;
    q("credit").textContent = credit + " · Tap to move · Pinch or scroll to zoom";
    if (table) {
      try {
        renderTable();
      } catch (e) {
        table = false;
        render();
        show((e as Error).message);
      }
    } else {
      resetViewer();
      view.draw();
    }
    canShare();
  }
  function update() {
    proposal = undefined;
    show("");
    plot = {
      center,
      widthM: q("width").valueAsNumber,
      depthM: q("depth").valueAsNumber,
      bearing: q("rotate").valueAsNumber,
    };
    q("direction").textContent = plot.bearing + "°";
    for (const b of dialog.querySelectorAll<HTMLElement>("[data-size]")) {
      const [x, y] = sizes[Number(b.dataset.size)];
      b.setAttribute("aria-pressed", String(plot.widthM === x && plot.depthM === y));
    }
    for (const b of dialog.querySelectorAll<HTMLElement>("[data-finish]"))
      b.setAttribute("aria-pressed", String(Number(b.dataset.finish) === finish));
    q("result").hidden = true;
    try {
      proposal = planPlot(site, sample, plot);
      const { areaM2, perimeterM, reliefM } = proposal;
      const format = (n: number, u: string) => Number(n.toFixed(2)) + " " + u;
      q("result").innerHTML =
        `<span>Plan area<b>${format(areaM2, "m²")}</b></span><span>Perimeter<b>${format(perimeterM, "m")}</b></span><span>Plan area<b>${format(areaM2 / 0.3048 ** 2, "ft²")}</b></span><span>Ground range<b>${reliefM == null ? "Unknown" : format(reliefM, "m")}</b></span>`;
      q("result").hidden = false;
    } catch (e) {
      show((e as Error).message);
    }
    q("limits").textContent =
      "Terrain spacing " +
      Number((d!.spacing * unit).toPrecision(3)) +
      " m. Ground range is the sampled height spread. The proposal excludes waste, excavation and changes to runoff.";
    render();
  }
  function preset(i: number) {
    const [a, b] = sizes[i];
    q("width").value = String(a);
    q("depth").value = String(b);
    update();
  }
  function close() {
    if (signal.signal.aborted) return;
    signal.abort();
    unwatch?.();
    view.destroy();
    resetViewer();
    dialog.close();
    dialog.remove();
    done();
  }
  q("close").onclick = close;
  dialog.oncancel = (e) => {
    e.preventDefault();
    close();
  };
  q("map").onclick = () => {
    table = false;
    render();
  };
  q("table").onclick = () => {
    table = true;
    render();
  };
  q("fit").onclick = view.reset;
  q("zoom").onclick = () => {
    if (proposal) view.frame(proposal.path);
  };
  q("flow-label").hidden = !paths?.length;
  q("flow").onchange = render;
  for (const id of ["width", "depth", "rotate"]) {
    q(id).oninput = () => {
      // Avoid rebuilding GPU buffers at pointer frequency.
      if (table) {
        proposal = undefined;
        canShare();
        q("result").hidden = true;
        q("direction").textContent = q("rotate").value + "°";
        show("Finish editing to update the table.");
      } else update();
    };
    q(id).onchange = update;
  }
  for (const b of dialog.querySelectorAll<HTMLElement>("[data-size]"))
    b.onclick = () => preset(Number(b.dataset.size));
  for (const b of dialog.querySelectorAll<HTMLElement>("[data-finish]"))
    b.onclick = () => {
      finish = Number(b.dataset.finish);
      update();
    };
  q("share").onclick = async () => {
    if (!proposal || sharing || !checks?.prepareOutline || !checks.canShareCheck()) return;
    sharing = true;
    canShare();
    try {
      const label =
        "Proposed " +
        styles[finish].label.toLowerCase() +
        " patio · " +
        plot.widthM +
        " × " +
        plot.depthM +
        " m";
      const text = await checks.prepareOutline(
        proposal.path.map((xy) => [...xy]),
        label,
        signal.signal,
      );
      if (!signal.signal.aborted) show(text);
    } catch (e) {
      if (!signal.signal.aborted) show((e as Error).message);
    } finally {
      sharing = false;
      if (!signal.signal.aborted) canShare();
    }
  };
  preset(1);
  if (proposal) view.frame(proposal.path);
  if (!local)
    void planImage(v, w * unit, h * unit)
      .then((plan) => {
        if (signal.signal.aborted) return;
        surface = plan.canvas;
        credit = plan.aerial
          ? [d.aerialCredit || "Study aerial", overviewDate(d)].join(" · ")
          : "Study terrain";
        render();
      })
      .catch(() => {
        if (!signal.signal.aborted) {
          credit = "No study background";
          render();
        }
      });
  return close;
}
