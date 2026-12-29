export { LiveTabletop } from "./platform/live-tabletop.ts";
import { handlePlatform, expireSessions } from "./platform/api.ts";
import { authenticate } from "./platform/auth.ts";
import { localTerrain } from "./platform/access.ts";
import { reply } from "./platform/http.ts";
import videoSizes from "./tour-sizes.json" with { type: "json" };
import { tourVideo } from "./tour.mjs";
import { searchLocation } from "./geocode.mjs";
import { parseRasterSourceIds, usgsElevation, usgsImagery } from "./usgs.mjs";
import { handleFieldData } from "./field-data.mjs";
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

function json(message, status, extra = {}) {
  return Response.json({ message }, { status, headers: { "Cache-Control": "private, no-store", ...extra } });
}

function frameFrom(params, minimumCell) {
  const fields = ["epsg", "west", "south", "east", "north", "columns", "rows", "lat", "lon"];
  if (fields.some(key => !params.has(key) || params.get(key).trim() === "")) return null;
  const frame = Object.fromEntries(fields.map(key => [key, Number(params.get(key))]));
  const { epsg, west, south, east, north, columns, rows, lat, lon } = frame;
  if (!Object.values(frame).every(Number.isFinite) ||
      !Number.isInteger(epsg) || epsg < 32601 || epsg > 32660 ||
      !Number.isInteger(columns) || !Number.isInteger(rows) || columns < 2 || rows < 2 ||
      columns > 1400 || rows > 1400 || rows * columns > 1_300_000 ||
      Math.abs(lat) > 84 || Math.abs(lon) > 180 ||
      west < 0 || east > 1_000_000 || south < 0 || north > 10_000_000) return null;
  const cellX = (east - west) / columns;
  const cellY = (north - south) / rows;
  if (cellX < minimumCell - 1e-7 || cellY < minimumCell - 1e-7 || cellX > 1000 || Math.abs(cellX - cellY) > .001 ||
      east - west > 100_000 || north - south > 100_000) return null;
  if (params.has("sourceIds")) {
    const sourceIds = parseRasterSourceIds(params.get("sourceIds"));
    if (!sourceIds) return null;
    frame.sourceIds = sourceIds;
  }
  return frame;
}

async function serve(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path.startsWith("/api/v1/")) return handlePlatform(request, env, fetch, ctx);
  if (Object.hasOwn(videoSizes, path) && (request.method === "GET" || request.method === "HEAD")) {
    return tourVideo(request, env.ASSETS, videoSizes[path]);
  }
  if (path.startsWith("/api/")) {
    const origin = request.headers.get("Origin");
    const site = request.headers.get("Sec-Fetch-Site");
    if ((origin && origin !== url.origin) || (site && site !== "same-origin" && site !== "none")) {
      return reply({ message: "Open the planner directly." }, 403);
    }
    const full = localTerrain(request, env) || !!(await authenticate(request, env));
    if (path === "/api/status" && request.method === "GET") {
      return reply({ terrain: full, addressSearch: full && env.ADDRESS_SEARCH !== "off", access: full ? "full" : "demo" });
    }
    // Authenticate before every cache read, provider call and rate-limit charge.
    if (!full) return reply({ message: "Sign in with an invited account to use live data." }, 401);
    const response = await serveProvider(request, env, ctx, url);
    // Keep the Worker's internal public-source cache, never a shared browser
    // or intermediary copy that would skip the invitation check on a later hit.
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "private, no-store");
    headers.set("Cross-Origin-Resource-Policy", "same-origin");
    return new Response(response.body, { status: response.status, headers });
  }
  if (path === "/") return env.ASSETS.fetch(new Request(new URL("/index.html", url), request));
  return env.ASSETS.fetch(request);
}

async function serveProvider(request, env, ctx, url) {
  const path = url.pathname;
  if (path === "/api/search" && request.method === "POST") return searchLocation(request, env, ctx);
  if (path.startsWith("/api/groundwater/") || path.startsWith("/api/atlas/") || path.startsWith("/api/geology/") || path.startsWith("/api/cover/") || path.startsWith("/api/soils/") || path.startsWith("/api/us/") || path.startsWith("/api/global/") || path.startsWith("/api/reference/") || path.startsWith("/api/regional/")) {
    if (request.method !== "GET") return json("Use GET for raster data.", 405, { Allow: "GET" });
    const ip = request.headers.get("CF-Connecting-IP") || "local";
    if (env.RASTER_RATE && !(await env.RASTER_RATE.limit({ key: ip })).success) {
      return json("Terrain requests are temporarily limited. Try again in a minute.", 429, { "Retry-After": "60" });
    }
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
    // Cache only the normalized public-source crop, including its sampled resolution.
    const cacheKey = new URL(url);
    cacheKey.search = new URLSearchParams(["epsg", "west", "south", "east", "north", "columns", "rows"]
      .map(key => [key, String(frame[key])])).toString();
    cacheKey.searchParams.set("rasterContract", "2");
    if (frame.sourceIds) cacheKey.searchParams.set("sourceIds", frame.sourceIds.join(","));
    const cached = await caches.default.match(cacheKey);
    if (cached) return cached;
    const raster = await provider(frame, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(25_000)]) });
    if (raster.ok) ctx.waitUntil(caches.default.put(cacheKey, raster.clone()).catch(() => {}));
    return raster;
  }
  return json("This API path is unavailable.", 404);
}

export default {
  async scheduled(_event, env) { await expireSessions(env); },
  async fetch(request, env, ctx) {
    try {
      return await serve(request, env, ctx);
    } catch {
      return json("A data provider is temporarily unavailable. Try again.", 503, { "Retry-After": "10" });
    }
  }
};
