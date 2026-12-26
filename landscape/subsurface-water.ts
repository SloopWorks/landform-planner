import type { SoilComponent } from "./types.ts";
import type { Units, ViewState } from "./view.ts";
import { terrainProbe } from "./terrain-model.ts";
import { btn, escape, fmt, rows, select } from "./markup.ts";
import {
  durations,
  followMinutes,
  saturationAt,
  waterModel,
  type WaterOptions,
  type WaterRun,
} from "./subsurface-water-model.ts";
export { waterDefaults, waterModel, saturationAt } from "./subsurface-water-model.ts";
export type { WaterOptions, WaterRun, WaterResult, WaterLayer } from "./subsurface-water-model.ts";

function timeLabel(minutes: number) {
  const hours = Math.floor(minutes / 60);
  return !hours ? minutes + " min" : hours + " h" + (minutes % 60 ? " " + (minutes % 60) + " min" : "");
}

const rainLabel = (u: Units, inches: number) => u.format(inches, "in", 2);

function phase({ durationHours, elapsedMinutes }: WaterOptions) {
  const after = elapsedMinutes - durationHours * 60;
  if (after > 0) return timeLabel(after) + " after rain";
  if (after === 0) return "End of rain";
  return elapsedMinutes ? "Rain falling" : "Before rain";
}

/** Preview only the changing result, retaining the native slider, keyboard
 * focus and the user's expanded details. Commit through waterChange. */
export function waterInput(
  el: HTMLInputElement,
  u: Units,
  v?: ViewState,
  component?: SoilComponent,
): boolean {
  const name = el.dataset.choose;
  const storm = name === "ss-water-rain" || name === "ss-water-time";
  if (storm) {
    const label = name === "ss-water-rain" ? rainLabel(u, el.valueAsNumber) : timeLabel(el.valueAsNumber);
    const out = el.closest("label")?.querySelector("output");
    if (out) out.textContent = label;
    el.setAttribute("aria-valuetext", label);
  }
  if ((storm || name === "ss-depth") && v?.sub.tab === "water" && component) {
    if (name === "ss-depth" && v.sub.mode === "level") return false;
    const panel = el.closest("#landscape-tools")?.querySelector<HTMLElement>(".sw-panel");
    const result = panel?.querySelector<HTMLElement>(".sw-preview");
    if (result) {
      const update = waterChange(el, v.sub.water, v.rain);
      const options = update?.options ?? v.sub.water;
      const expanded = result.querySelector("details")?.open;
      const status = panel?.querySelector(".sw-time span");
      if (status) status.textContent = phase(options);
      result.innerHTML = waterBody(
        { ...v, rain: update?.rainIn ?? v.rain },
        component,
        options,
        v.sub.mode === "level"
          ? Number(panel?.dataset.plane)
          : name === "ss-depth"
            ? el.valueAsNumber
            : v.sub.depthCm,
        true,
      );
      const detail = result.querySelector("details");
      if (expanded && detail) detail.open = true;
    }
  }
  return storm;
}

export function waterChange(el: HTMLInputElement | HTMLSelectElement, options: WaterOptions, rainIn: number) {
  const value = el.value,
    n = Number(value);
  switch (el.dataset.choose) {
    case "ss-water-time":
      if (!Number.isInteger(n) || n < 0 || n > options.durationHours * 60 + followMinutes) return null;
      return { options: { ...options, elapsedMinutes: n }, rainIn };
    case "ss-water-duration":
      if (!durations.some((d) => d === n)) return null;
      return { options: { ...options, durationHours: n, elapsedMinutes: n * 60 }, rainIn };
    case "ss-water-moisture":
      if (value !== "typical" && value !== "dry" && value !== "wet") return null;
      return { options: { ...options, moisture: value } as WaterOptions, rainIn };
    case "ss-water-conductivity":
      if (value !== "typical" && value !== "low" && value !== "high") return null;
      return { options: { ...options, conductivity: value } as WaterOptions, rainIn };
    case "ss-water-paused":
      if (!("checked" in el)) return null;
      return { options: { ...options, paused: el.checked }, rainIn };
    case "ss-water-rain":
      if (!Number.isInteger(n * 4) || n < 0.25 || n > 6) return null;
      return { options, rainIn: n };
    default:
      return null;
  }
}

function controls(u: Units, rain: number, options: WaterOptions) {
  const end = options.durationHours * 60;
  const when = timeLabel(options.elapsedMinutes);
  const total = rainLabel(u, rain);
  return `<label>Storm depth<output>${total}</output><input type="range" data-choose="ss-water-rain" min="0.25" max="6" step="0.25" value="${rain}" aria-label="Storm depth" aria-valuetext="${total}"></label>
  <div class="ls-inputs">
   ${select(
     "ss-water-duration",
     "Rain duration",
     durations.map((d) => [String(d), timeLabel(d * 60)]),
     String(options.durationHours),
   )}
   ${select(
     "ss-water-moisture",
     "Starting soil",
     [
       ["dry", "Dry"],
       ["typical", "Field capacity"],
       ["wet", "Wet"],
     ],
     options.moisture,
   )}
  </div>
  ${select(
    "ss-water-conductivity",
    "Ksat values",
    [
      ["typical", "Representative"],
      ["low", "Low estimate"],
      ["high", "High estimate"],
    ],
    options.conductivity || "typical",
  )}
  <label>Elapsed time<output>${when}</output><input type="range" data-choose="ss-water-time" min="0" max="${end + followMinutes}" step="5" value="${options.elapsedMinutes}" aria-label="Elapsed time" aria-valuetext="${when}"></label>
  <div class="ls-row sw-time"><span>${phase(options)}</span><label><input data-choose="ss-water-paused" type="checkbox" ${options.paused ? "checked" : ""}>Pause motion</label></div>`;
}

const short = (x: number) => +x.toFixed(2);

// The left-hand soil column is depth-scaled. Each band's horizontal blue
// fraction shows the modeled fraction of its satiated water content.
function diagram(run: WaterRun, depthCm: number) {
  const { layers, sourceLimitCm: base } = run;
  const y = (cm: number) => short(34 + (cm * 208) / base);
  const text = (x: number, y: number, t: string, anchor = "start", extra = "") =>
    `<text x="${x}" y="${short(y)}" text-anchor="${anchor}" ${extra}>${escape(t)}</text>`;
  const stream = (d: string, speed: number, color: string) =>
    speed > 1e-5
      ? `<path d="${d}" stroke="${color}" stroke-width="3.5" fill="none"/><path class="sw-flux" d="${d}" style="animation-duration:${short(Math.max(0.45, 2.1 / (1 + Math.log1p(speed))))}s"/>`
      : "";
  const current = saturationAt(run, depthCm);
  const ticks = [0, 0.25, 0.5, 0.75, 1]
    .map((t) => text(28, y(base * t) + 4, fmt(base * t, base < 100 ? 1 : 0), "end"))
    .join("");
  const body: string[] = [],
    overlay: string[] = [];
  let previous = 19;
  const summary = layers
    .map((layer, i) => {
      const { topCm, bottomCm, horizon, saturationPct, fluxMmH, heldMm } = layer;
      const top = y(topCm),
        bottom = y(bottomCm),
        h = short(bottom - top);
      const width = short((144 * saturationPct) / 100);
      const fieldX = short(36 + (144 * layer.fieldMm) / layer.capacityMm);
      const active =
        current != null && topCm <= depthCm && (depthCm < bottomCm || (depthCm === 200 && bottomCm === 200));
      const name = horizon.name || "L" + (i + 1);
      const mid = (top + bottom) / 2;
      body.push(`<rect x="36" y="${top}" width="144" height="${h}" fill="${i % 2 ? "#ddc39e" : "#eddbbe"}"/>
      <rect x="36" y="${top}" width="${width}" height="${h}" fill="${i % 2 ? "#277eaa" : "#399ac0"}"/>
      <path d="M${fieldX} ${top}V${bottom}" stroke="#153b43" stroke-dasharray="2 2" stroke-width="1.5"/>
      <path d="M36 ${top}H180" stroke="#fff" stroke-width="1"/>`);
      if (i === 0 && run.entryMmH > 1e-5) overlay.push(stream(`M64 19V${mid}`, run.entryMmH, "#146189"));
      if (fluxMmH > 1e-5) {
        const next = layers[i + 1];
        const stop = next ? short((bottom + y(next.bottomCm)) / 2) : 257;
        overlay.push(stream(`M64 ${short(mid)}V${stop}`, fluxMmH, "#146189"));
        if (stop - mid > 11) overlay.push(`<path d="M60 ${stop - 7}l4 7 4-7" class="sw-tip"/>`);
      }
      if (heldMm > 0) {
        overlay.push(`<path d="M36 ${bottom}H180" stroke="#8b5021" stroke-width="3"/>`);
        if (i > 0 && (run.lateralCheckMmH ?? 0) > 0) {
          overlay.push(
            stream(`M78 ${bottom - 5}H171`, run.lateralCheckMmH!, "#14576b"),
            `<path d="M165 ${bottom - 9}l6 4-6 4" class="sw-tip"/>`,
          );
        }
      }
      // Spread short layers' labels apart while keeping their true thickness.
      const labelY =
        layers.length <= 14
          ? Math.min(242 - (layers.length - i - 1) * 14, Math.max(mid, previous + 14))
          : mid;
      if (labelY - previous >= 13) {
        const extra = active ? 'font-weight="700"' : "";
        if (labelY - mid > 1 || labelY - mid < -1)
          body.push(`<path d="M180 ${mid}L189 ${labelY}" stroke="#526f76"/>`);
        body.push(
          text(191, labelY + 4, name.slice(0, 5), "start", extra),
          text(284, labelY + 4, fmt(saturationPct, 0) + "%", "end", extra),
        );
        previous = labelY;
      }
      return name + " " + topCm + "–" + bottomCm + " cm, " + fmt(saturationPct, 1) + "%";
    })
    .join(". ");
  if (run.incomingMmH > 0) {
    overlay.push(stream("M44 5v24 M64 5v24 M84 5v24", run.incomingMmH, "#23799c"));
    if (run.incomingMmH > run.entryMmH + 1e-5)
      overlay.push(
        stream("M98 27Q118 32 135 27T178 27", run.incomingMmH - run.entryMmH, "#146189"),
        '<path d="m172 23 6 4-6 4" class="sw-tip"/>',
      );
  }
  const at = y(depthCm);
  if (current != null)
    overlay.push(`<path d="M36 ${at}H180" stroke="#122d2e" stroke-width="2"/>
      <path d="M182 ${at}l7 -5v10Z" fill="#122d2e"/>`);
  return `<svg class="sw-cut" role="img" aria-label="Modeled saturation by depth. ${escape(summary)}" viewBox="0 0 292 262">
    ${text(28, 17, "cm", "end") + text(191, 17, "Layer") + text(284, 17, "Sat.", "end") + ticks}
    ${body.join("") + overlay.join("")}
    </svg>`;
}

function layerSummary(run: WaterRun, volume: (mm: number) => string) {
  return `<table><caption>Modeled soil water by layer</caption>
    <thead><tr><th>cm</th><th>Saturation</th><th>Net storage</th></tr></thead>
    <tbody>${run.layers.map((h) => `<tr><td>${h.topCm}–${h.bottomCm}</td><td>${fmt(h.saturationPct, 1)}%</td><td>${volume(h.storedMm - h.initialMm)}</td></tr>`).join("")}</tbody></table>`;
}

function baseLabel(run: WaterRun) {
  const { boundary, sourceLimitCm: depth, baseLimitMmH: rate } = run;
  if (boundary === "restriction")
    return `Mapped restriction at ${depth} cm. ${rate === null ? "Assumed sealed for this test because its Ksat is unknown." : "Leakage limited to " + fmt(rate, 3) + " mm/h by the next layer."}`;
  const cap = rate === null ? "Free drainage assumed." : "Drainage limited by the next layer’s Ksat.";
  if (boundary === "gap") return `Data incomplete below ${depth} cm. ${cap}`;
  return `${boundary === "window" ? "Model" : "Survey"} ends at ${depth} cm. ${cap}`;
}

function surfaceCheck(v: ViewState) {
  const [x, y] = v.probe;
  let distanceSq = Infinity;
  for (const { a, b } of v.water.links) {
    const dx = b[0] - a[0],
      dy = b[1] - a[1];
    const t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    distanceSq = Math.min(distanceSq, (x - a[0] - t * dx) ** 2 + (y - a[1] - t * dy) ** 2);
  }
  return Number.isFinite(distanceSq)
    ? "Nearest modeled surface path ~" +
        v.u.format(Math.sqrt(distanceSq), "ft", 0) +
        " away. Check whether runoff can reach it."
    : "No surface paths at this threshold. Check where excess water could collect.";
}

function terrainContext(v: ViewState, run: WaterRun, terrain: ReturnType<typeof terrainProbe> | undefined) {
  const { u } = v;
  const context = terrain
    ? [
        terrain.landform,
        terrain.slopePct !== null ? fmt(terrain.slopePct) + "% slope" : null,
        terrain.wetness !== null ? "wetness index " + fmt(terrain.wetness) : null,
        terrain.partial ? "partial catchment" : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  const check = run.lateralCheckMmH;
  const side =
    run.heldAtCm == null
      ? ""
      : `<p class="sw-held">${u.format(run.heldMm / 25.4, "in", 3)} above field capacity in layers with limited outflow. First slowdown at ${run.heldAtCm} cm. ${check === null ? "Slope unavailable." : check > 0 ? "Potential downslope movement " + (check < 0.001 ? "&lt;0.001" : fmt(check, 3)) + " mm/h." : "No modeled downslope transfer in lower layers."} Verify possible perched water after rain.</p>`;
  return `${side}<p>${escape(context || "Terrain index unavailable")}. ${run.excessMm > 0.01 ? surfaceCheck(v) : "Inspect hollows, compacted tracks and drain outlets for extra inflow."}</p>`;
}

export function waterPanel(
  v: ViewState,
  component: SoilComponent | undefined,
  options: WaterOptions,
  depthCm: number,
): string {
  if (!component?.horizons.length)
    return (
      "<p>Storm modeling needs a surveyed soil profile. Move to a mapped soil or inspect the surface drainage.</p>" +
      btn("storm", "Open drainage scenarios")
    );
  return `<section class="sw-panel" aria-label="Soil water scenario" data-plane="${Number.isFinite(depthCm) ? depthCm : -1}" data-paused="${options.paused}"><h3>Storm through ${escape(component.name)}</h3>
    <p>Modeled over exposed soil. The rain total is shared with Water.</p>
    ${controls(v.u, v.rain, options)}
    <div class="sw-preview">${waterBody(v, component, options, depthCm, false)}</div>
    ${btn("storm", "Open drainage scenarios")}</section>`;
}

function waterBody(
  v: ViewState,
  component: SoilComponent,
  options: WaterOptions,
  depthCm: number,
  preview: boolean,
) {
  const { data, probe, u, rain } = v;
  const terrain = data.terrain ? terrainProbe(data.terrain, ...probe) : undefined;
  const run = waterModel(component, options, rain, terrain?.slopePct);
  if (!run)
    return '<p class="ls-caution">No continuous surface layer with the selected conductivity, starting moisture and water capacity data. Try representative Ksat and field capacity, or another component.</p>';
  const sat = saturationAt(run, depthCm);
  const volume = (n: number) => u.format(n / 25.4, "in", u.isMetric() ? 2 : 3);
  const note =
    component.waterTableCm == null
      ? ""
      : " Seasonal high water at " +
        component.waterTableCm +
        " cm is a survey estimate and is excluded from this event.";
  return `<div class="sw-figure">
    <div class="sw-inspect" aria-live="${preview ? "off" : "polite"}">${depthCm < 0 || !Number.isFinite(depthCm) ? "No slice at this probe" : `At ${fmt(depthCm)} cm <strong>${sat === null ? "Unknown" : fmt(sat) + "% saturated"}</strong>`}</div>
    ${diagram(run, depthCm)}
    <div class="sw-key"><span>Water fill</span><span>Field capacity</span>${run.heldMm > 0 ? "<span>Slow interface</span>" : ""}</div>
  </div>
  <div class="sw-totals">
    ${rows([
      ["Rain so far", volume(run.rainMm)],
      ["Entered soil", volume(run.enteredMm)],
      ["Surface excess", volume(run.excessMm)],
      ["Net storage", volume(run.changeMm)],
      ["Past " + run.sourceLimitCm + " cm", volume(run.deepMm)],
    ])}
  </div>
  <p>${baseLabel(run)}${note}</p>
  ${terrainContext(v, run, terrain)}
  <details data-section="ss-soil-water"><summary>Root zone &amp; water balance</summary>
    ${rows([
      ["Upper " + run.rootDepthCm + " cm", "Soil water"],
      ["Modeled available water", run.availableMm === null ? "Unknown" : volume(run.availableMm)],
      ...(run.awcMm === null ? [] : [["Survey AWC storage", volume(run.awcMm)] as [string, string]]),
      ["Below field capacity", volume(run.refillMm)],
      ["Whole profile at start", volume(run.initialMm)],
      ["Whole profile now", volume(run.storedMm)],
    ])}
    ${layerSummary(run, volume)}
    <p>Modeled available water lies between the 15-bar wilting point and the 1/3-bar field capacity estimate. Survey AWC is a separate capacity for the same depth and may use other adjustments.</p>
    <p>Each layer stores water up to the survey’s satiated content. Gravity drains water above field capacity. Dry starts halfway from wilting point to field capacity. Wet adds 75% of drainable storage.</p>
    <p>Ksat limits entry and transmission in this scenario. Low and high estimates test sensitivity. Test actual infiltration locally. Saturation is a layer average. Past the base means water leaving this column, including any initial water.</p>
    <p>Paths and pulses show possible directions. A 50 m comparison slope screens lateral movement separately. The balance excludes upslope inflow, groundwater, plant use and evaporation. The surface drainage scenario runs independently.</p>
  </details>`;
}
