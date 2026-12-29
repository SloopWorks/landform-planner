import assert from "node:assert/strict";
import test from "node:test";
import { providerError } from "../shared/evidence/transport.ts";
import { regionalSources } from "../field-data.mjs";
import { loadRegionalTerrain } from "../regional-terrain.mjs";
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

function hosted(t) {
  return {
    LANDFORM_INVITES: JSON.stringify([{ subject: "42", emails: [] }]),
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ id: profile, github_id: "42" }) }) }) },
    RASTER_RATE: { limit: t.mock.fn(async () => ({ success: true })) },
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
