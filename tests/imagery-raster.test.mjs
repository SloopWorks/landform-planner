import assert from "node:assert/strict";
import test from "node:test";
import { deflateSync } from "node:zlib";
import proj4 from "proj4";
import { imagerySource } from "../shared/sources/imagery.ts";
import { decodeRgbn } from "../landscape/imagery-tiff.ts";
import { fieldMask, mapPlane } from "../landscape/imagery-window.ts";
import { clippedCenters, cropAxes } from "../landscape/imagery-sampling.ts";
import { clipAerial, decodeAerial } from "../landscape/imagery-raster.ts";
import { chooseImagery } from "../landscape/imagery-choice.ts";
import { observationMatches } from "./fixtures/imagery-choice.mjs";
import { zoomRead } from "../landscape/imagery-zoom.ts";
import { epochTags } from "./fixtures/nc-imagery.mjs";
import { syntheticOrtho } from "./fixtures/private-ortho.mjs";

const frame = {
  epsg: 32617,
  west: 557000,
  south: 4002006,
  east: 557008,
  north: 4002012,
  columns: 8,
  rows: 4,
};
function box(left, top, right, bottom, grid = frame) {
  const x = (col) => grid.west + (col * (grid.east - grid.west)) / grid.columns;
  const y = (row) => grid.north - (row * (grid.north - grid.south)) / grid.rows;
  return [
    [x(left), y(top)],
    [x(right), y(top)],
    [x(right), y(bottom)],
    [x(left), y(bottom)],
    [x(left), y(top)],
  ];
}
const whole = box(0, 0, 8, 4);
const item = {
  id: 201,
  revision: "a".repeat(64),
  native: 0.3,
  year: 2023,
  date: "2023-06-12",
  rings: [whole],
};
const naip = { delivery: "usgs-naip", frame, item, exposures: [] };
const nc = {
  delivery: "nc-2024",
  frame,
  exposures: [],
  item: { ...item, native: imagerySource("nc-2024").native, year: 2025, date: null },
};

function fixture({ grid = frame, ...options } = {}) {
  const { west, south, east, north, epsg, columns: width, rows: height } = grid;
  return syntheticOrtho(
    { dataset: { crs: "EPSG:" + epsg, extent: [west, south, east, north] } },
    { width, height, pixel: (x, y) => [x, y + 7, 200], ...options },
  );
}
const read = (bytes = fixture(), request = naip, signal = new AbortController().signal) =>
  decodeAerial(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), request, signal);
const pixel = (obs, col, row = 0) => {
  const i = 4 * (row * frame.columns + col);
  return [...obs.rgba.subarray(i, i + 4)];
};
const alpha = (obs) =>
  [...obs.rgba.filter((_, i) => i % 4 === 3)].map((v) => (v === 255 ? "1" : "0")).join("");

// The fixture writer emits a big-endian classic TIFF with one strip.
function entry(bytes, tag) {
  for (let i = 0; i < bytes.readUInt16BE(8); i++) {
    const p = 10 + i * 12;
    if (bytes.readUInt16BE(p) === tag) return p;
  }
  assert.fail("Missing TIFF test tag " + tag);
}
function compressed({ predictor = 1, sizeDelta = 0, compression = 8, grid = frame, ...options } = {}) {
  // The writer cannot emit Predictor directly. Reuse a scalar SHORT.
  const bytes = fixture({ grid, ...options, tags: { Orientation: predictor, Compression: compression } });
  bytes.writeUInt16BE(317, entry(bytes, 274));
  const offset = bytes.readUInt32BE(entry(bytes, 273) + 8);
  const raw = Buffer.alloc(bytes.length - offset + sizeDelta);
  bytes.copy(raw, 0, offset);
  if (predictor === 2) {
    for (let i = raw.length - 1; i >= 0; i--) if (i % (grid.columns * 3) >= 3) raw[i] -= raw[i - 3];
  }
  const body = deflateSync(raw);
  bytes.writeUInt32BE(body.length, entry(bytes, 279) + 8);
  return Buffer.concat([bytes.subarray(0, offset), body]);
}

test("one pinned RGB plane has original channel bytes, actual maximum pitch and no invented quality", async () => {
  const result = await read();
  const d = imagerySource(naip.delivery);
  assert.equal(result.id, "usgs-naip:201");
  assert.equal(result.collection, d.id + ":" + item.date);
  assert.equal(result.label, d.label);
  assert.equal(result.credit, d.credit);
  assert.equal(result.product, "aerial");
  assert.equal(result.registration, "grid");
  assert.equal(result.epoch, null);
  assert.equal(result.native, 0.3);
  assert.equal(result.delivered, 1.5);
  assert.equal(result.recordDate, item.date);
  assert.equal(result.date, null);
  assert.equal(observationMatches(result, 0, { priority: "detail", date: item.date }), false);
  assert.equal(observationMatches(result, 0, { priority: "detail", collection: result.collection }), true);
  assert.equal(result.season, d.season);
  assert.equal(result.resolvedM, undefined);
  assert.equal(result.classes, undefined);
  assert.equal(result.rgba.length, 4 * 32);
  assert.ok(result.rgba instanceof Uint8ClampedArray);
  assert.deepEqual(pixel(result, 0), [0, 7, 200, 255]);
  assert.deepEqual(pixel(result, 7, 3), [7, 10, 200, 255]);
  assert.equal(alpha(result), "1".repeat(32));
  assert.equal(observationMatches(result, 0, { priority: "analysis" }), false);
});

test("aerial coordinate epoch survives clipping without supplying a flight day or ground check", async () => {
  const original = await read(fixture({ tags: epochTags(frame.epsg, 2018.25) }));
  const grid = { ...frame, columns: 16 };
  const mapped = clipAerial(mapPlane(original, 8, 4, grid), naip, grid);
  assert.equal(mapped.epoch, 2018.25);
  assert.equal(mapped.date, null);
  assert.equal(mapped.recordDate, item.date);
  assert.equal(mapped.registration, "grid");
  assert.equal(observationMatches(mapped, 0, { priority: "analysis" }), false);
  await assert.rejects(read(fixture({ tags: epochTags(frame.epsg, 1800) })));
});

for (const [label, initial, detail, accepted] of [
  ["matching", 2018.25, 2018.25, true],
  ["missing", 2018.25, null, false],
  ["added", null, 2018.25, false],
  ["changed", 2018.25, 2018.5, false],
  ["both unknown", null, null, true],
  ["original PNG and untagged detail", undefined, null, true],
]) test("zoom checks the reviewed aerial coordinate epoch · " + label, async (t) => {
  const original = await read(fixture({ tags: epochTags(frame.epsg, initial) }));
  if (initial === undefined) {
    original.overview = true;
    delete original.epoch;
  }
  const dataset = { width: 8 / 0.3048, height: 6 / 0.3048 };
  const { width, height } = dataset;
  const site = { dataset, boundary: [[0, 0], [width, 0], [width, height], [0, height]] };
  const signal = new AbortController().signal;
  const library = {
    grid: frame, items: [original], pins: new Map([[original.id, naip]]), scenes: new Map(),
    context: { site, dataset, frame, signal, zoom: { requests: 1, remaining: 8192 } },
  };
  const fine = [210, 94, 13];
  const bytes = fixture({ grid: { ...frame, columns: 16, rows: 12 }, tags: epochTags(frame.epsg, detail), pixel: () => fine });
  t.mock.method(globalThis, "fetch", async () => new Response(bytes, { headers: {
    "Content-Type": "image/tiff", "X-Imagery-Delivery": naip.delivery, "X-Imagery-Pins": item.id + "." + item.revision,
  } }));
  const before = { document: globalThis.document, ImageData: globalThis.ImageData };
  t.after(() => Object.assign(globalThis, before));
  globalThis.ImageData = class { constructor(data) { this.data = data; } };
  let pixels;
  globalThis.document = { createElement: () => ({ getContext: () => ({ putImageData(image) { pixels = image.data; } }) }) };
  const preference = { priority: "detail" };
  const choice = chooseImagery(library.items, fieldMask(site, frame), preference);
  const crop = await zoomRead(library, choice, preference, signal)([0, 0, width, height], 16, signal);
  assert.equal(library.context.zoom.remaining, 8192 - bytes.length);
  assert.deepEqual([...pixels.slice(0, 4)], accepted ? [...fine, 255] : pixel(original, 0));
  assert.equal(crop.degraded, !accepted);
  assert.equal(crop.sample(1, 1).includes("Overview fallback"), !accepted);
  assert.equal(original.epoch, initial);
  crop.close();
});

test("lossless Deflate and row-reset horizontal differencing reproduce the same samples", async () => {
  const expected = await read();
  for (const options of [{}, { predictor: 2 }, { compression: 32946 }])
    assert.deepEqual((await read(compressed(options))).rgba, expected.rgba);
  for (const sizeDelta of [-1, 1, 1024]) await assert.rejects(read(compressed({ sizeDelta })));
  await assert.rejects(read(compressed({ predictor: 3 })));
  const broken = compressed();
  broken[broken.length - 1] ^= 1;
  await assert.rejects(read(broken));
});

test("the center mask respects half-open edges, unordered holes, islands and disjoint coverage", async () => {
  const rings = [box(1, 1, 5, 3), box(7, 0, 8, 4).toReversed(), box(2, 1, 3, 2), box(0.5, 0, 5.5, 4)];
  const result = await read(fixture(), { ...naip, item: { ...item, rings } });
  assert.equal(alpha(result), ["11111001", "10100001", "10000001", "11111001"].join(""));
  assert.deepEqual(pixel(result, 3, 1), [0, 0, 0, 0]);
  assert.deepEqual(pixel(result, 2, 1), [2, 8, 200, 255]);
  const thin = await read(fixture(), { ...naip, item: { ...item, rings: [box(0, 0, 0.4, 4)] } });
  assert.equal(alpha(thin), "0".repeat(32));
});

test("NoData, zero padding and partial alpha cannot supply a valid color or date", async () => {
  const colors = [
    [0, 0, 0, 255],
    [18, 19, 20, 0],
    [18, 19, 20, 254],
    [99, 99, 99, 255],
    [18, 99, 20, 255],
    [18, 19, 20, 255],
    [0, 2, 0, 255],
    [255, 255, 255, 255],
  ];
  for (const extra of [1, 2]) {
    const tiff = fixture({
      channels: 4,
      pixel: (x) => colors[x],
      tags: { ExtraSamples: [extra], GDAL_NODATA: "99" },
    });
    const result = await read(tiff, { ...nc, exposures: [{ date: "2025-02-20", rings: [whole] }] });
    assert.equal(alpha(result), "00000111".repeat(4));
    assert.deepEqual([...result.days.index.slice(0, 8)], [0, 0, 0, 0, 0, 1, 1, 1]);
    assert.deepEqual(pixel(result, 5), colors[5]);
    assert.deepEqual(pixel(result, 7), colors[7]);
    for (let i = 0; i < 5; i++) assert.deepEqual(pixel(result, i), [0, 0, 0, 0]);
  }
  assert.equal(alpha(await read(fixture({ tags: { GDAL_NODATA: "0" } }))), "01111111".repeat(4));
  assert.equal(alpha(await read(fixture({ pixel: () => [0, 0, 0] }))), "0".repeat(32));
});

test("NC exposure days are per valid center, independent of order and never filled across gaps", async () => {
  const first = "2025-02-20",
    second = "2025-02-26";
  const exposures = [
    { date: first, rings: [box(0, 0, 4, 4), box(1, 0, 2, 1)] },
    { date: first, rings: [box(2, 0, 4, 4)] },
    { date: second, rings: [box(3, 0, 6, 4)] },
    { date: "2024-01-10", rings: [whole] },
    { date: "2025-02-10", rings: [box(-4, 0, -1, 4)] },
  ];
  const clipped = { ...nc, item: { ...nc.item, rings: [box(0, 0, 5, 4)] } };
  for (const input of [exposures, exposures.toReversed()]) {
    const obs = await read(fixture(), { ...clipped, exposures: input });
    assert.equal(obs.date, null);
    assert.equal(obs.start, "2025-01-01");
    assert.equal(obs.end, "2025-12-31");
    assert.deepEqual(obs.days.labels, [first, second]);
    assert.ok(obs.days.index instanceof Uint8Array);
    assert.deepEqual([...obs.days.index.slice(0, 8)], [1, 0, 1, 0, 2, 0, 0, 0]);
    assert.deepEqual([...obs.days.index.slice(8, 16)], [1, 1, 1, 0, 2, 0, 0, 0]);
    assert.equal(observationMatches(obs, 1, { priority: "detail", date: first }), false);
    assert.equal(observationMatches(obs, 2, { priority: "detail", date: first }), true);
    assert.equal(observationMatches(obs, 3, { priority: "detail", date: second }), false);
  }
  const noSeams = await read(fixture(), nc);
  assert.equal(noSeams.date, null);
  assert.equal(noSeams.start, "2025-01-01");
  assert.equal(observationMatches(noSeams, 0, { priority: "recent", date: first }), false);
});

test("only days with unambiguous support on this tile appear in the date selector", async () => {
  const exposures = [
    { date: "2025-02-01", rings: [whole] },
    { date: "2025-03-02", rings: [box(0, 0, 4, 4)] },
    { date: "2025-04-03", rings: [box(6, 0, 8, 4)] },
  ];
  const obs = await read(fixture(), { ...nc, exposures });
  assert.deepEqual(obs.days.labels, ["2025-02-01"]);
  assert.deepEqual([...obs.days.index.slice(0, 8)], [0, 0, 0, 0, 1, 1, 0, 0]);
});

test("cached flight masks yield mid-window and preserve conflicting and repeated exposure days", async () => {
  const { clipAerialWindow } = await import("../landscape/imagery-raster.ts");
  const first = "2025-02-20", second = "2025-02-26";
  const exposures = Array.from({ length: 64 }, (_, i) => i % 2
    ? { date: first, rings: [box(0, 0, 5, 4)] }
    : { date: second, rings: [box(3, 0, 8, 4)] });
  const request = { ...nc, exposures };
  const original = await read(fixture(), request);
  assert.deepEqual([...original.days.index.slice(0, 8)], [1, 1, 1, 0, 0, 2, 2, 2]);
  const grid = { ...frame, columns: 16, rows: 64 };
  const mapped = () => mapPlane(original, 8, 4, grid, frame);
  const controller = new AbortController();
  let checkpoints = 0;
  await assert.rejects(clipAerialWindow(mapped(), request, grid, () => {
    if (++checkpoints === 2) controller.abort();
    controller.signal.throwIfAborted();
  }, true), { name: "AbortError" });
  assert.equal(checkpoints, 2);
  const clipped = await clipAerialWindow(mapped(), request, grid, () => {}, true);
  assert.deepEqual(clipped.days.labels, [first, second]);
  assert.deepEqual([...clipped.days.index.slice(-16)], [1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 2, 2, 2, 2, 2, 2]);
  assert.deepEqual(clipped, clipAerial(mapped(), request, grid, true));
});

test("a cached pixel with unknown flight cannot acquire a day in a smaller window", async () => {
  const { clipAerialWindow } = await import("../landscape/imagery-raster.ts");
  const request = {
    ...nc,
    exposures: [{ date: "2025-03-01", rings: [box(3.1, 0, 3.4, 4)] }],
  };
  const original = await read(fixture(), request);
  assert.deepEqual(original.days.labels, []);
  for (const west of [frame.west, frame.west + 3]) {
    const grid = { ...frame, west, east: west + 1 };
    const prior = mapPlane(original, 8, 4, grid, frame);
    const result = await clipAerialWindow(prior, request, grid, () => {}, true);
    assert.ok(result.days && !result.days.index.some(Boolean));
    assert.deepEqual(result.days.labels, []);
    assert.equal(observationMatches(result, 1, { priority: "detail", date: "2025-03-01" }), false);
    assert.equal(observationMatches(result, 1, { priority: "recent", season: ["2025-01", "2025-12"] }), false);
  }
});

test("a same-year exposure outside a fresh crop still distinguishes unknown days from an annual image", async () => {
  const missed = {date:"2025-03-01",rings:[box(8,0,12,4)]};
  const result = await read(fixture(),{...nc,exposures:[missed]});
  assert.deepEqual(result.days,{labels:[],index:new Uint8Array(32)});
  const period = {priority:"recent",season:["2025-01","2025-12"]};
  assert.equal(observationMatches(result,0,period),false);
  const annual = await read(fixture(),nc);
  assert.equal(annual.days,undefined);
  assert.equal(observationMatches(annual,0,period),true);
});

test("projected crop centers on source edges take the east and south cell without moving nearby centers", () => {
  const parent = {...frame,west:480000-51.2,east:480000+51.2,south:4760000-51.2,north:4760000+51.2,
    columns:512,rows:512};
  for (const offset of [0,-1e-7,1e-7]) {
    const grid = {...parent,west:parent.west+49+offset,east:parent.west+53.8+offset,
      north:parent.north-49-offset,south:parent.north-53.8-offset,columns:30,rows:30};
    const {x,y} = cropAxes(parent,grid);
    const expected = Array.from({length:30},(_,i)=>Math.floor(245+(i+.5)*.8+offset/.2));
    assert.deepEqual([...x],expected);
    assert.deepEqual([...y],expected);
  }
});

test("a cached crop restores a flight absent from the whole preview without shifting other day codes", async () => {
  const request = {...nc, item:{...nc.item,rings:[box(1.35,0,8,4)]}, exposures:[
    {date:"2025-03-01",rings:[box(1.35,0,1.65,4)]},
    {date:"2025-03-03",rings:[box(2,0,8,4)]},
  ]};
  const source = await read(fixture({pixel:(x,y)=>x===1 && y===2 ? [0,0,0] : [x,y+7,200]}),request);
  const grid = {...frame,columns:10,rows:5};
  const preview = clipAerial(mapPlane(source,8,4,grid),request,grid);
  assert.deepEqual(preview.days.labels,["2025-03-03"]);
  preview.clippedCenters = clippedCenters(source,frame,preview,grid);
  assert.equal(preview.clippedCenters.index.length,3,"the black source sample must not be retained");
  const crop = {...frame,west:frame.west+1,east:frame.west+5,columns:40,rows:24};
  const direct = clipAerial(mapPlane(source,8,4,crop,frame),request,crop,true);
  const cached = clipAerial(mapPlane(preview,10,5,crop,grid,{source:frame}),request,crop,true);
  assert.deepEqual(cached.days.labels,["2025-03-01","2025-03-03"]);
  assert.deepEqual(cached.days,direct.days);
  assert.deepEqual(cached.rgba,direct.rgba);
  assert.equal(cached.clippedCenters,undefined);
});

test("regional release intervals remain intervals and Indiana uses the selected year", async () => {
  for (const [delivery, point, year] of [
    ["ct-2023", [-72.65, 41.75], 2023],
    ["ky-2022", [-84.5, 38], null],
    ["or-2024", [-121, 44], 2024],
    ["in-current", [-86, 40], 2023],
    ["dc-2025", [-77.03, 38.9], 2025],
  ]) {
    const d = imagerySource(delivery);
    const epsg = 32601 + Math.floor((point[0] + 180) / 6);
    const [west, south] = proj4("EPSG:4326", "EPSG:" + epsg, point);
    const grid = { ...frame, west, south, east: west + 8, north: south + 4, epsg };
    const date = d.start === d.end ? d.start : null;
    const pin = { ...item, date, year, native: d.native ?? 0.0762, rings: [box(0, 0, 8, 4, grid)] };
    const obs = await read(fixture({ grid }), { delivery, item: pin, frame: grid, exposures: [] });
    assert.equal(obs.date, date);
    if (!date) {
      assert.equal(obs.start, d.region === "in" ? "2023-01-01" : d.start);
      assert.equal(obs.end, d.region === "in" ? "2023-12-31" : d.end);
    }
    const suffix = delivery === "ky-2022" ? " · accessed " + new Date().toISOString().slice(0, 10) : "";
    assert.equal(obs.credit, d.credit + suffix);
  }
});

test("retirement, analysis, invented dates, invalid pins and upsampling on just one axis fail closed", async () => {
  for (const delivery of ["nc-rgbn", "massgis-2025", "removed"])
    await assert.rejects(read(fixture(), { ...nc, delivery }));
  for (const delta of [
    { id: 0 },
    { revision: "a" },
    { native: 1.001 },
    { date: "2098-01-01", year: 2098 },
    { date: null },
    { date: "2023-02-29" },
    { rings: [whole.slice(1)] },
  ])
    await assert.rejects(read(fixture(), { ...naip, item: { ...item, ...delta } }));
  for (const delta of [{ date: "2025-02-20" }, { year: 2023 }, { native: 0.01 }])
    await assert.rejects(read(fixture(), { ...nc, item: { ...nc.item, ...delta } }));
  await assert.rejects(read(fixture(), { ...nc, exposures: [{ date: "2025-02-30", rings: [whole] }] }));
});

test("reject shifted, rotated, mismatched, unbounded and ambiguous raster metadata before decoding", async () => {
  for (const tags of [
    { ProjectedCSTypeGeoKey: 32618 },
    { GTRasterTypeGeoKey: 2 },
    { Orientation: 2 },
    { ModelTiepoint: [0, 0, 0, frame.west + 0.1, frame.north, 0] },
    { ModelPixelScale: [1, 1.501, 0] },
    { ModelTransformation: Array(16).fill(0) },
    { ProjLinearUnitsGeoKey: 9003 },
    { PlanarConfiguration: 2 },
    { BitsPerSample: [8, 8, 16] },
    { SampleFormat: [1, 1, 2] },
    { PhotometricInterpretation: 3 },
    { PhotometricInterpretation: 6 },
    { ExtraSamples: [1] },
    { Compression: 7 },
    { GDAL_NODATA: "NaN" },
    { GDAL_NODATA: "1.5" },
    { GDAL_NODATA: "256" },
  ])
    await assert.rejects(read(fixture({ tags })), JSON.stringify(tags));
  for (const ExtraSamples of [[], [0], [3], [1, 2]])
    await assert.rejects(read(fixture({ channels: 4, tags: { ExtraSamples } })));
  for (const edit of [
    (b) => b.writeUInt32BE(0xffff_ffff, entry(b, 258) + 4),
    (b) => b.writeUInt32BE(8, entry(b, 273) + 8),
    (b) => b.writeUInt32BE(3, entry(b, 279) + 8),
    (b) => b.writeUInt32BE(8, 10 + b.readUInt16BE(8) * 12),
    (b) => b.writeUInt16BE(330, entry(b, 305)),
    (b) => b.writeUInt16BE(34675, entry(b, 305)),
    (b) => b.writeUInt16BE(320, entry(b, 305)),
  ]) {
    const bytes = fixture();
    edit(bytes);
    await assert.rejects(read(bytes), String(edit));
  }
  await assert.rejects(read(fixture().subarray(0, -1)));
  await assert.rejects(read(fixture({ grid: { ...frame, columns: 7 } })));
});

test("a known edge stays sharp or soft as supplied, with zero join error across adjacent footprints", async () => {
  const sharp = [20, 20, 20, 20, 220, 220, 220, 220];
  const soft = [20, 20, 40, 90, 150, 200, 220, 220];
  for (const [reference, expectedPeak] of [
    [sharp, 200],
    [soft, 60],
  ]) {
    const bytes = fixture({ pixel: (x) => [reference[x], 70, 80] });
    const [left, right] = await Promise.all(
      [0, 4].map((x) =>
        read(bytes, { ...naip, item: { ...item, id: 201 + x, rings: [box(x, 0, x + 4, 4)] } }),
      ),
    );
    const row = reference.map((v, x) => {
      const pair = [pixel(left, x), pixel(right, x)].filter((rgba) => rgba[3]);
      assert.equal(pair.length, 1);
      return pair[0][0];
    });
    assert.deepEqual(row, reference);
    assert.equal(Math.max(...row.slice(1).map((v, i) => v - row[i])), expectedPeak);
  }
});

test("cancellation before and during a read suppresses the plane", async () => {
  const controller = new AbortController();
  const pending = read(compressed(), naip, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await assert.rejects(read(Buffer.alloc(0), naip, controller.signal), { name: "AbortError" });
});

// Exercise the last short strip and the padded eastern and southern tile edges.
// The fixture writer reserves metadata up to the start of the first strip.
function twoBlocks(tiled) {
  const grid = tiled ? { ...frame, columns: 17, east: frame.west + 17 } : frame;
  const bytes = fixture({ grid, tags: { Orientation: 1, Compression: 8 } });
  const offsets = entry(bytes, 273),
    rows = entry(bytes, 278),
    counts = entry(bytes, 279);
  const start = bytes.readUInt32BE(offsets + 8);
  const raw = bytes.subarray(start);
  const blocks = [];
  if (tiled) {
    const width = entry(bytes, 274);
    bytes.writeUInt16BE(322, width);
    bytes.writeUInt16BE(16, width + 8);
    bytes.writeUInt16BE(323, rows);
    bytes.writeUInt32BE(16, rows + 8);
    bytes.writeUInt16BE(324, offsets);
    bytes.writeUInt16BE(325, counts);
    for (const left of [0, 16]) {
      const block = Buffer.alloc(16 * 16 * 3, 173);
      for (let y = 0; y < grid.rows; y++) {
        const p = (y * grid.columns + left) * 3;
        raw.copy(block, y * 16 * 3, p, p + Math.min(16, grid.columns - left) * 3);
      }
      blocks.push(deflateSync(block));
    }
  } else {
    bytes.writeUInt32BE(3, rows + 8);
    const split = 3 * grid.columns * 3;
    blocks.push(deflateSync(raw.subarray(0, split)), deflateSync(raw.subarray(split)));
  }
  for (const [p, address, a, b] of [
    [offsets, 920, start, start + blocks[0].length],
    [counts, 928, blocks[0].length, blocks[1].length],
  ]) {
    bytes.writeUInt32BE(2, p + 4);
    bytes.writeUInt32BE(address, p + 8);
    bytes.writeUInt32BE(a, address);
    bytes.writeUInt32BE(b, address + 4);
  }
  const rings = [box(0, 0, grid.columns, grid.rows, grid)];
  return {
    bytes: Buffer.concat([bytes.subarray(0, start), ...blocks]),
    request: { ...naip, frame: grid, item: { ...item, rings } },
  };
}

test("a short final strip and partial tiles discard only padding and reject missing or aliased blocks", async () => {
  for (const tiled of [false, true]) {
    const { bytes, request } = twoBlocks(tiled);
    const raw = await read(fixture({ grid: request.frame }), request);
    assert.deepEqual((await read(bytes, request)).rgba, raw.rgba);
    for (const offset of [0, bytes.readUInt32BE(920), bytes.length]) {
      const broken = Buffer.from(bytes);
      broken.writeUInt32BE(offset, 924);
      await assert.rejects(read(broken, request));
    }
    if (tiled) {
      bytes.writeUInt32BE(100000, entry(bytes, 323) + 8);
      await assert.rejects(read(bytes, request));
    }
  }
});

test("a pending read keeps the already validated pin and exposure data", async () => {
  const pin = structuredClone({ ...nc, exposures: [{ date: "2025-03-01", rings: [whole] }] });
  const pending = read(fixture(), pin);
  pin.item.id = 999;
  pin.item.date = "2025-02-28";
  pin.exposures[0].date = "2025-04-02";
  const result = await pending;
  assert.equal(result.id, "nc-2024:201");
  assert.equal(result.date, null);
  assert.deepEqual(result.days.labels, ["2025-03-01"]);
});

test("unsupported alternate mask declarations do not count as valid RGB", async () => {
  const bytes = fixture();
  // The GDAL_METADATA tag can include a tuple of NoData values.
  bytes.writeUInt16BE(42112, entry(bytes, 305));
  await assert.rejects(read(bytes));
});

test("RGBN keeps four genuine bytes per sample and masks explicit fill, including in NIR", async () => {
  const colors = [
    [28, 108, 214, 61],
    [99, 56, 5, 1],
    [60, 65, 70, 99],
    [22, 34, 45, 255],
  ];
  const bytes = fixture({
    channels: 4,
    pixel: (x) => colors[x % 4],
    tags: { ExtraSamples: [0], GDAL_NODATA: "99" },
  });
  const { values, epoch } = await decodeRgbn(bytes.buffer, frame, new AbortController().signal);
  assert.equal(epoch, null);
  assert.ok(values instanceof Uint8Array);
  assert.equal(values.length, 32 * 4);
  assert.deepEqual([...values.slice(0, 16)], [...colors[0], ...Array(8).fill(0), ...colors[3]]);
  await assert.rejects(read(bytes));
});

test("RGBN rejects out-of-range and conflicting coordinate epochs", async () => {
  const conflict = epochTags(frame.epsg, 2018.25);
  conflict.GeoKeyDirectory[3]++;
  conflict.GeoKeyDirectory.push(5120, 34736, 1, 1);
  conflict.GeoDoubleParams.push(2020.5);
  for (const tags of [epochTags(frame.epsg, 1800), conflict]) {
    const bytes = fixture({ channels: 4, tags: { ExtraSamples: [], ...tags } });
    await assert.rejects(decodeRgbn(bytes.buffer, frame, new AbortController().signal), /registration/);
  }
});

test("RGBN requires four unsigned bands on the requested NC frame, with no alpha or palette", async () => {
  const load = (bytes) => decodeRgbn(bytes.buffer, frame, new AbortController().signal);
  await assert.rejects(load(fixture()));
  for (const tags of [
    { ExtraSamples: [1] },
    { ExtraSamples: [2] },
    { ExtraSamples: [0, 0] },
    { SampleFormat: [1, 1, 1, 2] },
    { PhotometricInterpretation: 3 },
    { PhotometricInterpretation: 1 },
    { ProjectedCSTypeGeoKey: 32616 },
    { ModelPixelScale: [1, 1.51, 0] },
  ])
    await assert.rejects(load(fixture({ channels: 4, tags: { ExtraSamples: [], ...tags } })));
  const valid = fixture({
    channels: 4,
    tags: { ExtraSamples: [], ...epochTags(frame.epsg, 2018.25) },
    pixel: () => [40, 55, 120, 160],
  });
  const { values, epoch } = await load(valid);
  assert.equal(epoch, 2018.25);
  assert.deepEqual([...values.slice(0, 4)], [40, 55, 120, 160]);
  await assert.rejects(decodeRgbn(valid.buffer, frame, AbortSignal.abort()), { name: "AbortError" });
});

test("resampling cannot expand a tile footprint or leak a neighboring flight date into exact-day views", async () => {
  const first = "2025-02-20",
    second = "2025-02-26";
  const request = {
    ...nc,
    item: { ...nc.item, rings: [box(0.4, 0, 7.6, 4)] },
    exposures: [
      { date: first, rings: [box(0, 0, 3.6, 4)] },
      { date: second, rings: [box(3.6, 0, 8, 4)] },
    ],
  };
  const original = await read(fixture(), request);
  const grid = { ...frame, columns: 16 };
  const mapped = mapPlane(original, 8, 4, grid);
  assert.equal(mapped.rgba[3], 255);
  assert.equal(mapped.days.index[7], 1);
  const result = clipAerial(mapped, request, grid);
  assert.equal(result.delivered, original.delivered);
  assert.equal(alpha(result), "0111111111111110".repeat(4));
  assert.deepEqual([...result.days.index.slice(0, 16)], [0, 1, 1, 1, 1, 1, 1, 0, 2, 2, 2, 2, 2, 2, 2, 0]);
  for (const day of [first, second])
    assert.equal(observationMatches(result, 7, { priority: "detail", date: day }), false);
  assert.equal(alpha(original), "1".repeat(32));
  assert.equal(original.days.index[3], 1);
  assert.throws(() => clipAerial(mapped, request, { ...grid, east: grid.east + 1 }));
  assert.throws(() => clipAerial(mapped, request, { ...grid, epsg: 32618 }));
  assert.throws(() => clipAerial(mapped, request, { ...grid, rows: 2 }));
  assert.throws(() => clipAerial(mapped, naip, grid));
});

test(
  "offline Chromium preserves every delivered sample and both dates at 1,024 square",
  { skip: process.env.LANDFORM_OFFLINE_BROWSER !== "1" },
  async (t) => {
    const { build } = await import("esbuild");
    const { chromium } = await import("playwright");
    const { outputFiles } = await build({
      entryPoints: ["landscape/imagery-raster.ts"],
      write: false,
      bundle: true,
      format: "iife",
      globalName: "reader",
      platform: "browser",
      target: "es2022",
    });
    const grid = { ...frame, columns: 1024, rows: 1024, east: frame.west + 512, north: frame.south + 512 };
    const pin = {
      ...nc,
      frame: grid,
      item: { ...nc.item, rings: [box(0, 0, 1024, 1024, grid)] },
      exposures: [
        { date: "2025-03-01", rings: [box(0, 0, 512, 1024, grid)] },
        { date: "2025-03-03", rings: [box(512, 0, 1024, 1024, grid)] },
      ],
    };
    const file = compressed({ grid, pixel: (x, y) => [x % 256, 10 + (y % 32), 170] });
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ offline: true });
    await page.addScriptTag({ content: outputFiles[0].text });
    const stats = await page.evaluate(
      async ({ base64, pin }) => {
        const data = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer;
        let mismatched = 0,
          wrongDay = 0,
          retained = 0;
        const times = [];
        for (let i = 0; i < 5; i++) {
          const start = performance.now();
          const obs = await reader.decodeAerial(data, pin, new AbortController().signal);
          times.push(Math.round((performance.now() - start) * 10) / 10);
          retained = obs.rgba.byteLength + obs.days.index.byteLength;
          for (let y = 0; y < 1024; y++)
            for (let x = 0; x < 1024; x++) {
              const p = y * 1024 + x;
              if (
                obs.rgba[p * 4] !== x % 256 ||
                obs.rgba[p * 4 + 1] !== 10 + (y % 32) ||
                obs.rgba[p * 4 + 2] !== 170 ||
                obs.rgba[p * 4 + 3] !== 255
              )
                mismatched++;
              if (obs.days.labels[obs.days.index[p] - 1] !== (x < 512 ? "2025-03-01" : "2025-03-03"))
                wrongDay++;
            }
        }
        return { times, retained, mismatched, wrongDay };
      },
      { base64: file.toString("base64"), pin },
    );
    t.diagnostic(
      "Chromium " +
        browser.version() +
        ", " +
        file.length +
        " encoded bytes, " +
        stats.times.join(", ") +
        " ms",
    );
    assert.equal(stats.mismatched, 0);
    assert.equal(stats.wrongDay, 0);
    assert.equal(stats.retained, 5 * 1024 * 1024);
  },
);

test("Ontario service fill survives a missing TIFF tag, alongside any explicit file NoData", async () => {
  const [west, south] = proj4("EPSG:4326", "EPSG:32617", [-81.25, 42.99]).map(Math.round);
  const grid = { ...frame, west, south, east: west + 8, north: south + 6 };
  const request = {
    delivery: "on-swoop-2025", frame: grid, exposures: [],
    item: { ...item, native: 0.16, year: 2025, date: null, rings: [box(0, 0, 8, 4, grid)] },
  };
  const colors = [[0, 5, 5], [5, 0, 5], [5, 5, 0], [6, 99, 9], [1, 10, 4]];
  const tile = (tags = {}) => fixture({ grid, tags, pixel: x => colors[x % colors.length] });
  assert.equal(alpha(await read(tile(), request)), "00011000".repeat(4));
  assert.equal(alpha(await read(tile({ GDAL_NODATA: "99" }), request)), "00001000".repeat(4));
  // The earlier release does not declare zero as single-channel fill.
  const older = { ...request, delivery: "on-swoop-2020", item: { ...request.item, year: 2020 } };
  assert.equal(alpha(await read(tile(), older)), "11111111".repeat(4));
});
