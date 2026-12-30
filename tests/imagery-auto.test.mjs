import assert from "node:assert/strict";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import { StudyImages, hasRegionalImagery } from "../landscape/imagery-discovery.ts";
import { beginImagery } from "../landscape/imagery-session.ts";
import { parseImageryRequest } from "../shared/providers/imagery-contract.ts";
import { planeLimit, retainedBytes } from "../landscape/imagery-window.ts";
import { makeArea, makeFrame } from "../live-terrain.mjs";
import { primaryFrame } from "./fixtures/imagery-service.mjs";

const MiB = 1024 * 1024;
const reserve = 2 * (5 * MiB + 256 * 1024);
const usgs = "usgs-naip";
const day = "2024-06-01";
const twelve = Array.from({ length: 12 }, (_, i) => i + 1);
const tiffs = new Map();

function raster({ columns, rows, west, south, east, north, epsg }) {
  const key = [columns, rows, west, south, east, north, epsg].join();
  if (!tiffs.has(key)) tiffs.set(key, writeArrayBuffer(new Uint8Array(columns * rows * 3).fill(90), {
    width: columns, height: rows, BitsPerSample: [8,8,8], SampleFormat: [1,1,1],
    SamplesPerPixel: 3, PhotometricInterpretation: 2, GTRasterTypeGeoKey: 1, GTModelTypeGeoKey: 1,
    ProjectedCSTypeGeoKey: epsg, ModelTiepoint: [0,0,0,west,north,0],
    ModelPixelScale: [(east - west) / columns, (north - south) / rows, 0],
  }));
  return tiffs.get(key);
}

async function study(t, { frame = primaryFrame, original = 100, ids = twelve, intercept, domestic = true } = {}) {
  const signal = new AbortController().signal;
  const width = (frame.east - frame.west) / .3048, height = (frame.north - frame.south) / .3048;
  const dataset = { live: true, aerial: "blob:synthetic", aerialDate: day, width, height };
  const site = { dataset, boundary: [[0,0],[0,height],[width,height],[width,0]] };
  const discovery = { requests: 31, remaining: 39 * MiB };
  const context = { dataset, site, frame, discovery, signal, domestic, overviewService: usgs,
    overviewAlpha: true, overviewPins: [original], overviewNative: .3, overviewSampling: 1 };
  const library = new StudyImages(context);
  const before = { Image: globalThis.Image, document: globalThis.document, ImageData: globalThis.ImageData };
  globalThis.Image = class {
    naturalWidth = frame.columns;
    naturalHeight = frame.rows;
    async decode() {}
  };
  globalThis.ImageData = class {};
  globalThis.document = { createElement: () => ({ toDataURL: () => "data:image/png,synthetic", getContext: () => ({
    drawImage() {}, putImageData() {}, getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
  }) }) };
  t.after(() => Object.assign(globalThis, before));
  await library.addOriginal(signal);
  const calls = [];
  let bytes = 0;
  t.mock.method(globalThis, "fetch", async raw => {
    const url = new URL(raw, "https://planner.test");
    calls.push(url.pathname);
    const request = parseImageryRequest(url);
    assert.ok(request, "expected a registered imagery request");
    const { delivery, frame: grid, pins } = request;
    const override = intercept?.(request);
    if (override) return override;
    if (pins) {
      calls[calls.length - 1] += "/" + pins.split(".")[0];
      const data = raster(grid);
      bytes += data.byteLength;
      return new Response(data, { headers: { "Content-Type": "image/tiff", "X-Imagery-Delivery": delivery.id,
        "X-Imagery-Pins": pins } });
    }
    const { west, south, east, north } = grid;
    const rings = [[[west,south],[west,north],[east,north],[east,south],[west,south]]];
    const national = delivery.id === usgs;
    const year = national ? 2024 : delivery.id === "nc-2024" ? 2026 : 2022;
    const items = (national ? ids : [year]).map(id => ({
      id, revision: "a".repeat(64), native: delivery.native ?? .3, year, date: national ? day : null, rings,
    }));
    const exposures = national ? [] : [{ date: year + "-02-01", rings }];
    // A capped page can omit the overview without proving its withdrawal.
    const limited = national && ids.length === 12 && !ids.includes(original);
    const body = JSON.stringify({ version: 1, delivery: delivery.id, frame: grid, items, exposures, limited });
    bytes += body.length;
    return new Response(body, { headers: { "Content-Type": "application/json" } });
  });
  const automatic = (id = usgs) => library.load(id, signal, undefined, true);
  return { library, context, discovery, signal, calls, automatic, bytes: () => bytes };
}

test("a 12-pin USGS startup preserves both local editions and holds the original overview", async t => {
  const { library, discovery, signal, calls, automatic, bytes } = await study(t);
  const original = library.items[0];
  await automatic();
  const cells = library.grid.columns * library.grid.rows;
  assert.equal(cells, 640 * 640);
  assert.ok(library.remainingBytes >= 2 * 5 * cells);
  assert.equal(library.items.length, 12);
  assert.equal(calls.length, 12);
  assert.ok(calls.every(path => path.startsWith("/api/imagery/usgs-naip/")));
  assert.match(library.reports.at(-1), /11 of 12.*memory.*regional/i);
  for (const id of ["nc-2024", "nc-2020"]) await library.load(id, signal);
  assert.equal(library.items[0], original);
  assert.deepEqual(library.items.slice(-2).map(item => item.id), ["nc-2024:2026", "nc-2020:2022"]);
  assert.equal(library.remainingBytes, planeLimit - retainedBytes(library.items));
  assert.ok(library.remainingBytes >= 0);
  assert.equal(discovery.requests, 31 - calls.length);
  assert.equal(discovery.remaining, 39 * MiB - bytes());
  assert.equal(discovery.stopped, undefined);
  t.diagnostic("With two NC editions, retained " + retainedBytes(library.items) + " bytes in " + library.items.length + " observations.");
});

test("a matching overview pinned last in a full USGS catalog needs no extra read or plane", async t => {
  const { library, automatic, calls } = await study(t, { original: 12 });
  await automatic();
  assert.equal(calls.length, 12);
  assert.ok(!calls.includes("/api/imagery/usgs-naip/image/12"));
  assert.equal(library.pins.size, 12);
  assert.equal(library.items.length, 12);
  assert.equal(library.pins.get("usgs-naip:12")?.item.id, 12);
  assert.match(library.reports.at(-1), /12 of 12/);
  assert.doesNotMatch(library.reports.at(-1), /reserved/i);
});

test("a reviewed retry uses the same remaining starts and skips all known images", async t => {
  const { library, discovery, signal, calls, automatic } = await study(t, { ids: [1,2,12], original: 12 });
  discovery.requests = 6;
  await automatic();
  assert.equal(discovery.requests, 4);
  assert.equal(discovery.stopped, undefined);
  assert.match(library.reports.at(-1), /request.*regional/i);
  assert.ok(library.pins.has("usgs-naip:12"));
  await library.load(usgs, signal);
  assert.deepEqual(calls, ["catalog", "image/1", "catalog", "image/2"].map(path => "/api/imagery/usgs-naip/" + path));
  assert.equal(discovery.requests, 2);
  assert.equal(library.items.length, 3);
});

test("session startup leaves four starts and two reviewed NC editions can spend them exactly", async t => {
  const { context, discovery, calls } = await study(t);
  discovery.requests = 6;
  const session = beginImagery(context, () => {});
  t.after(() => session.dispose());
  await session.ready();
  assert.equal(discovery.requests, 4);
  assert.deepEqual(calls, ["/api/imagery/usgs-naip/catalog", "/api/imagery/usgs-naip/image/1"]);
  assert.match(session.reports.at(-1), /request.*regional/i);
  for (const id of ["nc-2024", "nc-2020"]) await session.search(id);
  assert.equal(discovery.requests, 0);
  assert.deepEqual(session.items.map(o => o.id), ["usgs-naip:100", "usgs-naip:1", "nc-2024:2026", "nc-2020:2022"]);
  assert.equal(discovery.stopped, undefined);
  assert.equal(context.dataset.aerial, "blob:synthetic");
});

test("a replaced study cannot begin automatic discovery through a second signal", async t => {
  const { context, automatic, calls } = await study(t);
  context.signal = AbortSignal.abort();
  await assert.rejects(automatic(), { name: "AbortError" });
  assert.equal(calls.length, 0);
});

test("the automatic catalog and each image must fit at their response ceilings", async t => {
  const { library, discovery, automatic, calls, bytes } = await study(t);
  discovery.requests = 4;
  await automatic();
  assert.equal(calls.length, 0);
  assert.match(library.reports.at(-1), /request.*regional/i);
  discovery.requests = 20;
  discovery.remaining = reserve + 256 * 1024 - 1;
  await automatic();
  assert.equal(calls.length, 0);
  assert.match(library.reports.at(-1), /transfer.*regional/i);
  discovery.remaining++;
  await automatic();
  assert.deepEqual(calls, ["/api/imagery/usgs-naip/catalog"]);
  assert.equal(discovery.remaining, reserve + 256 * 1024 - bytes());
  assert.equal(discovery.stopped, undefined);
  assert.match(library.reports.at(-1), /0 of 12.*transfer.*regional/i);
  // Exercise the exact image ceiling and one byte below after the catalog.
  const catalogBytes = bytes();
  discovery.remaining = reserve + catalogBytes + 5 * MiB - 1;
  await automatic();
  assert.equal(calls.length, 2);
  assert.equal(discovery.remaining, reserve + 5 * MiB - 1);
  discovery.remaining = reserve + catalogBytes + 5 * MiB;
  await automatic();
  assert.equal(calls.length, 4);
  assert.equal(calls.at(-1), "/api/imagery/usgs-naip/image/1");
  assert.ok(discovery.remaining >= reserve);
  assert.match(library.reports.at(-1), /1 of 12.*transfer.*regional/i);
});

test("an automatic USGS lookup outside regional coverage has the full study allowance", async t => {
  const frame = makeFrame(makeArea({ lat: 40, lon: -104 }), 2);
  assert.equal(hasRegionalImagery(frame), false);
  const { library, discovery, automatic, calls } = await study(t, { frame, ids: [1,2,100] });
  discovery.requests = 3;
  discovery.remaining = 5 * MiB;
  await automatic();
  assert.equal(library.items.length, 3);
  assert.equal(calls.length, 3);
  assert.equal(discovery.requests, 0);
  assert.doesNotMatch(library.reports.at(-1), /reserve/i);
});

test("automatic discovery cannot contact other recipients or run after denial", async t => {
  const { automatic, context, calls } = await study(t);
  for (const id of ["nc-2024", "fpac-naip", "sentinel-2"]) await assert.rejects(automatic(id), /eligible/i);
  context.overviewService = undefined;
  await assert.rejects(automatic(), /eligible/i);
  context.overviewService = usgs;
  context.denied = 403;
  await assert.rejects(automatic(), /eligible/i);
  assert.equal(calls.length, 0);
});

test("a non-US frame cannot run automatic USGS discovery", async t => {
  const { automatic, calls } = await study(t, { domestic: false });
  await assert.rejects(automatic(), /eligible/i);
  assert.equal(calls.length, 0);
});

test("a denial during the catalog read prevents the next disclosure", async t => {
  const { context, automatic, calls } = await study(t, {
    intercept() { context.denied = 403; },
  });
  await assert.rejects(automatic(), /eligible/i);
  assert.deepEqual(calls, ["/api/imagery/usgs-naip/catalog"]);
});

test("a denial during the first image stops both decoding and subsequent reads", async t => {
  const { library, context, automatic, calls } = await study(t, {
    intercept({ pins }) { if (pins) context.denied = 403; },
  });
  await assert.rejects(automatic(), /eligible/i);
  assert.equal(calls.length, 2);
  assert.equal(library.items.length, 1);
});

for (const status of [401, 403, 410, 429]) test("an automatic image refusal remains terminal · " + status, async t => {
  const { library, discovery, calls, signal, automatic } = await study(t, {
    intercept: request => request.pins && new Response(null, { status, headers: { "Content-Length": String(50 * MiB) } }),
  });
  await assert.rejects(automatic(), { status });
  assert.equal(discovery.stopped?.status, status);
  await assert.rejects(library.load("nc-2024", signal), { status });
  assert.equal(calls.length, 2);
  assert.equal(library.items.length, 1);
});

test("an oversized streamed image stops further reads and cannot be refunded as a reserve", async t => {
  const { library, discovery, calls, signal, automatic, bytes } = await study(t, {
    intercept: request => request.pins && new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(5 * MiB));
        controller.enqueue(Uint8Array.of(0));
        controller.close();
      },
    }), { headers: { "Content-Type": "image/tiff", "X-Imagery-Delivery": usgs, "X-Imagery-Pins": request.pins } }),
  });
  await assert.rejects(automatic(), { code: "raster-limit" });
  assert.equal(discovery.remaining, 34 * MiB - bytes() - 1);
  await assert.rejects(library.load("nc-2024", signal), { code: "raster-limit" });
  assert.equal(calls.length, 2);
  assert.equal(library.items.length, 1);
});

test("a catalog over its own limit remains terminal even when the study has ample space", async t => {
  const { discovery, calls, automatic, library, signal } = await study(t, {
    intercept: () => new Response("{}", { headers: { "Content-Length": String(256 * 1024 + 1) } }),
  });
  await assert.rejects(automatic(), { code: "raster-limit" });
  await assert.rejects(library.load("nc-2024", signal), { code: "raster-limit" });
  assert.equal(discovery.requests, 30);
  assert.equal(discovery.remaining, 39 * MiB);
  assert.equal(calls.length, 1);
});
