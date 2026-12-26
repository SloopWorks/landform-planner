import { riverSource } from "../landscape/soils-river.ts";
import { forwardRasterRange } from "./global-media.mjs";
import { label, measurement, numericId, surveyProfiles } from "./soil-profiles.ts";
import type { Ring, XY } from "../landscape/types.ts";
import {
  fieldScale,
  usSurveyArea,
  type Bounds,
  type HazardData,
  type SurveyData,
} from "../landscape/soils-contract.ts";

const sda = "https://sdmdataaccess.nrcs.usda.gov/tabular/post.rest";
const nfhl = "https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query";
const maxBody = 2 * 1024 * 1024;
type Row = Record<string, unknown>;
type GetJson = (url: string, init?: RequestInit) => Promise<Row>;

class Oversize extends Error {}

function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function boundedJson(response: Response): Promise<Row> {
  if (!response.ok || !response.body || Number(response.headers.get("Content-Length")) > maxBody) {
    await response.body?.cancel().catch(() => {});
    if (response.ok && response.body) throw new Oversize();
    throw new Error("Provider unavailable.");
  }
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let bytes = 0,
    text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBody) {
      await reader.cancel().catch(() => {});
      throw new Oversize();
    }
    text += decoder.decode(value, { stream: true });
  }
  const data: unknown = JSON.parse(text + decoder.decode());
  if (!isRow(data) || data.error) throw new Error("Invalid provider response.");
  return data;
}

// Use fixed templates and numeric IDs only. Never accept SQL, WKT or upstream URLs from clients.
// https://sdmdataaccess.nrcs.usda.gov/documents/AdvancedQueries.html
async function query(fetchJson: GetJson, maxRows: number, sql: string): Promise<Row[]> {
  const data = await fetchJson(sda, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: "SELECT TOP " + (maxRows + 1) + " " + sql, format: "JSON+COLUMNNAME" }),
  });
  if (!Object.keys(data).length) return []; // SDA's empty response
  const rows: unknown = data.Table;
  if (!Array.isArray(rows) || !Array.isArray(rows[0]) || !rows[0].every((k) => typeof k === "string"))
    throw new Error("Missing survey table.");
  const keys: string[] = rows[0];
  if (rows.length - 1 > maxRows) throw new Oversize();
  return rows.slice(1).map((row) => {
    if (!Array.isArray(row) || row.length !== keys.length) throw new Error("Incomplete survey record.");
    return Object.fromEntries(keys.map((key, i) => [key, row[i]]));
  });
}

function position(lon: unknown, lat: unknown): XY {
  if (typeof lon !== "number" || typeof lat !== "number" || !(Math.abs(lon) <= 180 && Math.abs(lat) <= 90))
    throw new Error("Invalid geometry.");
  return [lon, lat];
}

function closed(ring: Ring): Ring {
  const first = ring[0],
    last = ring[ring.length - 1];
  if (ring.length < 4 || first[0] !== last[0] || first[1] !== last[1]) throw new Error("Incomplete ring.");
  return ring;
}

/** SDA returns SQL Server planar WKT. Preserve multipart exteriors and nested hole rings. */
function surveyPolygons(value: unknown): Ring[][] {
  if (typeof value !== "string") throw new Error("Survey shape unavailable.");
  // Intersections that touch only at a corner or along an edge have no mapped area.
  if (/^(?:MULTI)?(?:POINT|LINESTRING)\b/.test(value)) return [];
  const tokens = value.match(/[(),]|[^(),\s]+/g) ?? [];
  let i = 1;
  function group<T>(element: () => T): T[] {
    if (tokens[i++] !== "(") throw new Error("Malformed survey geometry.");
    const values = [element()];
    while (tokens[i] === ",") {
      i++;
      values.push(element());
    }
    if (tokens[i++] !== ")") throw new Error("Malformed survey geometry.");
    return values;
  }
  const ring = () => closed(group(() => position(Number(tokens[i++]), Number(tokens[i++]))));
  const polygon = () => group(ring);
  const result =
    tokens[0] === "POLYGON" ? [polygon()] : tokens[0] === "MULTIPOLYGON" ? group(polygon) : null;
  if (!result || i !== tokens.length) throw new Error("Unsupported survey geometry.");
  return result;
}

function extentWkt([w, s, e, n]: Bounds) {
  return (
    "POLYGON ((" +
    [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
      [w, s],
    ]
      .map(([x, y]) => x.toFixed(6) + " " + y.toFixed(6))
      .join(", ") +
    "))"
  );
}

async function survey(box: Bounds, fetchJson: GetJson): Promise<SurveyData> {
  const wkt = extentWkt(box);
  // Dominant-condition attributes belong to the map unit. Select one representative
  // component for the horizon table, breaking share ties deterministically.
  const rows = await query(
    fetchJson,
    160,
    "m.mukey,m.musym,m.muname,l.areasymbol,sc.saversion,sc.saverest,a.hydgrpdcd,a.drclassdcd," +
      "a.flodfreqdcd,a.wtdepannmin,c.cokey,c.compname,c.comppct_r," +
      "(SELECT MIN(r.resdept_r) FROM corestrictions r WHERE r.cokey=c.cokey) AS rescm " +
      "FROM mapunit m JOIN legend l ON m.lkey=l.lkey JOIN sacatalog sc ON l.areasymbol=sc.areasymbol " +
      "LEFT JOIN muaggatt a ON m.mukey=a.mukey " +
      "OUTER APPLY (SELECT TOP 1 cokey,compname,comppct_r FROM component WHERE mukey=m.mukey ORDER BY comppct_r DESC,cokey) c " +
      "WHERE m.mukey IN (SELECT mukey FROM SDA_Get_Mukey_from_intersection_with_WktWgs84('" +
      wkt +
      "'))",
  );
  if (!rows.length) return { units: [], surveys: [], profilesUnavailable: false };
  const keys = rows.map((r) => numericId(r.mukey));
  const clip = "geometry::STGeomFromText('" + wkt + "',4326)";
  const [shapes, profiles] = await Promise.all([
    query(
      fetchJson,
      600,
      "p.mukey,p.mupolygongeo.STIntersection(" +
        clip +
        ").STAsText() AS wkt " +
        "FROM mupolygon p WHERE p.mukey IN (" +
        keys.join(",") +
        ") AND p.mupolygongeo.STIntersects(" +
        clip +
        ") = 1",
    ),
    surveyProfiles(rows, (limit, sql) => query(fetchJson, limit, sql)),
  ]);
  const byUnit = new Map<string, Ring[][]>();
  let count = 0;
  for (const shape of shapes) {
    const id = numericId(shape.mukey),
      pieces = byUnit.get(id) ?? [];
    for (const polygon of surveyPolygons(shape.wkt)) {
      count += polygon.reduce((n, r) => n + r.length, 0);
      if (count > 40000) throw new Oversize();
      pieces.push(polygon);
    }
    byUnit.set(id, pieces);
  }
  const surveys = new Set<string>();
  const units = rows.flatMap((r, i) => {
    const polygons = byUnit.get(keys[i]);
    if (!polygons?.length) return [];
    const survey = label(r.areasymbol),
      version = label(r.saversion),
      date = label(r.saverest)?.split(" ")[0];
    if (survey) surveys.add([survey, version ? "v" + version : "", date].filter(Boolean).join(" "));
    return [
      {
        polygons,
        symbol: label(r.musym) ?? keys[i],
        name: label(r.muname) ?? "Unspecified soil",
        hsg: label(r.hydgrpdcd),
        drainage: label(r.drclassdcd),
        flooding: label(r.flodfreqdcd),
        waterTableCm: measurement(r.wtdepannmin),
        component: label(r.compname),
        share: measurement(r.comppct_r),
        restrictionCm: measurement(r.rescm),
        key: keys[i],
        components: profiles.byUnit.get(keys[i]),
        horizons: profiles.grouped?.get(String(r.cokey)) ?? [],
      },
    ];
  });
  return {
    units,
    surveys: [...surveys],
    profilesUnavailable: profiles.grouped === null,
    detailsUnavailable: profiles.detailsUnavailable,
  };
}

async function floodHazards(box: Bounds, fetchJson: GetJson): Promise<HazardData> {
  // Limit results to mapped special hazard areas and the 0.2% annual-chance zone.
  // Empty features must never be interpreted as absence of flood risk.
  const params = new URLSearchParams({
    f: "geojson",
    geometry: box.join(","),
    geometryType: "esriGeometryEnvelope",
    spatialRel: "esriSpatialRelIntersects",
    inSR: "4326",
    outSR: "4326",
    where: "SFHA_TF='T' OR ZONE_SUBTY LIKE '0.2 PCT%'",
    outFields: "FLD_ZONE,ZONE_SUBTY,SFHA_TF",
    geometryPrecision: "6",
    maxAllowableOffset: "0.00001",
    resultRecordCount: "151",
  });
  // The public NFHL service rejects requests without a User-Agent. Workers omit it by default.
  const data = await fetchJson(nfhl + "?" + params, {
    headers: { "User-Agent": "LandformPlanner/1.0 (geospatial flood screening)" },
  });
  if (!Array.isArray(data.features)) throw new Error("Missing flood features.");
  if (
    data.exceededTransferLimit ||
    (isRow(data.properties) && data.properties.exceededTransferLimit) ||
    data.features.length > 150
  )
    throw new Oversize();
  let points = 0;
  return data.features.map((f) => {
    const g = f?.geometry,
      zone = label(f?.properties?.FLD_ZONE);
    if (!zone || !(g?.type === "Polygon" || g?.type === "MultiPolygon"))
      throw new Error("Invalid flood zone.");
    const polygons = (g.type === "MultiPolygon" ? g.coordinates : [g.coordinates]).map(
      (polygon: unknown) => {
        if (!Array.isArray(polygon) || !polygon.length) throw new Error("Invalid flood polygon.");
        return polygon.map((r) => {
          if (!Array.isArray(r)) throw new Error("Missing flood boundary.");
          points += r.length;
          if (points > 50000) throw new Oversize();
          return closed(r.map((p) => position(p[0], p[1])));
        });
      },
    );
    const detail =
      label(f.properties.ZONE_SUBTY) ??
      (f.properties.SFHA_TF === "T" ? "Special flood hazard area" : undefined);
    return { zone, detail, polygons };
  });
}

function error(message: string, status: number) {
  return Response.json({ message }, { status, headers: { "Cache-Control": "no-store" } });
}

function parseBox(params: URLSearchParams): Bounds | null {
  if (params.size !== 1) return null;
  const parts = (params.get("bbox") ?? "").split(",");
  if (parts.length !== 4 || !parts.every((v) => /^-?\d{1,3}(?:\.\d{1,8})?$/.test(v))) return null;
  const box = parts.map((x) => Number(Number(x).toFixed(6))) as Bounds;
  return fieldScale(box) && usSurveyArea(box) ? box : null;
}

export async function handleSoils(request: Request, fetcher = globalThis.fetch): Promise<Response> {
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
  const url = new URL(request.url);
  const river = !url.search && /^\/api\/soils\/river\/([1-9]\d{0,2})$/.exec(url.pathname);
  const source = river && riverSource(Number(river[1]));
  if (source) return forwardRasterRange(request, source, fetcher);
  const isSoil = url.pathname === "/api/soils/ssurgo";
  if (!isSoil && url.pathname !== "/api/soils/fema") return error("Unknown survey.", 404);
  const box = parseBox(url.searchParams);
  if (!box) return error("Select a smaller U.S. study area.", 400);
  const cache = (globalThis.caches as (CacheStorage & { default?: Cache }) | undefined)?.default;
  url.search = new URLSearchParams({ bbox: box.join(","), version: isSoil ? "2" : "1" }).toString();
  const cacheKey = new Request(url);
  const hit = await cache?.match(cacheKey).catch(() => undefined);
  if (hit) return hit;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(13500)]);
  // workerd accepts "manual" and "follow". Reject 3xx in boundedJson without following them.
  const fetchJson: GetJson = async (path, init) =>
    boundedJson(await fetcher(path, { ...init, redirect: "manual", signal }));
  try {
    const data = isSoil ? await survey(box, fetchJson) : await floodHazards(box, fetchJson);
    signal.throwIfAborted();
    const cacheable = Array.isArray(data)
      ? data.length > 0
      : data.units.length > 0 && !data.profilesUnavailable && !data.detailsUnavailable;
    const response = Response.json(data, {
      headers: {
        "Cache-Control": cacheable ? "public, max-age=1800" : "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
    if (cache && cacheable) await cache.put(cacheKey, response.clone()).catch(() => {});
    return response;
  } catch (err) {
    return err instanceof Oversize
      ? error("The survey is too dense. Try a smaller study area.", 413)
      : error("The survey service is unavailable.", 502);
  }
}
