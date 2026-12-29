// @ts-check
/** @import { Env, Context } from "./runtime" */
import { readText } from "../shared/providers/response.ts";
import { photonEndpoint, photonResults } from "../address-results.mjs";
const maxResponseBytes = 128 * 1024;

/** @param {string} message @param {number} status @param {Record<string, string>} headers */
function response(message, status, headers = {}) {
  return Response.json({ message }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

/** @param {ReadableStream<Uint8Array> | null} body @param {number} maxBytes */
async function limitedJson(body, maxBytes) {
  if (!body) throw new Error("Missing JSON body.");
  return JSON.parse(await readText(body, maxBytes));
}

/** @param {Request} request @param {Env} env @param {Context} ctx */
export async function searchLocation(request, env, ctx) {
  if (env.ADDRESS_SEARCH === "off") return response("Address search is paused. Enter GPS coordinates or select a point on the map.", 503);
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return response("Search requests must come from the planner.", 403);
  let query, census;
  try {
    const body = await limitedJson(request.body, 2048);
    census = body?.provider === "census";
    query = typeof body?.query === "string" ? body.query.trim().replace(/\s+/g, " ") : "";
  } catch {
    return response("Enter an address or place name.", 400);
  }
  if (query.length < 3 || query.length > 180) return response("Enter an address or place name between 3 and 180 characters.", 400);

  const browserTransport = env.ADDRESS_SEARCH === "photon-browser";
  let cacheKey;
  if (!browserTransport && !census) {
    cacheKey = new URL(request.url);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(query.toLowerCase()));
    cacheKey.pathname = "/__cached-address/" + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    cacheKey.search = "";
    const cached = await caches.default.match(cacheKey);
    if (cached) return new Response(cached.body, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  }

  if (env.GEOCODER_RATE && !(await env.GEOCODER_RATE.limit({ key: "property-atlas" })).success) {
    return response("Address search is busy. Try again in a moment or enter coordinates.", 429, { "Retry-After": "10" });
  }
  if (census) {
    const url = new URL("https://geocoding.geo.census.gov/geocoder/locations/onelineaddress");
    url.search = new URLSearchParams({ address: query, benchmark: "Public_AR_Current", format: "json" }).toString();
    try {
      const upstream = await fetch(url, {
        headers: { Accept: "application/json" }, redirect: "manual",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(8500)])
      });
      if (!upstream.ok) {
        await upstream.body?.cancel();
        throw new Error("Census lookup failed");
      }
      const matches = (await limitedJson(upstream.body, maxResponseBytes))?.result?.addressMatches;
      if (!Array.isArray(matches)) throw new Error("Missing address results");
      const results = matches.flatMap(match => {
        const { x: lon, y: lat } = match?.coordinates ?? {};
        if (typeof match?.matchedAddress !== "string" || !Number.isFinite(lat) || !Number.isFinite(lon) ||
            Math.abs(lat) > 90 || Math.abs(lon) > 180) return [];
        return [{ lat, lon, name: match.matchedAddress.slice(0,220), source: "US Census", detail: "Estimated street position" }];
      }).slice(0, 6);
      return Response.json({ results }, { headers: { "Cache-Control": "no-store" } });
    } catch {
      return response("US Census search unavailable. Try GPS coordinates or place a pin.", 503);
    }
  }
  if (browserTransport) {
    return Response.json({ provider: "photon", transport: "browser" }, { headers: { "Cache-Control": "no-store" } });
  }
  const endpoint = new URL(photonEndpoint);
  endpoint.searchParams.set("q", query);
  endpoint.searchParams.set("limit", "6");
  const upstream = await fetch(endpoint, {
    headers: { Accept: "application/json", "User-Agent": "LandformPlanner-PropertyAtlas/1.0" },
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(8500)])
  });
  if (!upstream.ok) {
    await upstream.body?.cancel();
    return response("The address provider is busy. Try again or enter GPS coordinates.", 503, { "Retry-After": "10" });
  }
  const results = photonResults(await limitedJson(upstream.body, maxResponseBytes));
  if (!results) return response("The address provider returned an unreadable result. Try GPS coordinates.", 502);
  const cachedResponse = Response.json({ results }, { headers: { "Cache-Control": "public, max-age=" + (results.length ? "86400" : "120") } });
  if (cacheKey) ctx.waitUntil(caches.default.put(cacheKey, cachedResponse).catch(() => {}));
  return Response.json({ results }, { headers: { "Cache-Control": "no-store" } });
}
