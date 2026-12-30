import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import active from "../worker/index.mjs";

// Simulate the next Worker release while retaining the normal module graph
// for controls. Only the isolated Worker imports see the changed registries.
const registry = new URL("../shared/sources/imagery.ts", import.meta.url).href;
const root = new URL("../worker/", import.meta.url).href;
const fixture = `
  import { defineImagery, imageryDeliveries } from "${registry}";
  export * from "${registry}";
  export const imagerySource = defineImagery(imageryDeliveries
    .filter(d => d.id !== "nc-2024")
    .map(d => ["nc-rgbn", "fpac-naip"].includes(d.id) ? { ...d, enabled: false } : d)).get;
`;
const hook = registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    if (!context.parentURL?.endsWith("?retired")) return result;
    if (result.url === registry) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(fixture) };
    if (result.url.startsWith(root) && /\.(mjs|ts)$/.test(result.url)) result.url += "?retired";
    return result;
  },
  load(url, context, next) {
    const result = next(url, context);
    if (url === root + "providers/imagery-catalog.ts?retired")
      result.source += '\nbindings.delete("nc-2020");';
    if (url === root + "usgs.mjs?retired") result.source += '\nnaipBindings.delete("usgs-naip");';
    if (url === root + "providers/remote.ts?retired") result.source += '\nrecipients.delete("earth");';
    return result;
  },
});
const { default: retired } = await import("../worker/index.mjs?retired").finally(() => hook.deregister());

const frame = "epsg=32617&west=557000&south=4002000&east=557512&north=4002512&columns=512&rows=512";
const overview = "us/imagery?" + frame + "&lat=36&lon=-80";
const catalog = "remote/earth?bbox=150,-33,150.1,-32.9";
const tile = "global/sentinel/56/H/KH/2024/6/S2A_56HKH_20240627_0_L2A/";
const aerial = id => [
  "imagery/" + id + "/catalog?v=1&" + frame,
  "imagery/" + id + "/image?v=1&" + frame + "&pins=1." + "a".repeat(64),
];
const groups = {
  "removed, disabled and unbound regional deliveries": ["nc-2024", "nc-rgbn", "nc-2020"].flatMap(aerial),
  "unbound USGS overview and pins": [overview, overview + "&sourceIds=42", ...aerial("usgs-naip")],
  "disabled FPAC pins": [overview + "&sourceIds=" + (2 ** 31 + 42), ...aerial("fpac-naip")],
  "retired Earth Search": [catalog, catalog + "&start=2024-06-27&end=2024-06-27"],
  "previously issued Sentinel ranges": [tile + "TCI.tif", tile + "SCL.tif"],
};
const profile = "fixture";
function request(path, headers = {}, method = "GET") {
  return new Request("https://planner.invalid/api/" + path, {
    method,
    headers: {
      Cookie: "__Host-lf=" + "a".repeat(43),
      "X-Landform-Profile": profile,
      ...(path.startsWith("global/") && { Range: "bytes=0-3" }),
      ...headers,
    },
  });
}
function hosted(limit) {
  return {
    RASTER_RATE: { limit },
    LANDFORM_INVITES: JSON.stringify([{ subject: "42", emails: [] }]),
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ id: profile, github_id: "42" }) }) }) },
  };
}

for (const [name, routes] of Object.entries(groups)) {
  test(name + " report 410 after authorization and before quota or provider work", async t => {
    const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
    const limit = t.mock.fn(async () => ({ success: false }));
    const env = hosted(limit);
    for (const path of routes) {
      assert.equal((await retired.fetch(request(path, { Cookie: "" }), env)).status, 401);
      assert.equal((await retired.fetch(request(path, { Origin: "https://outside.invalid" }), env)).status, 403);
      assert.equal((await retired.fetch(request(path, { "X-Landform-Profile": "other" }), env)).status, 401);
      assert.equal((await retired.fetch(request(path, {}, "POST"), env)).status, 405);
      for (const config of [env, { ...env, RASTER_RATE: undefined }]) {
        const response = await retired.fetch(request(path), config);
        assert.equal(response.status, 410, path);
        assert.equal(response.headers.get("Cache-Control"), "private, no-store");
        assert.equal(response.headers.has("Retry-After"), false);
      }
      assert.equal(limit.mock.callCount(), 0);
    }
    for (const path of routes) assert.equal((await active.fetch(request(path), env)).status, 429, path);
    assert.equal(limit.mock.callCount(), routes.length);
    assert.equal(upstream.mock.callCount(), 0);
  });
}

test("a missing Sentinel tile remains a 404 and Earth Search retirement leaves Copernicus active", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
  const limit = t.mock.fn(async () => ({ success: true }));
  const env = hosted(limit);
  assert.equal((await active.fetch(request(tile + "TCI.tif"), env)).status, 404);
  assert.equal((await retired.fetch(request("global/copernicus/30/N01_00_E001_00"), env)).status, 404);
  assert.equal(limit.mock.callCount(), 2);
  assert.equal(upstream.mock.callCount(), 2);
});

test("the provider handlers reject stale pins without relying on the outer limiter", async t => {
  const { handleGlobalMedia } = await import("../worker/global-media.mjs?retired");
  const { handleRemote } = await import("../worker/providers/remote.ts?retired");
  const { usgsImagery } = await import("../worker/usgs.mjs?retired");
  const fetch = t.mock.fn(async () => new Response(null, { status: 503 }));
  assert.equal((await handleRemote(request(catalog), fetch)).status, 410);
  assert.equal((await handleGlobalMedia(request(tile + "SCL.tif"), fetch)).status, 410);
  const grid = Object.fromEntries([...new URLSearchParams(frame)].map(([k, v]) => [k, Number(v)]));
  for (const sourceIds of [undefined, [42], [2 ** 31 + 42]]) {
    assert.equal((await usgsImagery({ ...grid, sourceIds }, { fetch })).status, 410);
  }
  assert.equal(fetch.mock.callCount(), 0);
});
