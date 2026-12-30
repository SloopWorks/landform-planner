import assert from "node:assert/strict";
import test from "node:test";
import { providerError } from "../shared/evidence/transport.ts";
import { writeArrayBuffer } from "geotiff";
import { loadGlobalImagery, rasterRequest } from "../global-terrain.mjs";
import { loadLiveTerrain, requestPropertyDetail } from "../live-terrain.mjs";
import { chooseImagery } from "../landscape/imagery-choice.ts";
import { StudyImages } from "../landscape/imagery-discovery.ts";
import { fieldMask } from "../landscape/imagery-window.ts";
import { zoomRead } from "../landscape/imagery-zoom.ts";
import { readNcAnalysis } from "../landscape/nc-imagery.ts";
import worker from "../worker/index.mjs";
import { imageryService, primaryFrame } from "./fixtures/imagery-service.mjs";
import { feature, frame, install, studyImages } from "./fixtures/sentinel-scenes.mjs";

const start = Date.UTC(2026, 11, 29);
const retryAt = start + 60_000;
const limited = (status = 429, delay = "60") => new Response(null, { status, headers: { "Retry-After": delay } });
function clock(t) {
  let now = start;
  t.mock.method(Date, "now", () => now);
  return (ms) => {
    now = start + ms;
  };
}

async function regional(t) {
  const setTime = clock(t);
  const library = studyImages(primaryFrame);
  const { context } = library;
  Object.assign(context.dataset, { crs: "EPSG:32617", referenceFrame: [557000, 4002000, 557512, 4002512] });
  context.site.center = { lat: 36, lon: -80.36 };
  const { provider } = imageryService({ frame: primaryFrame });
  const previous = { document: globalThis.document, ImageData: globalThis.ImageData };
  t.after(() => Object.assign(globalThis, previous));
  globalThis.document = { createElement: () => ({ getContext: () => ({ putImageData() {} }) }) };
  globalThis.ImageData = class {};
  const calls = [];
  let next;
  t.mock.method(globalThis, "fetch", async (path, init) => {
    if (!String(path).startsWith("/api/")) return provider(path, init);
    const url = new URL(path, "http://127.0.0.1");
    calls.push(url.pathname);
    if (url.pathname.startsWith("/api/imagery/nc-rgbn/")) return new Response(null, { status: 404 });
    const response = next;
    next = undefined;
    return response ?? worker.fetch(new Request(url, init), { LOCAL_TERRAIN: "1" }, {});
  });
  const load = (id = "nc-2024") => library.load(id, context.signal);
  await load();
  assert.equal(library.pins.size, 1);
  calls.length = 0;
  const preference = { priority: "detail" };
  const choice = chooseImagery(library.items, fieldMask(context.site, library.grid), preference);
  const read = zoomRead(library, choice, preference, context.signal);
  const crop = () => read([0, 0, 100, 100], 128, context.signal);
  return {
    context,
    calls,
    setTime,
    load,
    crop,
    fail: (response) => {
      next = response;
    },
  };
}

test("a throttled NC refresh leaves zoom on the verified overview until the supplier allows reads", async (t) => {
  const { context, calls, setTime, load, crop, fail } = await regional(t);
  const { discovery, zoom } = context;
  fail(limited());
  await assert.rejects(load(), { status: 429, retryAt });
  setTime(59_999);
  const held = await crop();
  assert.deepEqual(calls, ["/api/imagery/nc-2024/catalog"]);
  assert.equal(held.degraded, true);
  assert.match(held.sample(10, 10), /fallback/i);
  held.close();
  assert.deepEqual(zoom, { requests: 32, remaining: 64 * 1024 * 1024 });
  setTime(60_000);
  await assert.rejects(load(), discovery.stopped);
  assert.equal(calls.length, 1);
  const fresh = await crop();
  assert.equal(fresh.degraded, false);
  fresh.close();
  assert.equal(calls[1], "/api/imagery/nc-2024/image");
  assert.equal(zoom.requests, 31);
});

test("a zoom 503 with an HTTP date blocks NC analysis and earlier flights without stopping discovery", async (t) => {
  const { context, calls, setTime, load, crop, fail } = await regional(t);
  const before = { ...context.discovery };
  fail(limited(503, new Date(retryAt).toUTCString()));
  (await crop()).close();
  assert.equal(context.zoom.stopped.status, 503);
  await assert.rejects(readNcAnalysis(context, context.signal), { retryAt });
  await assert.rejects(load("nc-2020"), { retryAt });
  assert.deepEqual(context.discovery, before);
  assert.deepEqual(calls, ["/api/imagery/nc-2024/image"]);
  setTime(60_000);
  await load("nc-2020");
  assert.equal(calls.length, 3);
  assert.equal(context.zoom.stopped.status, 503);
});

for (const direction of ["catalog", "range"])
  test("Sentinel " + direction + " cooldown covers both Earth Search and pinned scenes", async (t) => {
    clock(t);
    const log = install(t, [feature(1)]);
    const { scenes } = await loadGlobalImagery({ frame });
    const { context } = studyImages(frame);
    const calls = [];
    t.mock.method(globalThis, "fetch", async (path) => {
      calls.push(path);
      return calls.length === 1 ? limited() : new Response(null, { status: 404 });
    });
    const catalog = () => loadGlobalImagery({ frame, budget: context.discovery });
    const range = () => loadGlobalImagery({ frame, scenes, budget: context.zoom });
    const [first, second] = direction === "catalog" ? [catalog, range] : [range, catalog];
    await assert.rejects(first(), { status: 429, retryAt });
    await assert.rejects(second(), { retryAt });
    assert.equal(calls.length, 1);
    assert.equal(log.requests.length, 3);
  });

function terrain(p) {
  const width = +p.get("columns"),
    height = +p.get("rows"),
    west = +p.get("west");
  const step = (+p.get("east") - west) / width;
  return new Response(
    writeArrayBuffer(new Uint8Array(width * height).fill(100), {
      width,
      height,
      ProjectedCSTypeGeoKey: +p.get("epsg"),
      ModelTiepoint: [0, 0, 0, west, +p.get("north"), 0],
      ModelPixelScale: [step, step, 0],
    }),
    {
      headers: {
        "Content-Type": "image/tiff",
        "X-Terrain-Quality": "bare-earth",
        "X-Terrain-Native-Meters": "1",
        "X-Raster-Source-Ids": "41",
      },
    },
  );
}
function original(p) {
  const png = new DataView(new ArrayBuffer(26));
  [0x89504e47, 0x0d0a1a0a, 13, 0x49484452, +p.get("columns"), +p.get("rows")].forEach((n, i) =>
    png.setUint32(4 * i, n),
  );
  png.setUint16(24, 0x0806);
  return new Response(png.buffer, {
    headers: {
      "Content-Type": "image/png",
      "X-Imagery-Native-Meters": "0.6",
      "X-Acquisition-Date": "2025-07-04",
      "X-Raster-Source-Ids": "22",
      "X-Imagery-Delivery": "usgs-naip",
    },
  });
}

async function originalStudy(t, reply) {
  const setTime = clock(t);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (raw, init) => {
    const { pathname, searchParams } = new URL(raw, "https://planner.test");
    if (pathname === "/api/us/elevation") return terrain(searchParams);
    if (pathname === "/api/us/imagery" && !searchParams.has("sourceIds")) return original(searchParams);
    calls.push(pathname);
    return reply(calls.length, init.signal);
  });
  const { loadImagery, imageryContext: context } = await loadLiveTerrain({ lat: 36, lon: -81 });
  await loadImagery();
  const { dataset, signal } = context;
  t.after(() => URL.revokeObjectURL(dataset.aerial));
  assert.ok(dataset.detailSource.imagerySpacing);
  const library = new StudyImages(context);
  const lookup = () => library.load("usgs-naip", signal);
  const detail = (display) =>
    requestPropertyDetail(dataset, { bounds: [0, 0, 200, 200], pixels: 128, imagery: true, display });
  return { setTime, calls, context, lookup, detail };
}

for (const direction of ["discovery", "direct"])
  test("USGS " + direction + " cooldown covers original detail without spending display allowance", async (t) => {
    const { setTime, calls, context, lookup, detail } = await originalStudy(t, (n) =>
      n === 1 ? limited(503) : new Response(null, { status: 404 }),
    );
    const { discovery, zoom } = context;
    if (direction === "direct") {
      await detail(false);
      assert.equal(discovery.requests, 31);
      assert.equal(discovery.stopped, undefined);
      await assert.rejects(lookup(), { retryAt });
    } else {
      await assert.rejects(lookup(), { status: 503, retryAt });
    }
    await detail(true);
    await detail(false);
    assert.deepEqual(calls, [direction === "direct" ? "/api/us/imagery" : "/api/imagery/usgs-naip/catalog"]);
    assert.deepEqual(zoom, { requests: 32, remaining: 64 * 1024 * 1024 });
    setTime(60_000);
    await detail(false);
    assert.equal(calls.length, 2);
    assert.equal(zoom.requests, 32);
    if (direction === "discovery") await assert.rejects(lookup(), { status: 503 });
    else await lookup();
    assert.equal(calls.length, direction === "direct" ? 3 : 2);
  });

test("a refusal arriving after a direct throttle ends the entire study even past its cooldown", async (t) => {
  const refusal = Promise.withResolvers();
  const { setTime, calls, context, detail } = await originalStudy(t, (n) => {
    if (n === 1) return new Response(null, { status: 429 });
    if (n === 2) return refusal.promise;
    return new Response(null, { status: 404 });
  });
  const direct = detail(false);
  const display = detail(true);
  await direct;
  assert.equal(calls.length, 2);
  await detail(false);
  refusal.resolve(new Response(null, { status: 403 }));
  await assert.rejects(display, { status: 403 });
  assert.equal(calls.length, 2, "429 without Retry-After uses a default cooldown");
  assert.equal(context.denied, 403);
  setTime(120_000);
  for (const visible of [false, true]) await assert.rejects(detail(visible), { status: 403 });
  assert.equal(calls.length, 2);
});

test("concurrent throttles keep the longest deadline without leaking across recipients or studies", async (t) => {
  const setTime = clock(t);
  const { discovery, zoom } = studyImages(frame).context;
  const calls = [];
  const replies = [limited(429, "5"), limited(503, "60"), limited(429, "10")];
  t.mock.method(globalThis, "fetch", async (path) => {
    calls.push(path);
    return replies.shift() ?? new Response(null, { status: 404 });
  });
  const usgs = "/api/us/imagery?sourceIds=22";
  const read = (path, budget) => rasterRequest(path, undefined, budget, 1024);
  await Promise.all([1, 2, 3].map(() => assert.rejects(read(usgs, discovery), { status: 429 })));
  setTime(11_000);
  await assert.rejects(read("/api/imagery/usgs-naip/image", zoom), { retryAt });
  await read("/api/us/imagery?sourceIds=2147483650", zoom);
  await read("/api/us/elevation", zoom);
  await read(usgs, studyImages(frame).context.zoom);
  assert.equal(calls.length, 6);
  assert.equal(zoom.requests, 30);
});

test("a catalog denial cancels an outstanding project detail before the caller handles it", async t => {
  const stall = Promise.withResolvers();
  const { calls, context, lookup, detail } = await originalStudy(t, (n, signal) => {
    if (n === 2) return new Response(null, { status: 403 });
    signal.addEventListener("abort", () => stall.reject(signal.reason), { once: true });
    return stall.promise;
  });
  const notices = [];
  context.onDenied = status => notices.push(status);
  const blocked = detail(false).catch(error => error.status);
  try {
    await assert.rejects(lookup(), { status: 403 });
    assert.deepEqual(notices, [403]);
    assert.ok(context.reads.signal.aborted);
    assert.equal(await blocked, 403);
    await assert.rejects(detail(true), { status: 403 });
    assert.equal(calls.length, 2);
  } finally {
    stall.resolve(new Response(null, { status: 404 }));
    await blocked;
  }
});

for (const pair of [[410, 401], [401, 403]]) {
  test("the original and the catalog share a session expiry across budgets " + pair, async t => {
    const headers = [Promise.withResolvers(), Promise.withResolvers()];
    const started = Promise.withResolvers();
    const { calls, context, lookup, detail } = await originalStudy(t, n => {
      if (n === 2) started.resolve();
      return headers[n - 1].promise;
    });
    const notices = [];
    context.onDenied = status => notices.push(status);
    const jobs = Promise.allSettled([detail(true), lookup()]);
    await started.promise;
    headers.forEach((gate, i) => gate.resolve(new Response(null, { status: pair[i] })));
    const results = await jobs;
    assert.ok(results.every(result => result.status === "rejected"));
    assert.deepEqual(notices, [401]);
    assert.equal(context.denied, 401);
    await assert.rejects(detail(false), { status: 401 });
    assert.equal(calls.length, 2);
  });
}

for (const status of [401, 403, 410, 429, 503])
  test("a single-source retry at body cancellation honors the received status " + status, async t => {
    const advance = clock(t);
    const access = {};
    let expired = false, expiredAtCancel;
    const request = (state = access) => rasterRequest("/api/remote/hihydro", undefined,
      { access:state, remaining:1024, requests:1, onSessionExpired:() => { expired = true; } }, 1024);
    let calls = 0, retry;
    t.mock.method(globalThis, "fetch", async () => {
      if (++calls > 1) return new Response(null, { status:404 });
      const body = new ReadableStream({ cancel() {
        expiredAtCancel = expired;
        retry = request().catch(e => e);
      } });
      return new Response(body, { status, headers:{ "Retry-After":"60" } });
    });
    await assert.rejects(request(), { status });
    const error = await retry;
    assert.equal(expiredAtCancel, status === 401);
    assert.equal(calls, 1);
    if (status === 429 || status === 503) {
      assert.equal(error.retryAt, retryAt);
      advance(60_000);
      assert.equal(await request(), null);
    } else {
      assert.equal(error.status, status);
      advance(60_000);
      await assert.rejects(request(), { status });
      assert.equal(calls, 1);
    }
    assert.equal(await request({}), null, "a new study can read independently");
  });

for (const status of [403, 410, 429, 503]) {
  for (const first of ["contours", "elevation"]) {
    test("3DEP " + first + " " + status + " shares a stop with the other rendering of the same DEM", async t => {
      const setTime = clock(t);
      const previous = globalThis.LandformLandscape;
      t.after(() => { globalThis.LandformLandscape = previous; });
      const scopes = new WeakMap();
      function studyServices(d) {
        if (!scopes.has(d)) scopes.set(d, { elevation: {} });
        return scopes.get(d);
      }
      globalThis.LandformLandscape = { studyServices };
      let crops = 0;
      t.mock.method(globalThis, "fetch", async raw => {
        const url = new URL(raw, "https://planner.test");
        assert.equal(url.pathname, "/api/us/elevation");
        if (url.searchParams.has("sourceIds") && ++crops === 1 && first === "elevation")
          return limited(status, "120");
        return terrain(url.searchParams);
      });
      const open = async () => (await loadLiveTerrain({ lat: 36, lon: -81 })).site.dataset;
      const dataset = await open();
      const { elevation } = studyServices(dataset);
      const request = d => requestPropertyDetail(d, { bounds: [0, 0, 200, 200], pixels: 128, elevation: true });
      const terminal = status === 403 || status === 410;
      if (first === "contours") {
        if (terminal) elevation.refusal = providerError(limited(status));
        else elevation.retryAt = start + 120_000;
      } else {
        const result = request(dataset);
        if (terminal) await assert.rejects(result, { status });
        else assert.ok(!(await result).elevation);
        if (terminal) assert.equal(elevation.refusal?.reason, status === 410 ? "retired" : "denied");
        else assert.equal(elevation.retryAt, start + 120_000);
      }
      const expected = Number(first === "elevation");
      setTime(61_000);
      if (terminal && expected) await assert.rejects(request(dataset), { status });
      else assert.ok(!(await request(dataset)).elevation);
      assert.equal(crops, expected);
      setTime(121_000);
      if (!terminal) assert.ok((await request(dataset)).elevation);
      assert.equal(crops, expected + Number(!terminal));
      assert.ok((await request(await open())).elevation);
      assert.equal(crops, expected + Number(!terminal) + 1);
    });
  }
}
