import { watershedNotice } from "./atlas-vectors.ts";
import { modelImage } from "./imagery-regions.ts";
import { provenance, evidenceStatus, regionalAvailability, excluded } from "./evidence.ts";
import { btn, rows, toggle, select, escape as e, fmt } from "./markup.ts";
import {
  current,
  frames,
  menus,
  lensNames,
  short,
  sources,
  readAt,
  nearestFeature,
  stormChoice,
  provider,
  isSpatial,
  proposed,
  siteFrame,
  type AtlasState,
} from "./atlas.ts";
import { atlasPasses } from "./atlas-paint.ts";
import { hasAtlasImagery, imageReview, type ImageryReview } from "./atlas-imagery.ts";
import { areaBox, areaSelection } from "./atlas-imagery-area.ts";
import { areaStatus, imageDetails, imageryCaption } from "./atlas-imagery-view.ts";
import { bounds } from "./model.ts";
import { atlasSections } from "./legend-study-atlas.ts";
import { envelope } from "./atlas-crops-raster.ts";
import { importIds, importGuide } from "./atlas-import.ts";
import { compareMaps, hlsNdvi, hlsProbe, verifiedHls } from "./atlas-comparison.ts";
import { cropHistory, hlsReference, radarDay, timelineDate } from "./atlas-crops.ts";
import { landCoverYears } from "./atlas-annual.ts";
import { plantPanel } from "./atlas-life-plants.ts";
import type { AtlasLayer } from "../shared/providers/atlas-contract.ts";
import type { ViewState } from "./view.ts";
const name = (id: string) => short[id] ?? sources[id].name;
const action = (k: string, label: string, extra = "") =>
  `<button type="button" data-atlas="${e(k)}" ${extra}>${e(label)}</button>`;
const pick = (key: string, label: string, options: (string | [string, string])[], value: string | number) =>
  `<label>${e(label)}<select data-atlas="${key}" aria-label="${e(label)}">${options
    .map((x) => {
      const [k, t] = typeof x === "string" ? [x, x] : x;
      return `<option value="${e(k)}" ${k === String(value) ? "selected" : ""}>${e(t)}</option>`;
    })
    .join("")}</select></label>`;
const opts = (labels: string[]): [string, string][] => labels.map((k, i) => [String(i), k]);
const slider = (key: string, label: string, n: number, max = 100, text = n + "%", min = 0) =>
  `<label class="pa-range"><span>${label}</span><input data-atlas="${key}" aria-label="${label}" aria-valuetext="${e(text)}" type="range" min="${min}" max="${max}" value="${n}"><output>${e(text)}</output></label>`;
const checked = (x: boolean) => (x ? " checked" : "");
const url = (id: string) => `<a href="${e(sources[id].url)}" target="_blank" rel="noreferrer">Provider ↗</a>`;
const badge = (a: AtlasState, id: string) =>
  a.pending.includes(id)
    ? "Loading"
    : a.errors[id]
      ? "Retry"
      : a.layers[id]?.empty
        ? id === "hls" && a.layers[id].frames?.some(verifiedHls)
          ? "No usable center samples"
          : "No matches"
        : ({ sample: "Saved", local: "Local", live: "Loaded" }[a.origin[id]] ??
          (provider(id)
            ? id === "plants"
              ? "Guide"
              : "Live"
            : id === "alphaearth" || importIds.includes(id)
              ? "Import"
              : "Review"));
const accents = {
  water: "#097a93",
  field: "#a36418",
  climate: "#6366a9",
  wildlife: "#407f56",
  plant: "#50843e",
  model: "#7761a8",
  sources: "#175345",
};
const icons: Record<string, string> = {
  water: "M3 7Q7 3 12 7T21 7M3 12Q7 8 12 12T21 12M3 17Q7 13 12 17T21 17",
  field: "M3 8 12 3 21 8 12 13ZM3 12 12 17 21 12M3 16 12 21 21 16",
  climate: "M7 15a4 4 0 1 1 0-8 6 6 0 0 1 11 2 3 3 0 0 1 0 6ZM9 18l-1 3M14 18l-1 3M19 18l-1 3",
  wildlife:
    "M12 11C8 3 1 1 3 10Q3 13 7 13C1 19 8 23 12 15 16 23 23 19 17 13Q21 13 21 10C23 1 16 3 12 11ZM12 10V16",
  plant: "M5 20 16 9M7 18C0 4 14 6 20 3Q23 21 7 18Z",
  model: "M12 3 15 10 21 12 15 15 12 21 9 15 3 12 9 10ZM4 3V7M2 5H6",
};
function nav(a: AtlasState) {
  const visible = atlasPasses(a).passes.filter(({ id }) => isSpatial(a.layers[id]));
  const count = new Set(visible.map((p) => p.id)).size + Number(!!imageReview(a)?.opacity);
  return `<div class="pa-head"><button type="button" data-do="mode:land">‹ Landscape</button>${btn("model", "Site model")}${action("lens:sources", Object.keys(sources).length + " sources ↗", `aria-pressed="${a.lens === "sources"}"`)}</div><div class="pa-title"><h2>Property atlas</h2>${a.lens === "sources" ? "" : action("layers", "Layers · " + count)}</div>
 <nav aria-label="Explore the study" class="pa-nav">${Object.entries(lensNames)
   .slice(0, -1)
   .map(([k, t]) =>
     action("lens:" + k, t, `aria-pressed="${a.lens === k}"`).replace(
       ">" + t + "<",
       `><svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[k]}"/></svg>${t}<`,
     ),
   )
   .join("")}</nav>`;
}
function directory(a: AtlasState) {
  const topics = [...new Set(Object.values(sources).map((s) => s.group))];
  const options = ["All", "Mapped", "Available", "Live", "Import", "Review"];
  const ids = Object.keys(sources).filter((id) => {
    if (a.group !== "All" && sources[id].group !== a.group) return false;
    switch (a.filter) {
      case "Mapped":
        return a.visible.includes(id) && isSpatial(a.layers[id]);
      case "Available":
        return !!a.layers[id];
      case "Live":
        return !!provider(id) && id !== "plants";
      case "Import":
        return id === "alphaearth" || importIds.includes(id);
      case "Review":
        return ["ipac", "ncnhp"].includes(id);
      default:
        return true;
    }
  });
  return `<div class="pa-book"><h3>Source directory</h3><p>Saved layers belong to this outline. Live lookups use the study area or its regional cell. Imports stay on this device.</p>${pick("group", "Topic", ["All", ...topics], a.group)}${pick("filter", "Access", options, a.filter)}<p>${ids.length} of ${Object.keys(sources).length} sources · ${Object.keys(a.layers).length} loaded</p>${ids.map((id) => `<button type="button" data-atlas="open:${id}"><span>${e(sources[id].name)}<small>${e(sources[id].scale)}</small></span><b>${badge(a, id)} ›</b></button>`).join("")}</div>`;
}
function preparePack(v: ViewState) {
  const frame = siteFrame(v);
  if (!frame) return "";
  let box: string;
  try {
    box = envelope(frame).replaceAll(",", " ");
  } catch {
    return "Choose a smaller study to prepare a pack.";
  }
  const script = v.atlas.offline
    ? "https://landform-planner-explorer.patjackson52.workers.dev/scripts/atlas-embeddings.py"
    : "scripts/atlas-embeddings.py";
  return `For a new site, download the <a href="${script}" download>Python helper</a> and Google’s <a href="https://storage.googleapis.com/alphaearth_foundations/satellite_embedding/v1/annual/aef_index.parquet" download>tile index (70 MB)</a>. With GDAL and Parquet support installed, run this command in the download folder. Load the resulting JSON here.<code>python3 atlas-embeddings.py study.json --index aef_index.parquet --bbox ${e(box)}</code>`;
}
function availability(v: ViewState) {
  const frame = siteFrame(v);
  return frame
    ? regionalAvailability(
        v.atlas.id,
        frame.toGeo(frame.left + frame.width / 2, frame.top + frame.height / 2),
      )
    : "";
}
function supplement(v: ViewState) {
  const { atlas: a } = v;
  const wbd = a.layers[a.id]?.basin?.wbd;
  if (!wbd || wbd.state !== "failed") return "";
  const stop = watershedNotice(a.layers[a.id]);
  if (stop) return `<div class="pa-annual"><p role="status">${e(stop)}</p></div>`;
  const wait =
    wbd.retryAt && wbd.retryAt > Date.now()
      ? " Retry after " + new Date(wbd.retryAt).toLocaleTimeString() + "."
      : "";
  return `<div class="pa-annual"><p role="status">${a.layers[a.id].basin?.records.length ? "Basin available." : "No matching basin."} US subwatersheds unavailable (${e(wbd.reason)}).${e(wait)}</p>
 ${!a.offline && !v.demo ? action("watershed", "Retry subwatersheds", a.pending.includes(a.id) ? "disabled" : "") : ""}</div>`;
}
function annualControls(v: ViewState) {
  const a = v.atlas;
  if (
    a.id !== "nlcd" ||
    v.demo ||
    a.offline ||
    !v.transform ||
    !/^https?:$/.test(location.protocol) ||
    !provider(a.id) ||
    availability(v)
  )
    return "";
  const busy = a.pending.includes(a.id);
  const available = a.origin.nlcd === "live" ? frames(a).filter((f) => f.annual?.verifiedYear).length : 0;
  const missing = landCoverYears.length - available;
  const selected = current(a)?.annual;
  const count = selected ? selected.valid + " of " + selected.total + " classified samples" : "";
  const support = selected
    ? selected.verifiedYear
      ? selected.verifiedYear +
        " · " +
        count +
        " · " +
        (selected.release ? "Release " + selected.release : "Release unknown")
      : "Requested " +
        selected.requestedYear +
        " · Year unverified. This preview is excluded from comparisons and exports."
    : "";
  return `<div class="pa-annual">
  ${pick("nlcdYear", "Year", landCoverYears.map(String), a.nlcdYear ?? landCoverYears[0])}
  <div class="pa-buttons">${action("load:nlcd", "Load year", 'class="pa-main"' + (busy ? ' aria-disabled="true"' : ""))}
  ${available && missing ? action("history", "Load history", busy ? 'aria-disabled="true"' : "") : ""}</div>
  ${selected ? '<p class="pa-frame-context">' + e(support) + " · Retrieved " + e(selected.retrieved.slice(0, 10)) + "</p>" : ""}
  ${available && missing ? "<p>History requests " + missing + " missing " + (missing === 1 ? "year." : "years.") + "</p>" : ""}</div>`;
}
function access(v: ViewState) {
  const a = v.atlas,
    id = a.id,
    s = sources[id],
    l = a.layers[id];
  const pending = a.pending.includes(id);
  const period = id === "opera" && l?.frames?.length ? radarDay(l.date, l.frames.length > 1) : l?.date;
  const credit = l ? e(l.credit) + " · " + e(period) : "";
  if (v.demo)
    return `<div class="pa-access"><p>${e(s.use)} ${e(s.caveat)}</p><p>${e(s.scale)} · ${url(id)}</p>
      <p>${credit || "No saved data for this source."} Sign in with an invitation to load new data.</p></div>`;
  const file = importIds.includes(id) || id === "alphaearth";
  const online = !a.offline && /^https?:$/.test(location.protocol);
  const guide = id === "alphaearth" ? preparePack(v) : e(importGuide(id));
  const region = watershedNotice(l) ?? availability(v);
  const canRead = id === "plants" || (online && !region);
  const reports = `${pick("report", "Review", ["", "Follow-up required", "Report requested", "Reviewed with specialist"], a.report)}${action("report", "Save review", a.report ? "" : "disabled")}<p>Record the review stage only. Keep sensitive locations in the official service.</p>`;
  return `<div class="pa-access"><p>${e(s.use)} ${e(s.caveat)}</p><p>${e(s.scale)} · ${e(s.access)} ${url(id)}</p>
 ${credit ? `<p>${credit}</p>` : ""}
 ${provenance(a, id)
   .map((line) => "<p>" + e(line) + "</p>")
   .join("")}
 ${region ? "<p>" + e(region) + "</p>" : !v.transform ? "<p>This study needs geographic coordinates for provider lookups.</p>" : file ? `${provider(id) && canRead ? action("load:" + id, pending ? "Loading…" : l ? "Refresh live layer" : "Load live layer", pending ? "disabled" : 'class="pa-main"') : ""}<p>${guide} <a href="${id === "alphaearth" ? "docs/property-atlas.md" : "docs/atlas-import.md"}" target="_blank" rel="noreferrer">Preparation guide ↗</a></p><label>Load locally<input type="file" data-atlas="file" accept="${id === "alphaearth" ? ".json" : ".tif,.tiff,.geojson,.json,.csv"}" ${pending ? "disabled" : ""}></label>` : provider(id) ? (canRead ? (id === "nlcd" ? "" : action("load:" + id, pending ? "Loading…" : l ? "Refresh this source" : "Load " + name(id), pending ? "disabled" : 'class="pa-main"')) : "<p>Open the hosted planner for new live lookups.</p>") : reports}</div>`;
}
function areaControls(v: ViewState) {
  const state = areaSelection(v.atlas),
    factor = v.u.factor("ft");
  const { width, height } = bounds(v.site.boundary);
  const size = state ? Math.max(1, Math.round(state.size * factor)) : 0;
  return `<section class="pa-area">
    <h3>Comparison area</h3>
    <div class="pa-buttons">${action("outline", "Study outline", `aria-pressed="${!state}"`)}${action("around", "Around probe", `aria-pressed="${!!state?.preview}"`)}</div>
    ${state?.preview ? slider("area-size", "Side length", size, Math.max(2, Math.ceil(Math.max(width, height) * factor * 2)), size + " " + v.u.symbol("ft"), 1) : ""}
    <p role="status" class="pa-area-status">${e(areaStatus(v))}</p>
    ${state?.preview ? action("apply-area", "Use this area", 'class="pa-main"') : ""}
  </section>`;
}

function dateControls(controls: AtlasState | ImageryReview, dates: string[], radar = false) {
  const { pin, index, split, playing } = controls;
  const compare = pin >= 0;
  if (dates.length === 1) return "<strong>" + e(radar ? radarDay(dates[0]) : dates[0]) + "</strong>";
  const step = radar ? "requested day" : "date";
  const label = radar ? "Requested catalog day" : "Date";
  const side = radar ? " · requested day" : " side";
  return `<div class="pa-controls">${action("prev", "‹", `aria-label="Previous ${step}"`)}<strong>${e(dates[index])}</strong>${action("next", "›", `aria-label="Next ${step}"`)}${action("play", playing ? "Pause" : "Play")}${action("compare", compare ? "Single" : "Compare", `aria-pressed="${compare}"`)}</div>
    ${slider("index", compare ? "Right" + side : label, index, dates.length - 1, dates[index])}
    ${compare ? pick("pin", "Left" + side, opts(dates), pin) + slider("split", "Divider", split) : ""}`;
}
function timeline(v: ViewState) {
  const a = v.atlas,
    list = frames(a),
    radar = a.id === "opera",
    f = current(a);
  if (!f || (!radar && a.id !== "hls" && list.length <= 1)) return "";
  const left = list[a.pin];
  const area = left?.grid && f.grid && (a.id === "hls" || a.id === "nlcd");
  const selection = areaSelection(a);
  const comparison =
    area && selection?.preview
      ? `The ${selection.fixed ? "previous fixed area" : "study outline"} stays selected. Apply the preview to update results.`
      : left && compareMaps(a.id, left, f, areaBox(a));
  const preview = radar
    ? sources.opera.caveat +
      (a.pin >= 0 ? " Visual comparison only. Both requests may show the same observation." : "")
    : "";
  const side = a.pin >= 0 ? (radar ? "Right preview" : e(f.date)) + " · " : "";
  return `<section class="pa-time${radar ? " pa-radar" : a.id === "hls" ? " pa-hls" : ""}">
 ${dateControls(
   a,
   list.map((f) => timelineDate(a, f)),
   radar,
 )}
 ${preview ? `<p>${e(preview)}</p>` : ""}
 ${area ? areaControls(v) : ""}
 ${comparison ? `<p class="pa-comparison">${e(comparison)}</p>` : ""}
 ${a.id === "alphaearth" ? "" : `<p class="pa-frame-summary">${side}${e(f.summary)}</p>`}</section>`;
}
function imageryTimeline(v: ViewState, review: ImageryReview) {
  return `<section class="pa-imagery">
    <div class="pa-time">
      ${dateControls(
        review,
        review.dates.map((d) => d.label),
      )}
      ${slider("opacity", "Opacity", review.opacity)}
      <div class="pa-toggles">
        <label><input type="checkbox" data-atlas="footprints"${checked(review.footprints)}>Footprints</label>
        <label><input type="checkbox" data-atlas="quality"${checked(review.quality)}>Quality</label>
      </div>
      ${review.footprints ? "<p>Turquoise outlines mark contributing tiles and gaps.</p>" : ""}
      ${review.quality ? "<p>Stripes mark gaps. Dots mark fallback within the selected date or edition.</p>" : ""}
      ${action("original", "Original overview")}
    </div>
    ${areaControls(v)}
    ${imageDetails(v, review)}
    <p>Only in this live study. Saved copies use the original overview.</p>
  </section>`;
}
function bars(
  s: NonNullable<AtlasLayer["series"]>[number],
  start = 0,
  limit = 24,
  focus = -1,
  references?: Set<string>,
) {
  const stop = Math.min(s.dates.length, start + limit),
    vs = s.values.slice(start, stop).map((n, i) => references?.has(s.dates[i + start]) ? null : n),
    valid = vs.filter((x) => x !== null);
  if (!valid.length) return `<p>${e(s.label)} · no measurements</p>`;
  const min = Math.min(0, ...valid),
    max = Math.max(0, ...valid),
    delta = max - min || 1;
  const labels = vs.map((n, i) => {
    const date = s.dates[i + start];
    return date + " · " + (references?.has(date) ? "Visual only" : n === null ? "Unknown" : fmt(n, 3) + " " + s.unit);
  });
  const chart = vs.map(
    (n, i) =>
      `<i class="${focus === i ? "focus" : ""}" data-date="${e(s.dates[i + start])}" style="bottom:${(100 * (Math.min(n ?? 0, 0) - min)) / delta}%;height:${n === null ? 0 : (Math.abs(n) * 100) / delta}%"></i>`,
  );
  const precision = references && s.unit === "%" ? 3 : 2;
  return `<div class="pa-chart"><strong>${e(s.label)}</strong><span>${fmt(min, precision)} – ${fmt(max, precision)} ${e(s.unit)}</span><div role="img" aria-label="${e(labels.join(", "))}">${chart.map((x, i) => `<b title="${e(labels[i])}" class="${vs[i] === null ? "missing" : ""}">${x}</b>`).join("")}</div><small>${e(s.dates[start])}</small><small>${e(s.dates[stop - 1])}</small></div>`;
}
function chartData(layer: AtlasLayer, references?: Set<string>) {
  return `<details data-section="series-${layer.id}"><summary>Data table · ${layer.series!.some((s) => s.dates.length > 48) ? "latest 48 per series · export for all dates" : "all dates"}</summary><div class="pa-data">${layer
    .series!.map(
      (s) =>
        `<table><caption>${e(s.label)} · ${e(s.unit)}</caption><tbody>${s.dates
          .slice(-48)
          .map((d, i) => {
            const n = s.values[i + Math.max(0, s.dates.length - 48)];
            const value = layer.id === "hls" && s.unit === "%" && n != null ? fmt(n, 3) : n;
            return `<tr><th scope="row">${e(d)}</th><td>${e(references?.has(d) ? "Visual only" : value ?? "—")}</td></tr>`;
          })
          .join("")}</tbody></table>`,
    )
    .join("")}</div></details>`;
}
function charts(v: ViewState, l: AtlasLayer) {
  const { atlas: a, u } = v,
    series = l.series;
  if (!series?.length) return "";
  if (l.id === "atlas14") {
    const { rain, low, high, rounded } = stormChoice(a);
    return `<div class="pa-storm">${pick("storm", "Duration", opts(["1 hour", "6 hours", "24 hours"]), a.storm)}${pick("period", "Interval", opts(series[0].dates), a.period)}
   <strong>${rain === null ? "Unavailable" : e(u.format(rain, "in", 2))}</strong>
   <p>${low !== null && high !== null ? "90% interval · " + e(u.format(low, "in", 2)) + " to " + e(u.format(high, "in", 2)) : "Interval unavailable"}</p>
   ${bars(series[a.storm * 3], 0, 10, a.period)}
   ${rounded === null ? "<p>Choose a depth within the 0.25–6 in simulator range.</p>" : action("simulate", "Simulate " + u.format(rounded, "in", 2) + " in soil →", 'class="pa-main"') + "<p>Simulation uses the nearest quarter inch.</p>"}</div>${chartData(l)}`;
  }
  const month = series[0].dates[0] === "Jan" && series[0].dates.length === 12;
  if (month && a.lens === "wildlife") {
    return `<div class="pa-calendar">${pick("month", "Region · month", opts(series[0].dates), a.month)}<div class="pa-months"><div><span></span>${series[0].dates.map((t) => "<b>" + e(t[0]) + "</b>").join("")}<b></b></div>
   ${series
     .map((s) => {
       const max = Math.max(1, ...s.values.filter((x) => x !== null));
       return `<div role="img" aria-label="${e(s.label + " " + s.dates[a.month] + " " + (s.values[a.month] ?? "Unknown"))}"><span title="${e(s.label)}">${e(s.label)}</span>${s.values.map((n, i) => `<i title="${e(s.dates[i] + " · " + (n ?? "Unknown"))}" class="${i === a.month ? "active " : ""}${n === null ? "missing" : ""}" style="background-color:rgba(21,115,86,${n === null ? 0 : (0.08 + (0.92 * n) / max).toFixed(2)})"></i>`).join("")}<b>${s.values[a.month] === null ? "—" : fmt(s.values[a.month]!, 0)}</b></div>`;
     })
     .join(
       "",
     )}</div><p>Darker cells mark more reports within each row. Stripes mean missing data. Regional effort varies by month.</p></div>${chartData(l)}`;
  }
  const references = l.id === "hls"
    ? new Set(l.frames?.filter((f) => hlsReference(a, f)).map((f) => f.date))
    : undefined;
  return (
    series
      .map((s) =>
        bars(
          s,
          Math.max(0, s.dates.length - 24),
          24,
          s.dates.indexOf(current(a)?.date ?? "") - Math.max(0, s.dates.length - 24),
          references,
        ),
      )
      .join("") + chartData(l, references)
  );
}

import { signals } from "./atlas-signals.ts";
function planting(v: ViewState) {
  const a = v.atlas,
    p = proposed(v),
    dist = (n: number | null) => (n === null ? "Unknown" : v.u.format(n, "ft", 0));
  return `<h3>Canopy gaps</h3><p>Sketch a corridor or preview a line through open ground.</p><div class="pa-buttons">${action("line", p ? "Edit line" : "Draw line") + action("guide", "Suggest line") + (p ? action("clear", "Clear") : "")}</div>
 ${
   p
     ? `<div class="pa-buttons">${["Baseline", "Saplings", "Mature"].map((t, i) => action("stage:" + i, t, `aria-pressed="${i === a.stage}"`)).join("")}</div>
 ${pick(
   "spacing",
   "Spacing",
   [12, 18, 24, 30, 40].map((n) => [String(n), dist(n)]),
   a.spacing,
 )}
 <div class="pa-pair"><div><b>${p.placements}</b>planting positions</div><div><b>${p.conflicts.length}</b>skipped</div></div>
 ${rows([
   ["Longest gap", dist(p.gapBeforeFt) + " → " + dist(p.gapAfterFt)],
   ["Canopy along line", p.knownFt ? dist(p.beforeFt) + " → " + dist(p.afterFt) : "Unknown"],
   ["Known baseline", dist(p.knownFt) + " of " + dist(p.lengthFt)],
 ])}
 <p>${e(p.note)}</p>${p.conflicts.length ? `<details data-section="plant-conflicts"><summary>Reasons to skip</summary>${rows([...new Set(p.conflicts.map((c) => c.reason))].map((r) => [r, String(p.conflicts.filter((c) => c.reason === r).length)]))}</details>` : ""}`
     : ""
 }
 ${plantPanel(v, a.sun, a.moisture)}`;
}
function symbol(color: string, label: string, dashed = false) {
  return `<span><i style="background:${/^#[0-9a-f]{6}$/i.test(color) ? color : "#165749"}" class="${dashed ? "dashed" : ""}"></i>${e(label)}</span>`;
}
function legend(a: AtlasState, compact = false) {
  const list = new Set<string>();
  for (const section of atlasSections(a))
    for (const item of section.items ?? []) list.add(symbol(item.color, item.label, item.symbol === "dash"));
  if (!list.size) return "";
  const limit = compact ? 5 : 50;
  const more = list.size > limit ? `<span>+${list.size - limit} in legend</span>` : "";
  return `<div class="pa-legend">${[...list].slice(0, limit).join("")}${more}</div>`;
}
export function atlasCaption(v: ViewState) {
  const review = imageReview(v.atlas);
  if (review) return imageryCaption(review);
  const a = v.atlas,
    active = a.opacity ? a.visible.filter((id) => isSpatial(a.layers[id])) : [];
  const primary = active.includes(a.id) ? a.id : active[0];
  const panes = atlasPasses(a).passes.filter(({ id, frame }) => id === primary && frame);
  const labels = panes.map(({ frame }) => frame!.date);
  const dates = labels.join("  /  ");
  const radar = primary === "opera" && !!dates;
  const label =
    a.lens === "plant" && a.line.length
      ? ["Baseline canopy", "Proposed saplings", "Proposed canopy"][a.stage]
      : !primary
        ? "Study terrain"
        : !dates && active.includes("usgs3dhp") && active.includes("nwi")
          ? "Channels & wetlands"
          : name(primary);
  const location = primary === "hls" && a.origin.hls === "sample" ? "Study cell center" : "Probe";
  const probe = panes
    .map(({ id, frame }) => {
      if (id !== "hls" || a.origin.hls === "sample" || !frame) return readAt(frame, v.probe);
      const value = hlsNdvi(frame, v.probe);
      if (value === undefined) return "Visual only";
      return value === null ? "No NDVI" : Number(value.toFixed(3)) + " NDVI";
    })
    .filter(Boolean)
    .join(" / ");
  const days = radar
    ? `<b class="pa-radar">${e(radarDay(dates, panes.length > 1))}</b>`
    : primary === "hls" && dates
      ? `<b class="pa-hls">${labels.map((date) => `<time>${e(date)}</time>`).join(" / ")}</b>`
      : dates && `<b>${e(dates)}</b>`;
  return `<div><strong>${e(label)}${radar ? " preview" : ""}</strong>${days}</div>${radar ? "Observation day unverified.<br>" : ""}${probe ? `<small>${location} · ${e(probe)}</small>` : ""}${legend(a, true)}`;
}
function layers(v: ViewState) {
  const a = v.atlas;
  const images = imageReview(a);
  const ids = [...new Set([...a.visible, ...menus[a.lens], ...Object.keys(a.layers)])].filter(
    (id) => isSpatial(a.layers[id]) && !(images && a.layers[id]?.frames?.some((f) => f.grid)),
  );
  return `<details data-section="pa-layers"><summary>Map layers · ${ids.filter((k) => a.visible.includes(k)).length + Number(!!images?.opacity)} visible</summary>
 ${images ? "<p>Use Source to return to other dated maps.</p>" : slider("opacity", "Opacity", a.opacity)}
 <div class="pa-toggles">${ids.map((id) => `<label><input type="checkbox" data-atlas="layer:${id}"${checked(a.visible.includes(id))}>${e(name(id))}</label>`).join("")}
 ${(a.id === "usgs3dhp" && a.lens === "water" ? "" : toggle("flow", "Modeled flow", v.maps.flow) + toggle("flood", "Flood areas", v.maps.flood)) + toggle("trees", "3D trees", v.maps.trees) + toggle("roofs", "3D buildings", v.maps.roofs)}</div>
 ${legend(a)}</details>`;
}
function field(v: ViewState) {
  const a = v.atlas,
    h = cropHistory(a.layers.cdl, a.layers.csb, v.probe);
  if (!h) return a.layers.csb?.features?.length ? action("visit:csb", "Inspect nearest field") : "";
  return `<details data-section="pa-field"><summary>${e(h.label)} · 2023 block</summary><p>Dominant class and share of valid pixel centers inside this estimated field.</p>${rows(
    h.years
      .slice()
      .reverse()
      .map((y) => [
        y.date,
        y.label + (y.share === null ? "" : " · " + fmt(y.share) + "% · " + y.samples + " samples"),
      ]),
  )}</details>`;
}
function focus(v: ViewState, l: AtlasLayer) {
  const a = v.atlas,
    f = current(a),
    p = v.probe,
    items = f?.features ?? l.features;
  const near = items && nearestFeature(p, items);
  const liveHls = a.id === "hls" && a.origin.hls !== "sample";
  const at = liveHls ? "" : readAt(f, p);
  const left = liveHls ? "" : readAt(frames(a)[a.pin], p);
  const sides = liveHls ? [frames(a)[a.pin], f] : [];
  const samples = sides
    .map((frame, i) => {
      if (!frame) return "";
      const text = hlsProbe(frame, p) || "Visual only";
      return '<p class="pa-hls-probe">' + (a.pin < 0 ? "Probe · " : i ? "Right · " : "Left · ") + e(text) + "</p>";
    })
    .join("");
  const native = sides.some((frame) => frame && verifiedHls(frame));
  const previewPair = a.id === "opera" && !!left;
  const sampleLabel = previewPair ? "Probe · left / right" : a.id === "hls" ? "Study cell center" : "Probe";
  return `${at ? `<div class="pa-sample"><span>${sampleLabel}</span> <b>${left ? e(left) + (previewPair ? " / " : " → ") : ""}${e(at)}</b></div>` : ""}
 ${samples}
 ${native ? '<p class="pa-frame-detail">For verified images, the probe reads the 30 m pixel containing your point. The map, charts and area comparison use study cell centers.</p>' : ""}
 ${a.pin >= 0 && (a.id === "hls" || a.id === "nlcd") ? action("inspect-center", "Inspect map center") : ""}
 ${near ? `<p class="pa-frame-detail">${e(near.feature.label)} · ${near.distance < 1 ? "at probe" : e(v.u.format(near.distance, "ft", 0)) + " away"}<br>${e(near.feature.detail)}</p>${action("visit:" + a.id, "Go to " + near.feature.label, 'class="pa-frame-detail"')}` : ""}
 ${
   l.id === "alphaearth"
     ? `<div class="pa-buttons">${action("peak", a.anchor ? "Find match" : "Find peak") + action("analog", "Match this spot") + action("change", "Change", `aria-pressed="${!a.anchor}"`)}</div>
 <p>${a.anchor ? "The gold square marks your reference. Find the closest match in the model at least 50 m away." : "Use the probe to find similar places in the annual satellite model."}</p>
 ${modelImage(v.site.dataset) && !v.site.dataset?.localImport ? btn("mode:online", "Review aerial imagery with AI →") : ""}`
     : ""
 }`;
}
function water(v: ViewState) {
  const a = v.atlas;
  return `<div class="pa-water">${["usgs3dhp", "nwi", "barriers"].map((id) => `<button type="button" data-atlas="open:${id}"><b>${name(id)}</b><span>${e(a.layers[id]?.summary ?? a.errors[id] ?? badge(a, id))}</span></button>`).join("")}</div>
 <div class="pa-toggles">${toggle("flow", "Modeled flow", v.maps.flow) + toggle("flood", "Flood areas", v.maps.flood)}</div>
 <p>Dashed lines connect water bodies. Check where the animated runoff meets mapped channels.</p>${btn("mode:groundwater", "Groundwater · wells & aquifers →")}`;
}
export function atlasPanel(v: ViewState, places: [string, string][]) {
  const a = v.atlas,
    id = a.id,
    l = a.layers[id],
    s = sources[id];
  const images = imageReview(a);
  const evidence = id === "hls" && l?.evidence === "observed" && l.frames?.some((f) => hlsReference(a, f))
    ? "Observed & reference"
    : l?.evidence;
  const options: [string, string][] = menus[a.lens].map((k) => [k, sources[k].name]);
  if (!v.demo && hasAtlasImagery(a, v.site)) options.unshift(["imagery", "Study imagery"]);
  const issues = images ? [] : signals(v);
  const checks = issues
    .slice(0, 2)
    .map(
      (n) =>
        `<div class="pa-check"><b>${e(n.title)}</b><p>${e(n.body)}</p>${n.source !== id ? action("open:" + n.source, "Inspect " + name(n.source) + " →") : ""}</div>`,
    )
    .join("");
  const body =
    a.lens === "sources"
      ? directory(a)
      : `
 <div class="pa-pick">${pick("id", "Source", options, images ? "imagery" : id)}</div>
 ${!images && a.errors[id] ? `<p role="alert">${e(a.errors[id])} ${l ? "Keeping the previous result." : ""}</p>` : ""}
 ${a.pending.length ? `<p role="status">Reading ${a.pending.map((k) => e(name(k))).join(", ")}… ${e(a.nlcdProgress ?? "")} ${action("cancel", "Cancel")}</p>` : ""}
 ${images ? imageryTimeline(v, images) : annualControls(v) + supplement(v)}
 ${id === "gridmet" && v.site.savedEvidence?.gridmet ? "<p>" + e(evidenceStatus(a, id, v.site.savedEvidence)) + "</p>" : ""}
 ${
   images
     ? ""
     : l
       ? `<div class="pa-kicker">${e(evidence)} · ${e(l.scope)} · ${badge(a, id)}</div>
 ${a.lens === "water" && id === "usgs3dhp" ? water(v) : !["plants", "atlas14"].includes(id) ? `<h3 class="pa-description${id === "alphaearth" ? " pa-frame-context" : ""}">${e(id === "alphaearth" ? current(a)?.summary : l.summary)}</h3>` : ""}
 ${timeline(v)}
 ${id === "plants" ? planting(v) : focus(v, l)}
 ${a.lens === "field" ? field(v) : ""}
 ${charts(v, l)}
 ${l.metrics ? rows(l.metrics) : ""}
 ${l.note ? `<p>${e(l.note)}</p>` : ""}
 ${!a.visible.includes(id) && isSpatial(l) ? `<label><input type="checkbox" data-atlas="layer:${id}">Show this layer</label>` : ""}`
       : access(v)
 }
 ${a.id === "usgs3dhp" && a.layers.nwi?.features?.some((f) => /pond/i.test(f.label)) ? action("pond", "Inspect pond") : ""}
 ${checks}
 ${!images && l ? `<details data-section="pa-credit-${id}"><summary>Source &amp; access · ${e(s.group)}</summary>${access(v)}</details>` : ""}
 ${layers(v)}
 <details data-section="pa-notes"><summary>Field checks · ${v.edits.marks.length}</summary>
 ${select("place", "Probe", places, "")}<label>Note<input type="text" maxlength="160" placeholder="What should we check?" id="ls-note"></label>
 ${btn("note", "Pin note") + btn("export", "Export checks")}
 ${v.edits.marks.map((m, i) => `<div>${btn("go:mark:" + i, m.label) + btn("forget:" + i, "Remove")}</div>`).join("")}</details>`;
  return `<div class="pa" style="--tone:${accents[a.lens]}">${nav(a)}<div role="status" class="ls-status" ${v.pending || a.notice ? "" : "hidden"}>${e(a.notice || (v.pending ? v.status : ""))}</div>${body}
 ${
   excluded(a, "export").length
     ? `<p>Not included in downloads · ${excluded(a, "export")
         .map((k) => e(name(k)))
         .join(", ")}</p>`
     : ""
 }
 <div class="pa-buttons pa-footer">${action("export", "Export data", a.pending.length ? "disabled" : "") + btn("save", "Save offline", 'id="ls-save"') + btn("clear", "Hide")}</div></div>`;
}
