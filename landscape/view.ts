import { groundPanel } from "./groundwater-view.ts";
import { atlasPanel } from "./atlas-view.ts";
import { subPanel } from "./subsurface-view.ts";
import { strata } from "./strata.ts";
import { online, runoffChecks } from "./vision-view.ts";
import { escape, btn, fmt, rows, select, swatch, toggle, pct, link } from "./markup.ts";
import { earthView } from "./earth-view.ts";
import { terrainProbe } from "./terrain-model.ts";
import {
  area,
  center,
  contains,
  coverColors,
  coverNames,
  imageNames,
  groundValue,
  groups,
  inRing,
  labels,
  markedAreas,
  patchColors,
} from "./model.ts";
import { greenness, vegetationLegend } from "./spectral.ts";
import { reviewPoint } from "./review.ts";
import { canopy } from "./paint.ts";
import type { XY, Soil } from "./types.ts";
import type { Evidence, Edits, Site, Dataset, Plan, Transform, Patch } from "./model.ts";
import type { Assessment, Result, Water } from "./analysis.ts";
import type { Layers, Mode } from "./paint.ts";

export type Ground = (x: number, y: number, dataset?: Dataset) => number;
export interface Units {
  format(n: number, u: string, d?: number): string;
  isMetric(): boolean;
  factor(unit: string): number;
  symbol(unit: string): string;
}
export interface ViewState {
  demo?: boolean;
  site: Site;
  plan: Plan;
  ground: Ground;
  u: Units;
  edits: Edits;
  data: Evidence;
  maps: Layers;
  status: string;
  pending: number;
  analyzing: boolean;
  analysisError: string;
  checks: Assessment;
  water: Water;
  probe: XY;
  transform: Transform | null;
  vision: import("./vision.ts").VisionSession;
  rain: number;
  gw: import("./groundwater.ts").GroundState;
  atlas: import("./atlas.ts").AtlasState;
  sub: import("./subsurface.ts").SubState;
}
const choosePlace = (key: string, t: string) => btn("go:" + key, t);
const presets: Record<Mode, string> = {
  land: "Scene",
  cover: "Cover",
  soil: "Soil",
  atlas: "Property atlas",
  groundwater: "Groundwater",
  subsurface: "Subsurface",
  water: "Water",
  passes: "Lines",
  cloud: "LiDAR",
  index: "Veg. index",
  landforms: "Landforms",
  wetness: "Wetness",
  geology: "Geology",
  ai: "Image AI",
  online: "Online AI",
};
function probeSoil(s: Soil | undefined) {
  if (!s) return "<p>No mapped soil at this point. Check survey coverage.</p>";
  const group = s.hsg || "unknown";
  const movement: Record<string, string> = {
    A: "Freely",
    B: "Moderately freely",
    C: "Somewhat restricted",
    D: "Restricted",
  };
  const permeability = group.includes("/") ? "Depends on drainage" : movement[group] || "Unknown";
  const profile = s.horizons
    .map(
      (h, i) =>
        `<tr><td><i style="background:${["#c69055", "#baa47a", "#aa6741", "#9a552b", "#805646"][i % 5]}"></i>${h.topCm}–${h.bottomCm}</td><td>${escape(h.texture || "Unknown")}</td><td>${h.ksat ?? "—"}</td></tr>`,
    )
    .join("");
  return `<h3>${escape(s.symbol)} · ${escape(s.component || s.name)}</h3>
 <p>${escape(s.name)}</p>
 ${rows([
   ["Hydrologic group", group],
   ["Water transmission when wet", permeability],
   ["Drainage", s.drainage || "Unknown"],
   ["Flood frequency", s.flooding || "Unknown"],
   ["Seasonal high water", s.waterTableCm != null ? s.waterTableCm + " cm" : "Unknown"],
   ["Restriction", s.restrictionCm != null ? s.restrictionCm + " cm" : "Unknown"],
 ])}
 ${group.includes("/") ? '<p class="ls-caution">Use the second group unless adequate artificial drainage is verified.</p>' : ""}
 <p>Soil groups screen water movement when wet. Test surface permeability and infiltration on site.</p>
 ${profile ? `<table><caption>Representative horizons${s.share != null ? " · " + s.share + "% component" : ""}</caption><thead><tr><th>Depth (cm)</th><th>Texture</th><th>Ksat (µm/s)</th></tr></thead><tbody>${profile}</tbody></table><p>Ksat estimates saturated hydraulic conductivity in the survey. Check infiltration in the field, including compacted tracks.</p>` : "<p>No local horizon data here.</p>"}`;
}
function probeStats(v: ViewState) {
  const { site, data: e, edits, ground, probe: p, u } = v,
    [x, y] = p,
    d = site.dataset;
  const z = ground(x, y, d),
    h = groundValue(canopy(e, v.maps), x, y),
    step = Math.max(d?.spacing ?? 3, 10);
  const dz = (a: number, b: number) => (ground(x + a, y + b, d) - ground(x - a, y - b, d)) / (step * 2);
  const gx = dz(step, 0),
    gy = dz(0, step),
    t = e.terrain && terrainProbe(e.terrain, x, y),
    slope = t ? (t.slopePct ?? NaN) : 100 * Math.hypot(gx, gy),
    aspect = t ? t.aspectDeg : ((Math.atan2(-gx, gy) * 180) / Math.PI + 360) % 360;
  const cover = groundValue(e.cover.classes, x, y) || 0;
  const b = e.cover.buildings.find((b) => contains(p, b.rings)),
    water = e.cover.water?.some((r) => contains(p, r)),
    lot = e.cover.parking?.some((r) => contains(p, r));
  const patch = edits.patches
      .slice()
      .reverse()
      .find((k) => inRing(p, k.ring)),
    photo = e.examples.find((k) => inRing(p, k.ring));
  const soil = e.soils.units.find((s) => contains(p, s.rings));
  const zone = e.soils.zones.find((s) => contains(p, s.rings));
  const name =
    patch?.name ||
    photo?.name ||
    (b
      ? "Building footprint"
      : water
        ? "Mapped water"
        : lot
          ? "Mapped parking"
          : coverNames[cover] || "Study point");
  const [lon, lat] = v.transform?.toGeo(x, y) || [];
  const metric = (n: number, text: string) =>
    `<div><strong>${Number.isFinite(n) ? u.format(n, "ft", 1) : "—"}</strong>${text}</div>`;
  const place =
    lat != null && lon != null && Number.isFinite(lat)
      ? lat.toFixed(5) + ", " + lon.toFixed(5)
      : u.format(x, "ft") + " E · " + u.format(y, "ft") + " S";
  const header = `<div class="ls-location"><h3>${escape(name)}</h3><p>${place}</p></div>
 <div class="ls-stats">${metric(z, "Elevation")}<div><strong>${Number.isFinite(slope) ? fmt(slope) + "%" : "—"}</strong>Slope</div>${metric(h ?? NaN, "Canopy")}</div>
 <p>${patch ? "Your outline" : photo ? "2026 photo interpretation" : b || water || lot ? "Mapped feature" : cover ? "WorldCover · 2021" : "No cover classification"}${slope > 0.01 && aspect != null ? " · Falls toward " + (Math.round(aspect) % 360) + "° grid" : ""}</p>`;
  const readings: [string, string][] = [
    ["WorldCover · 2021", coverNames[cover] || "Unknown"],
    [
      "Building",
      b ? (b.heightFt ? u.format(b.heightFt, "ft") + " est." : "Height unknown") : "Unmapped here",
    ],
    ["Roads in dataset", String(e.cover.roads.length) + " segments"],
  ];
  if (e.photo)
    readings.push(["Vegetation index", groundValue(greenness(e.photo), x, y)?.toFixed(2) ?? "Unknown"]);
  const count = groundValue(e.returns, x, y);
  if (e.lidar)
    readings.push(["2016–17 laser returns", count ? count + " / 10 ft cell" : "No usable returns"]);
  if (e.cover.canopy)
    readings.push(["CHMv2 estimate", u.format(groundValue(e.cover.canopy, x, y) ?? NaN, "ft")]);
  if (e.lidar) readings.push(["LiDAR height screen", u.format(groundValue(e.lidar, x, y) ?? NaN, "ft")]);
  const flood = zone
    ? `<p class="ls-caution">${zone.zone === "Modeled river flood" ? "" : "FEMA zone "}${escape(zone.zone)}. ${escape(zone.detail)}</p>`
    : "<p>No hazard polygon at the probe in the loaded data. Check the effective local flood map.</p>";
  return {
    header,
    soil: probeSoil(soil),
    flood,
    surface: `<h3>Surface evidence</h3>${rows(readings)}<p>Zero height can indicate no supported detection. A dash means unavailable.</p>`,
  };
}
function guideCheck(v: ViewState) {
  const { checks: c, site, edits, u, plan, data } = v;
  const ft = (n: number) => u.format(n, "ft", 0);
  const option = (id: string, label: string) =>
    `<label>${label}<select data-plan="${id}">${Array.from(
      (document.getElementById("plan-" + id) as HTMLSelectElement).options,
    )
      .map((o) => `<option value="${o.value}" ${o.selected ? "selected" : ""}>${escape(o.text)}</option>`)
      .join("")}</select></label>`;
  const m = edits.controls;
  const number = (k: "width" | "headland" | "turn", txt: string) =>
    `<label>${txt} (${u.symbol("ft")})<input type="number" min="0" max="${1000 * u.factor("ft")}" step="any" data-control="${k}" value="${Number((m[k] * u.factor("ft")).toFixed(3))}"></label>`;
  const row = (
    r: Result,
  ) => `<div class="ls-pass">${btn("line:" + r.id, r.id + " · " + ft(r.length))}<span>${r.hits.length} crossings</span>
 <p>${r.observed > 0 ? pct(r.canopy, r.observed) + " canopy on " + pct(r.observed, r.length) + " sampled" : "Canopy unknown"} · ${r.maxGrade == null ? "Grade unknown" : fmt(r.maxGrade) + "% peak grade"} · ${r.reversals} reversals</p>
 <p>${escape(r.reasons.join(" · ") || "No mapped flags. Verify access.")}</p></div>`;
  return `<h3>Working field</h3>
 <p>${edits.field ? u.format(area(edits.field) / 43560, "acres", 2) + " selected" : "Whole study outline"} · ${edits.patches.filter((p) => p.kind === "avoid").length} exclusions</p>
 <div class="ls-actions">${btn("field", edits.field ? "Edit field" : "Outline field") + btn("avoid", "Exclude area") + (edits.field ? btn("unfield", "Use full study") : "")}</div>
 <p>Drawing a field reruns the survey inside it. Exclusions split the plan. Verify all suggested passes in the field.</p>
 ${data.examples.some((p) => p.kind === "crop" && p.ring.every((q) => inRing(q, site.boundary))) ? btn("beds", "Use curved beds as field") : ""}
 <h3>Guide layout</h3>
 <div class="ls-inputs">${option("guide-spacing", "Spacing") + option("guide-count", "Guides per side") + number("width", "Implement") + number("headland", "Headland") + number("turn", "Turn radius")}</div>
 <label class="ls-check"><input type="checkbox" data-edit="exclude" ${m.exclude ? "checked" : ""}>Also cut out drawn obstacles</label>
 ${m.width > plan.settings.guideSpacing ? '<p class="ls-caution">Implement width exceeds spacing. Adjacent passes may overlap.</p>' : ""}
 ${
   c.results.length
     ? `${rows([
         ["Total guides", ft(c.length)],
         ["Blocked length", ft(c.blocked)],
         ["Other review length", ft(c.review)],
         ["Water overlap", ft(c.water)],
       ])}
 <p class="ls-caution">Red marks blocked sections. Amber dots need a flow check. Unmapped obstacles, outlets and turns require field verification.</p>
 ${c.results
   .filter((r) => plan.keylines.some((k) => k.id === r.id))
   .map(row)
   .join("")}
 <details data-section="guides"><summary>Individual guides &amp; scenarios</summary>${
   c.results
     .filter((r) => !plan.keylines.some((k) => k.id === r.id))
     .map(row)
     .join("") || "<p>No guides or graded alternatives.</p>"
 }</details>`
     : `<p class="ls-caution">${site.dataset?.planningAllowed === false ? "Coarse or surface elevation supports reconnaissance only." : "No candidate valley break inside this field. Try another bearing or a manual reference on surveyed ground."}</p>`
 }
 ${eReference(v)}
 ${btn("plan", "Bearing, grade & scan settings")}
 <p>Implement clearance uses half the entered width. Reversals ignore grades within ±0.05%. Set zero to omit a dimensional check.</p>`;
}
function eReference(v: ViewState) {
  return v.data.reference && v.data.reference.every((p) => inRing(p, v.site.boundary))
    ? `<div class="ls-call">${toggle("reference", "Show 924 ft field contour", v.maps.reference)}<p>410 ft through mapped cropland. This mint line is a separate contour reference. Check the tracks and bed edges.</p></div>`
    : "";
}
export function rainfall(patches: Patch[], site: Site, rain: number, u: Units) {
  const areas = patches.map((p) => ({ p, n: markedAreas(site.boundary, p.ring) })).filter((a) => a.n > 0);
  const a = areas.find((a) => a.p.kind === "parking") ?? areas.find((a) => a.p.kind === "paved");
  const size = a ? a.n : area(site.boundary);
  const gallons = (size * rain * 48) / 77;
  return `<p>${escape(a?.p.name ?? "Study area")} · ${u.format(size / 43560, "acres", 2)}</p><div class="ls-volume"><strong>${u.isMetric() ? fmt(gallons * 0.003785411784, 1) + " m³" : fmt(gallons, 0) + " gal"}</strong> gross rainfall</div><p>Depth × outline area before losses. This includes any islands. Discharge and infiltration remain unknown.</p>`;
}
function flowGuide({ water: w, u }: ViewState) {
  return `<div class="ls-flow-guide">
 ${select(
   "threshold",
   "Upstream threshold",
   [0.25, 1, 5, 10, 25, 100, 500].map((n) => [
     String(n),
     n === 1 && !u.isMetric() ? "1 acre" : u.format(n, "acres", 2),
   ]),
   String(w.threshold),
 )}
 ${w.links.length ? "<p>White pulses move downstream. Wider paths collect water from more land. Speed is illustrative.</p>" : "<p>No paths reach this threshold. Lower it to see smaller catchments.</p>"}
 </div>`;
}
function hydrology(v: ViewState) {
  const { water: w, u, checks: c } = v;
  const hits = c.checks.filter((h) => !h.name.startsWith("K") || h.name.length === 3);
  const key = hits.length ? hits : c.checks;
  return `<h3>Concentrated flow</h3>
 <p>Filled terrain model · ${u.format(w.step, "ft")} grid. Blue paths can change at ditches, culverts or storage. Edge means an incomplete catchment. Shared areas overlap.</p>
 ${w.threshold < w.step ** 2 / 43560 ? '<p class="ls-caution">The threshold is smaller than one grid cell. Increase it to isolate larger flow paths.</p>' : ""}
 <h3>Priority crossings</h3>
 ${
   key.length
     ? key
         .slice(0, 8)
         .map((h) =>
           btn(
             "hit:" + c.checks.indexOf(h),
             h.name + " · " + u.format(h.acres, "acres", 1) + (h.partial ? " · edge" : ""),
           ),
         )
         .join("")
     : "<p>No intersections with available lines or roads at this threshold.</p>"
 }
 ${runoffChecks(v)}
 <h3>Rainfall volume</h3>
 <label>Depth <output id="ls-depth">${u.format(v.rain, "in", 2)}</output><input type="range" min="0.25" max="6" step="0.25" value="${v.rain}" aria-label="Rain depth in inches" id="ls-rain"></label>
 <div id="ls-gross">${rainfall([...v.edits.patches].reverse().concat(v.data.examples), v.site, v.rain, u)}</div>
 ${btn("storm", "Open drainage scenarios")}`;
}
function imagery(v: ViewState) {
  const { data: e, edits, water, probe, analyzing, pending, analysisError } = v;
  const prediction = e.inference;
  const check = reviewPoint(e, edits, water, probe);
  const button = btn(
    "analyze",
    analyzing
      ? "Analyzing on this device…"
      : pending
        ? "Loading training layers…"
        : prediction
          ? "Run again"
          : "Analyze this image",
    analyzing || pending ? "disabled" : "",
  );
  const error = analysisError ? `<p class="ls-caution" role="alert">${escape(analysisError)}</p>` : "";
  const intro =
    "<h3>Surface suggestions</h3><p>Train on this area’s imagery, mapped cover and your surface outlines. The image stays on this device. Editing an outline clears the result.</p>";
  if (!prediction || !check)
    return (
      intro +
      button +
      error +
      "<p>Predictions help choose field checks. They leave ground heights, hydraulic conductivity and drainage paths unchanged.</p>"
    );
  const legend = prediction.trainedCodes.map((code) => swatch(coverColors[code], imageNames[code])).join("");
  return `${intro}${button}${error}
 <div class="ls-list">${legend}</div>
 <p>${escape(prediction.summary)} Uncolored areas have no suggestion.</p>
 <div class="ls-review" role="status">
 <h3>At probe · ${escape(check.name)}</h3>
 ${rows([
   ["Model votes", check.agreement == null || !check.code ? "—" : pct(check.agreement, 1)],
   ["Soil group", check.soil],
   ["Mapped drainage", check.drainage],
 ])}
 <p>${escape(check.notes.join(" "))}</p></div>
 <p>Votes measure agreement among trees in the model. Field accuracy, infiltration and drain connections require independent checks.</p>
 ${canopy(e, v.maps) && prediction.trainedCodes.includes(10) ? toggle("match", "Show image-supported crowns only", v.maps.match) + "<p>Displays existing heights where the image suggests tree cover. Clearance checks still use all heights.</p>" : ""}
 ${runoffChecks(v)}`;
}
export function markup(v: ViewState, shares: { code: number; pct: number }[]) {
  const { maps: l, data: e, edits, site } = v;
  const stats = probeStats(v);
  const cover = e.cover;
  const presetsList = Object.entries(presets).filter(([k]) =>
    k === "cloud"
      ? !!e.points
      : k === "index"
        ? !!e.photo
        : k === "ai" || k === "online"
          ? !!site.dataset?.aerial && !(k === "online" && site.dataset.localImport)
          : k === "wetness" || k === "landforms"
            ? !!site.dataset
            : k === "geology"
              ? !!v.transform || !!e.geology
              : true,
  );
  const presetsScreen = presetsList
    .map(([k, text]) => btn("mode:" + k, text, 'aria-pressed="' + (l.mode === k) + '"'))
    .join("");
  const coverSummary = `<h3>Classified cover</h3>
 ${shares.length ? `<div class="ls-strip">${shares.map((s) => `<i style="width:${s.pct}%;background:${coverColors[s.code] || "#d1d4d1"}"></i>`).join("")}</div><div class="ls-list">${shares.map((s) => swatch(coverColors[s.code] || "#d1d4d1", (coverNames[s.code] || "Unknown") + " " + fmt(s.pct) + "%")).join("")}</div><p>Approximate pixel shares · ESA 2021. Land use and sealing can differ within a pixel.</p>` : "<p>No class pixels within this field.</p>"}`;
  const places: [string, string][] = [
    ["", "Move probe…"],
    ["center", "Study center"],
  ];
  if (site.dataset?.address && inRing(site.dataset.address, site.boundary))
    places.push(["address", "Address"]);
  e.examples.forEach((p, i) => {
    if (inRing(center(p.ring), site.boundary)) places.push(["example:" + i, p.name]);
  });
  edits.patches.forEach((p, i) => places.push(["patch:" + i, p.name]));
  edits.marks.forEach((m, i) => places.push(["mark:" + i, m.label]));
  if (e.reference && inRing(e.reference[30], site.boundary))
    places.push(["reference", "924 ft field contour"]);
  if (cover.buildings.length) places.push(["roof", "First mapped roof"]);
  for (const u of e.soils.units) {
    const k = e.soils.units.indexOf(u);
    if (
      !places.some(([v, t]) => v.startsWith("soil:") && t === u.symbol + " · " + (u.component || u.name)) &&
      inRing(center(u.rings[0]), site.boundary) &&
      places.length < 70
    )
      places.push(["soil:" + k, u.symbol + " · " + (u.component || u.name)]);
  }
  const isCloud = l.mode === "cloud",
    isPass = l.mode === "passes";
  const survey = `${stats.soil}${e.soils.context ? `<p>${escape(e.soils.context)}</p>` : ""}`;
  const legend =
    l.mode === "soil"
      ? Object.entries(groups)
          .filter(([g]) => e.soils.units.some((s) => s.hsg === g))
          .map(([g, col]) => swatch(col, "Group " + g))
          .join("")
      : isCloud
        ? swatch("#80da92", "Trees") + swatch("#ffbd58", "Roofs") + swatch("#bb896d", "Ground")
        : "";
  const controls = `<div class="ls-controls">
 ${toggle("trees", "Canopy", l.trees, isCloud || !canopy(e, l))}
 ${toggle("roofs", "Buildings", l.roofs, isCloud || !cover.buildings.length)}
 ${toggle("surfaces", "Surfaces", l.surfaces)}
 ${toggle("flow", "Flow paths", l.flow)}
 ${toggle("flood", "Flood zones", l.flood, !e.soils.zones.length)}
 ${toggle("checks", "Line checks", l.checks)}
 </div>
 ${
   e.lidar && e.cover.canopy && !isCloud
     ? select(
         "canopy",
         "Crown heights",
         [
           ["lidar", "LiDAR · 2016–17"],
           ["chm", "CHMv2 · image model"],
         ],
         l.chm ? "chm" : "lidar",
       )
     : ""
 }
 <div class="ls-list">${legend}${l.surfaces ? swatch(patchColors.parking, "Parking") + swatch("#344252", "Road axis") + swatch(patchColors.water, "Water") : ""}${l.flood && e.soils.zones.length ? swatch("#8964be", e.soils.zones.some((z) => z.zone === "Modeled river flood") ? "River flood model" : "FEMA zones") : ""}${l.flow ? swatch("#008ce2", "Modeled flow") + (v.checks.checks.length ? swatch("#ffb51e", "Crossing") : "") : ""}</div>`;
  const editor = `<details data-section="edits" ${l.mode === "cover" || edits.patches.length ? "open" : ""}><summary>Mark surfaces &amp; exclusions</summary>
 ${select("material", "Outline type", Object.entries(labels), "parking")}
 <div class="ls-actions">${btn("draw", "Draw outline") + btn("field", "Set working field")}</div><p>Recorded on this device. Drawn outlines supplement the original evidence.</p>
 ${edits.patches.map((p, i) => `<div class="ls-row">${choosePlace("patch:" + i, p.name) + btn("edit:" + i, "Edit") + btn("remove:" + i, "Remove")}</div>`).join("")}</details>`;
  const marks = `<details data-section="marks"><summary>Field observations (${edits.marks.length})</summary>
 <label>Note at current probe<input type="text" id="ls-note" maxlength="160" placeholder="e.g. Culvert blocked after rain"></label>
 ${btn("note", "Save observation") + edits.marks.map((m, i) => `<p>${escape(m.date.slice(0, 10))}</p><div class="ls-row">${choosePlace("mark:" + i, m.label) + btn("forget:" + i, "Remove")}</div>`).join("")}</details>`;
  const notes = [...cover.notes, ...e.soils.notes, ...(e.geology?.notes ?? []), ...(e.terrain?.notes ?? [])];
  const sources = cover.sources.concat(e.soils.sources, e.geology?.sources ?? []);
  const detail = `<details data-section="sources"><summary>Sources &amp; limits (${sources.length})</summary>
 ${notes.map((n) => `<p>${escape(n)}</p>`).join("") + sources.map(link).join("")}
 <p>Model paths screen for field checks. Verify grades, drainage, soil and flood conditions locally. Unknown areas are not confirmed clear.</p>
 ${btn("retry", "Reload evidence")}</details>`;
  if (l.mode === "groundwater") return groundPanel(v);
  if (l.mode === "atlas") return atlasPanel(v,places);
  if (l.mode === "subsurface") return subPanel(v, places, detail);
  return `<div class="ls-head"><h2>Landscape</h2>${btn("address", "Find address")}</div>
 <div class="ls-modes" data-count="${presetsList.length}">${presetsScreen}</div>
 <div class="ls-status" role="status">${escape(v.status)}</div>
 ${isPass ? guideCheck(v) : ""}
 ${l.mode === "water" ? flowGuide(v) : ""}
 ${l.mode === "cover" ? coverSummary : ""}
 ${l.mode === "ai" ? imagery(v) : ""}
 ${l.mode === "online" ? online(v) : ""}
 ${
   l.mode === "index" && e.photo
     ? `<h3>Vegetation index · ${groundValue(greenness(e.photo), ...v.probe)?.toFixed(2) ?? "Unknown"}</h3>
 <div class="ls-list">${vegetationLegend.map(([, color, label]) => swatch(color, label)).join("")}</div>
 <p>NC OneMap · February 2026. The difference between near infrared and red divided by their sum gives relative greenness. Shadows, season and uncalibrated intensities affect the values. Check ground cover in person.</p>`
     : ""
 }
 ${controls}
 ${isCloud ? "<p>32,000 sampled LiDAR returns. Elevation, vegetation and roof classes may overlap.</p>" : ""}
 ${select("place", "Inspect", places, "")}
 <p>Tap the map or 3D ground to move the probe.</p>
 ${stats.header}
 ${earthView(v)}
 ${l.mode === "soil" ? survey + stats.flood : ""}
 ${l.mode === "water" ? stats.flood + hydrology(v) : ""}
 <div class="ls-row"><h3>West–east section</h3>${toggle("trace", "Trace", l.trace)}</div><canvas id="ls-section" role="img" aria-label="Terrain profile through the probe"></canvas>
 ${l.mode === "soil" || l.mode === "geology" ? strata(v) : ""}
 <p>Ground profile with vertical exaggeration. ${e.points ? "Dots show returns within a 50 ft strip." : "Green shows available canopy heights."}</p>
 ${stats.surface}
 ${e.inference && l.mode !== "ai" ? btn("review", "Review image prediction here") : ""}
 ${l.mode !== "soil" ? `<details data-section="soil"><summary>Soil profile &amp; flood mapping</summary>${survey + stats.flood}</details>` : ""}
 ${editor + marks + detail}
 <div class="ls-actions">${(e.terrain ? btn("terrain-export", "Export GIS grids") : "") + btn("export", "Export field checks") + btn("save", "Save offline", 'id="ls-save"') + btn("clear", "Hide landscape")}</div>`;
}
