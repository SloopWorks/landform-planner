import { modelImage } from "./imagery-regions.ts";
import { btn, escape, fmt, rows, select, swatch } from "./markup.ts";
import {
  atDepth,
  localDepth,
  scaleFactor,
  inspector,
  layers,
  nearest,
  sampler,
  scales,
  shallowRock,
  textureClass,
  textureColor,
  textureColors,
  unknown,
} from "./subsurface.ts";
import { transcriptPanel } from "./subsurface-transcript.ts";
import { recordsPanel } from "./subsurface-records.ts";
import { waterPanel, saturationAt } from "./subsurface-water.ts";
import { geologyAt } from "./geology.ts";
import { terrainProbe } from "./terrain-model.ts";
import { reviewPoint } from "./review.ts";
import type { Horizon, SoilComponent, SoilProperty, SoilRange } from "./types.ts";
import type { ViewState } from "./view.ts";

function num(n: number | null | undefined, suffix = "", d = 3) {
  return n == null || !Number.isFinite(n) ? "Unknown" : fmt(n, d) + suffix;
}
function range(n: number | null | undefined, r: SoilRange | undefined, suffix = "") {
  const val = num(n, suffix);
  if (!r || (r[0] == null && r[1] == null)) return val;
  return val + " (" + num(r[0], "") + "–" + num(r[1], "") + ")";
}
export function depthLabel(cm: number) {
  return fmt(cm, 1) + " cm · " + fmt(cm / 30.48, 2) + " ft";
}
function legend(v: ViewState) {
  const { layer } = v.sub;
  if (layer === "texture") {
    const keys = new Set<keyof typeof textureColors>();
    for (const s of v.data.soils.units)
      for (const h of s.horizons) {
        const key = textureClass(h.texture);
        if (key) keys.add(key);
      }
    return `<div class="ls-list ss-legend">${[...keys].map((k) => swatch(textureColors[k], k)).join("") + swatch(unknown, "Unknown")}</div>`;
  }
  const { limits, colors, unit } = scales[layer];
  return `<div class="ss-scale" aria-label="Layer scale in ${unit}"><div class="ls-strip">${colors.map((c) => `<i style="background:${c};width:${100 / colors.length}%"></i>`).join("")}</div><div class="ss-ticks">${limits.map((n, i) => `<span style="left:${((i + 1) * 100) / colors.length}%">${n}</span>`).join("")}</div><p>${escape(unit || "pH")} · Gray indicates unknown</p></div>`;
}
const props: [SoilProperty, string, string][] = [
  ["clayPct", "Clay", "%"],
  ["siltPct", "Silt", "%"],
  ["sandPct", "Sand", "%"],
  ["fragmentsPct", "Rock fragments", "%"],
  ["ksat", "Saturated Ksat", " µm/s"],
  ["awc", "Available water", " cm/cm"],
  ["omPct", "Organic matter", "%"],
  ["ph", "pH", ""],
  ["bulkDensity", "Bulk density", " g/cm³"],
  ["fieldCapacityPct", "Field capacity", "%"],
  ["wiltingPointPct", "Wilting point", "%"],
  ["saturationPct", "Saturated water", "%"],
  ["topCm", "Top", " cm"],
  ["bottomCm", "Bottom", " cm"],
];
function propertyRows(h: Horizon) {
  return rows(props.map(([field, title, unit]) => [title, range(h[field], h.ranges?.[field], unit)]));
}
function restrictions(c: SoilComponent) {
  return c.restrictions
    .map(
      (r) =>
        `<p class="ss-alert"><strong>${escape(r.kind)}</strong> · ${range(r.depthCm, [r.lowCm, r.highCm], " cm")}</p>`,
    )
    .join("");
}
function compare(v: ViewState, choices: SoilComponent[], selected: SoilComponent) {
  if (!choices.length) return "";
  return `<section class="ss-profiles"><div class="ss-row"><h3>Soils in this map unit</h3><span>Share</span></div>
 ${choices
   .map((c) => {
     const h = atDepth(c.horizons, localDepth(v) ?? NaN);
     return `<button type="button" class="ss-choice" data-do="ss-comp:${escape(c.key)}" aria-pressed="${c === selected}"><span><strong>${escape(c.name)}</strong> · ${escape(h?.texture || "Unknown")}<small>Ksat ${num(h?.ksat, " µm/s")}${c.restrictions.length ? " · " + escape(c.restrictions[0].kind) + " " + num(c.restrictions[0].depthCm, " cm") : ""}</small></span><b>${num(c.share, "%")}</b></button>`;
   })
   .join("")}
 <p>Shares apply to the survey unit. The locations of individual components are unresolved. Unlisted shares and missing depths remain unknown.</p></section>`;
}
function profileTable(c: SoilComponent, h?: Horizon) {
  if (!c.horizons.length) return "<p>No reported horizons.</p>";
  return `<table class="ss-horizons"><caption>${escape(c.name)} · Surveyed profile</caption>
 <thead><tr><th>Depth (cm)</th><th>Material</th><th>Ksat (µm/s)</th></tr></thead>
 <tbody>${c.horizons
   .map(
     (row, i) => `<tr class="${row === h ? "ss-current" : ""}">
 <td>${btn("ss-horizon:" + i, fmt(row.topCm) + "–" + fmt(row.bottomCm), 'aria-label="Inspect ' + fmt(row.topCm) + " to " + fmt(row.bottomCm) + ' centimeters"')}</td>
 <td><i style="background:${textureColor(row.texture) ?? unknown}"></i>${escape(row.texture)}</td><td>${row.ksat == null ? "—" : num(row.ksat)}</td></tr>`,
   )
   .join("")}</tbody></table>`;
}
function readout(v: ViewState) {
  const { component: c, horizon: h, unit, choices } = inspector(v);
  const d = localDepth(v);
  if (d == null)
    return '<p class="ss-alert">The plane is outside the displayed depth range here. Set the level to the probe or expand the depth window.</p>';
  const rock = shallowRock(unit);
  const measured = v.sub.logs.filter(
    (r) => Math.hypot(r.xy[0] - v.probe[0], r.xy[1] - v.probe[1]) < 0.1 && r.topCm <= d && d < r.bottomCm,
  );
  const logs = measured
    .map(
      (r) =>
        `<p class="ss-alert"><b>Field log · ${escape(r.material)}</b><br>${fmt(r.topCm)}–${fmt(r.bottomCm)} cm · ${escape(r.source)} · ${escape(r.date)}${r.review ? " · Reviewed AI draft" : ""}</p>`,
    )
    .join("");
  if (!c)
    return (
      logs +
      `<div class="ss-alert">${escape(unit?.name || "No surveyed profile here.")} ${unit?.hsg ? "Regional group " + escape(unit.hsg) + "." : ""} No surveyed properties at this depth.</div>`
    );
  return `${logs}<section class="ss-result" aria-live="polite">
 <div class="ss-row"><strong>${escape(unit?.symbol)} · ${escape(c.name)}</strong><span>${c === choices[0] ? "Dominant" : "Alternate"} · ${num(c.share, "%")}</span></div>
 ${
   h
     ? `<div class="ss-material"><i style="background:${textureColor(h.texture) ?? unknown}"></i>${escape(h.texture)} <span>${escape(h.name)} &nbsp; ${fmt(h.topCm)}–${fmt(h.bottomCm)} cm</span></div>
 <div class="ss-values"><span>Clay<b>${num(h.clayPct, "%")}</b></span><span>Ksat (µm/s)<b>${num(h.ksat)}</b></span><span>Organic matter<b>${num(h.omPct, "%")}</b></span></div>`
     : `<p>Unknown at ${d} cm. The profile has no recorded layer at this depth.</p>`
 }
 </section>

 ${rock && rock.component !== c ? `<p class="ss-alert">${escape(rock.component.name)} (${num(rock.component.share, "%")}) includes ${escape(rock.layer.kind.toLowerCase())} at ${num(rock.layer.depthCm, " cm")}. Its location within the unit is unknown.</p>` : ""}`;
}
function context(v: ViewState) {
  const geo = v.data.geology && geologyAt(v.data.geology, v.probe);
  const land = v.data.terrain && terrainProbe(v.data.terrain, ...v.probe);
  const ai = v.data.online?.refined ?? v.data.inference;
  const check = ai && reviewPoint(v.data, v.edits, v.water, v.probe, ai);
  const point = v.transform?.toGeo(...v.probe);
  return `<details data-section="ss-context"><summary>Terrain, geology &amp; evidence</summary>
 ${rows([
   [
     "Probe",
     point ? point[1].toFixed(6) + ", " + point[0].toFixed(6) : v.probe.map((n) => fmt(n)).join(", ") + " ft",
   ],
   ["Ground", v.u.format(v.ground(...v.probe, v.site.dataset), "ft", 1)],
   ["Landform", land?.landform || "Unknown"],
   ["Slope", num(land?.slopePct, "%", 1)],
   ["Wetness index", num(land?.wetness, "", 1)],
   ["Geologic map", geo?.name || "Unknown"],
   ["Map scale", geo?.scale || "Unknown"],
 ])}
 <p>Surveyed horizons represent a soil component. Terrain indices and saturation are models. Regional geology has no depth axis. Field logs describe individual points.</p>
 ${check ? `<p><strong>AI-inferred cover · ${escape(check.name)}</strong>. ${escape(check.notes.join(" "))}</p>` : ""}
 <p>Imagery can highlight field checks. It cannot locate a buried layer.</p>
 ${btn("mode:geology", "Geology") + btn("mode:wetness", "Wetness") + (modelImage(v.site.dataset) && !v.site.dataset?.localImport ? btn("mode:online", "Review imagery") : "")}
 </details>`;
}
function centerEstimates(v: ViewState) {
  const profile = v.data.soils.centerProfile;
  if (!profile?.length) return "";
  return `<h3>Regional estimate at study center</h3><p>SoilGrids · 250 m model. Mean and 90% prediction interval. This reference stays at the center when the probe moves.</p>
 <table><thead><tr><th>cm</th><th>Clay %</th><th>Sand %</th></tr></thead>
 <tbody>${profile.map((h) => `<tr><td>${h.topCm}–${h.bottomCm}</td><td>${range(h.clayPct, h.ranges?.clayPct)}</td><td>${range(h.sandPct, h.ranges?.sandPct)}</td></tr>`).join("")}</tbody></table>`;
}
export function subPanel(v: ViewState, places: [string, string][], sources: string) {
  const s = v.sub,
    { component: c, horizon: h, choices, unit } = inspector(v);
  const {
    section: [a, b],
    tab,
    layer,
  } = s;
  const length = Math.hypot(a[0] - b[0], a[1] - b[1]);
  const touch = nearest(s.section, v.probe);
  const radio = (name: string, title: string, active: boolean) =>
    btn(name, title, 'aria-pressed="' + active + '"');
  const selected = c && c !== choices[0];
  const level = s.mode === "level";
  const lev = v.ground(...v.probe, v.site.dataset);
  const model = sampler(v).contact;
  const survey = layer === "seasonal" || layer === "rock";
  const panel =
    tab === "soil"
      ? `${readout(v)}
 ${
   c && h
     ? `<details data-section="ss-properties"><summary>Properties &amp; survey ranges</summary>${propertyRows(h)}
 <p>Parentheses give USDA low and high values where reported. These describe variability, without a fixed confidence level. Ksat describes saturated water movement. Test infiltration on site.</p></details>`
     : ""
 }
 ${
   c
     ? compare(v, choices, c) +
       profileTable(c, h) +
       restrictions(c) +
       rows([
         ["Drainage", c.drainage || "Unknown"],
         ["Hydrologic group", c.hsg || "Unknown"],
         ["Seasonal water · soil", range(c.waterTableCm, c.waterRangeCm, " cm")],
         ["Seasonal water · unit", num(unit?.waterTableCm, " cm")],
       ]) +
       "<p>Depths are representative. An unreported restriction does not establish clear ground.</p>"
     : ""
 }
 ${centerEstimates(v)}${context(v)}`
      : tab === "water"
        ? waterPanel(v, c, s.water, localDepth(v) ?? -1)
        : recordsPanel(v, !!v.demo || location.protocol === "file:", v.demo ? "" : transcriptPanel(v));
  return `<div class="ss">
 <div class="ls-head"><h2>Subsurface</h2>${btn("mode:land", "‹ Landscape")}</div>
 <div class="ss-tabs">${radio("ss-tab:soil", "Soil", tab === "soil") + radio("ss-tab:water", "Water", tab === "water") + radio("ss-tab:records", "Logs & wells", tab === "records")}</div>
 <div class="ls-status" role="status" ${v.pending || s.error ? "" : "hidden"}>${escape(s.error || (v.pending ? v.status : ""))}</div>
 <div class="ss-model">
 ${select("ss-layer", "Layer", layers, s.layer)}
 <div class="ss-switch">${radio("ss-mode:surface", "Cutaway", s.mode === "surface") + radio("ss-mode:depth", "By depth", s.mode === "depth") + radio("ss-mode:level", "Level", level)}</div>
 <label>${level ? "Depth marker" : "Below surface"}<output id="ss-depth-label">${depthLabel(s.depthCm)}</output>
 <input type="range" data-choose="ss-depth" aria-label="Depth below ground in centimeters" min="0" max="${s.maxDepthCm}" step="1" value="${s.depthCm}"></label>
 ${
   level
     ? `<label>Plane elevation (${v.u.symbol("ft")})<input data-choose="ss-level" min="${-20000 * v.u.factor("ft")}" max="${40000 * v.u.factor("ft")}" type="number" step="any" value="${+(s.levelFt * v.u.factor("ft")).toFixed(2)}"></label>
 <p>Horizontal cut at a fixed elevation. ${Number.isFinite(lev) && lev >= s.levelFt ? "Depth at probe " + depthLabel((lev - s.levelFt) * 30.48) + "." : "The plane misses this probe."} The slider marks depth along the section.</p>${btn("ss-snap", "Set level to probe depth")}`
     : ""
 }
 ${legend(v)}
 ${model ? `<p class="ss-alert"><strong>Estimated at probe · ${num(model.estimate(...v.probe), " cm")}</strong><br>${model.count} contact sites. ${escape(model.note)}</p>` : ""}
 ${model && s.mode === "depth" ? "<p>The cap shows estimated contact depth across supported areas. The section marks the contact itself.</p>" : ""}
 ${survey ? `<p>${layer === "rock" ? "Shallowest reported rock across all components, including minor soils." : "Seasonal high water by map unit, independent of the storm."} By depth shows reported depths across each unit. Thin bands mark those depths on the section. Level shows only intersections.</p>` : ""}
 </div>
 ${
   tab === "soil"
     ? `<div class="ss-row"><h3>Section A–B</h3><span>${v.u.format(length, "ft", 0)}</span></div>
 <canvas id="ss-section" role="img" aria-label="Section A to B. Terrain above regional geology and a depth scale below local ground. Hatched areas have no value."></canvas>
 <p>Tap the section to inspect a depth. Geo shows regional geology. Hatching marks unknowns. ${touch.distance > 1 ? "Probe is off the section." : ""}</p>
 <div class="ss-switch">${btn("ss-draw", "Draw A–B") + btn("ss-east", "West–east") + btn("ss-south", "North–south")}</div>`
     : ""
 }
 <details data-section="ss-display"><summary>3D cut &amp; scale · ${s.exaggeration}×</summary>
 ${select(
   "ss-side",
   "Keep side",
   [
     ["left", "Left of A → B"],
     ["right", "Right of A → B"],
     ["off", "Whole property"],
   ],
   s.cut,
 )}
 <label>Underground scale<output id="ss-scale-label">${s.exaggeration}×</output><input type="range" data-choose="ss-scale" min="1" max="${Math.max(100, scaleFactor(v.site, s.maxDepthCm) * 2)}" value="${s.exaggeration}"></label>
 ${select(
   "ss-window",
   "Depth window",
   [
     ["200", "2 m"],
     ["500", "5 m"],
     ["1000", "10 m"],
     ["3000", "30 m"],
     ["10000", "100 m"],
   ],
   String(s.maxDepthCm),
 )}
 <p>The amber line marks the cut and cyan marks depth. Vertical scale below ground is independent of terrain relief. Deeper intervals stay unknown without logs.</p>
 ${btn("ss-reset", "Reset section")}</details>
 ${select("place", "Inspect", places, "")}
 ${
   tab !== "records" && choices.length > 1
     ? select(
         "ss-component",
         "Compare",
         choices.map((o) => [o.key, o.name + " · " + num(o.share, "%")]),
         c.key,
       )
     : ""
 }
 ${tab !== "records" ? `<p>${selected ? "Alternative at probe only. " : ""}${survey || model ? "" : layer === "storage" ? "Storm model on dominant profiles." : "Map and section use dominant profiles."} Tap the map or 3D ground to move the probe.</p>` : ""}
 <div id="ss-details">${panel}</div>
 ${sources}
 <div class="ls-actions">${btn("ss-data", "Export profiles") + btn("save", "Save offline", 'id="ls-save"') + btn("clear", "Hide landscape")}</div>
 </div>`;
}

/** A compact, always-visible probe label for the phone's short tool drawer. */
export function subBadge(v: ViewState) {
  const { unit, choices } = inspector(v),
    s = v.sub,
    src = sampler(v),
    d = localDepth(v),
    layer = s.layer;
  const c = choices[0],
    h = atDepth(c?.horizons, d ?? NaN);
  const measured =
    d == null
      ? null
      : s.logs.find(
          (r) =>
            Math.hypot(v.probe[0] - r.xy[0], v.probe[1] - r.xy[1]) < 0.1 && d >= r.topCm && d < r.bottomCm,
        );
  let label = c ? c.name : "Survey",
    value = h?.texture || "Unknown";
  if (d == null) return "Plane outside depth window";
  if (src.contact) {
    label = "Estimated contact";
    value = num(src.contact.estimate(...v.probe), " cm");
  } else if (layer === "seasonal") {
    label = "Seasonal water";
    value = num(unit?.waterTableCm, " cm");
  } else if (layer === "rock") {
    label = "Unit rock estimate";
    value = num(shallowRock(unit)?.layer.depthCm, " cm");
  } else if (layer === "storage") {
    label = "Modeled saturation";
    value = num(saturationAt(src.storm(c), d), "%", 1);
  } else if (layer !== "texture") {
    label = scales[layer].label;
    value = num(h?.[layer as SoilProperty], " " + scales[layer].unit);
  }
  const tint = src.samplePlan(...v.probe, d) ?? unknown;
  const depth = src.contact || layer === "seasonal" || layer === "rock" ? "" : fmt(d) + " cm · ";
  const measuredRow = measured ? `<span>Log · ${escape(measured.material)}</span>` : "";
  return `<i style="background:${tint}"></i><div><span>${depth}${escape(label)}</span><strong>${escape(value)}</strong>${measuredRow}</div>`;
}
