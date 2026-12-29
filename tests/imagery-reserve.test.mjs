import assert from "node:assert/strict";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import { openCrop } from "../global-terrain.mjs";
import { loadLiveTerrain, makeArea, makeFrame } from "../live-terrain.mjs";
import { hasRegionalImagery, StudyImages } from "../landscape/imagery-discovery.ts";
import { planeLimit, retainedBytes } from "../landscape/imagery-window.ts";
import worker from "../worker/index.mjs";
import { imageryService } from "./fixtures/imagery-service.mjs";

const MiB = 1024 * 1024;
const regionalBytes = 2 * (256 * 1024 + 5 * MiB);
const southwest = { lat: 42.99, lon: -81.25 };
const sparse = { lat: 47.2, lon: -81.25 };
const editions = ["on-swoop-2025", "on-swoop-2020"];
const catalog = JSON.stringify({ features: Array.from({ length: 12 }, (_, i) => {
  const day = String(i + 1).padStart(2, "0");
  const id = "S2A_17TMH_202606" + day + "_0_L2A";
  const base = "s3://sentinel-cogs/sentinel-s2-l2a-cogs/17/T/MH/2026/6/" + id;
  return { id, collection: "sentinel-2-l2a",
    properties: { datetime: "2026-06-" + day + "T12:00:00Z", "proj:epsg": 32617, "eo:cloud_cover": i },
    assets: { visual: { href: base + "/TCI.tif" }, scl: { href: base + "/SCL.tif" } } };
}) });

function tile(frame, size, mask) {
  const n = mask ? size / 2 : size, step = mask ? 20 : 10, bands = mask ? 1 : 3;
  const west = (frame.west + frame.east) / 2 - 5 * size;
  const north = (frame.south + frame.north) / 2 + 5 * size;
  return writeArrayBuffer(new Uint8Array(n * n * bands).fill(mask ? 4 : 120), {
    width: n, height: n, BitsPerSample: Array(bands).fill(8), SampleFormat: Array(bands).fill(1),
    SamplesPerPixel: bands, PhotometricInterpretation: mask ? 1 : 2, GTRasterTypeGeoKey: 1,
    GTModelTypeGeoKey: 1, ProjectedCSTypeGeoKey: frame.epsg, ModelPixelScale: [step, step, 0],
    ModelTiepoint: [0, 0, 0, west, north, 0],
  });
}

function rangeResponse(data, range) {
  const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range);
  const last = Math.min(+end, data.byteLength - 1);
  const body = data.slice(+start, last + 1);
  return new Response(body, { status: 206, headers: {
    "Content-Type": "image/tiff", "Content-Range": "bytes " + start + "-" + last + "/" + data.byteLength,
    "Content-Length": String(body.byteLength),
  } });
}

async function study(t, { input = southwest, size = 200, deny, intercept } = {}) {
  const frame = makeFrame(makeArea(input), 2);
  const { provider, log } = imageryService({ frame });
  const mask = tile(frame, size, true), color = tile(frame, size, false);
  const requests = [];
  let bytes = 0;
  const before = { document: globalThis.document, ImageData: globalThis.ImageData,
    LandformLandscape: globalThis.LandformLandscape };
  globalThis.LandformLandscape = { hasRegionalImagery };
  globalThis.document = { createElement: () => ({
    getContext: () => ({ putImageData() {} }), toDataURL: () => "data:image/png,synthetic",
  }) };
  globalThis.ImageData = class {};
  t.after(() => Object.assign(globalThis, before));

  t.mock.method(globalThis, "fetch", async (raw, init) => {
    if (!String(raw).startsWith("/api/")) return provider(raw, init);
    const url = new URL(raw, "http://127.0.0.1");
    const path = url.pathname;
    if (path === "/api/regional/ca") {
      const [west, south, east, north] = url.searchParams.get("bbox").split(",").map(Number);
      return new Response(writeArrayBuffer(new Uint8Array(32 * 32).fill(100), {
        width: 32, height: 32, ProjectedCSTypeGeoKey: 3857, ModelTiepoint: [0, 0, 0, west, north, 0],
        ModelPixelScale: [(east - west) / 32, (north - south) / 32, 0],
      }), { headers: { "Content-Type": "image/tiff" } });
    }
    requests.push(path);
    if (deny && requests.length === 28)
      return new Response(null, { status: deny, headers: { "Content-Length": String(50 * MiB) } });
    const override = intercept?.(path, requests.length);
    if (override) return override;
    if (path === "/api/remote/canada" || path === "/api/remote/earth") {
      const body = path === "/api/remote/canada" ? '{"features":[]}' : catalog;
      bytes += body.length;
      return new Response(body);
    }
    if (path.startsWith("/api/imagery/")) {
      const response = await worker.fetch(new Request(url, init), { LOCAL_TERRAIN: "1" }, {});
      const body = await response.arrayBuffer();
      bytes += body.byteLength;
      return new Response(body, response);
    }
    assert.match(path, /^\/api\/global\/sentinel\//);
    const data = path.endsWith("/SCL.tif") ? mask : color;
    const response = rangeResponse(data, init.headers.Range);
    bytes += Number(response.headers.get("Content-Length"));
    return response;
  });
  const { imageryContext: context, loadImagery } = await loadLiveTerrain(input);
  assert.equal(context.domestic, false);
  assert.equal(context.dataset.source.id, "ca");
  return { context, loadImagery, requests, log, bytes: () => bytes };
}

test("a 12-scene multi-range startup leaves both SWOOP editions for review within the original budget", async t => {
  const { context, loadImagery, requests, log, bytes } = await study(t);
  assert.equal(await loadImagery(), undefined);
  assert.equal(context.satellite.available, 12);
  assert.equal(context.satellite.observations.length, 8);
  assert.match(context.satellite.stop, /request.*regional/i);
  assert.deepEqual(requests.slice(0, 2), ["/api/remote/canada", "/api/remote/earth"]);
  assert.ok(requests.slice(2).every(path => path.startsWith("/api/global/sentinel/")));
  assert.equal(log.length, 0);
  const { discovery, zoom } = context;
  assert.equal(requests.length, 28);
  assert.equal(discovery.requests, 4);
  assert.equal(discovery.stopped, undefined);
  assert.equal(discovery.remaining, 40 * MiB - bytes());
  assert.ok(discovery.remaining >= regionalBytes);
  const library = new StudyImages(context);
  await library.addOriginal(context.signal);
  assert.ok(library.remainingBytes >= 2 * 5 * library.grid.columns * library.grid.rows);
  for (const id of editions) await library.load(id, context.signal);
  assert.deepEqual(requests.slice(28), editions.flatMap(id => ["/api/imagery/" + id + "/catalog", "/api/imagery/" + id + "/image"]));
  assert.deepEqual(library.items.slice(-2).map(item => item.id), ["on-swoop-2025:601", "on-swoop-2020:602"]);
  assert.ok(library.remainingBytes >= 0);
  assert.equal(requests.length, 32);
  assert.equal(discovery.requests, 0);
  assert.equal(discovery.remaining, 40 * MiB - bytes());
  await assert.rejects(library.load("sentinel-2", context.signal), { code: "raster-limit" });
  assert.equal(requests.length, 32);
  assert.deepEqual(zoom, { requests: 32, remaining: 64 * MiB });
  t.diagnostic("Both local editions and the automatic search used " + bytes() + " bytes in 32 reads.");
});

test("a full-size Sentinel overview leaves room for both regional planes before the first lookup", async t => {
  const { toProjected, toGeographic } = makeArea(southwest);
  const [x, y] = toProjected(southwest.lon, southwest.lat);
  const boundary = [[[-1,-1], [-1,1], [1,1], [1,-1]].map(([u,v]) => toGeographic(x + u * 3500, y + v * 3500))];
  const { context, loadImagery } = await study(t, { input: { ...southwest, boundary }, size: 100 });
  assert.equal(await loadImagery(), undefined);
  const { columns, rows, observations, stop } = context.satellite;
  assert.equal(Math.max(columns, rows), 768);
  assert.ok(retainedBytes(observations) + 2 * columns * rows * 5 <= planeLimit);
  assert.match(stop, /memory.*regional/i);
  const library = new StudyImages(context);
  await library.addOriginal(context.signal);
  for (const id of editions) await library.load(id, context.signal);
  assert.equal(library.pins.size, 2);
  assert.ok(library.remainingBytes >= 0);
});

test("a Canadian study without a local delivery can spend all 32 starts", async t => {
  const { context, loadImagery, requests } = await study(t, { input: sparse });
  assert.equal(hasRegionalImagery(context.frame), false);
  assert.equal(await loadImagery(), undefined);
  assert.equal(context.satellite.observations.length, 10);
  assert.equal(requests.length, 32);
  assert.equal(context.discovery.requests, 0);
  assert.ok(!context.satellite.stop.includes("regional"));
});

for (const deny of [401, 403, 410, 429]) test("terminal response on the last automatic read overrides the reservation · " + deny, async t => {
  const { context, loadImagery, requests } = await study(t, { deny });
  if (deny === 401 || deny === 403) await assert.rejects(loadImagery(), { status: deny });
  else await loadImagery();
  assert.equal(context.discovery.stopped?.status, deny);
  assert.equal(context.dataset.aerial, undefined);
  const library = new StudyImages(context);
  await assert.rejects(library.load(editions[0], context.signal));
  if (deny === 401 || deny === 403) await assert.rejects(loadImagery(), { status: deny });
  else await loadImagery();
  assert.equal(requests.length, 28);
});

test("the automatic transfer allowance accounts for earlier reads without renewing or stopping the study", async t => {
  const { context, loadImagery, requests, bytes } = await study(t, { size: 320 });
  // Simulate a prior use of this study's optional transfer budget.
  const initial = context.discovery.remaining = regionalBytes + 2.5 * MiB;
  assert.equal(await loadImagery(), undefined);
  assert.match(context.satellite.stop, /transfer.*regional/i);
  assert.ok(requests.length < 28);
  assert.equal(context.discovery.remaining, initial - bytes());
  assert.ok(context.discovery.remaining >= regionalBytes);
  assert.equal(context.discovery.stopped, undefined);
  const library = new StudyImages(context);
  await library.addOriginal(context.signal);
  for (const id of editions) await library.load(id, context.signal);
  assert.equal(library.pins.size, 2);
  assert.equal(context.discovery.remaining, initial - bytes());
});

test("a stream past its declared and per-read limits stays terminal and consumed bytes are never refunded", async t => {
  const { context, loadImagery, requests } = await study(t, { intercept: path => {
    if (path !== "/api/remote/earth") return;
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(2 * MiB));
        controller.enqueue(Uint8Array.of(0));
        controller.close();
      },
    }), { headers: { "Content-Length": "12" } });
  } });
  await loadImagery();
  assert.equal(context.discovery.stopped?.code, "raster-limit");
  assert.equal(context.discovery.remaining, 38 * MiB - '{"features":[]}'.length - 1);
  const library = new StudyImages(context);
  await assert.rejects(library.load(editions[0], context.signal));
  assert.equal(requests.length, 2);
});

test("a denial on the last available range takes precedence over a pending GeoTIFF block", async t => {
  const frame = makeFrame(makeArea(southwest), 2);
  const data = tile(frame, 100, true);
  const pending = Promise.withResolvers();
  let calls = 0;
  t.mock.method(globalThis, "fetch", (_, { headers }) =>
    ++calls > 1 ? pending.promise : rangeResponse(data, headers.Range));
  const budget = { requests: 6, remaining: 40 * MiB };
  const { client } = await openCrop("/api/test", [frame.west, frame.north], [0], budget,
    new AbortController().signal, true);
  const reads = Promise.allSettled(["bytes=1-100", "bytes=200-300"].map(Range => client.request({ headers: { Range } })));
  pending.resolve(new Response(null, { status: 403 }));
  assert.deepEqual((await reads).map(result => result.reason?.status), [403, 403]);
  assert.equal(calls, 2);
  assert.equal(budget.stopped?.status, 403);
});

test("a search that stops before any clear scene explains the regional reserve", async t => {
  const { context, loadImagery, requests } = await study(t);
  context.discovery.requests = 6;
  assert.match(await loadImagery(), /request.*regional/i);
  assert.match(await loadImagery(), /request.*regional/i);
  assert.equal(context.discovery.requests, 4);
  assert.equal(context.discovery.stopped, undefined);
  assert.equal(requests.length, 2);
});

test("pending ranges cannot each spend the same unreserved bytes", async t => {
  const frame = makeFrame(makeArea(southwest), 2);
  const data = tile(frame, 100, true);
  let calls = 0;
  t.mock.method(globalThis, "fetch", (_, { headers }) => {
    calls++;
    return rangeResponse(data, headers.Range);
  });
  const budget = { requests: 32, remaining: 40 * MiB };
  const { client } = await openCrop("/api/test", [frame.west, frame.north], [0], budget,
    new AbortController().signal, true);
  budget.remaining = regionalBytes + 125;
  const [first, second] = await Promise.allSettled(["bytes=1-100", "bytes=200-299"].map(Range =>
    client.request({ headers: { Range } })));
  assert.equal(first.status, "fulfilled");
  assert.match(second.reason?.message, /transfer.*regional/i);
  assert.equal(budget.remaining, regionalBytes + 25);
  assert.equal(budget.stopped, undefined);
  assert.equal(calls, 2);
});

test("a canceled comparison cannot restore a scene or disclose a new region during setup", async t => {
  const { beginImagery } = await import("../landscape/imagery-session.ts");
  const { context, loadImagery, requests } = await study(t);
  await loadImagery();
  const count = requests.length;
  const session = beginImagery(context, () => {});
  t.after(() => session.dispose());
  assert.ok(session.grid.columns > context.satellite.columns);
  const pending = session.ready();
  assert.equal(session.preparing,true);
  const early = session.search(editions[0]);
  context.reads.abort();
  context.onDenied(403);
  await Promise.all([pending,early]);
  assert.equal(session.preparing,false);
  assert.equal(session.items.length,0);
  assert.equal(session.view.url,null);
  assert.equal(session.probe(0,0),"");
  assert.equal(requests.length,count);
});
