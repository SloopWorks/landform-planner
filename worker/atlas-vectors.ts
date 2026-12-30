import { readText, SourceTooLarge as TooLarge } from "../shared/providers/response.ts";
import { allowsWbd } from "./providers/remote.ts";
import { sourceFor } from "../shared/sources/atlas.ts";
import { basinRecords, watersheds, type BasinResult, type WatershedResult } from "../shared/evidence/basin.ts";
import { UpstreamStatus } from "./providers/atlas-response.ts";
import { checkAerialError, checkAerialStatus } from "./providers/imagery-http.ts";
import { z } from "zod";
import {
  GeometryLimit,
  geometryReader,
  vectorCoverage,
  type Attributes,
  type VectorRecord,
  type VectorResult,
} from "../shared/providers/atlas-vectors-contract.ts";
import { usSurveyArea, type Bounds } from "../shared/providers/soils-contract.ts";
import type { XY } from "../shared/providers/types.ts";

const usgs = "https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/";
const national = "https://hydro.nationalmap.gov/arcgis/rest/services/";
const cpt =
  "https://ncnhde.natureserve.org/arcgis/rest/services/NC_Public/Biodiversity_and_Wildlife_Habitat_Assessment/MapServer";
type Kind = "line" | "point" | "polygon" | "region";
type Source = [url: string, fields: string, kind: Kind];
// Never request "*" from these services. In particular the parcel service also
// publishes names, addresses and valuations that have no place in the planner.
const sources: Record<string, Source> = {
  usgs3dhp: [
    national + "3DHP_all/MapServer/50",
    "OBJECTID,id3dhp,featuredate,featuretypelabel,gnisidlabel,flowdirectionlabel,streamorder",
    "line",
  ],
  nwi: [
    "https://fwspublicservices.wim.usgs.gov/wetlandsmapservice/rest/services/Wetlands/MapServer/0",
    "OBJECTID,WETLAND_TYPE,ATTRIBUTE",
    "polygon",
  ],
  ncstreams: [
    "https://services.nconemap.gov/secure/rest/services/NC1Map_Hydrography/MapServer/1",
    "objectid,stream_nam,riv_basin,dwq_class",
    "line",
  ],
  crossings: [
    usgs + "stream_crossings/FeatureServer/0",
    "OBJECTID,stream_crossing_id,nhdhr_gnis_stream_name,tiger2020_feature_names,crossing_type",
    "point",
  ],
  parcels: [
    "https://services.gis.nc.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1",
    "objectid",
    "polygon",
  ],
  ecoregions: [
    "https://services.arcgis.com/U7I2hMhPtOeGx0fs/arcgis/rest/services/EPA_Ecoregions_for_Terrestrial_Levels_1234/FeatureServer/3",
    "OBJECTID,US_L4CODE,US_L4NAME,US_L3CODE,US_L3NAME",
    "region",
  ],
  padus: [
    "https://edits.nationalmap.gov/arcgis/rest/services/PAD-US/PAD_US_4_1/MapServer/0",
    "OBJECTID,Des_Tp,Loc_Ds,Unit_Nm,Src_Date,Pub_Access,GAP_Sts",
    "polygon",
  ],
  barriers: [
    "https://services.arcgis.com/QVENGdaPbd4LUkLV/arcgis/rest/services/PUBLIC_Aquatic_Barrier_Prioritization_Dams_Crossings_Indicators_v4.5.0_view/FeatureServer/0",
    "OBJECTID,BarrierType,SARPID,River,Passability,Removed,YearSurveyed",
    "point",
  ],
  hydrobasins: [
    usgs + "Hydrobasins/FeatureServer/0",
    "FID,HYBAS_ID,NEXT_DOWN,SUB_AREA,UP_AREA,PFAF_ID",
    "region",
  ],
};
const wbd: Source = [national + "wbd/MapServer/6", "objectid,huc12,name,tohuc,areasqkm", "region"];

const limit = 200;
const invalid = () => {
  throw new Invalid("Invalid response.");
};
class Invalid extends Error {}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}

async function readService(address: string, signal: AbortSignal, fetcher: typeof fetch, bytes: number) {
  signal.throwIfAborted();
  const response = await fetcher(address, {
    signal,
    cache: "no-store",
    redirect: "manual",
    headers: { Accept: "application/geo+json, application/json" },
  });
  await checkAerialStatus(response, signal, bytes);
  if (!response.body || Number(response.headers.get("content-length")) > bytes) {
    void response.body?.cancel().catch(() => {});
    if (Number(response.headers.get("content-length")) > bytes) throw new TooLarge();
    return invalid();
  }
  const text = await readText(response.body, bytes);
  signal.throwIfAborted();
  const data = object(JSON.parse(text));
  checkAerialError(data);
  if (data.exceededTransferLimit || (data.properties && object(data.properties).exceededTransferLimit))
    throw new TooLarge();
  return data;
}

function knownFields(fields: string, properties: unknown): Attributes {
  const source = object(properties);
  const selected: Attributes = {};
  for (const name of fields.split(",")) {
    const key = name.toLowerCase();
    const value = source[name] ?? source[key] ?? source[name.toUpperCase()] ?? null;
    if (typeof value === "string")
      selected[key] =
        value
          .replace(/[\u0000-\u001f<>]/g, " ")
          .trim()
          .slice(0, 140) || null;
    else if (value === null || (typeof value === "number" && Number.isFinite(value))) selected[key] = value;
    else return invalid();
  }
  if (!Number.isSafeInteger(selected.objectid ?? selected.fid)) return invalid();
  return selected;
}

async function query(
  [url, fields, kind]: Source,
  box: Bounds,
  signal: AbortSignal,
  fetcher: typeof fetch,
): Promise<VectorRecord[]> {
  const params = new URLSearchParams({
    f: "geojson",
    geometryType: "esriGeometryEnvelope",
    geometry: box.join(","),
    spatialRel: "esriSpatialRelIntersects",
    inSR: "4326",
    outSR: "4326",
    outFields: fields,
    geometryPrecision: "8",
    resultRecordCount: String(limit + 1),
    returnGeometry: String(kind !== "region"),
  });
  const data = await readService(
    url + "/query?" + params,
    signal,
    fetcher,
    kind === "region" ? 65536 : 768 * 1024,
  );
  if (data.type !== "FeatureCollection" || !Array.isArray(data.features)) return invalid();
  if (data.features.length > limit) throw new TooLarge();
  const decode = geometryReader(16000);
  return data.features.map((raw) => {
    const feature = object(raw);
    if (feature.type !== "Feature") return invalid();
    const fieldsOnly = knownFields(fields, feature.properties);
    return kind === "region" ? { fields: fieldsOnly } : decode(feature.geometry, fieldsOnly, kind);
  });
}

// NC's public habitat assessment is a classified raster. Query one actual cell
// at the supplied interior point. The raw pixel is a table key, not its rank.
async function identify(
  box: Bounds,
  point: XY,
  signal: AbortSignal,
  fetcher: typeof fetch,
): Promise<VectorRecord[]> {
  const params = new URLSearchParams({
    f: "json",
    geometry: point.join(","),
    geometryType: "esriGeometryPoint",
    imageDisplay: "400,400,96",
    sr: "4326",
    mapExtent: box.join(","),
    returnGeometry: "false",
    tolerance: "0",
    layers: "all:0",
  });
  const { results } = await readService(cpt + "/identify?" + params, signal, fetcher, 16384);
  if (!Array.isArray(results) || results.length > 1) return invalid();
  if (!results.length) return [];
  const attrs = object(object(results[0]).attributes);
  const rank = attrs["Raster.FINAL"];
  if (!/^(?:-1|[0-9]|10)$/.test(String(rank))) return invalid();
  return [{ point, fields: { rank: Number(rank) } }];
}

function refused(err: unknown): err is UpstreamStatus & { status: 403 | 410 } {
  return err instanceof UpstreamStatus && (err.status === 403 || err.status === 410);
}

function retryDeadline(err: unknown) {
  if (!(err instanceof UpstreamStatus) || refused(err)) return;
  return err.retryAt ?? (err.status === 429 ? Date.now() + 60000 : undefined);
}

// A child deadline bounds the supplement independently. The primary stays
// usable if WBD fails or is rate-limited. Caller cancellation still wins.
async function readWbd(
  box: Bounds,
  parent: AbortSignal,
  fetcher: typeof fetch,
  retrieved: string,
  lookup: typeof sourceFor,
): Promise<WatershedResult & { failure?: UpstreamStatus }> {
  const base = { version: 1, part: "wbd" } as const;
  if (!allowsWbd(box, lookup)) {
    return { ...base, wbd: { state: "failed", reason: "unavailable", retrieved } };
  }
  const signal = AbortSignal.any([parent, AbortSignal.timeout(3000)]);
  try {
    const rows = await query(wbd, box, signal, fetcher);
    signal.throwIfAborted();
    const subwatersheds = watersheds.parse(rows.map((r) => r.fields));
    return { ...base, subwatersheds, wbd: { state: subwatersheds.length ? "ready" : "empty", retrieved } };
  } catch (err) {
    // Keep a finished primary when the parent deadline expires while the
    // supplement is still in flight. Caller cancellation is checked on reply.
    if (parent.aborted && parent.reason?.name !== "TimeoutError") throw parent.reason;
    const reason = signal.aborted
      ? "timeout"
      : err instanceof UpstreamStatus && err.status === 429
        ? "throttled"
        : err instanceof TooLarge
          ? "tooLarge"
          : err instanceof Invalid || err instanceof SyntaxError || err instanceof z.ZodError
            ? "invalid"
            : "unavailable";
    const failure = err instanceof UpstreamStatus ? err : undefined;
    return { ...base, wbd: { state: "failed", reason, retrieved, retryAt: retryDeadline(err) }, failure };
  }
}

const decimal = /^-?\d{1,3}(?:\.\d{1,8})?$/;
function error(status: number, message: string) {
  return Response.json({ message }, { status, headers: { "Cache-Control": "no-store" } });
}
export async function handleAtlasVectors(
  request: Request,
  fetcher = globalThis.fetch,
  lookup = sourceFor,
): Promise<Response> {
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
  const { pathname, searchParams } = new URL(request.url);
  const id = /^\/api\/atlas\/vectors\/([a-z0-9]+)$/.exec(pathname)?.[1];
  if (!id || (id !== "nccpt" && !Object.hasOwn(sources, id))) return error(404, "Unknown atlas layer.");
  const retry = id === "hydrobasins" && searchParams.get("part") === "wbd";
  const bounds = searchParams.get("bbox")?.split(",");
  if (
    searchParams.size !== (id === "nccpt" || retry ? 2 : 1) ||
    !bounds ||
    bounds.length !== 4 ||
    !bounds.every((n) => decimal.test(n))
  )
    return error(400, "Invalid study bounds.");
  const box = bounds.map(Number) as Bounds;
  const coverage = vectorCoverage(id, box);
  if (coverage) return error(400, coverage);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(14000)]);
  const retrieved = new Date().toISOString().slice(0, 10);
  const result: VectorResult = { retrieved, records: [] };
  const response = (data: VectorResult | BasinResult | WatershedResult, supplement?: UpstreamStatus) => {
    request.signal.throwIfAborted();
    const headers = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    if (refused(supplement)) headers.set("X-WBD-Status", String(supplement.status));
    else if ("wbd" in data && data.wbd.state === "failed" && data.wbd.retryAt !== undefined)
      headers.set("Retry-After", String(Math.max(1, Math.ceil((data.wbd.retryAt - Date.now()) / 1000))));
    return Response.json(data, { headers });
  };
  try {
    if (id === "nccpt") {
      const sample = searchParams.get("point")?.split(",");
      if (!sample || sample.length !== 2 || !sample.every((n) => decimal.test(n)))
        return error(400, "Missing sample point.");
      const [x, y] = sample.map(Number);
      if (x < box[0] || x > box[2] || y < box[1] || y > box[3])
        return error(400, "Sample point outside study.");
      result.records = await identify(box, [x, y], signal, fetcher);
    } else if (id === "hydrobasins") {
      const us = usSurveyArea(box);
      if (retry) {
        if (!us) return error(400, "WBD only covers US studies.");
        const { failure, ...data } = await readWbd(box, signal, fetcher, retrieved, lookup);
        return response(data, failure);
      }
      const scope = new AbortController();
      const child = AbortSignal.any([signal, scope.signal]);
      try {
        const [records, detail] = await Promise.all([
          query(sources[id], box, child, fetcher)
            .then((rows) => basinRecords.parse(rows))
            .catch((cause: unknown) => {
              // A temporary primary outage must not hide a refusal or longer
              // cooldown from WBD. Its independent deadline still applies.
              if (refused(cause) || request.signal.aborted) throw cause;
              return { cause };
            }),
          us ? readWbd(box, child, fetcher, retrieved, lookup) : undefined,
        ]);
        if ("cause" in records) {
          const failure = detail?.failure;
          if (refused(failure) || (retryDeadline(failure) ?? 0) > (retryDeadline(records.cause) ?? 0))
            throw failure;
          throw records.cause;
        }
        return response({
          version: 1,
          retrieved,
          records,
          wbd: detail?.wbd ?? { state: "outside", retrieved },
          subwatersheds: detail?.subwatersheds,
        }, detail?.failure);
      } finally {
        scope.abort();
      }
    } else {
      result.records = await query(sources[id], box, signal, fetcher);
    }
    return response(result);
  } catch (err) {
    if (err instanceof UpstreamStatus) return err.reply();
    if (err instanceof TooLarge || err instanceof GeometryLimit)
      return error(413, "Too many map features. Choose a smaller study.");
    return error(502, "Map service unavailable.");
  }
}
