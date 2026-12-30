import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import active from "../worker/index.mjs";
import { imageryDeliveries } from "../shared/sources/imagery.ts";
import { hlsVisualFallback } from "../shared/evidence/hls-grid.ts";

// Simulate the next Worker release while retaining the normal module graph
// for controls. Only the isolated Worker imports see the changed registries.
const registry = new URL("../shared/sources/imagery.ts", import.meta.url).href;
const atlas = new URL("../shared/sources/atlas.ts", import.meta.url).href;
const withoutHls = `
  import { sourceFor as lookup } from "${atlas}";
  export * from "${atlas}";
  export const sourceFor = id => id === "hls" ? undefined : lookup(id);
`;
const root = new URL("../worker/", import.meta.url).href;
const fixture = `
  import { defineImagery, imageryDeliveries } from "${registry}";
  export * from "${registry}";
  const future = { ...imageryDeliveries.find(d => d.id === "nc-2024"), id: "nc-future" };
  export const imagerySource = defineImagery([...imageryDeliveries, future]
    .filter(d => d.id !== "nc-2024")
    .map(d => ["nc-rgbn", "fpac-naip"].includes(d.id) ? { ...d, enabled: false } : d)).get;
`;
const hook = registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    if (!context.parentURL?.endsWith("?retired")) return result;
    if (result.url === atlas) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(withoutHls) };
    if (result.url === registry) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(fixture) };
    if (result.url.startsWith(root) && /\.(mjs|ts)$/.test(result.url)) result.url += "?retired";
    return result;
  },
  load(url, context, next) {
    const result = next(url, context);
    if (url === root + "providers/imagery-catalog.ts?retired")
      result.source += '\nbindings.delete("nc-2020"); bindings.set("nc-future", bindings.get("nc-2024"));';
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

const scene = "HLS.S30.T17SNV.2024060T154021.v2.0";
const crop = endpoint => "atlas/crops/" + endpoint + "?bbox=-80,36,-79.99,36.01";
const native = crop("hls-native/" + scene);

test("each approved regional catalog and image checks invitation, origin and profile before charging quota", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  const limit = t.mock.fn(async () => ({ success: false }));
  const env = hosted(limit);
  const regional = imageryDeliveries.filter(d => d.enabled && !["usgs-naip", "fpac-naip"].includes(d.id));
  assert.equal(regional.length, 36);
  const routes = regional.flatMap(d => aerial(d.id));
  for (const path of routes) {
    assert.equal((await active.fetch(request(path, { Cookie: "" }), env)).status, 401);
    assert.equal((await active.fetch(request(path), { ...env, LANDFORM_INVITES: "[]" })).status, 401);
    assert.equal((await active.fetch(request(path, { Origin: "https://outside.invalid" }), env)).status, 403);
    assert.equal((await active.fetch(request(path, { "X-Landform-Profile": "other" }), env)).status, 401);
  }
  assert.equal(limit.mock.callCount(), 0);
  for (const path of routes) {
    const response = await active.fetch(request(path), env);
    assert.equal(response.status, 429, path);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  }
  assert.equal(limit.mock.callCount(), routes.length);
  assert.equal(upstream.mock.callCount(), 0);
});

test("a new enabled regional binding still requires separate hosted approval", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  const limit = t.mock.fn(async () => ({ success: false }));
  const env = { ...hosted(limit), LOCAL_TERRAIN: "1" };
  for (const path of aerial("nc-future")) {
    assert.equal((await retired.fetch(request(path), env)).status, 410, path);
    assert.equal((await retired.fetch(new Request("http://127.0.0.1/api/" + path), env)).status, 429, path);
  }
  assert.equal(limit.mock.callCount(), 2);
  assert.equal(upstream.mock.callCount(), 0);
});

for (const [label, paths, status] of [
  ["disabled previews", ["massgis-2025", "nz-dunedin-2024"].flatMap(aerial), 410],
  ["native HLS", [native], 422],
]) {
  test("hosted " + label + " stop after session checks and before quota or provider work", async t => {
    const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
    const limit = t.mock.fn(async () => ({ success: true }));
    const env = hosted(limit);
    for (const path of paths) {
      assert.equal((await active.fetch(request(path, { Cookie: "" }), env)).status, 401);
      assert.equal((await active.fetch(request(path, { Origin: "https://outside.invalid" }), env)).status, 403);
      assert.equal((await active.fetch(request(path, { "X-Landform-Profile": "other" }), env)).status, 401);
      for (const config of [env, { ...env, LOCAL_TERRAIN: "1" }]) {
        const response = await active.fetch(request(path), config);
        assert.equal(response.status, status, path);
        assert.equal(response.headers.get("Cache-Control"), "private, no-store");
        assert.equal(hlsVisualFallback(response), path === native);
      }
    }
    assert.equal(limit.mock.callCount(), 0);
    assert.equal(upstream.mock.callCount(), 0);
  });
}

test("a hosted HLS retirement blocks visual fallback while active legacy views still require quota", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  const limit = t.mock.fn(async () => ({ success: false }));
  const env = hosted(limit);
  const legacy = [crop("scenes/2024"), crop("hls/" + scene)];
  for (const path of [native, ...legacy]) {
    const response = await retired.fetch(request(path), env);
    assert.equal(response.status, 410, path);
    assert.equal(hlsVisualFallback(response), false);
  }
  assert.equal(limit.mock.callCount(), 0);
  for (const path of legacy) {
    assert.equal((await active.fetch(request(path), env)).status, 429, path);
  }
  assert.equal(limit.mock.callCount(), 2);
  assert.equal(upstream.mock.callCount(), 0);
});

test("invalid hosted native HLS requests never authorize a visual fallback", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  const limit = t.mock.fn(async () => ({ success: true }));
  const env = hosted(limit);
  for (const path of [
    native.replace("v2.0", "v2.1"),
    crop("hls-native/invalid"),
    crop("hls-native"),
    native + "&bbox=-80,36,-79.99,36.01",
    native.replace("-79.99", "-79"),
    native.replace("36.01", "36.5"),
    native.replace("-79.99", "-80"),
  ]) {
    const response = await active.fetch(request(path), env);
    assert.equal(response.status, 400, path);
    assert.equal(response.headers.has("X-Landform-HLS-Reference"), false);
    assert.equal(hlsVisualFallback(response), false);
    assert.equal((await retired.fetch(request(path), env)).status, 410, path);
  }
  assert.equal(limit.mock.callCount(), 0);
  assert.equal(upstream.mock.callCount(), 0);
});
