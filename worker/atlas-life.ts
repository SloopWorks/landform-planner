import { readBytes } from "../shared/providers/response.ts";
import { retryAfter } from "../shared/evidence/transport.ts";
import { fieldScale, usSurveyArea, type Bounds } from "../shared/providers/soils-contract.ts";
import { lifeRegion } from "../shared/providers/atlas-life-region.ts";
import type { AtlasLayer } from "../shared/providers/atlas-contract.ts";
import type { XY } from "../shared/providers/types.ts";
import { UpstreamStatus } from "./providers/atlas-response.ts";
import { checkAerialError, checkAerialStatus } from "./providers/imagery-http.ts";

const gbifEndpoint = "https://api.gbif.org/v1/occurrence/search";
const beeLab = "f519367d-6b9d-411c-b319-99424741e7de";
const inat = "50c9509d-22c7-4a22-a47d-8c48425ef4a7";
const ebird = "4fa7b334-ce0d-4e88-aaae-2e0c138d049e";
const npn = "https://services.usanpn.org/npn_portal/";
const weedView =
  "https://services2.arcgis.com/PYn6bWCjT6bhw1z3/arcgis/rest/services/EDDMapSPoints_view/FeatureServer/0/query";
const evt =
  "https://lfps.usgs.gov/arcgis/rest/services/Landfire_LF2024/LF2024_EVT_CONUS/ImageServer/exportImage";
const soils = "https://sdmdataaccess.nrcs.usda.gov/tabular/post.rest";
const dates = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const report = (label: string, values: (number | null)[], unit = "records") => ({ label, dates, values, unit });
const fmt = (n: number) => n.toLocaleString("en-US");
const fetched = () => new Date().toISOString().slice(0, 10);
const scope = ([w, s, e, n]: Bounds) =>
  "Cell " + [w, s].join(", ") + " to " + [e, n].join(", ") + " (lon, lat).";
type Row = Record<string, unknown>;
function check(condition: unknown): asserts condition {
  if (!condition) throw Error("Incomplete source data.");
}
function row(v: unknown): Row {
  check(v && typeof v === "object" && !Array.isArray(v));
  return v as Row;
}
function array(v: unknown): unknown[] {
  check(Array.isArray(v));
  return v;
}
function label(v: unknown): string {
  check(typeof v === "string" && v.length > 0 && v.length <= 200);
  return v;
}
function integer(v: unknown): number {
  check(typeof v === "number" && Number.isSafeInteger(v) && v >= 0);
  return v;
}

class RateLimit extends Error {
  status: 429 | 503;
  retryAfter: string;
  constructor(status: 429 | 503, delay: string) {
    super("Provider rate limit");
    this.status = status;
    this.retryAfter = delay;
  }
}

async function bounded(url: string, signal: AbortSignal, limit: number, init: RequestInit = {}) {
  signal.throwIfAborted();
  const r = await fetch(url, { ...init, signal, cache: "no-store", redirect: "manual" });
  const arcgis = url.startsWith(evt + "?") || url.startsWith(weedView + "?");
  if (arcgis) await checkAerialStatus(r, signal, limit, "access");
  const inspectError = arcgis || url === soils;
  if ([401, 403, 410].includes(r.status) ||
      (inspectError && !r.ok && (r.status === 429 || r.headers.has("Retry-After"))))
    throw new UpstreamStatus(r);
  if (!r.ok || !r.body || Number(r.headers.get("content-length")) > limit) {
    void r.body?.cancel().catch(() => {});
    const hint = r.headers.get("Retry-After");
    const delay = hint && retryAfter(hint) !== undefined ? hint : null;
    if (r.status === 429) throw new RateLimit(429, delay ?? "60");
    if (r.status >= 500 && delay) throw new RateLimit(503, delay);
    throw Error("Source unavailable.");
  }
  return { bytes: await readBytes(r.body, limit), response: r, inspectError };
}
async function json(url: string, signal: AbortSignal, limit = 64000, init?: RequestInit): Promise<unknown> {
  const { bytes, response, inspectError } = await bounded(url, signal, limit, init);
  const data: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (inspectError) checkAerialError(data, response);
  return data;
}

// No individual occurrences, observer fields, media, dates or points enter this path.
async function occurrences(box: Bounds, id: string, signal: AbortSignal, filter?: [string, string]) {
  const [w, s, e, n] = box;
  const bees = id === "bees";
  const params = new URLSearchParams({
    decimalLatitude: s + "," + n,
    decimalLongitude: w + "," + e,
    year: bees ? "2000,2025" : "2021,2025",
    hasCoordinate: "true",
    hasGeospatialIssue: "false",
    occurrenceStatus: bees ? "DETECTED" : "PRESENT",
    limit: "0",
    facetLimit: "16",
  });
  if (id === "inat") params.set("datasetKey", inat);
  if (bees) {
    params.set("datasetKey", beeLab);
    // Bee Lab also includes non-bees. Restrict to Halictidae, Apidae, Andrenidae,
    // Megachilidae and Colletidae using the GBIF backbone family keys.
    for (const key of ["7908", "4334", "7901", "7911", "7905"]) params.append("familyKey", key);
  }
  if (filter) params.set(...filter);
  for (const f of ["month", "datasetKey", "basisOfRecord", "license", "classKey", "year"])
    params.append("facet", f);
  if (!filter && !bees) params.append("facet", "coordinateUncertaintyInMeters");
  const data = row(await json(gbifEndpoint + "?" + params, signal));
  check(data.limit === 0 && array(data.results).length === 0);
  const count = integer(data.count);
  const facets = new Map<string, Map<string, number>>();
  for (const item of array(data.facets)) {
    const field = row(item);
    const bins = new Map<string, number>();
    for (const v of array(field.counts)) {
      const b = row(v),
        key = label(b.name);
      check(!bins.has(key));
      bins.set(key, integer(b.count));
    }
    facets.set(label(field.field), bins);
  }
  const field = (key: string) => {
    const f = facets.get(key);
    check(f);
    return f;
  };
  const months = field("MONTH");
  check(
    [...months.keys()].every((k) => /^([1-9]|1[012])$/.test(k)) &&
      [...months.values()].reduce((a, b) => a + b, 0) <= count,
  );
  const metric = (key: string, name: string) => field(key).get(name);
  const values = dates.map((_, i) => months.get(String(i + 1)) ?? null);
  return { values, count, metric, field };
}

// A short fixed list of common species only. Calls for the Transou demonstration
// are made by the refresh script, never by the public endpoint.
export async function transouSpecies(signal: AbortSignal) {
  const species = [
    ["2490384", "Northern cardinal"],
    ["2493801", "Carolina wren"],
    ["1938016", "Eastern tiger swallowtail"],
    ["4302510", "Common whitetail"],
    ["2422872", "American toad"],
    ["2440965", "White-tailed deer"],
    ["2891774", "Orange jewelweed"],
    ["5289808", "Japanese stiltgrass"],
  ];
  const series = [];
  for (const [key, name] of species) {
    const data = await occurrences(lifeRegion("gbif", [-80.36, 36.17]), "gbif", signal, ["speciesKey", key]);
    if (data.count) series.push(report(name, data.values));
  }
  return series;
}

async function calendar(id: string, box: Bounds, signal: AbortSignal, headers: Headers): Promise<AtlasLayer> {
  const bees = id === "bees";
  const data = await occurrences(box, id, signal);
  const metrics: [string, string][] = [];
  const date = (bees ? "2000–2025" : "2021–2025") + " · retrieved " + fetched();
  const series = [
    report(bees ? "Bee specimens" : id === "inat" ? "Research grade" : "All groups", data.values),
  ];
  const classes = [
    ["classKey", "212", "Birds"],
    ["classKey", "216", "Insects"],
    ["classKey", "131", "Amphibians"],
    ["classKey", "359", "Mammals"],
    ["kingdomKey", "6", "Plants"],
  ];
  const n = data.count;
  let credit = "GBIF.org and contributing datasets";
  let summary = fmt(n) + " regional records.";
  let note =
    "Counts reflect reporting effort. Locations may be generalized. Blank months lack reports. No site sightings or population estimates.";
  if (bees) {
    credit = "USGS Bee Lab via GBIF · doi.org/10.15468/6autvb";
    summary = fmt(n) + " records in a 2° regional cell across the five families searched.";
    note =
      "The lab samples selected sites and dates. Trap effort varies. Keep this GBIF subset separate from nearby reports.";
    if (n)
      metrics.push([
        "Sample years",
        [...data.field("YEAR").keys()].sort().join(", ") + (data.field("YEAR").size === 16 ? " (top 16)" : ""),
      ]);
  } else {
    if (id === "inat") {
      credit = "iNaturalist research-grade observations via GBIF";
      summary = fmt(n) + " research-grade records already included in the GBIF search.";
    }
    if (n) {
      const birds = data.metric("CLASS_KEY", "212");
      if (birds) metrics.push(["Bird records", fmt(birds) + " · " + ((100 * birds) / n).toFixed(1) + "%"]);
      if (id === "gbif") {
        for (const [key, name] of [
          [ebird, "eBird records"],
          [inat, "iNaturalist records"],
        ]) {
          const value = data.metric("DATASET_KEY", key);
          if (value) metrics.push([name, fmt(value)]);
        }
        note += " Includes partner feeds where available. Never add iNaturalist or eBird totals.";
      }
      // This facet is limited to the most frequent uncertainty bins. It can
      // establish a lower bound only, never the precision of the remainder.
      let coarse = 0;
      for (const [meters, count] of data.field("COORDINATE_UNCERTAINTY_IN_METERS")) {
        if (Number(meters) >= 1000) coarse += count;
      }
      if (coarse) metrics.push(["Location uncertainty ≥ 1 km", "At least " + fmt(coarse) + " records"]);
      // Keep one GBIF request in flight. If the provider asks us to back
      // off, retain the all-groups calendar and stop requesting optional rows.
      for (const [k, key, title] of classes) {
        if (k !== "kingdomKey" && !data.metric("CLASS_KEY", key)) continue;
        try {
          const sub = await occurrences(box, id, signal, [k, key]);
          if (sub.count) series.push(report(title, sub.values));
        } catch (e) {
          if (!(e instanceof RateLimit)) throw e;
          headers.set("Retry-After", e.retryAfter);
          note += " GBIF limited requests. Some group rows are unavailable. Retry later.";
          break;
        }
      }
    }
  }
  if (n) {
    const show = (key: string) =>
      [...data.field(key).keys()]
        .map((k) => k.replaceAll("_", " ").replace("4 0", "4.0").replace("1 0", "1.0"))
        .join(", ");
    metrics.push(
      ["Record basis", show("BASIS_OF_RECORD").toLowerCase() || "Unknown"],
      ["Source licenses", show("LICENSE") || "Unknown"],
    );
  }
  return {
    id,
    scope: "regional",
    evidence: "observed",
    credit,
    date,
    summary,
    note: note + " " + scope(box),
    metrics,
    series: n ? series : [],
    empty: !n,
  };
}

function polygon([w, s, e, n]: Bounds) {
  return (
    "POLYGON((" +
    [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
      [w, s],
    ]
      .map((p) => p.join(" "))
      .join(",") +
    "))"
  );
}

async function ecological(box: Bounds, signal: AbortSignal): Promise<AtlasLayer> {
  // Box fields have passed the numeric fieldScale gate. No user SQL or arbitrary WKT.
  const query =
    "SELECT DISTINCT TOP 13 e.ecoclassid, e.ecoclassname, e.ecositestatus, c.compname FROM component c JOIN coecoclass e ON c.cokey=e.cokey WHERE c.majcompflag='Yes' AND e.ecoclassid IS NOT NULL AND c.mukey IN (SELECT mukey FROM SDA_Get_Mukey_from_intersection_with_WktWgs84('" +
    polygon(box) +
    "')) ORDER BY e.ecoclassid,c.compname";
  const result = row(
    await json(soils, signal, 64000, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, format: "JSON+COLUMNNAME" }),
    }),
  );
  const table = Object.keys(result).length ? array(result.Table) : [];
  check(!Object.keys(result).length || table.length > 0);
  if (table.length) check(array(table[0]).join(",") === "ecoclassid,ecoclassname,ecositestatus,compname");
  const metrics: [string, string][] = table.slice(1, 13).map((item) => {
    const a = array(item);
    return [
      label(a[0]) + " · " + label(a[3]),
      (a[1] ? label(a[1]) : "Name unavailable") + " · " + (a[2] ? label(a[2]) : "Status unknown"),
    ];
  });
  return {
    id: "edit",
    date: "Retrieved " + fetched(),
    evidence: "reference",
    scope: "nearby",
    credit: "USDA NRCS · SSURGO Soil Data Access",
    summary: metrics.length
      ? "Ecological site links for major soil components in the study envelope."
      : "No ecological site links returned for major soil components.",
    note:
      (table.length > 13 ? "Showing 12 links. " : "") +
      "Check the ID and description status in EDIT. A component may occur elsewhere in the map unit. Survey links do not identify present vegetation.",
    metrics,
    empty: !metrics.length,
  };
}

async function invasives(box: Bounds, signal: AbortSignal): Promise<AtlasLayer> {
  const params = new URLSearchParams({
    geometry: box.join(","),
    geometryType: "esriGeometryEnvelope",
    inSR: "4326",
    returnGeometry: "false",
    f: "json",
    where: "year BETWEEN 2021 AND 2025",
    outStatistics: JSON.stringify([
      { statisticType: "count", onStatisticField: "OBJECTID_1", outStatisticFieldName: "reports" },
    ]),
    groupByFieldsForStatistics: "SUB_name,Scientific_Name",
    orderByFields: "reports DESC,Scientific_Name ASC",
    resultRecordCount: "8",
  });
  const data = row(await json(weedView + "?" + params, signal));
  const metrics: [string, string][] = array(data.features)
    .slice(0, 8)
    .map((item) => {
      const a = row(row(item).attributes);
      return [
        label(a.SUB_name || a.Scientific_Name),
        fmt(integer(a.reports)) + " reports" + (a.Scientific_Name ? " · " + label(a.Scientific_Name) : ""),
      ];
    });
  return {
    id: "eddmaps",
    scope: "regional",
    evidence: "observed",
    date: "2021–2025 · retrieved " + fetched(),
    credit: "University of Georgia · EDDMapS public GIS view",
    summary: metrics.length
      ? "Regional invasive species to check on a field walk."
      : "No matching public EDDMapS reports.",
    note:
      "Up to eight leading groups. The public view omits verification status. Confirm identification and local presence before planning control. " +
      scope(box),
    metrics,
    empty: !metrics.length,
  };
}

async function flowers(box: Bounds, signal: AbortSignal): Promise<AtlasLayer> {
  const result = array(
    await json(
      npn + "stations/getStationsByLocation.json?" + new URLSearchParams({ wkt: polygon(box) }),
      signal,
      100000,
    ),
  );
  const [w, s, e, n] = box;
  const stations = new Set(
    result.map((item) => {
      const st = row(item);
      check(
        typeof st.longitude === "number" &&
          typeof st.latitude === "number" &&
          st.longitude >= w &&
          st.longitude <= e &&
          st.latitude >= s &&
          st.latitude <= n,
      );
      return integer(st.station_id);
    }),
  );
  check(stations.size <= 96);
  const params = new URLSearchParams({
    request_src: "landform_planner",
    start_date: "2021-01-01",
    end_date: "2025-12-31",
    phenophase_id: "501",
  });
  [...stations].forEach((key, i) => params.set("station_id[" + i + "]", String(key)));
  const observations = stations.size
    ? array(await json(npn + "observations/getObservations.json?" + params, signal, 1900000))
    : [];
  const known = dates.map(() => 0),
    yes = dates.map(() => 0),
    ids = new Set<number>();
  for (const item of observations) {
    const o = row(item),
      date = label(o.observation_date);
    check(
      o.phenophase_id === 501 &&
        o.kingdom === "Plantae" &&
        stations.has(integer(o.site_id)) &&
        /^202[1-5]-(0[1-9]|1[0-2])-\d\d$/.test(date),
    );
    const id = integer(o.observation_id);
    if (ids.has(id) || !(o.phenophase_status === 0 || o.phenophase_status === 1)) continue;
    ids.add(id);
    const month = Number(date.slice(5, 7)) - 1;
    known[month]++;
    yes[month] += o.phenophase_status;
  }
  const total = yes.reduce((sum, v) => sum + v, 0);
  return {
    id: "phenology",
    scope: "regional",
    evidence: "observed",
    date: "2021–2025 · retrieved " + fetched(),
    credit: "USA National Phenology Network and Nature’s Notebook participants · Status and Intensity",
    summary: ids.size
      ? fmt(total) + " of " + fmt(ids.size) + " regional plant checks recorded open flowers."
      : "No usable open-flower checks in the reporting cell.",
    note:
      "All monitored plants combined. Each check is one plant on a visit. Zero means checked without flowers. Blanks mean no yes/no checks. " +
      scope(box),
    series: ids.size
      ? [
          report(
            "Open flowers",
            yes.map((v, i) => (known[i] ? v : null)),
            "checks",
          ),
          report(
            "Yes or no",
            known.map((v) => v || null),
            "checks",
          ),
        ]
      : [],
    empty: !ids.size,
  };
}

function error(status: number, delay?: string) {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (delay) headers.set("Retry-After", delay);
  const message = status === 400 ? "Invalid atlas request."
    : status === 429 ? "The provider is temporarily limiting requests. Retry later."
    : "Life data unavailable.";
  return Response.json({ message }, { status, headers });
}
function numbers(s: string | null, n: number) {
  if (!s || s.length > 80 || !s.split(",").every((x) => /^-?\d{1,3}(\.\d{1,8})?$/.test(x))) return null;
  const a = s.split(",").map(Number);
  return a.length === n ? a : null;
}
export async function handleAtlasLife(request: Request): Promise<Response> {
  if (request.method !== "GET") return error(405);
  const { pathname, searchParams: q } = new URL(request.url);
  const id = pathname.match(/^\/api\/atlas\/life\/(gbif|inat|bees|phenology|edit|eddmaps|landfire)$/)?.[1];
  if (!id) return error(404);
  const keys = id === "edit" ? ["box"] : id === "landfire" ? ["box", "size"] : ["cell"];
  if ([...q].length !== keys.length || !keys.every((k) => q.has(k))) return error(400);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(13000)]);
  const headers = new Headers({ "Cache-Control": "no-store" });
  try {
    let layer: AtlasLayer;
    if (id === "edit" || id === "landfire") {
      const b = numbers(q.get("box"), 4) as Bounds | null;
      if (!b || !fieldScale(b) || !usSurveyArea(b)) return error(400);
      if (id === "landfire") {
        const dim = numbers(q.get("size"), 2);
        if (!dim || !dim.every((x) => Number.isInteger(x) && x >= 1 && x <= 256)) return error(400);
        const params = new URLSearchParams({
          bbox: b.join(","),
          size: dim.join(","),
          bboxSR: "4326",
          imageSR: "4326",
          format: "tiff",
          pixelType: "S16",
          interpolation: "RSP_NearestNeighbor",
          f: "image",
          adjustAspectRatio: "false",
        });
        const { bytes, response } = await bounded(evt + "?" + params, signal, 512000);
        const tiff = bytes.length > 8 &&
          ((bytes[0] === 73 && bytes[1] === 73 && bytes[2] === 42 && bytes[3] === 0) ||
            (bytes[0] === 77 && bytes[1] === 77 && bytes[2] === 0 && bytes[3] === 42));
        if (!tiff) {
          checkAerialError(JSON.parse(new TextDecoder().decode(bytes)), response);
          return error(503);
        }
        headers.set("Content-Type", "image/tiff");
        return new Response(bytes, { headers });
      }
      layer = await ecological(b, signal);
    } else {
      const p = numbers(q.get("cell"), 2) as XY | null;
      if (!p || Math.abs(p[0]) > 180 || Math.abs(p[1]) > 90) return error(400);
      const box = lifeRegion(id, p);
      if (id === "phenology" && !usSurveyArea(box)) return error(400);
      layer =
        id === "eddmaps"
          ? await invasives(box, signal)
          : id === "phenology"
            ? await flowers(box, signal)
            : await calendar(id, box, signal, headers);
    }
    return Response.json(layer, { headers });
  } catch (e) {
    if (e instanceof UpstreamStatus) return e.reply();
    if (e instanceof RateLimit) return error(e.status, e.retryAfter);
    return error(503);
  }
}
