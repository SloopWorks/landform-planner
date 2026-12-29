import assert from "node:assert/strict";
import test from "node:test";
import { providerError } from "../shared/evidence/transport.ts";
import worker from "../worker/index.mjs";

const origin = "https://planner.invalid";
const url = origin + "/api/reference/satellite?epsg=3857&bbox=0,0,10,10&width=1&height=1";
const profile = "fixture";
function request(headers = {}) {
  return new Request(url, {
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
