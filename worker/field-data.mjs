// @ts-check
import { readBytes, SourceTooLarge } from "../shared/providers/response.ts";
import { UpstreamStatus } from "./providers/atlas-response.ts";
import { checkAerialError, checkAerialStatus } from "./providers/imagery-http.ts";
import proj4 from "proj4";
import { wmsMapUrl, referenceLayers, regionalSources } from "../field-data.mjs";

/**
 * @typedef {NonNullable<ReturnType<typeof queryFrame>>} Frame
 * @typedef {{id: string, link: string, protocol?: string, epsg?: number, coverage?: string,
 *   layers?: string, renderingRule?: string, wms?: string, time?: string, enabled?: boolean}} MapSource
 */

// The 2021 reference mosaic has its own permission, independent of Earth Search.
// Keep its route reserved even when the shared layer or Worker binding is removed.
const referenceBindings = new Map([
  ["satellite", {
    link: "https://titiler.terrascope.be/wms",
    wms: "esa-worldcover-s2rgbnir-10m-2021-v2_tcc",
    time: "2021-01-01",
  }],
]);

/** @param {string} path */
export function referenceRetirement(path) {
  if (path !== "/api/reference/satellite") return;
  const binding = referenceBindings.get("satellite");
  /** @type {MapSource[]} */
  const layers = referenceLayers.filter(source => source.id === "satellite");
  const [source] = layers;
  if (binding && layers.length === 1 && source.enabled === true && source.protocol === undefined &&
      source.link === binding.link && source.wms === binding.wms && source.time === binding.time) return;
  // Other deliveries on the same WMS can remain available after a local withdrawal.
  return new Response(null, {
    status: 410, headers: { "Cache-Control": "private, no-store", "X-Landform-Retired": "delivery" },
  });
}

/** @param {URLSearchParams} params */
function queryFrame(params) {
  const coords = (params.get("bbox") ?? "").split(",");
  const bbox = coords.map(Number);
  const width = Number(params.get("width"));
  const height = Number(params.get("height"));
  const epsg = Number(params.get("epsg"));
  if (
    coords.length !== 4 ||
    coords.some((v) => !v.trim()) ||
    !bbox.every((v) => Number.isFinite(v) && Math.abs(v) < 50e6) ||
    !(bbox[2] > bbox[0] && bbox[3] > bbox[1]) ||
    Math.max(bbox[2] - bbox[0], bbox[3] - bbox[1]) > 1e6 ||
    ![width, height].every((v) => Number.isInteger(v) && v >= 1 && v <= 1600) ||
    width * height > 1_800_000 ||
    !Number.isInteger(epsg) ||
    epsg < 2000 ||
    epsg > 39999
  )
    return null;
  return { bbox, width, height, epsg };
}

// WMS exports use an axis-aligned Mercator rectangle. Sample the field CRS
// along the whole grid so the client can undo rotation and local scale change.
/** @param {Frame} frame */
function mercatorFrame(frame) {
  if (frame.epsg === 3857) return { bbox: frame.bbox, warp: null };
  const definition =
    frame.epsg === 6543
      ? "+proj=lcc +lat_1=36.1666666667 +lat_2=34.3333333333 +lat_0=33.75 +lon_0=-79 +x_0=609601.2192024384 +y_0=0 +ellps=GRS80 +units=us-ft +no_defs"
      : frame.epsg === 32661 || frame.epsg === 32761
        ? "+proj=stere +lat_0=" +
          (frame.epsg === 32661 ? 90 : -90) +
          " +lon_0=0 +k=0.994 +x_0=2000000 +y_0=2000000 +datum=WGS84 +units=m"
        : "EPSG:" + frame.epsg;
  const convert = proj4(definition, "EPSG:3857");
  const [w, s, e, n] = frame.bbox,
    points = [];
  const divisions = 6;
  for (let r = 0; r <= divisions; r++)
    for (let c = 0; c <= divisions; c++) {
      const point = convert.forward([w + ((e - w) * c) / divisions, n - ((n - s) * r) / divisions]);
      if (point.some((v) => !Number.isFinite(v) || Math.abs(v) > 20037509)) throw new Error("Outside the basemap extent.");
      points.push(point);
    }
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  if (bbox[2] - bbox[0] > 1e6 || bbox[3] - bbox[1] > 1e6) throw new Error("Outside the supported map extent.");
  const warp = points.map(([x, y]) => [
    +((x - bbox[0]) / (bbox[2] - bbox[0])).toFixed(7),
    +((bbox[3] - y) / (bbox[3] - bbox[1])).toFixed(7),
  ]);
  return { bbox, warp };
}

/** @param {MapSource} source @param {Frame} frame */
function urlFor(source, frame) {
  const { bbox, width, height, epsg } = frame;
  const [west, south, east, north] = bbox;
  const url = new URL(source.link);
  const common = { bbox: bbox.join(","), size: width + "," + height };
  const dims = { WIDTH: width, HEIGHT: height };
  const mercator = "http://www.opengis.net/def/crs/EPSG/0/3857";
  /** @type {Record<string, string | number | boolean>} */
  let args;
  if (!source.protocol) {
    url.pathname += source.renderingRule ? "/exportImage" : "/export";
    args = {
      ...common,
      bboxSR: epsg,
      imageSR: epsg,
      f: "image",
      format: source.id === "satellite" ? "jpg" : "png32",
      transparent: source.id !== "satellite",
    };
    if (source.layers) args.layers = source.layers;
    if (source.renderingRule) args.renderingRule = source.renderingRule;
  } else if (source.protocol === "arcgis") {
    url.pathname += "/exportImage";
    args = {
      ...common,
      f: "image",
      format: "tiff",
      pixelType: "F32",
      bboxSR: epsg,
      imageSR: epsg,
      interpolation: "RSP_BilinearInterpolation",
    };
  } else if (!source.coverage) {
    throw new Error("Missing raster coverage.");
  } else if (source.protocol === "bil") {
    args = {
      SERVICE: "WMS",
      VERSION: "1.3.0",
      REQUEST: "GetMap",
      LAYERS: source.coverage,
      STYLES: "",
      CRS: "EPSG:" + epsg,
      BBOX: common.bbox,
      ...dims,
      FORMAT: source.id === "fr" ? "image/x-bil;bits=32" : "image/bil",
    };
  } else if (source.protocol === "wcs1") {
    args = {
      SERVICE: "WCS",
      VERSION: "1.0.0",
      REQUEST: "GetCoverage",
      COVERAGE: source.coverage,
      FORMAT: "GeoTIFF",
      CRS: "EPSG:3857",
      RESPONSE_CRS: "EPSG:3857",
      BBOX: common.bbox,
      ...dims,
    };
  } else if (source.protocol === "wcs11") {
    const crs = "urn:ogc:def:crs:EPSG::3857";
    args = {
      SERVICE: "WCS",
      VERSION: "1.1.1",
      REQUEST: "GetCoverage",
      IDENTIFIER: source.coverage,
      FORMAT: "image/geotiff",
      BOUNDINGBOX: common.bbox + "," + crs,
      GRIDBASECRS: crs,
      GRIDOFFSETS: (east - west) / width + "," + -(north - south) / height,
    };
  } else {
    const ax = source.protocol === "wcsFactor" ? ["E", "N"] : source.protocol === "wcsIJ" ? ["X", "Y"] : ["x", "y"];
    const sx = source.protocol === "wcsIJ" ? ["i", "j"] : ax;
    args = {
      SERVICE: "WCS",
      VERSION: "2.0.1",
      REQUEST: "GetCoverage",
      COVERAGEID: source.coverage,
      FORMAT: "image/tiff",
      OUTPUTCRS: mercator,
    };
    args.SUBSETTINGCRS = mercator;
    if (source.protocol === "wcsFactor") {
      const groundWidth = epsg === 3857 ? (east - west) / Math.cosh((north + south) / 2 / 6378137) : east - west;
      args.SCALEFACTOR = Math.min(1, width / groundWidth);
    } else args.SCALESIZE = sx[0] + "(" + width + ")," + sx[1] + "(" + height + ")";
    url.searchParams.append("SUBSET", ax[0] + "(" + west + "," + east + ")");
    url.searchParams.append("SUBSET", ax[1] + "(" + south + "," + north + ")");
  }
  for (const [key, value] of Object.entries(args)) url.searchParams.set(key, String(value));
  return url;
}

/** @param {number} status @param {string} message */
const fail = (status, message) => Response.json({ message }, { status, headers: { "Cache-Control": "no-store" } });
/** @param {Request} request @param {typeof fetch} fetcher */
export async function handleFieldData(request, fetcher = globalThis.fetch) {
  const url = new URL(request.url);
  const path = /^\/api\/(reference|regional)\/([a-z0-9-]+)$/.exec(url.pathname);
  if (request.method !== "GET") return fail(405, "Use GET for map layers.");
  const retired = referenceRetirement(url.pathname);
  if (retired) return retired;
  const reference = path?.[1] === "reference";
  const sources = reference ? referenceLayers : regionalSources;
  /** @type {MapSource | null | undefined} */
  const source = path && sources.find((entry) => entry.id === path[2]);
  if (!source || source.protocol === "stac") return fail(404, "Unknown raster source.");
  const frame = queryFrame(url.searchParams);
  if (!frame || (source.protocol && frame.epsg !== source.epsg)) return fail(400, "Invalid raster extent or dimensions.");
  let upstream, warp;
  try {
    if (source.wms) {
      const mercator = mercatorFrame(frame);
      warp = mercator.warp;
      upstream = wmsMapUrl(source, mercator.bbox.join(","), frame.width, frame.height);
    } else upstream = urlFor(source, frame);
  } catch {
    return fail(400, "Unsupported map projection or footprint.");
  }
  try {
    const timeout = source.id === "satellite" ? 48000 : 17000;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(timeout)]);
    const response = await fetcher(upstream, { cache: "no-store", redirect: "manual", signal });
    const arcgis = reference ? !source.wms : source.protocol === "arcgis";
    const errorLimit = 512 * 1024;
    if (arcgis) await checkAerialStatus(response, signal, errorLimit, "access");
    if (!response.ok) {
      if ([401, 403, 410, 429, 503].includes(response.status) ||
          (response.status !== 404 && response.headers.has("Retry-After")))
        return new UpstreamStatus(response).reply();
      await response.body?.cancel();
      return fail(response.status === 404 ? 404 : 502, "Raster provider unavailable.");
    }
    const type = response.headers.get("Content-Type") ?? "";
    const limit = arcgis && /json|html|text\//i.test(type) ? errorLimit : 14 * 1024 * 1024;
    if (!response.body || Number(response.headers.get("Content-Length")) > limit) {
      void response.body?.cancel().catch(() => {});
      throw new SourceTooLarge();
    }
    const bytes = await readBytes(response.body, limit);
    if (!bytes.length) throw new SourceTooLarge();
    let start = 0;
    if (!arcgis && /multipart/i.test(type)) {
      // OGC WCS 1.1 may wrap the GeoTIFF in a MIME envelope.
      start = -1;
      for (let i = 0; i < Math.min(bytes.length - 4, 12000); i++) {
        if (
          (bytes[i] === 73 && bytes[i + 1] === 73 && bytes[i + 2] === 42 && bytes[i + 3] === 0) ||
          (bytes[i] === 77 && bytes[i + 1] === 77 && bytes[i + 2] === 0 && bytes[i + 3] === 42)
        ) {
          start = i;
          break;
        }
      }
      if (start < 0) return fail(502, "Provider returned no GeoTIFF.");
    }
    const body = bytes.subarray(start);
    const isTiff =
      (body[0] === 73 && body[1] === 73 && [42, 43].includes(body[2]) && !body[3]) ||
      (body[0] === 77 && body[1] === 77 && !body[2] && [42, 43].includes(body[3]));
    const isPng = body[0] === 137 && body[1] === 80 && body[2] === 78 && body[3] === 71;
    // ArcGIS can put a refusal in a 200 response, even with a raster MIME.
    if (arcgis && !isPng && !isTiff && body.length <= errorLimit) {
      const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
      checkAerialError(data, response);
    }
    if (isPng) {
      if (body.length < 24 || body[12] !== 73 || body[13] !== 72 || body[14] !== 68 || body[15] !== 82)
        return fail(502, "Invalid PNG header.");
      const hdr = new DataView(body.buffer, body.byteOffset, body.byteLength);
      if (hdr.getUint32(16) !== frame.width || hdr.getUint32(20) !== frame.height)
        return fail(502, "Unexpected reference map dimensions.");
    }
    const isBil = source.protocol === "bil" && body.length === frame.width * frame.height * 4 && !/html|xml|json/i.test(type);
    if (source.protocol ? !(isBil || isTiff) : !isPng) return fail(502, "Provider returned no recognizable raster.");
    const contentType = isBil ? "application/octet-stream" : isTiff ? "image/tiff" : "image/png";
    /** @type {Record<string, string>} */
    const headers = { "Content-Type": contentType, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    if (warp) headers["X-Landform-Warp"] = JSON.stringify(warp);
    return new Response(body, { headers });
  } catch (error) {
    if (error instanceof UpstreamStatus) return error.reply();
    if (error instanceof SourceTooLarge) return fail(502, "Raster exceeds the supported transfer size.");
    return fail(502, "The raster provider could not be reached.");
  }
}
