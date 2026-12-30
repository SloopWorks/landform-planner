import { boundedBytes } from "../shared/providers/response.ts";
import { annualYears } from "../shared/sources/atlas.ts";
import { sceneDate } from "../shared/evidence/hls.ts";
import { hlsHeaders } from "../shared/evidence/hls-grid.ts";
import { hlsUtc, nativeHlsItem, nativeHlsPath } from "./providers/hls.ts";
import { annualHeaders, readAnnualProof } from "../shared/evidence/annual.ts";
import { checkAerialError, checkAerialStatus } from "./providers/imagery-http.ts";
import { UpstreamStatus } from "./providers/atlas-response.ts";
import { forwardRasterRange } from "./global-media.mjs";

const cdl = "https://pdi.scinet.usda.gov/image/rest/services/CDL_WM/ImageServer";
const nlcd = "https://di-nlcd.img.arcgis.com/arcgis/rest/services/USA_NLCD_Annual_LandCover/ImageServer";
const pc = "https://planetarycomputer.microsoft.com/api";
const fields =
  "https://s3.us-west-2.amazonaws.com/us-west-2.opendata.source.coop/fiboa/us-usda-cropland/us_usda_cropland.pmtiles";
const jrc =
  "https://s3.waw4-1.cloudferro.com/swift/v1/global-surface-water/download2024/Aggregated/VER1-5/occurrence/occurrence_";
const rap = "https://us-central1-rap-data-365417.cloudfunctions.net/production16dayV3";
const reject = (status = 400) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

function dimensions(box: number[], m: number) {
  const [w, s, e, n] = box;
  const x = (e - w) * 111320 * Math.cos(((s + n) * Math.PI) / 360),
    y = (n - s) * 111320;
  const step = Math.max(m, x / 192, y / 192);
  return [Math.max(2, Math.ceil(x / step)), Math.max(2, Math.ceil(y / step))];
}

const cropPath = /^\/api\/atlas\/crops\/(hls-native|[a-z]+)(?:\/([\w.-]+))?$/;

function cropWindow(kind: string, key: string | undefined, params: URLSearchParams) {
  if (kind === "hls-native" && !sceneDate(key)) return;
  const raw = params.get("bbox") ?? "";
  if (params.size !== 1 || !/^-?\d{1,3}(?:\.\d{1,8})?(?:,-?\d{1,3}(?:\.\d{1,8})?){3}$/.test(raw))
    return;
  const box = raw.split(",").map(Number),
    [w, s, e, n] = box;
  if (w < -180 || e > 180 || s < -90 || n > 90 || w >= e || s >= n || e - w > 0.5 || n - s > 0.35)
    return;
  return { raw, box };
}

function visualReference() {
  return new Response(null, { status: 422, headers: { ...headers, "X-Landform-HLS-Reference": "visual" } });
}

// Apply the native reader's request checks before offering a same-scene preview.
export function hostedHlsReference(url: URL) {
  const path = cropPath.exec(url.pathname);
  return path?.[1] === "hls-native" && cropWindow(path[1], path[2], url.searchParams) ? visualReference() : reject();
}

export async function handleAtlasCrops(request: Request, fetcher = globalThis.fetch): Promise<Response> {
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
  const { pathname, searchParams: params } = new URL(request.url);
  const path = cropPath.exec(pathname);
  if (!path) return reject(404);
  const [, kind, key] = path;
  if (kind === "jrc" || kind === "csb") {
    if (params.size) return reject();
    let source = fields;
    if (kind === "jrc") {
      const tile = /^(\d{0,2}0)([WE])_(\d?0)([NS])$/.exec(key);
      if (!tile || +tile[1] > (tile[2] === "W" ? 180 : 170) || +tile[3] > (tile[4] === "N" ? 90 : 80))
        return reject();
      source = jrc + key + "_v1_5_2024.tif";
    } else if (key) return reject();
    const range = /^bytes=(\d{1,10})-(\d{1,10})$/.exec(request.headers.get("Range") ?? "");
    if (!range || +range[2] - +range[1] >= 1024 * 1024) return reject(416);
    const result = await forwardRasterRange(request, source, fetcher);
    if (kind === "jrc" || result.status !== 206) return result;
    const h = new Headers(result.headers);
    h.set("Content-Type", "application/octet-stream");
    return new Response(result.body, { status: 206, headers: h });
  }
  const window = cropWindow(kind, key, params);
  if (!window) return reject();
  const { raw, box } = window;
  const [w, s, e, n] = box;
  if (["cdl", "nlcd", "rap"].includes(kind) && (w < -126 || e > -65 || s < 23 || n > 51)) return reject();
  const arcgis = kind === "cdl" || kind === "nlcd";
  const year = /^\d{4}$/.test(key) ? +key : 0;
  const bbox = box.join(",");
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(20000)]);
  const load = async (url: string, init?: RequestInit, limit = 600000, media?: RegExp) => {
    signal.throwIfAborted();
    const response = await fetcher(url, { ...init, signal, cache: "no-store", redirect: "manual" });
    if (arcgis) await checkAerialStatus(response, signal, limit, "access");
    if (response.status !== 200 || (media && (response.redirected || response.headers.has("Retry-After"))))
      throw new UpstreamStatus(response);
    if (media && !media.test(response.headers.get("Content-Type") ?? "")) {
      void response.body?.cancel().catch(() => {});
      throw Error("Unexpected media type.");
    }
    const bytes = await boundedBytes(response, limit);
    signal.throwIfAborted();
    return { bytes, response };
  };
  const read = async (url: string, init?: RequestInit) =>
    JSON.parse(new TextDecoder().decode((await load(url, init, 256000)).bytes));
  try {
    let source: string;
    let identity: Record<string, string> = {};
    if (kind === "radar" && !key) {
      const q = new URLSearchParams({
        short_name: "OPERA_L3_DSWX-S1_V1",
        bounding_box: bbox,
        page_size: "18",
        sort_key: "-start_date",
      });
      const data = await read("https://cmr.earthdata.nasa.gov/search/granules.json?" + q);
      const dates: string[] = data.feed.entry.map((entry: { time_start: string }) =>
        entry.time_start.slice(0, 10),
      );
      if (!dates.every((d) => /^20\d{2}-\d{2}-\d{2}$/.test(d))) return reject(502);
      return Response.json([...new Set(dates)].slice(0, 8), { headers });
    } else if (kind === "opera" && /^20\d{2}-\d{2}-\d{2}$/.test(key) && key >= "2023-12-15") {
      const [width, height] = dimensions(box, 31.25);
      const q = new URLSearchParams({
        request: "GetMap",
        service: "WMS",
        version: "1.1.1",
        layers: "OPERA_L3_Dynamic_Surface_Water_Extent-Sentinel-1",
        styles: "",
        srs: "EPSG:4326",
        format: "image/tiff",
        time: key,
        width: String(width),
        height: String(height),
        bbox,
      });
      source = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?" + q;
    } else if (kind === "worldcereal" && !key) {
      // WMS 1.3.0 with EPSG:4326 takes latitude first. Only the annual
      // temporary-crop classification has a verified public palette here.
      const [width, height] = dimensions(box, 10);
      const q = new URLSearchParams({
        service: "WMS",
        version: "1.3.0",
        layers: "esa-worldcereal-temporarycrops-10m-2021-v1_classification",
        crs: "EPSG:4326",
        styles: "",
        bbox: [s, w, n, e].join(","),
        width: String(width),
        height: String(height),
        format: "image/tiff; application=geotiff",
        time: "2021-01-01",
        request: "GetMap",
        transparent: "true",
      });
      source = "https://titiler.terrascope.be/wms?" + q;
    } else if (arcgis) {
      if (year < (kind === "cdl" ? 2008 : annualYears.first) || year > annualYears.last) return reject();
      const size = dimensions(box, kind === "cdl" && year >= 2024 ? 10 : 30);
      const q = new URLSearchParams({
        bbox,
        bboxSR: "4326",
        imageSR: "4326",
        size: size.join(","),
        interpolation: "RSP_NearestNeighbor",
        adjustAspectRatio: "false",
        mosaicRule: JSON.stringify({ where: "Year=" + year }),
        renderingRule: '{"rasterFunction":"None"}',
        f: "image",
        format: "tiff",
      });
      if (kind === "nlcd") {
        // Keep geometry out of the catalog request. Export only one TIFF.
        const metadata = new URLSearchParams({
          where: "Year=" + year + " AND Category=1",
          outFields: "OBJECTID,Year,Version",
          returnGeometry: "false",
          resultRecordCount: "2",
          f: "json",
        });
        const { bytes: catalog, response } = await load(nlcd + "/query?" + metadata, undefined, 16384);
        const data = JSON.parse(new TextDecoder().decode(catalog));
        checkAerialError(data, response);
        identity = annualHeaders(data, year);
        const proof = readAnnualProof(new Headers(identity), year);
        if (proof)
          q.set(
            "mosaicRule",
            JSON.stringify({
              mosaicMethod: "esriMosaicLockRaster",
              lockRasterIds: [proof.item],
              where: "Year=" + year,
            }),
          );
      }
      source = (kind === "cdl" ? cdl : nlcd) + "/exportImage?" + q;
    } else if (kind === "rap") {
      if (key) return reject();
      const body = JSON.stringify({
        type: "Feature",
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [w, s],
              [e, s],
              [e, n],
              [w, n],
              [w, s],
            ],
          ],
        },
        properties: { mask: true, year: null },
      });
      const data = await read(rap, { method: "POST", headers: { "Content-Type": "application/json" }, body });
      const rows = data.properties.production16day;
      if (
        data.properties.mask !== true ||
        !Array.isArray(rows) ||
        rows.length > 1300 ||
        rows[0].join(",") !== "date,year,doy,AFG,PFG,HER"
      )
        return reject(502);
      return Response.json(
        rows.slice(1).map((row: unknown[]) => {
          if (
            !Array.isArray(row) ||
            row.length !== 6 ||
            !/^\d{4}-\d{2}-\d{2}$/.test(String(row[0])) ||
            !row.slice(3).every((x) => x === null || Number.isFinite(x))
          )
            throw Error("Unexpected production series.");
          return [row[0], ...row.slice(3)];
        }),
        { headers },
      );
    } else if (kind === "scenes") {
      if (year < 2016 || year > new Date().getUTCFullYear()) return reject();
      const q = new URLSearchParams({
        collections: "hls2-s30",
        datetime: year + "-01-01T00:00:00Z/" + year + "-12-31T23:59:59Z",
        bbox,
        limit: "250",
        fields: "id,properties.datetime,properties.eo:cloud_cover,-geometry,-assets,-links,-bbox",
      });
      const data = await read(pc + "/stac/v1/search?" + q);
      if (!Array.isArray(data.features) || data.features.length > 250) return reject(502);
      const candidates = data.features.flatMap(
        ({ id, properties: p }: { id: string; properties: Record<string, unknown> }) => {
          const cloud = p["eo:cloud_cover"],
            date = sceneDate(id);
          return date && date.startsWith(year + "-") &&
            typeof p.datetime === "string" && p.datetime.startsWith(date + "T") &&
            hlsUtc.safeParse(p.datetime).success &&
            typeof cloud === "number" &&
            cloud >= 0 &&
            cloud <= 100
            ? [{ id, date, cloud }]
            : [];
        },
      );
      return Response.json(candidates, { headers });
    } else if (kind === "hls-native") {
      const { bytes: item } = await load(
        pc + "/stac/v1/collections/hls2-s30/items/" + key, undefined, 65536, /^application\/(geo\+)?json(?:;|$)/i,
      );
      const proof = nativeHlsItem(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(item)), key, raw);
      if (!proof) return visualReference();
      identity = hlsHeaders(proof);
      source = pc + nativeHlsPath(proof);
    } else if (kind === "hls") {
      const date = sceneDate(key);
      if (!date) return reject(404);
      identity = { "X-Landform-HLS-Scene": key, "X-Landform-HLS-Date": date };
      const size = dimensions(box, 30);
      source =
        pc +
        "/data/v1/item/bbox/" +
        bbox +
        "/" +
        size.join("x") +
        ".tif?collection=hls2-s30&item=" +
        key +
        "&assets=B04&assets=B8A&assets=B11&assets=Fmask";
    } else return reject(404);
    const { bytes, response } = await load(
      source, undefined, 600000, kind === "hls-native" ? /^image\/tiff(?:;|$)/i : undefined,
    );
    if (bytes[0] !== 73 || bytes[1] !== 73 || bytes[2] !== 42 || bytes[3] !== 0) {
      if (arcgis) checkAerialError(JSON.parse(new TextDecoder().decode(bytes)), response);
      return reject(502);
    }
    return new Response(bytes, { headers: { ...headers, ...identity, "Content-Type": "image/tiff" } });
  } catch (error) {
    if (error instanceof UpstreamStatus) return error.reply();
    return reject(502);
  }
}
