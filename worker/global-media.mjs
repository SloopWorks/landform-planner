// @ts-check
import { z } from "zod";
import { UpstreamStatus } from "./providers/atlas-response.ts";
const copernicusPath = /^\/api\/global\/copernicus\/(30|90)\/([NS])(\d{2})_00_([EW])(\d{3})_00$/;
const sentinelPath = /^\/api\/global\/sentinel\/(0?[1-9]|[1-5]\d|60)\/([C-HJ-NP-X])\/([A-HJ-NP-Z]{2})\/(20\d{2})\/(0?[1-9]|1[0-2])\/(S2[A-D]_(\d{2})([C-HJ-NP-X])([A-HJ-NP-Z]{2})_(20\d{2})(\d{2})(\d{2})_\d{1,2}_L2A)\/(TCI|SCL)\.tif$/;
const maxRangeLength = 24 * 1024 * 1024;

const day = z.iso.date();
/** @param {string} value */
export function sentinelDay(value) {
  return day.safeParse(value).success && value >= "2015-06-23" && value <= new Date().toISOString().slice(0, 10);
}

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
  const [, zone, band, square, year, month, scene, tileZone, tileBand, tileSquare, sceneYear, sceneMonth, sceneDay, asset] = sentinel;
  if (+zone !== +tileZone || band !== tileBand || square !== tileSquare || year !== sceneYear || +month !== +sceneMonth) return null;
  if (!sentinelDay(sceneYear + "-" + sceneMonth + "-" + sceneDay)) return null;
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
  const url = new URL(request.url);
  const source = url.search ? null : upstreamUrl(url.pathname);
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

  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
  let upstream;
  try {
    signal.throwIfAborted();
    upstream = await fetcher(source, {
      headers: { Range: `bytes=${start}-${end}` },
      cache: "no-store",
      redirect: "manual",
      signal,
    });
  } catch {
    return reply(502, "The public raster service could not be reached.");
  }

  if (signal.aborted || upstream.status !== 206 || upstream.redirected || upstream.headers.has("Retry-After")) {
    const error = new UpstreamStatus(upstream);
    if (error.status === 404 && error.retryAt === undefined)
      return reply(404, "This raster is unavailable in the public catalog.");
    return error.reply();
  }
  const contentRange = upstream.headers.get("Content-Range") ?? "";
  const matched = /^bytes (\d{1,15})-(\d{1,15})\/(\d{1,15})$/.exec(contentRange);
  const declared = upstream.headers.get("Content-Length");
  if (!upstream.body || !matched || +matched[1] !== start || +matched[2] < start ||
      +matched[2] !== Math.min(end, +matched[3] - 1) ||
      (declared !== null && Number(declared) !== +matched[2] - start + 1)) {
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
  // Count decoded chunks while streaming. Never buffer a 24 MiB range
  // or allow a shorter or longer response to masquerade as the crop.
  let remaining = length;
  const bounded = new TransformStream({
    transform(chunk, controller) {
      remaining -= chunk.byteLength;
      if (remaining < 0) controller.error(new Error("Raster exceeds requested byte range."));
      else controller.enqueue(chunk);
    },
    flush(controller) {
      if (remaining) controller.error(new Error("Truncated raster range."));
    },
  });
  return new Response(upstream.body.pipeThrough(bounded, { signal }), { status: 206, headers });
}
