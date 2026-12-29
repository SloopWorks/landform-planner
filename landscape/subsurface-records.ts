import { center, inRing, type Transform } from "./model.ts";
import type { XY, Ring } from "./types.ts";
import { btn, escape, fmt, rows } from "./markup.ts";
import { boundedBytes } from "../shared/providers/response.ts";
import { geologyAt } from "./geology.ts";
import { usSurveyArea } from "../shared/providers/soils-contract.ts";
import type { ViewState } from "./view.ts";

export interface FieldLog {
  xy: XY;
  topCm: number;
  bottomCm: number;
  material: string;
  date: string;
  source: string;
  waterCm: number | null;
  review?: { kind: "ai-reviewed"; page: number; evidence: string };
  contact?: "weathered" | "hard";
}
interface Well {
  id: string;
  name: string;
  lon: number;
  lat: number;
  distanceFt: number;
  wellFt: number | null;
  water?: { date: string; depthFt: number; method: string; quality: string };
}
export interface WellSearch {
  wells: Well[];
  note: string;
}

export function validateLog(log: FieldLog, boundary: Ring): FieldLog {
  if (
    !log ||
    !Array.isArray(log.xy) ||
    log.xy.length !== 2 ||
    !log.xy.every(Number.isFinite) ||
    !inRing(log.xy, boundary)
  )
    throw Error("Each observation needs a point inside this study.");
  const { xy, topCm, bottomCm, material, source, waterCm, date } = log;
  if (
    ![topCm, bottomCm].every(Number.isFinite) ||
    topCm < 0 ||
    bottomCm <= topCm ||
    bottomCm > 10000 ||
    (waterCm != null && (!Number.isFinite(waterCm) || waterCm < 0 || waterCm > 10000))
  )
    throw Error("Enter depths from 0 to 10,000 cm. The bottom must be deeper than the top.");
  if (
    typeof material !== "string" ||
    !material.trim() ||
    material.length > 90 ||
    typeof source !== "string" ||
    !source.trim() ||
    source.length > 100 ||
    typeof date !== "string" ||
    !/^\d{4}-\d\d-\d\d$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw Error("Include the material, source and observation date for every interval.");
  const contact = log.contact;
  if (contact != null && contact !== "weathered" && contact !== "hard")
    throw Error("Choose a known rock contact or leave it unspecified.");
  const rev = log.review;
  if (
    rev != null &&
    (rev.kind !== "ai-reviewed" ||
      !Number.isInteger(rev.page) ||
      rev.page < 1 ||
      rev.page > 10000 ||
      typeof rev.evidence !== "string" ||
      !rev.evidence.trim() ||
      rev.evidence.length > 180)
  )
    throw Error("Check the page number and source text of the reviewed draft.");
  const review = rev
    ? { kind: "ai-reviewed" as const, page: rev.page, evidence: rev.evidence.trim() }
    : undefined;
  return {
    xy,
    review,
    topCm,
    bottomCm,
    material: material.trim(),
    date,
    source: source.trim(),
    waterCm: waterCm ?? null,
    contact,
  };
}
export function mergeLogs(current: FieldLog[], incoming: FieldLog[], boundary: Ring) {
  if (!Array.isArray(incoming) || !incoming.length || incoming.length > 200)
    throw Error("Choose between 1 and 200 observations.");
  const combined = current.slice();
  for (const item of incoming) {
    const next = validateLog(item, boundary);
    const earlier = combined.find(
      (r) =>
        Math.hypot(next.xy[0] - r.xy[0], next.xy[1] - r.xy[1]) < 0.01 &&
        r.date === next.date &&
        r.source === next.source &&
        next.topCm < r.bottomCm &&
        next.bottomCm > r.topCm,
    );
    if (earlier) {
      if (
        next.material === earlier.material &&
        next.bottomCm === earlier.bottomCm &&
        next.topCm === earlier.topCm &&
        next.waterCm === earlier.waterCm &&
        next.contact === earlier.contact &&
        JSON.stringify(next.review) === JSON.stringify(earlier.review)
      )
        continue;
      throw Error("Overlapping intervals for this location, source and date. Review the depths.");
    }
    combined.push(next);
  }
  if (combined.length > 200) throw Error("This study holds up to 200 intervals.");
  return combined;
}
export function importLogs(text: string, transform: Transform | null, studyKey: string) {
  if (text.length > 400000) throw Error("Choose a JSON file under 400 KB.");
  const file = JSON.parse(text);
  if (!Array.isArray(file?.logs) || file.logs.length > 200) throw Error("Select a field log JSON export.");
  return file.logs.map((record: FieldLog & { lon?: number; lat?: number }) => {
    const { lon, lat } = record;
    if (
      typeof lon === "number" &&
      typeof lat === "number" &&
      transform &&
      Math.abs(lon) <= 180 &&
      Math.abs(lat) <= 90
    )
      return { ...record, xy: transform.toLocal(lon, lat) };
    if (file.localStudy === studyKey && lon == null && lat == null) return record;
    throw Error("Provide WGS84 lon and lat, or import logs from the same local study.");
  });
}
export function exportLogs(logs: FieldLog[], transform: Transform | null, studyKey: string) {
  const mapped = logs.map(({ xy, ...rest }) => {
    if (!transform) return { xy, ...rest };
    const [lon, lat] = transform.toGeo(...xy);
    return { lon, lat, ...rest };
  });
  return JSON.stringify({ version: 1, localStudy: transform ? undefined : studyKey, logs: mapped }, null, 2);
}
export function readLogs(key: string, boundary: Ring) {
  try {
    const raw = localStorage.getItem(key);
    if (raw && raw.length < 400000) return mergeLogs([], JSON.parse(raw), boundary);
  } catch {
    /* Invalid local records are never plotted. */
  }
  return [];
}
async function usgs(endpoint: string, params: Record<string, string>, signal: AbortSignal) {
  const q = new URLSearchParams({ f: "json", ...params });
  const response = await fetch(
    "https://api.waterdata.usgs.gov/ogcapi/v1/collections/" + endpoint + "/items?" + q,
    {
      referrerPolicy: "no-referrer",
      credentials: "omit",
      redirect: "error",
      signal,
    },
  );
  const type = response.headers.get("Content-Type")?.split(";")[0];
  const data = JSON.parse(
    new TextDecoder().decode(
      await boundedBytes(response, 1024 * 1024, type === "application/geo+json" ? type : "application/json"),
    ),
  );
  if (!Array.isArray(data.features) || data.features.length > Number(params.limit))
    throw Error("Unexpected well data.");
  return { features: data.features, more: !!data.links?.some((l: { rel?: string }) => l.rel === "next") };
}
// Only a rounded regional envelope is sent, never the outline, logs or probe.
export async function searchWells(
  transform: Transform,
  boundary: Ring,
  abort: AbortSignal,
): Promise<WellSearch> {
  const origin = center(boundary);
  const [lng, lat] = transform.toGeo(...origin).map((n) => Math.round(n * 100) / 100);
  if (!usSurveyArea([lng, lat, lng, lat])) throw Error("USGS well search covers U.S. locations only.");
  const bbox = [Math.max(-180, lng - 0.04), lat - 0.04, Math.min(180, lng + 0.04), lat + 0.04]
    .map((n) => n.toFixed(2))
    .join(",");
  const signal = AbortSignal.any([abort, AbortSignal.timeout(15500)]);
  const [sites, levels] = await Promise.all([
    usgs("monitoring-locations", { bbox, site_type_code: "GW", limit: "120" }, signal),
    usgs(
      "field-measurements",
      { bbox, parameter_code: "72019", sortby: "-time", limit: "350" },
      signal,
    ).catch(() => null),
  ]);
  const wells: Well[] = [];
  for (const f of sites.features) {
    const p = f?.properties,
      coords = f?.geometry?.coordinates;
    if (p?.site_type_code !== "GW" || !/^USGS-\d{5,20}$/.test(p.id) || !Array.isArray(coords)) continue;
    const [lon, y] = coords;
    if (
      !Number.isFinite(lon) ||
      !Number.isFinite(y) ||
      Math.abs(lon - lng) > 0.041 ||
      Math.abs(y - lat) > 0.041
    )
      continue;
    const [xFt, yFt] = transform.toLocal(lon, y);
    const distanceFt = Math.hypot(xFt - origin[0], yFt - origin[1]);
    if (!Number.isFinite(distanceFt)) continue;
    const well: Well = {
      id: p.id,
      lon,
      lat: y,
      name: String(p.monitoring_location_name || p.id).slice(0, 80),
      distanceFt,
      wellFt:
        Number.isFinite(p.well_constructed_depth) && p.well_constructed_depth >= 0
          ? p.well_constructed_depth
          : null,
    };
    for (const m of levels?.features ?? []) {
      const r = m?.properties;
      if (
        r?.monitoring_location_id !== p.id ||
        r.parameter_code !== "72019" ||
        r.unit_of_measure !== "ft" ||
        r.value == null ||
        !String(r.value).trim() ||
        !Number.isFinite(Number(r.value)) ||
        !Number.isInteger(r.year) ||
        r.reading_type !== "ReferencePrimary"
      )
        continue;
      well.water = {
        depthFt: Number(r.value),
        date:
          String(r.year) +
          (r.month ? "-" + String(r.month).padStart(2, "0") : "") +
          (r.day ? "-" + String(r.day).padStart(2, "0") : ""),
        method: String(r.observing_procedure || "Method unknown").slice(0, 110),
        quality: String(r.approval_status || "Status unknown").slice(0, 30),
      };
      break;
    }
    wells.push(well);
  }
  return {
    wells: wells.sort((a, b) => a.distanceFt - b.distanceFt).slice(0, 8),
    note: [
      !wells.length ? "No wells returned in the search area." : "",
      !levels ? "Water levels unavailable." : levels.more ? "Only the first 350 readings were checked." : "",
      sites.more ? "Only the first 120 sites were checked." : "",
    ]
      .filter(Boolean)
      .join(" "),
  };
}
export function recordsPanel(v: ViewState, offline: boolean, transcription = "") {
  const { sub, transform, probe } = v;
  const geo = v.data.geology;
  const unit = geo && geologyAt(geo, probe);
  const coords = transform?.toGeo(...center(v.site.boundary));
  const inUS = coords && usSurveyArea([...coords, ...coords]);
  const date = new Date();
  const day = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const keys = transform?.toGeo(...probe);
  return `<h3>Field log at the probe</h3>
 <p>${keys ? keys[1].toFixed(6) + ", " + keys[0].toFixed(6) : "Local coordinates · " + probe.map((n) => fmt(n, 1)).join(", ") + " ft"}. Enter measured intervals below the local ground surface.</p>
 <form id="ss-log-form">
 <div class="ls-inputs"><label>Top (cm)<input name="topCm" type="number" step="any" min="0" max="9999" value="0" required></label>
 <label>Bottom (cm)<input name="bottomCm" type="number" step="any" min="0.01" max="10000" required></label></div>
 <label>Material<input name="material" type="text" placeholder="e.g. Red clay with gravel" maxlength="90" required></label>
 <label>Source or borehole ID<input name="source" type="text" maxlength="100" placeholder="e.g. Auger 2, lower field" required></label>
 <label>Observed<input name="date" type="date" value="${day}" required></label>
 <label>Contact at top<select name="contact"><option value="">No contact recorded</option><option value="weathered">Weathered rock</option><option value="hard">Hard rock</option></select></label>
 <label>Water (cm, optional)<input name="waterCm" type="number" min="0" max="10000" step="any"></label>
 <button type="submit" class="ss-save">Add interval</button>
 </form>
 <p role="status" id="ss-log-message">${escape(sub.error)}</p>
 <p>Saved on this device and in offline exports. Your log stays separate from the mapped soil. Only logged depths have observations.</p>
 ${transcription}
 <div class="ls-actions">${btn("ss-import", "Import logs") + btn("ss-export", "Export logs", !sub.logs.length ? "disabled" : "")}</div>
 <input type="file" id="ss-log-file" accept=".json,application/json" hidden>
 <details data-section="log-guide"><summary>Import format</summary><p>JSON with a logs array. Each entry needs lon, lat (WGS84), topCm, bottomCm, material, source and date (YYYY-MM-DD). Optional contact is “weathered” or “hard” at the top only. Optional waterCm records the water level below ground. Up to 200 intervals per study.</p></details>
 ${sub.logs.map((r, i) => `<div class="ss-log">${btn("ss-log:" + i, fmt(r.topCm) + "–" + fmt(r.bottomCm) + " cm · " + r.material)}${btn("ss-remove:" + i, "Remove")}<p>${escape(r.source)} · ${escape(r.date)}${r.contact ? " · " + escape(r.contact) + " contact" : ""}${r.waterCm != null ? " · Water " + fmt(r.waterCm) + " cm" : ""}${r.review ? `<br>Reviewed AI draft · p. ${r.review.page} · ${escape(r.review.evidence)}` : ""}</p></div>`).join("")}
 <h3>Regional geology</h3>
 ${
   unit
     ? rows([
         ["Unit", unit.name],
         ["Scale", unit.scale || "Unknown"],
         ["Material", unit.lithology || "Unknown"],
       ])
     : "<p>No mapped unit at this probe.</p>"
 }
 <p>Regional maps cannot locate a bedrock surface beneath this point. A drilling log can establish a contact where it was drilled.</p>
 ${geo ? btn("mode:geology", "Inspect source maps") : ""}
 ${
   inUS
     ? `<h3>Nearby USGS wells</h3>${btn("mode:groundwater","Open groundwater · wells & aquifers →")}
 <p>Search sends a rounded area around the study center to USGS. Distances are from that center. Well depth and water depth are different measurements. Readings may be historical or estimated.</p>
 ${offline ? "" : btn("ss-wells", sub.wells ? "Refresh nearby wells" : "Look up wells")}
 <div id="ss-wells" aria-live="polite">${sub.wells ? wellList(v, sub.wells) : ""}</div>
 <p><a href="https://www.usgs.gov/tools/geolog-locator" target="_blank" rel="noopener noreferrer">USGS borehole logs</a></p>`
     : ""
 }
 `;
}
function wellList(v: ViewState, result: WellSearch) {
  return (
    `<p>${escape(result.note)}</p>` +
    result.wells
      .map((w) => {
        const dist = v.u.format(w.distanceFt, "ft", 0);
        const water = w.water;
        return `<details data-section="well-${escape(w.id)}"><summary>${escape(w.name)} · ${escape(dist)}${water ? " · " + escape(water.date) : ""}</summary>
   ${rows([
     ["Well depth", w.wellFt == null ? "Unknown" : v.u.format(w.wellFt, "ft", 1)],
     ["Water below ground", water ? v.u.format(water.depthFt, "ft", 2) : "No reading retrieved"],
   ])}
   ${water ? `<p>${escape(water.date)} · ${escape(water.method)} · ${escape(water.quality)}</p>` : ""}
   <p><a href="https://waterdata.usgs.gov/monitoring-location/${encodeURIComponent(w.id)}/" target="_blank" rel="noopener noreferrer">${escape(w.id)} ↗</a></p>
   </details>`;
      })
      .join("")
  );
}
