import { overviewDate } from "./imagery-date.ts";
import type { ViewState } from "./view.ts";
import type { Sample } from "./ar-math.ts";
import type { VisitScene } from "./visit-index.ts";
import type { XY } from "./types.ts";
import type { Orthophoto } from "./ortho-panel.ts";
import { sourceTime } from "../shared/camera-dates.ts";
import { nearestCamera } from "./visit-navigation.ts";
import { composeVisits, coverageCanvas, visitCell, type VisitCoverage } from "./visit-coverage.ts";
import { planImage } from "./landmark-images.ts";
import { viewport, dot, reticle } from "./landmark-viewport.ts";
import { verifyPlacement } from "./gaussian-placement.ts";
import { propertyFrame } from "./property-frame.ts";
import { inRing } from "./model.ts";

const shell = `<header class="lm-header">
 <div><h2 id="vm-title">Visit map</h2><p>Private · Visual coverage</p></div>
 <button class="button" type="button" id="vm-close">Done</button>
</header>
<div class="lm-work">
 <section class="lm-views">
  <div class="vm-tools">
    <div class="vm-segment" role="group" aria-label="Visit layers"><button id="vm-support">Coverage</button><button id="vm-color">Scene colors</button><button id="vm-base">Study</button></div>
    <div class="lm-zoom"><button id="vm-site">Fit site</button><button id="vm-fit">Fit visit</button></div>
  </div>
  <div class="lm-picture"><canvas tabindex="0" aria-label="Map of camera stops. Use arrow keys to point and Enter to choose. Plus and minus zoom."></canvas></div>
  <div class="vm-footer">
    <div class="vm-key"><span id="vm-legend"></span><label><input type="checkbox" id="vm-paths" checked>Camera paths</label></div>
    <p id="vm-credit">Preparing study…</p>
  </div>
 </section>
 <section class="lm-side">
  <div class="lm-content">
   <h3>Explore a visit</h3>
   <p class="lm-minor">Pick a map position to find nearby camera stops. The arrow shows the view direction. The dashed line encloses this visit’s fit points.</p>
   <label>Local scene<select id="vm-scene"></select></label>
   <div class="vm-station" role="group" aria-label="Camera stop">
     <button id="vm-prev" class="button" aria-label="Previous camera">‹</button>
     <input id="vm-station" type="range" aria-label="Camera stop" min="0" step="1">
     <button id="vm-next" class="button" aria-label="Next camera">›</button>
   </div>
   <div><b id="vm-stop"></b><p id="vm-date" class="lm-minor"></p></div>
   <div class="vm-open"><button class="button primary" type="button" id="vm-open">Open camera</button><button class="button" type="button" id="vm-table">Tabletop</button></div>
   <p id="vm-origin"></p>
   <div class="vm-verify" hidden>
     <p id="vm-frame"></p>
     <label class="lm-line"><input type="checkbox" id="vm-confirm">I checked this survey’s controls, checks, origin, units and datum.</label>
     <button type="button" class="button" id="vm-include" disabled>Include on this map</button>
   </div>
   <p id="vm-note" role="status"></p>
   <div id="vm-near"></div>
   <section class="lm-block">
    <h4>Appearance coverage</h4>
    <div id="vm-stats" class="lm-metrics"></div>
    <p class="lm-minor" id="vm-scale"></p>
    <p class="lm-minor">The colors mark cells containing Gaussian centers inside the fit area. Missing color can reflect gaps or the limit of that area. Two views may share the same source. Check ground and dates independently.</p>
    <details><summary>Alignment and limits</summary><div id="vm-accuracy"></div></details>
   </section>
  </div>
 </section>
</div>`;

type Mode = "support" | "color" | "base";
interface Options {
  v: ViewState;
  sample: Sample;
  visits: VisitScene[];
  index: number;
  station: number;
  photo?: Orthophoto;
  done: (pick?: { index: number; station: number; table?: boolean }) => void;
}

export function openVisitMap({ v, sample, visits, index, station, photo, done }: Options) {
  const { site } = v,
    frame = propertyFrame(site.dataset),
    d = site.dataset;
  if (!frame || !d || !visits[index]) throw Error("Open a projected study and a local scene first.");
  const w = d.width,
    h = d.height,
    k = frame.localMetres;
  const dialog = document.createElement("dialog");
  dialog.className = "lm-editor vm-editor";
  dialog.setAttribute("aria-labelledby", "vm-title");
  dialog.innerHTML = shell;
  const el = <T extends HTMLElement = HTMLElement>(key: string) => dialog.querySelector<T>("#vm-" + key)!;
  const input = (key: string) => el<HTMLInputElement>(key);
  const button = (key: string) => el<HTMLButtonElement>(key);
  const selector = el<HTMLSelectElement>("scene");
  const format = (n: number) => n.toLocaleString();
  const pct = (n: number, all: number) =>
    n > 0 && n / all < 0.001 ? "<0.1%" : ((100 * n) / all).toFixed(1) + "%";
  const current = () => visits[index];
  let closed = false,
    mode: Mode = "support";
  let base: HTMLCanvasElement | undefined;
  let layers: VisitCoverage[] = [];
  let combined: ReturnType<typeof composeVisits> | undefined;
  let heat: HTMLCanvasElement | undefined, colors: HTMLCanvasElement | undefined;
  // Confirmation belongs to this map session, not to the scene or project.
  const included = new Set<VisitScene>();
  const mapped = (s: VisitScene) => (s.placement ? included.has(s) : !!s.fit);
  const xyAt = (s: VisitScene, i: number) => (mapped(s) ? s.cameras[i]?.xy : undefined);
  const reference = (s: VisitScene) =>
    s.placement
      ? included.has(s)
        ? "Survey reference confirmed"
        : "Survey confirmation needed"
      : s.fit
        ? "Map estimate"
        : "Unplaced";
  const available = (s: VisitScene) => mapped(s) && s.coverage;
  function fitArea(s: VisitScene): XY[] {
    if (!mapped(s)) return [];
    return (s.placement ?? s.fit)?.hullESm.map(([x, y]): XY => [x / k, y / k]) ?? [];
  }
  const label = (i: number) => String(i + 1) + " · " + visits[i].label;
  const slider = input("station"),
    paths = input("paths");
  const status = (s = "") => {
    el("note").textContent = s;
  };
  visits.forEach((_, i) => selector.add(new Option(label(i), String(i))));
  document.body.append(dialog);
  dialog.showModal();
  const canvas = dialog.querySelector("canvas")!;
  const view = viewport({
    canvas,
    width: w,
    height: h,
    draw(ctx, p, scale) {
      if (base) ctx.drawImage(base, ...p([0, 0]), w * scale, h * scale);
      const painting = mode === "support" ? heat : mode === "color" ? colors : undefined;
      if (painting) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(painting, ...p([0, 0]), w * scale, h * scale);
      }
      ctx.beginPath();
      for (const xy of site.boundary) ctx.lineTo(...p(xy));
      ctx.closePath();
      ctx.strokeStyle = "#e4fff4";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      if (!paths.checked) return;
      const area = fitArea(current());
      if (area.length >= 3) {
        ctx.save();
        ctx.beginPath();
        for (const xy of area) ctx.lineTo(...p(xy));
        ctx.closePath();
        ctx.setLineDash([6, 5]);
        ctx.lineWidth = 3;
        ctx.strokeStyle = "#142d3a";
        ctx.stroke();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#ffebcb";
        ctx.stroke();
        ctx.restore();
      }
      // Draw other visits below the selected one. Skip short screen segments
      // without changing which saved stops the picker can reach.
      for (const s of [...visits.filter((s) => s !== current()), current()]) {
        if (!mapped(s)) continue;
        let last: XY | undefined;
        ctx.beginPath();
        for (const { xy } of s.cameras) {
          if (!xy) {
            last = undefined;
            continue;
          }
          const point = p(xy);
          if (!last) ctx.moveTo(...point);
          else if (Math.hypot(last[0] - point[0], last[1] - point[1]) < 2) continue;
          else ctx.lineTo(...point);
          last = point;
        }
        ctx.strokeStyle = "#142d3a";
        ctx.lineWidth = s === current() ? 5 : 4;
        ctx.stroke();
        ctx.strokeStyle = s === current() ? "#b5f5ff" : "#e7efec";
        ctx.lineWidth = s === current() ? 2.5 : 1.5;
        ctx.stroke();
        const start = xyAt(s, s.start);
        if (start) dot(ctx, p(start), s === current() ? "#93f1ff" : "#e7efec", String(visits.indexOf(s) + 1));
      }
      const here = xyAt(current(), station);
      if (!here) return;
      const [x, y] = p(here);
      const gaze = current().cameras[station].gaze;
      if (gaze) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.atan2(gaze[1], gaze[0]));
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(29, -13);
        ctx.lineTo(29, 13);
        ctx.closePath();
        ctx.fillStyle = "#bff4ffb8";
        ctx.fill();
        ctx.strokeStyle = "#063640";
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }
      reticle(ctx, [x, y], "#bff4ff");
    },
    choose(target) {
      if (!inRing(target, site.boundary)) {
        status("Pick inside the study outline.");
        return;
      }
      const cell = combined ? visitCell(site, combined, target) : -1;
      const n = combined && cell >= 0 ? combined.counts[cell] : 0;
      const colorDescription = n
        ? n + " " + (n === 1 ? "visit has" : "visits have") + " color in this cell."
        : "No scene color in this cell.";
      const hits = nearby(target);
      if (!hits.length) {
        status(colorDescription + " No mapped cameras inside this study. Check each visit’s alignment.");
        return;
      }
      const hit = hits[0];
      change(hit.index, hit.station);
      alternatives(target);
      status(colorDescription + (n ? "" : " Showing the nearest mapped camera."));
    },
  });

  function nearby(target: XY) {
    return visits
      .flatMap((s, i) => {
        if (!mapped(s)) return [];
        const closest = nearestCamera(s, target, site);
        if (!closest) return [];
        const grid = available(s);
        const cell = grid ? visitCell(site, grid, target) : -1;
        const covered = !!grid && cell >= 0 && grid.rgba[4 * cell + 3] === 255;
        return [{ index: i, station: closest.index, distance: closest.distance * k, covered }];
      })
      .sort((a, b) => Number(b.covered) - Number(a.covered) || a.distance - b.distance || a.index - b.index);
  }

  function alternatives(target: XY | undefined) {
    const near = el("near");
    near.replaceChildren();
    if (!target || visits.length === 1) return;
    const hits = nearby(target).filter((s) => s.index !== index);
    if (!hits.length) return;
    const title = document.createElement("h4");
    title.textContent = "Nearby cameras · approximate";
    near.append(title);
    for (const hit of hits.slice(0, 4)) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "button";
      b.textContent =
        label(hit.index) +
        " · Camera " +
        (hit.station + 1) +
        (hit.distance < 0.1 ? " · Same area" : " · ≈" + hit.distance.toFixed(1) + " m");
      b.onclick = () => {
        change(hit.index, hit.station);
        alternatives(target);
      };
      near.append(b);
    }
  }

  function composite() {
    const s = current();
    layers = visits.flatMap((s) => {
      const x = available(s);
      return x ? [x] : [];
    });
    combined = layers.length
      ? composeVisits(layers, s.coverage ? layers.indexOf(s.coverage) : -1)
      : undefined;
    heat = combined && coverageCanvas(combined, "support");
    colors = combined && coverageCanvas(combined);
    const stats = el("stats");
    stats.replaceChildren();
    const stat = (name: string, value: string) => {
      const cell = document.createElement("span"),
        b = document.createElement("b");
      b.textContent = value;
      cell.append(name, b);
      stats.append(cell);
    };
    stat("Mapped visits", layers.length + " of " + visits.length);
    if (combined && combined.inside) {
      stat("Any color", pct(combined.overlap + combined.single, combined.inside));
      stat("Overlap", pct(combined.overlap, combined.inside));
      stat("No color", pct(combined.missing, combined.inside));
      el("scale").textContent =
        ((w * k) / combined.width).toPrecision(3) +
        " × " +
        ((h * k) / combined.height).toPrecision(3) +
        " m cells · " +
        format(combined.inside) +
        " inside the outline." +
        (combined.hasEstimates ? " Includes estimates." : "");
    } else el("scale").textContent = "Align landmarks or confirm a matching survey to show coverage.";
    for (const key of ["support", "color"]) button(key).disabled = !combined;
    if (!combined) mode = "base";

    highlight();
  }
  function highlight() {
    for (const key of ["support", "color", "base"])
      button(key).setAttribute("aria-pressed", String(key === mode));
    el("legend").innerHTML =
      mode === "support"
        ? "<i></i>One visit <i></i>Overlap <i></i>No color"
        : mode === "color"
          ? "Selected visit first · Gaps show study"
          : "Study background";
    view.draw();
  }
  function setStation(i: number) {
    const s = current();
    station = Math.max(0, Math.min(s.cameras.length - 1, i));
    slider.value = String(station);
    button("prev").disabled = !station;
    button("next").disabled = station === s.cameras.length - 1;
    el("stop").textContent = "Camera " + (station + 1) + " of " + s.cameras.length;
    const xy = xyAt(s, station);
    el("date").textContent =
      (s.dates ? sourceTime(s.dates, station) : "Source date unknown") +
      (xy && !inRing(xy, site.boundary)
        ? " · Outside study"
        : xy && !inRing(xy, fitArea(s))
          ? " · Outside fit area"
          : "");
    status();
    alternatives(xy);
    view.draw();
  }
  function change(i: number, stop: number) {
    index = i;
    const s = current();
    selector.value = String(i);
    slider.max = String(s.cameras.length - 1);
    button("fit").disabled = !mapped(s);
    dialog.querySelector<HTMLElement>(".vm-verify")!.hidden = !s.placement || included.has(s);
    input("confirm").checked = false;
    button("include").disabled = true;
    el("frame").textContent = s.placement?.frame ?? "";
    el("origin").textContent =
      reference(s) +
      (s.fit && !s.placement
        ? " · " + s.fit.check.count + " checks"
        : s.placement
          ? " · " + s.placement.checks + " checks"
          : "");
    el("accuracy").textContent = s.placement
      ? "Worst checks · " +
        s.placement.maximum[0].toFixed(3) +
        " m horizontal · " +
        s.placement.maximum[1].toFixed(3) +
        " m vertical. Survey confirmation on this map does not enable terrain comparison."
      : s.fit
        ? [
            "Horizontal check RMS · " +
              (s.fit.check.rmsM == null ? "Unknown" : s.fit.check.rmsM.toFixed(3) + " m"),
            ...s.warnings,
            "An estimated route cannot position field marks.",
          ].join(" ")
        : s.warnings.join(" ") || "Choose a camera and match the scene to landmarks.";
    setStation(stop);
    composite();
  }
  function fitRoute() {
    const points = current().cameras.flatMap(({ xy }) => (xy && inRing(xy, site.boundary) ? [xy] : []));
    const area = fitArea(current());
    if (points.length && mapped(current())) view.frame([...points, ...area]);
    else status("No mapped camera stops inside the study.");
  }
  function release(pick?: { index: number; station: number; table?: boolean }) {
    if (closed) return;
    closed = true;
    view.destroy();
    dialog.close();
    dialog.remove();
    done(pick);
  }
  input("confirm").onchange = () => {
    button("include").disabled = !input("confirm").checked;
  };
  button("include").onclick = () => {
    const s = current();
    if (!s.placement || !input("confirm").checked) return;
    try {
      verifyPlacement(site, sample, s.placement);
      included.add(s);
      if (!combined) mode = "support";
      change(index, station);
    } catch (e) {
      status((e as Error).message);
    }
  };
  selector.onchange = () => change(selector.selectedIndex, visits[selector.selectedIndex].start);
  slider.oninput = () => setStation(slider.valueAsNumber);
  paths.onchange = view.draw;
  button("site").onclick = view.reset;
  button("fit").onclick = fitRoute;
  for (const m of ["support", "color", "base"] as const)
    button(m).onclick = () => {
      mode = m;
      highlight();
    };
  button("prev").onclick = () => setStation(station - 1);
  button("next").onclick = () => setStation(station + 1);
  button("table").onclick = () => release({ index, station, table: true });
  button("close").onclick = () => release();
  dialog.oncancel = (e) => {
    e.preventDefault();
    release();
  };
  button("open").onclick = () => release({ index, station });
  change(index, station);
  void planImage(v, w * k, h * k, photo?.canvas)
    .then((image) => {
      if (closed) return;
      base = image.canvas;
      el("credit").textContent =
        "↑ Grid north · " +
        (image.aerial
          ? [
              photo?.source ?? d.aerialCredit ?? "Study aerial",
              photo ? photo.date || "Date unknown" : overviewDate(d),
            ].join(" · ")
          : "Study terrain");
      view.draw();
    })
    .catch(() => {
      if (!closed) el("credit").textContent = "Study background unavailable";
    });
  return () => release();
}
