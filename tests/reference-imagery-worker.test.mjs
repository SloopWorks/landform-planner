import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { providerError } from "../shared/evidence/transport.ts";
import { referenceLayers, regionalSources } from "../field-data.mjs";
import { loadRegionalTerrain } from "../regional-terrain.mjs";
import { loadLiveProperty, makeArea, makeFrame } from "../live-terrain.mjs";
import { handleFieldData } from "../worker/field-data.mjs";
import worker from "../worker/index.mjs";

const origin = "https://planner.invalid";
const url = origin + "/api/reference/satellite?epsg=3857&bbox=0,0,10,10&width=1&height=1";
const profile = "fixture";
function request(headers = {}, layer = "satellite") {
  return new Request(url.replace("/satellite?", "/" + layer + "?"), {
    headers: { Origin: origin, Cookie: "__Host-lf=" + "a".repeat(43), "X-Landform-Profile": profile, ...headers },
  });
}

function hosted(t, success = true) {
  return {
    LANDFORM_INVITES: JSON.stringify([{ subject: "42", emails: [] }]),
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ id: profile, github_id: "42" }) }) }) },
    RASTER_RATE: { limit: t.mock.fn(async () => ({ success })) },
  };
}

test("Sentinel-2 reference checks origin, invitation and profile before quota or provider access", async t => {
  const env = hosted(t);
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  for (const [headers, config, status] of [
    [{ Origin: "https://outside.invalid" }, env, 403],
    [{ Cookie: "" }, env, 401],
    [{}, { ...env, LANDFORM_INVITES: "[]" }, 401],
    [{ "X-Landform-Profile": "other" }, env, 401],
  ]) {
    const response = await worker.fetch(request(headers), config);
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(providerError(response).sessionExpired, status === 401);
  }
  assert.equal(env.RASTER_RATE.limit.mock.callCount(), 0);
  assert.equal(upstream.mock.callCount(), 0);
});

async function assertWorldCoverRetired(t, app, handler) {
  const env = hosted(t, false);
  const expired = { ...env, DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } };
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  assert.equal((await app.fetch(request({ Cookie: "" }), env)).status, 401);
  assert.equal((await app.fetch(request(), expired)).status, 401);
  assert.equal((await app.fetch(request({ Origin: "https://outside.invalid" }), env)).status, 403);
  assert.equal((await app.fetch(request({ "X-Landform-Profile": "other" }), env)).status, 401);
  for (const response of [
    await app.fetch(request(), env),
    await app.fetch(request(), { ...env, RASTER_RATE: undefined }),
    await handler(request(), upstream),
  ]) {
    assert.equal(response.status, 410);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(response.headers.has("Retry-After"), false);
    assert.equal(providerError(response).reason, "retired");
  }
  assert.equal(env.RASTER_RATE.limit.mock.callCount(), 0);
  assert.equal((await app.fetch(request({}, "roads"), env)).status, 429);
  const earth = new Request(origin + "/api/remote/earth?bbox=2,47,2.01,47.01", { headers: request().headers });
  assert.equal((await app.fetch(earth, env)).status, 429);
  assert.equal(env.RASTER_RATE.limit.mock.callCount(), 2);
  assert.equal(upstream.mock.callCount(), 0);
}

for (const [name, change] of [
  ["removed", null],
  ["disabled", { enabled: false }],
  ["absent permission", { enabled: undefined }],
  ["missing WMS layer", { wms: undefined }],
  ["unknown protocol", { protocol: "other" }],
  ["changed host", { link: "https://other.invalid/wms" }],
  ["changed endpoint", { link: "https://titiler.terrascope.be/other" }],
  ["changed layer", { wms: "other" }],
  ["changed edition", { time: "2022-01-01" }],
]) {
  test("WorldCover " + name + " stops after authorization and before quota or provider access", async t => {
    const index = referenceLayers.findIndex(source => source.id === "satellite");
    assert.notEqual(index, -1);
    const original = referenceLayers[index];
    t.after(() => referenceLayers.splice(index, change ? 1 : 0, original));
    if (change) referenceLayers[index] = { ...original, ...change };
    else referenceLayers.splice(index, 1);
    await assertWorldCoverRetired(t, worker, handleFieldData);
  });
}

test("ambiguous WorldCover registrations cannot select the first entry", async t => {
  referenceLayers.push({ ...referenceLayers.find(source => source.id === "satellite"), enabled: false });
  t.after(() => referenceLayers.pop());
  await assertWorldCoverRetired(t, worker, handleFieldData);
});

test("removing only the WorldCover Worker binding retires the reserved route", async t => {
  // Simulate an unbound Worker while leaving the shared source registered.
  const field = new URL("../worker/field-data.mjs", import.meta.url).href;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (context.parentURL?.endsWith("?unbound") && result.url === field) result.url += "?unbound";
      return result;
    },
    load(url, context, next) {
      const result = next(url, context);
      if (url === field + "?unbound") result.source += '\nreferenceBindings.delete("satellite");';
      return result;
    },
  });
  const app = await import("../worker/index.mjs?unbound").finally(() => hook.deregister());
  const { handleFieldData } = await import("../worker/field-data.mjs?unbound");
  await assertWorldCoverRetired(t, app.default, handleFieldData);
});

test("an enabled WorldCover registration still respects quota", async t => {
  const env = hosted(t, false);
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  assert.equal((await worker.fetch(request(), env)).status, 429);
  assert.equal(env.RASTER_RATE.limit.mock.callCount(), 1);
  assert.equal(upstream.mock.callCount(), 0);
});

test("an authorized reference read requests only the fixed 2021 mosaic without forwarding account headers", async t => {
  const env = hosted(t);
  const pngHeader = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1);
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(pngHeader));
  const response = await worker.fetch(request(), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(response.headers.get("Content-Type"), "image/png");
  assert.deepEqual(await response.bytes(), pngHeader);
  assert.equal(env.RASTER_RATE.limit.mock.callCount(), 1);
  assert.equal(upstream.mock.callCount(), 1);
  const [target, options] = upstream.mock.calls[0].arguments;
  assert.equal(target.origin + target.pathname, "https://titiler.terrascope.be/wms");
  assert.equal(target.searchParams.get("LAYERS"), "esa-worldcover-s2rgbnir-10m-2021-v2_tcc");
  assert.equal(target.searchParams.get("TIME"), "2021-01-01");
  assert.equal(options.cache, "no-store");
  assert.equal(options.redirect, "manual");
  const headers = new Headers(options.headers);
  for (const name of ["Cookie", "Authorization", "X-Landform-Profile"]) assert.equal(headers.has(name), false);
});

for (const layer of ["us-contour-2", "us-contour-5", "counties", "places"]) {
  test(layer + " preserves ArcGIS access, retirement and throttle stops over HTTP and in JSON", async t => {
    const env = hosted(t);
    let reply;
    const upstream = t.mock.method(globalThis, "fetch", async () => reply);
    for (const code of [498, 499, 401, 403, 410, 429]) {
      const expected = [410, 429].includes(code) ? code : 403;
      const error = JSON.stringify({ error: { code, message: "supplier details" } });
      for (const type of [null, "application/json", "image/png", "text/plain"]) {
        const cancelled = t.mock.fn();
        reply = type
          ? new Response(error, { headers: { "Content-Type": type } })
          : new Response(new ReadableStream({ cancel: cancelled }), { status: code });
        const before = upstream.mock.callCount();
        const response = await worker.fetch(request({}, layer), env);
        assert.equal(response.status, expected, code + " via " + (type ?? "HTTP"));
        assert.equal(response.headers.get("Cache-Control"), "private, no-store");
        assert.equal(providerError(response).sessionExpired, false);
        assert.deepEqual(await response.json(), {
          reason: expected === 410 ? "retired" : expected === 429 ? "throttled" : "denied",
        });
        assert.equal(upstream.mock.callCount(), before + 1);
        assert.equal(env.RASTER_RATE.limit.mock.callCount(), before + 1);
        if (!type) assert.equal(cancelled.mock.callCount(), 1);
      }
    }
  });
}

const retryDate = "Wed, 01 Jan 2031 00:00:00 GMT";
for (const [layer, status, code, hint, expected, retry] of [
  ["satellite", 502, null, "24", 502, "24"],
  ["satellite", 504, null, retryDate, 502, retryDate],
  ["satellite", 500, null, "12", 502, "12"],
  ["satellite", 504, null, "supplier details", 502, null],
  ["us-contour-2", 502, null, "1.5", 502, null],
  ["us-contour-2", 504, null, "15", 502, "15"],
  ["us-contour-2", 408, null, "20", 502, "20"],
  ["us-contour-2", 404, null, "30", 404, null],
  ["us-contour-5", 200, 429, "31", 429, "31"],
  ["us-contour-5", 504, 429, "31", 429, "31"],
  ["us-contour-5", 200, 503, "31", 503, "31"],
  ["us-contour-5", 200, 502, "31", 502, "31"],
  ["us-contour-5", 502, 498, "31", 403, null],
  ["us-contour-5", 200, 410, "31", 410, null],
]) {
  const label = layer + " HTTP " + status + (code ? " with ArcGIS " + code : " with " + hint);
  test(label + " forwards only eligible retry hints", async t => {
    const env = hosted(t);
    const body = code ? JSON.stringify({ error: { code, message: "supplier details" } }) : "supplier details";
    const upstream = t.mock.method(globalThis, "fetch", async () => new Response(body, {
      status, headers: { "Content-Type": "image/png", "Retry-After": hint, "X-Private": "supplier details" },
    }));
    const response = await worker.fetch(request({}, layer), env);
    assert.equal(response.status, expected);
    assert.equal(response.headers.get("Retry-After"), retry);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(response.headers.get("X-Private"), null);
    assert.doesNotMatch(await response.text(), /supplier details/);
    assert.equal(upstream.mock.callCount(), 1);
    assert.equal(env.RASTER_RATE.limit.mock.callCount(), 1);
  });
}

test("ArcGIS reference errors stay bounded and HTML cannot become a raster", async t => {
  const env = hosted(t);
  const cancelled = t.mock.fn();
  const oversized = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(512 * 1024 + 1)); },
    pull(controller) { controller.close(); },
    cancel: cancelled,
  }, { highWaterMark: 0 });
  let reply;
  const upstream = t.mock.method(globalThis, "fetch", async () => reply);
  for (reply of [
    new Response("<html>supplier details</html>", { headers: { "Content-Type": "text/html" } }),
    new Response(oversized, { headers: { "Content-Type": "application/json" } }),
  ]) {
    const response = await worker.fetch(request({}, "places"), env);
    assert.equal(response.status, 502);
    assert.doesNotMatch(await response.text(), /supplier details/);
  }
  assert.equal(cancelled.mock.callCount(), 1);
  assert.equal(upstream.mock.callCount(), 2);
});

test("an ArcGIS terrain refusal cannot send the area to the next regional source", async t => {
  const frame = { west:0, south:0, east:40, north:40, spacing:10, lat:0,
    toGeographic: (x,y) => [x / 1e5,y / 1e5] };
  const sources = regionalSources.filter(source => source.protocol === "arcgis");
  assert.deepEqual(sources.map(s => s.id), ["en", "cz", "at-st"]);
  let response;
  const paths = [];
  t.mock.method(globalThis, "fetch", async raw => {
    const first = new Request(new URL(raw, origin));
    paths.push(new URL(first.url).pathname);
    if (paths.length > 1) return new Response(null, { status: 404 });
    return handleFieldData(first, async () => response);
  });
  for (const source of sources) {
    for (const code of [401, 403, 498, 499, 410, 429]) {
      for (response of [new Response(null, { status: code }), Response.json({ error: { code } })]) {
        paths.length = 0;
        const candidates = [source, sources.find(other => other !== source)];
        await assert.rejects(loadRegionalTerrain(frame, undefined, undefined, candidates), {
          status: [410, 429].includes(code) ? code : 403,
        });
        assert.deepEqual(paths, ["/api/regional/" + source.id]);
      }
    }
  }
});

function regionalTransport(t, provider) {
  const env = hosted(t);
  const paths = [];
  const upstream = t.mock.fn(provider);
  const account = request().headers;
  t.mock.method(globalThis, "fetch", async (raw, init) => {
    const target = new URL(raw, origin);
    if (target.origin !== origin) return upstream(target);
    paths.push(target.pathname);
    const headers = new Headers(init.headers);
    for (const [key, value] of account) headers.set(key, value);
    return worker.fetch(new Request(target, { ...init, headers }), env);
  });
  return { paths, upstream };
}

const regionalFrame = makeFrame(makeArea({ lat: 47, lon: 2 }), 10);
const france = regionalSources.find(source => source.id === "fr");
const canada = regionalSources.find(source => source.id === "ca");

async function assertRegionalStop(t, source, load) {
  let status;
  const { paths, upstream } = regionalTransport(t, () => new Response(null, { status }));
  for (status of [401, 403, 410, 429]) {
    paths.length = 0;
    const before = upstream.mock.callCount();
    await assert.rejects(load(), {
      status: status === 401 ? 403 : status,
      reason: status === 410 ? "retired" : status === 429 ? "throttled" : "denied",
      sessionExpired: false,
    });
    assert.deepEqual(paths, ["/api/regional/" + source.id]);
    assert.equal(upstream.mock.callCount(), before + 1);
  }
}

for (const source of regionalSources.filter(s => s.protocol === "bil" || s.protocol.startsWith("wcs"))) {
  test(source.id + " terrain refusal stops before the next regional source", t => {
    const candidates = [source, source === france ? canada : france];
    return assertRegionalStop(t, source, () => loadRegionalTerrain(regionalFrame, undefined, undefined, candidates));
  });
}

for (const [source, study] of [[canada, { lat: 47.2, lon: -81.25 }], [france, { lat: 47, lon: 2 }]]) {
  test(source.id + " terrain refusal prevents global elevation and imagery discovery", t =>
    assertRegionalStop(t, source, () => loadLiveProperty(study)));
}

test("a WCS outage or malformed raster still permits a usable BIL fallback", async t => {
  let response;
  const { paths } = regionalTransport(t, url => {
    if (url.searchParams.get("SERVICE") === "WCS") return response;
    const size = Number(url.searchParams.get("WIDTH")) * Number(url.searchParams.get("HEIGHT"));
    return new Response(new Float32Array(size).fill(32));
  });
  for (response of [new Response(null, { status: 503 }), Response.json({ error: { code: 403 } })]) {
    paths.length = 0;
    const result = await loadRegionalTerrain(regionalFrame, undefined, undefined, [canada, france]);
    assert.deepEqual(paths, ["/api/regional/ca", "/api/regional/fr"]);
    assert.equal(result.source.id, "fr");
    assert.equal(result.elevations[0], 32);
  }
});

for (const [status, expected, reason, retry] of [
  [401, 403, "denied", null],
  [403, 403, "denied", null],
  [410, 410, "retired", null],
  [429, 429, "throttled", "12"],
  [404, 404, "unavailable", null],
  [503, 503, "unavailable", "12"],
]) {
  test("Sentinel-2 reference provider " + status + " stays distinct from planner session expiry", async t => {
    const env = hosted(t);
    const upstream = t.mock.method(globalThis, "fetch", async () =>
      new Response("supplier details", { status, headers: { "Retry-After": "12", "X-Private": "supplier details" } }));
    const response = await worker.fetch(request(), env);
    assert.equal(env.RASTER_RATE.limit.mock.callCount(), 1);
    assert.equal(upstream.mock.callCount(), 1);
    assert.equal(response.status, expected);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(response.headers.get("Retry-After"), retry);
    assert.equal(response.headers.get("X-Private"), null);
    assert.doesNotMatch(await response.text(), /supplier details/);
    const error = providerError(response);
    assert.equal(error.reason, reason);
    assert.equal(error.sessionExpired, false);
  });
}
