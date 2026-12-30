import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { defaultsAtlas } from "../landscape/atlas.ts";
import { atlasControls } from "../landscape/atlas-controller.ts";
import { writeArrayBuffer } from "geotiff";
import assert from "node:assert/strict";
import { loadLife } from "../landscape/atlas-life.ts";
import { loadCrop } from "../landscape/atlas-crops.ts";
import { bindProviderProfile, ProviderError, requestScope } from "../shared/evidence/transport.ts";
import { study } from "../scripts/atlas-crops-frame.mjs";
import worker from "../worker/index.mjs";

const origin = "https://planner.invalid";
const profile = "test-profile";
const header = "X-Landform-Profile";
const fresh = () => new AbortController().signal;
const read = (id, signal) =>
  ["csb", "jrc"].includes(id) ? loadCrop(id, study, signal) : loadLife(id, study, signal);
bindProviderProfile(profile);

test("an old Atlas tab cannot disclose a study under a replacement cookie", async t => {
  const env = {
    LANDFORM_INVITES: JSON.stringify([{ subject: "42", emails: [] }]),
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ id: "different-profile", github_id: "42" }) }) }) },
    RASTER_RATE: { limit: t.mock.fn(async () => ({ success: false })) },
  };
  const requests = [];
  const outbound = t.mock.fn();
  t.mock.method(globalThis, "fetch", async (path, init) => {
    if (!path.startsWith("/api/atlas/")) {
      outbound();
      throw Error("Unexpected outbound request");
    }
    const headers = new Headers(init.headers);
    requests.push({ path, headers, init });
    headers.set("Origin", origin);
    headers.set("Cookie", "__Host-lf=" + "a".repeat(43));
    return worker.fetch(new Request(origin + path, { headers }), env);
  });
  for (const id of ["landfire", "edit", "inat", "csb", "jrc"]) {
    await assert.rejects(read(id, fresh()), { reason: "denied", sessionExpired: true });
    const { path, headers, init } = requests.at(-1);
    assert.ok(path.startsWith("/api/atlas/"));
    assert.equal(headers.get(header), profile);
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.equal(init.credentials, "same-origin");
    if (id === "csb") assert.equal(headers.get("Range"), "bytes=0-16383");
    else if (id === "jrc") assert.match(headers.get("Range"), /^bytes=0-/);
    else assert.equal(headers.get("Range"), null);
  }
  assert.equal(requests.length, 5);
  assert.equal(env.RASTER_RATE.limit.mock.callCount(), 0);
  assert.equal(outbound.mock.callCount(), 0);

  // Earlier clients without the optional header still require a valid cookie.
  const path = origin + requests[0].path;
  assert.equal((await worker.fetch(new Request(path), env)).status, 401);
  const headers = { Cookie: "__Host-lf=" + "a".repeat(43) };
  assert.equal((await worker.fetch(new Request(path, { headers }), env)).status, 429);
  assert.equal(env.RASTER_RATE.limit.mock.callCount(), 1);
  assert.equal(outbound.mock.callCount(), 0);
});

for (const id of ["landfire", "edit", "csb"]) {
  test(id + " separates expiry, refusal, retirement, throttle and outage", async t => {
    let status;
    t.mock.method(globalThis, "fetch", async () =>
      new Response("do not display the response", { status, headers: { "Retry-After": "5" } }));
    for (const [code, reason] of [[401, "denied"], [403, "denied"], [410, "retired"], [429, "throttled"], [503, "unavailable"]]) {
      status = code;
      await assert.rejects(read(id, fresh()), e => {
        assert.ok(e instanceof ProviderError);
        assert.equal(e.reason, reason);
        assert.equal(e.sessionExpired, code === 401);
        if (code === 429) assert.ok(e.retryAt > Date.now());
        assert.doesNotMatch(e.message, /do not display/);
        return true;
      });
    }
  });
}

test("CSB root and leaf ranges stay bound to the same tab and preserve a later refusal", async t => {
  const root = gzipSync(Uint8Array.of(1, 0, 0, 8, 1)); // One entry pointing to a leaf at offset 0.
  const bytes = Buffer.alloc(16384);
  bytes.write("PMTiles");
  bytes[7] = 3;
  bytes.set([2, 2, 1, 0, 10], 97);
  bytes.writeBigUInt64LE(127n, 8);
  bytes.writeBigUInt64LE(BigInt(root.length), 16);
  bytes.writeBigUInt64LE(16384n, 40);
  bytes.set(root, 127);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path, init) => {
    const headers = new Headers(init.headers);
    calls.push([headers.get(header), headers.get("Range")]);
    if (calls.length === 2) return new Response(null, { status: 403 });
    return new Response(bytes, {
      status: 206, headers: { "Content-Range": "bytes 0-16383/20000", "Content-Length": "16384" },
    });
  });
  await assert.rejects(read("csb", fresh()), { reason: "denied", sessionExpired: false });
  assert.deepEqual(calls, [[profile, "bytes=0-16383"], [profile, "bytes=16384-16391"]]);
});

for (const id of ["csb", "jrc"]) {
  test(id + " stops refusals and cooldowns until reset, preserving the layer on an outage", async t => {
    globalThis.cancelAnimationFrame = () => {};
    t.after(() => { delete globalThis.cancelAnimationFrame; });
    let status;
    const requests = [];
    t.mock.method(globalThis, "fetch", async () => {
      requests.push(status);
      const headers = status === 429 ? { "Retry-After": "90" } : {};
      return new Response(null, { status, headers });
    });
    const atlas = defaultsAtlas(false);
    const v = { atlas, site: { boundary: study.boundary }, transform: study, demo: false };
    const invalidated = [];
    const controls = atlasControls({ state: () => v, render() {}, active: () => true,
      invalidateOutputs: exportable => invalidated.push(exportable) });
    const click = action => controls.click({ target: { closest: () => ({ dataset: { atlas: action } }) } });
    async function load() {
      click("load:" + id);
      for (let i = 0; i < 100 && atlas.pending.length; i++) await turn();
      assert.deepEqual(atlas.pending, []);
    }
    for (status of [403, 410, 429, 503]) {
      controls.reset();
      requests.length = 0;
      invalidated.length = 0;
      const previous = { id };
      atlas.layers[id] = previous;
      atlas.origin[id] = "live";
      const withdrawn = status === 403 || status === 410;
      const first = load();
      v.site = { ...v.site }; // Grading retains this Atlas while replacing the site object.
      await first;
      assert.equal(atlas.layers[id], withdrawn ? undefined : previous);
      click("cancel");
      await load();
      assert.deepEqual(requests, status === 503 ? [503, 503] : [status]);
      assert.deepEqual(invalidated, withdrawn ? [true] : []);
    }
  });
}

test("JRC preserves a typed expiry when a later GeoTIFF range loses access", async t => {
  const side = 512;
  const bytes = writeArrayBuffer(new Uint8Array(side * side).fill(51), {
    width: side, height: side, BitsPerSample: [8], SamplesPerPixel: 1,
    SampleFormat: [1], PhotometricInterpretation: 1,
    GTRasterTypeGeoKey: 1, GTModelTypeGeoKey: 2, GeographicTypeGeoKey: 4326,
    ModelPixelScale: [10 / side, 10 / side, 0], ModelTiepoint: [0, 0, 0, -90, 40, 0],
  });
  const calls = [];
  let expired = false;
  t.mock.method(globalThis, "fetch", async (path, init) => {
    const headers = new Headers(init.headers);
    assert.equal(headers.get(header), profile);
    const [, from, end] = /^bytes=(\d+)-(\d+)$/.exec(headers.get("Range"));
    const last = Math.min(+end, bytes.byteLength - 1);
    calls.push(+from);
    if (expired && +from) return new Response(null, { status: 401 });
    return new Response(bytes.slice(+from, last + 1), {
      status: 206, headers: { "Content-Range": "bytes " + from + "-" + last + "/" + bytes.byteLength,
        "Content-Length": String(last - from + 1) },
    });
  });
  assert.equal((await read("jrc", fresh())).frames[0].grid.values.find(v => v !== null), 51);
  assert.deepEqual(calls, [0, 65536]);
  calls.length = 0;
  expired = true;
  await assert.rejects(read("jrc", fresh()), { reason: "denied", sessionExpired: true });
  assert.deepEqual(calls, [0, 65536]);
});

test("cancel does not renew a refused Atlas life provider or prevent other lookups", async t => {
  const requested = [];
  const signal = fresh();
  t.mock.method(globalThis, "fetch", async path => {
    requested.push(path.split("?")[0]);
    return path.includes("/edit?") ? new Response(null, { status: 403 }) :
      Response.json({ id: "inat", scope: "regional" });
  });
  const first = requestScope(signal);
  await assert.rejects(read("edit", first.signal), { reason: "denied", sessionExpired: false });
  first.abort();
  const second = requestScope(signal);
  await assert.rejects(read("edit", second.signal), { reason: "denied", sessionExpired: false });
  assert.equal((await read("inat", second.signal)).id, "inat");
  assert.deepEqual(requested, ["/api/atlas/life/edit", "/api/atlas/life/inat"]);
});

for (const id of ["csb", "jrc", "landfire", "hls", "gbif"]) {
  test(id + " keeps the same supplier decision through a fresh outline but releases it on a new survey", async t => {
    globalThis.cancelAnimationFrame = () => {};
    t.after(() => { delete globalThis.cancelAnimationFrame; });
    let status;
    const calls = [];
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    t.mock.method(globalThis, "fetch", async path => {
      calls.push(path);
      return new Response(null, { status, headers: { "Retry-After": "120" } });
    });
    const v = { atlas: defaultsAtlas(false), site: { boundary: study.boundary },
      transform: { toGeo: study.toGeo, toLocal: study.toLocal }, demo: false };
    const controls = atlasControls({ state: () => v, active: () => true, render() {} });
    const services = () => ({ sda: {}, terrascope: {}, elevation: {} });
    async function applyAndLoad(access) {
      controls.reset(v.atlas, access);
      v.site = { boundary: study.boundary.slice() };
      v.atlas = defaultsAtlas(false);
      controls.click({ target: { closest: () => ({ dataset: { atlas: "load:" + id } }) } });
      for (let i = 0; i < 100 && v.atlas.pending.length; i++) await turn();
      assert.deepEqual(v.atlas.pending, []);
    }
    for (status of [403, 410, 429]) {
      calls.length = 0;
      const access = services();
      await applyAndLoad(access);
      const first = calls.length;
      assert.ok(first > 0);
      now += 61_000;
      await applyAndLoad(access);
      assert.equal(calls.length, first, "no repeat at 61s for " + status);
      now += 60_000;
      await applyAndLoad(access);
      assert.equal(calls.length, status === 429 ? 2 * first : first, "only a temporary pause expires");
      const before = calls.length;
      await applyAndLoad(services());
      assert.equal(calls.length, before + first);
    }
  });
}

test("a new outline cancels stale work and keeps the survey's request budget", async t => {
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => { delete globalThis.cancelAnimationFrame; });
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const calls = [];
  const hold = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async (_path, init) => {
    calls.push(init.signal);
    return calls.length === 1 ? hold.promise : new Response(null, { status: 404 });
  });
  const v = { atlas: defaultsAtlas(false), site: { boundary: study.boundary },
    transform: { toGeo: study.toGeo, toLocal: study.toLocal }, demo: false };
  const controls = atlasControls({ state: () => v, active: () => true, render() {} });
  const services = { sda: {}, terrascope: {}, elevation: {} };
  function applyAndLoad() {
    controls.reset(v.atlas, services);
    v.site = { boundary: study.boundary.slice() };
    v.atlas = defaultsAtlas(false);
    controls.click({ target: { closest: () => ({ dataset: { atlas: "load:gbif" } }) } });
  }
  applyAndLoad();
  await turn();
  assert.equal(calls.length, 1);
  applyAndLoad();
  assert.equal(calls[0].aborted, true);
  hold.resolve(Response.json({ id: "gbif", scope: "regional", summary: "Old area" }));
  await turn();
  assert.equal(v.atlas.layers.gbif, undefined);
  for (let i = 2; i < 81; i++) {
    applyAndLoad();
    await turn();
  }
  assert.equal(calls.length, 80);
  assert.match(v.atlas.errors.gbif, /Study request limit/);
});
