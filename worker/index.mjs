// @ts-check
import { feedback } from "./platform/feedback.ts";

export { LiveTabletop } from "./platform/live-tabletop.ts";
import { handlePlatform, expireSessions } from "./platform/api.ts";
import { authenticate } from "./platform/auth.ts";
import { localTerrain } from "./platform/access.ts";
import { reply } from "./platform/http.ts";
import videoSizes from "./tour-sizes.json" with { type: "json" };
import { tourVideo } from "./tour.mjs";
import { searchLocation } from "./geocode.mjs";
import { parseRasterSourceIds, usgsElevation, usgsImagery } from "./usgs.mjs";
import { handleFieldData, referenceRetirement } from "./field-data.mjs";
import { handleGlobalMedia } from "./global-media.mjs";

import {handleGroundWells} from "./groundwater-wells.ts";
import {handleGroundAquifers} from "./groundwater-aquifers.ts";
import {handleAtlasClimate} from "./atlas-climate.ts";
import {handleAtlasCrops} from "./atlas-crops.ts";
import {handleAtlasVectors} from "./atlas-vectors.ts";
import {handleAtlasLife} from "./atlas-life.ts";
import { handleCover } from "./cover.ts";
import { handleGeology } from "./geology.ts";
import { handleSoils } from "./soils.ts";
import { aerialRetirement, handleImagery } from "./providers/imagery.ts";
import { handleRemote, registerProviders, sentinelRetirement } from "./providers/remote.ts";

const registeredAtlas = registerProviders([
  { id: "hls", family: "crops", route: "pc-hls-s30", load: handleAtlasCrops },
  { id: "opera", family: "crops", route: "gibs-dswx-s1", load: handleAtlasCrops },
  { id: "nlcd", family: "crops", route: "esri-nlcd", load: handleAtlasCrops },
  { id: "gridmet", family: "climate", route: "thredds-precipitation", load: handleAtlasClimate },
  { id: "hydrobasins", family: "vectors", route: "usgs-hydrobasins", load: handleAtlasVectors },
]);

/** @import { Env, Context } from "./runtime" */

/** @type {Record<string, number>} */
const videos = videoSizes;

/** @param {string} message @param {number} status @param {Record<string, string>} extra */
function json(message, status, extra = {}) {
  return Response.json({ message }, { status, headers: { "Cache-Control": "private, no-store", ...extra } });
}

const rasterFields = /** @type {const} */ (["epsg", "west", "south", "east", "north", "columns", "rows"]);

/** @param {URLSearchParams} params @param {number} minimumCell */
function frameFrom(params, minimumCell) {
  const values = [...rasterFields, "lat", "lon"].map(key => Number(params.get(key)?.trim() || NaN));
  const [epsg, west, south, east, north, columns, rows, lat, lon] = values;
  if (!values.every(Number.isFinite) ||
      !Number.isInteger(epsg) || epsg < 32601 || epsg > 32660 ||
      !Number.isInteger(columns) || !Number.isInteger(rows) || columns < 2 || rows < 2 ||
      columns > 1400 || rows > 1400 || rows * columns > 1_300_000 ||
      Math.abs(lat) > 84 || Math.abs(lon) > 180 ||
      west < 0 || east > 1_000_000 || south < 0 || north > 10_000_000) return null;
  const cellX = (east - west) / columns;
  const cellY = (north - south) / rows;
  if (cellX < minimumCell - 1e-7 || cellY < minimumCell - 1e-7 || cellX > 1000 || Math.abs(cellX - cellY) > .001 ||
      east - west > 100_000 || north - south > 100_000) return null;
  const sourceIds = params.has("sourceIds") ? parseRasterSourceIds(params.get("sourceIds")) : undefined;
  if (sourceIds === null) return null;
  return { epsg, west, south, east, north, columns, rows, lat, lon, sourceIds };
}

/** @param {Request} request @param {Env} env @param {Context} ctx @returns {Promise<Response>} */
async function serve(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path.startsWith("/feedback/")) return feedback(request, env);
  if (path.startsWith("/api/v1/")) return handlePlatform(request, env, fetch, ctx);
  if (Object.hasOwn(videos, path) && (request.method === "GET" || request.method === "HEAD")) {
    return tourVideo(request, env.ASSETS, videos[path]);
  }
  if (path.startsWith("/api/")) {
    const origin = request.headers.get("Origin");
    const site = request.headers.get("Sec-Fetch-Site");
    if ((origin && origin !== url.origin) || (site && site !== "same-origin" && site !== "none")) {
      return reply({ message: "Open the planner directly." }, 403);
    }
    const local = localTerrain(request, env);
    const session = local ? null : await authenticate(request, env);
    const full = local || !!session;
    if (path === "/api/status" && request.method === "GET") {
      return reply({ terrain: full, addressSearch: full && env.ADDRESS_SEARCH !== "off", access: full ? "full" : "demo" });
    }
    // Authenticate before every cache read, provider call and rate-limit charge.
    if (!full) return reply({ message: "Sign in with an invited account to use live data." }, 401);
    // Another tab can switch the cookie while a study is open.
    const expected = request.headers.get("X-Landform-Profile");
    if (session && expected !== null && session.id !== expected)
      return reply({ message: "The signed-in profile changed." }, 401);
    const response = await serveProvider(request, env, url, local);
    // Require fresh access on every request, including public tile hits.
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "private, no-store");
    headers.set("Cross-Origin-Resource-Policy", "same-origin");
    return new Response(response.body, { status: response.status, headers });
  }
  if (path === "/") return env.ASSETS.fetch(new Request(new URL("/index.html", url), request));
  return env.ASSETS.fetch(request);
}

/** @param {Request} request @param {Env} env @param {URL} url @param {boolean} local @returns {Promise<Response>} */
async function serveProvider(request, env, url, local) {
  const path = url.pathname;
  if (path === "/api/search" && request.method === "POST") return searchLocation(request, env);
  if (/^\/api\/(groundwater|atlas|geology|cover|soils|us|global|reference|regional|remote|imagery)\//.test(path)) {
    if (request.method !== "GET") return json("Use GET for raster data.", 405, { Allow: "GET" });
    // A throttle must not hide retirement from a tab displaying an old live layer.
    // Resolve the registration here and defer all provider work until after quota.
    const atlas = path.startsWith("/api/atlas/") ? registeredAtlas.prepare(request) : undefined;
    if (atlas instanceof Response && atlas.status === 410) return atlas;
    const retired = aerialRetirement(url, local) ?? sentinelRetirement(path) ?? referenceRetirement(path);
    if (retired) return retired;
    // Only the opt-in loopback preview can request native HLS. A retired
    // registration already returned 410 above and cannot offer a visual fallback.
    if (!local && /^\/api\/atlas\/crops\/hls-native(?:\/|$)/.test(path)) {
      if (atlas instanceof Response) return atlas;
      return new Response(null, { status: 422, headers: { "X-Landform-HLS-Reference": "visual" } });
    }
    const ip = request.headers.get("CF-Connecting-IP") || "local";
    if (env.RASTER_RATE && !(await env.RASTER_RATE.limit({ key: ip })).success) {
      return json("Terrain requests are temporarily limited. Try again in a minute.", 429, { "Retry-After": "60" });
    }
    if (path.startsWith("/api/imagery/")) return handleImagery(request);
    if (path.startsWith("/api/remote/")) return handleRemote(request);
    if (atlas) return typeof atlas === "function" ? atlas() : atlas;
    if (path === "/api/groundwater/wells") return handleGroundWells(request);
    if (path === "/api/groundwater/aquifers") return handleGroundAquifers(request);
    if (path.startsWith("/api/atlas/vectors/")) return handleAtlasVectors(request);
    if (path.startsWith("/api/atlas/climate/")) return handleAtlasClimate(request);
    if (path.startsWith("/api/atlas/crops/")) return handleAtlasCrops(request);
    if (path.startsWith("/api/atlas/life/")) return handleAtlasLife(request);
    if (path.startsWith("/api/geology/")) return handleGeology(request);
    if (path.startsWith("/api/cover/")) return handleCover(request);
    if (path.startsWith("/api/soils/")) return handleSoils(request);
    if (path.startsWith("/api/reference/") || path.startsWith("/api/regional/")) return handleFieldData(request);
    if (path.startsWith("/api/global/")) return handleGlobalMedia(request);
    const provider = path === "/api/us/elevation" ? usgsElevation : path === "/api/us/imagery" ? usgsImagery : null;
    if (!provider) return json("This API path is unavailable.", 404);
    const frame = frameFrom(url.searchParams, provider === usgsImagery ? .15 : .75);
    if (!frame) return json("The requested terrain grid or source is outside the supported bounds.", 400);
    const masks = provider === usgsImagery ? url.searchParams.getAll("mask") : [];
    if (masks.length > 1 || (masks.length === 1 && masks[0] !== "1")) return json("Invalid imagery mask option.", 400);
    // A normalized crop still identifies the property. Never share the query or result.
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(25_000)]);
    return provider(frame, { signal, mask: masks.length === 1 });
  }
  return json("This API path is unavailable.", 404);
}

export default {
  /** @param {import("@cloudflare/workers-types").ScheduledController} _event @param {Env} env */
  async scheduled(_event, env) { await expireSessions(env); },
  /** @param {Request} request @param {Env} env @param {Context} ctx @returns {Promise<Response>} */
  async fetch(request, env, ctx) {
    try {
      return await serve(request, env, ctx);
    } catch {
      return json("A data provider is temporarily unavailable. Try again.", 503, { "Retry-After": "10" });
    }
  }
};
