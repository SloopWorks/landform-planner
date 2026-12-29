// @ts-check
import { UpstreamStatus } from "./providers/atlas-response.ts";
const copernicusPath = /^\/api\/global\/copernicus\/(30|90)\/([NS])(\d{2})_00_([EW])(\d{3})_00$/;
const sentinelPath = /^\/api\/global\/sentinel\/(0?[1-9]|[1-5]\d|60)\/([C-HJ-NP-X])\/([A-HJ-NP-Z]{2})\/(20\d{2})\/(0?[1-9]|1[0-2])\/(S2[A-D]_(\d{2})([C-HJ-NP-X])([A-HJ-NP-Z]{2})_(20\d{2})(\d{2})\d{2}_\d{1,2}_L2A)\/(TCI|SCL)\.tif$/;
const maxRangeLength = 24 * 1024 * 1024;

/** @param {string} path */
function upstreamUrl(path) {
  const copernicus = copernicusPath.exec(path);
  if (copernicus) {
    const [, spacing, north, lat, east, lon] = copernicus;
    if (+lat > 89 + Number(north === "S") || +lon > 179 + Number(east === "W")) return null;
    if (north === "S" && +lat === 0 || east === "W" && +lon === 0) return null;
    const tile = `Copernicus_DSM_COG_${spacing === "30" ? "10" : "30"}_${north}${lat}_00_${east}${lon}_00_DEM`;
    return `https://copernicus-dem-${spacing}m.s3.amazonaws.com/${tile}/${tile}.tif`;
  }
  const sentinel = sentinelPath.exec(path);
  if (!sentinel) return null;
  const [, zone, band, square, year, month, scene, tileZone, tileBand, tileSquare, sceneYear, sceneMonth, asset] = sentinel;
  if (+zone !== +tileZone || band !== tileBand || square !== tileSquare || year !== sceneYear || +month !== +sceneMonth) return null;
  return `https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/${zone}/${band}/${square}/${year}/${month}/${scene}/${asset}.tif`;
}

/** @param {number} status @param {string} message @param {Record<string, string>} headers */
function reply(status, message, headers = {}) {
  return Response.json({ message }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

/** Forward only bounded, single-range reads of published Copernicus and Sentinel rasters.
 * @param {Request} request @param {typeof fetch} fetcher
 */
export async function handleGlobalMedia(request, fetcher = (url, init) => globalThis.fetch(url, init)) {
  if (request.method !== "GET") return reply(405, "Raster requests use GET.", { Allow: "GET" });
  const source = upstreamUrl(new URL(request.url).pathname);
  if (!source) return reply(404, "Unknown public raster.");
  return forwardRasterRange(request, source, fetcher);
}

/** Callers must resolve a fixed, allowlisted source before forwarding a range.
 * @param {Request} request @param {string} source @param {typeof fetch} fetcher
 */
export async function forwardRasterRange(request, source, fetcher) {
  const range = /^bytes=(\d{1,10})-(\d{1,10})$/.exec(request.headers.get("Range") ?? "");
  const start = Number(range?.[1]);
  const end = Number(range?.[2]);
  if (!range || start > end || end - start + 1 > maxRangeLength) {
    return reply(416, "Request a single byte range of up to 24 MiB.");
  }

  let upstream;
  try {
    upstream = await fetcher(source, {
      headers: { Range: `bytes=${start}-${end}` },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
    });
  } catch {
    return reply(502, "The public raster service could not be reached.");
  }

  if (upstream.status === 401 || upstream.status === 403) {
    void upstream.body?.cancel().catch(() => {});
    return reply(403, "Raster access was denied.");
  }
  if ([410, 429, 503].includes(upstream.status)) return new UpstreamStatus(upstream).reply();
  if (upstream.status === 404) {
    void upstream.body?.cancel().catch(() => {});
    return reply(404, "This raster is unavailable in the public catalog.");
  }
  const contentRange = upstream.headers.get("Content-Range") ?? "";
  const matched = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange);
  if (upstream.status !== 206 || !upstream.body || !matched || +matched[1] !== start || +matched[2] !== Math.min(end, +matched[3] - 1)) {
    void upstream.body?.cancel().catch(() => {});
    return reply(502, "The public raster service did not return the requested byte range.");
  }

  const length = Number(matched[2]) - start + 1;
  /** @type {Record<string, string>} */
  const headers = {
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "Content-Length": String(length),
    "Content-Range": contentRange,
    "Content-Type": "image/tiff",
    "X-Content-Type-Options": "nosniff",
  };
  const etag = upstream.headers.get("ETag");
  if (etag) headers.ETag = etag;
  return new Response(upstream.body, { status: 206, headers });
}
