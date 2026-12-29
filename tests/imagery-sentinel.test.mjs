import assert from "node:assert/strict";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import { loadGlobalImagery, rasterRequest } from "../global-terrain.mjs";
import { chooseImagery } from "../landscape/imagery-choice.ts";
import { describeObservation } from "../landscape/imagery-inspect.ts";

const MiB = 1024 * 1024;
const frame = {
  lat: -33, lon: 150, epsg: 32756, west: 0, south: 0, east: 80, north: 80, columns: 8, rows: 8,
  toGeographic: (x, y) => [150 + x / 1e5, -33 + y / 1e5],
};

function feature(day, copy = 0) {
  const dd = String(day).padStart(2, "0");
  const id = "S2A_56HKH_202406" + dd + "_" + copy + "_L2A";
  const base = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/56/H/KH/2024/6/" + id;
  return {
    id, collection: "sentinel-2-l2a",
    properties: { datetime: "2024-06-" + dd + "T10:23:41.782Z", "proj:epsg": 32756, "eo:cloud_cover": day },
    assets: { visual: { href: base + "/TCI.tif" }, scl: { href: base + "/SCL.tif" } },
  };
}

function tiff(mask, value, width = 8, delta = {}) {
  const size = mask ? width / 2 : width;
  const step = mask ? 20 : 10;
  const bands = mask ? 1 : 3;
  const data = new Uint8Array(size * size * bands);
  if (typeof value === "function") {
    for (let i = 0; i < data.length; i++) data[i] = value(i);
  } else data.fill(value);
  return writeArrayBuffer(data, {
    width: size, height: size, BitsPerSample: Array(bands).fill(8), SamplesPerPixel: bands,
    SampleFormat: Array(bands).fill(1), PhotometricInterpretation: mask ? 1 : 2,
    GTRasterTypeGeoKey: 1, GTModelTypeGeoKey: 1, ProjectedCSTypeGeoKey: 32756,
    ModelPixelScale: [step, step, 0], ModelTiepoint: [0, 0, 0, 0, width * 10, 0], ...delta,
  });
}

// Run the actual GeoTIFF range decoder and pixel selection. Keep the synthetic
// catalog, rendered bytes and range data entirely in the test process.
function install(t, features, raster = (_scene, mask) => tiff(mask, mask ? 4 : 120)) {
  const logs = { requests: [], displays: [], bytes: 0 };
  const old = { document: globalThis.document, ImageData: globalThis.ImageData };
  globalThis.document = { createElement: () => ({
    getContext: () => ({ putImageData: ({ data }) => logs.displays.push(data.slice()) }),
    toDataURL: () => "data:image/png,fixture" + logs.displays.length,
  }) };
  globalThis.ImageData = class { constructor(data) { this.data = data; } };
  t.after(() => Object.assign(globalThis, old));
  t.mock.method(globalThis, "fetch", async (path, init) => {
    const url = new URL(path, "https://planner.test");
    logs.requests.push(url);
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "same-origin");
    assert.equal(url.origin, "https://planner.test");
    if (url.pathname === "/api/remote/earth") {
      const list = typeof features === "function" ? features(url) : features;
      const catalog = JSON.stringify({ features: list });
      logs.bytes += catalog.length;
      return new Response(catalog, { headers: { "Content-Type": "application/json" } });
    }
    assert.match(url.pathname, /^\/api\/global\/sentinel\//);
    const data = await raster(url.pathname.split("/").at(-2), path.endsWith("SCL.tif"), init);
    if (data instanceof Response) return data;
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
    const last = Math.min(+to, data.byteLength - 1);
    const body = data.slice(+from, last + 1);
    logs.bytes += body.byteLength;
    return new Response(body, { status: 206, headers: {
      "Content-Type": "image/tiff", "Content-Range": "bytes " + from + "-" + last + "/" + data.byteLength,
      "Content-Length": String(body.byteLength),
    } });
  });
  return logs;
}

test("a later clear sample wins locally, same-day holes stay distinct and acquisition filters are exact", async t => {
  const early = feature(1), west = feature(2), east = feature(2, 1), cloudy = feature(3);
  const list = [east, early, west, cloudy, early];
  const logs = install(t, list, (id, mask) => {
    if (!mask) return tiff(false, id === early.id ? 20 : id === west.id ? 40 : 60);
    if (id === early.id) return tiff(true, 4);
    if (id === cloudy.id) return tiff(true, 9);
    return tiff(true, i => i % 4 === (id === west.id ? 0 : 1) ? 5 : 3);
  });
  const previews = [];
  const image = await loadGlobalImagery({ frame, onPreview: view => previews.push(view) });
  assert.equal(previews.length, 1);
  assert.equal(previews[0].inspection.observations.length, 1);
  assert.equal(previews[0].date, "2024-06-01");
  const { inspection } = image;
  assert.deepEqual([inspection.columns, inspection.rows, inspection.checked, inspection.available], [8, 8, 4, 4]);
  assert.match(inspection.stop, /returned|catalog/i);
  assert.equal(inspection.planeBytes, 3 * 64 * 5);
  assert.deepEqual(inspection.dates, ["2024-06-02", "2024-06-01"]);
  assert.deepEqual(inspection.observations.map(o => o.id), [west.id, east.id, early.id]);
  for (const [i, observation] of inspection.observations.entries()) {
    assert.equal(observation.product, "satellite");
    assert.equal(observation.registration, "grid");
    assert.equal(observation.native, 10);
    assert.equal(observation.delivered, 10);
    assert.match(observation.label, /Sentinel-2/);
    assert.match(observation.credit, /Copernicus Sentinel data 2024/);
    assert.match(describeObservation(observation), /aerosol|haze/i);
    assert.ok(observation.rgba instanceof Uint8ClampedArray);
    assert.ok(observation.classes instanceof Uint8Array);
    assert.equal(inspection.scenes[i].rgb.split("/").at(-2), observation.id);
    assert.equal(inspection.scenes[i].date, observation.date);
  }
  assert.strictEqual(inspection.observations.at(-1).rgba, previews[0].inspection.observations[0].rgba);
  const older = {
    id: "aerial", product: "aerial", native: .3, delivered: .3, registration: "grid",
    date: "2023-05-29", rgba: new Uint8ClampedArray(64 * 4).fill(255),
  };
  const both = [older, inspection.observations[0]];
  const inside = new Uint8Array(64).fill(1);
  assert.equal(chooseImagery(both, inside, { priority: "recent" }).source[0], 1);
  assert.equal(chooseImagery(both, inside, { priority: "detail" }).source[0], 0);
  assert.deepEqual(inspection.observations[0].classes.slice(0, 4), Uint8Array.of(5, 5, 3, 3));
  assert.match(inspection.sample(.05, .1), new RegExp(west.id));
  assert.match(inspection.sample(.35, .1), new RegExp(east.id));
  assert.match(inspection.sample(.75, .1), new RegExp(early.id));
  assert.deepEqual(logs.displays.at(-1).filter((_, i) => i % 4 === 0).slice(0, 8),
    Uint8ClampedArray.of(40, 40, 60, 60, 20, 20, 20, 20));
  assert.equal(logs.requests.length, 8);
  assert.equal(logs.requests.some(url => url.pathname.endsWith(cloudy.id + "/TCI.tif")), false);
  assert.equal(inspection.preview("2024-06-02").coverage, .5);
  assert.equal(inspection.preview(west.id).coverage, .25);
  assert.equal(inspection.preview("2024-06-03"), null);
  assert.match(inspection.sample(.35, .1, west.id), /cloud shadow.*no clear/i);
  assert.equal(logs.requests.length, 8, "local day preview");
  list.reverse();
  const replay = await loadGlobalImagery({ frame });
  assert.deepEqual(replay.contributions, image.contributions);
  assert.deepEqual(replay.inspection.observations.map(o => o.id), inspection.observations.map(o => o.id));
  const detail = await loadGlobalImagery({
    frame, scenes: inspection.scenes, textureOnly: true, acquisition: east.id,
  });
  assert.equal(detail.coverage, .25);
  assert.deepEqual(detail.scenes, [inspection.scenes[1]]);
  assert.equal(logs.requests.length, 18, "only that acquisition's two ranges");
  assert.equal(await loadGlobalImagery({ frame, scenes: inspection.scenes, date: "2024-06-04" }), null);
  assert.equal(logs.requests.length, 18);
});

test("paired UTC bounds apply to the query, previews and local pins even when an older response ignores them", async t => {
  const rows = [feature(1), feature(2), feature(3), feature(4)];
  const logs = install(t, rows);
  const start = "2024-06-02", end = "2024-06-03";
  const previews = [];
  const image = await loadGlobalImagery({ frame, start, end, onPreview: view => previews.push(view.date) });
  const query = logs.requests[0].searchParams;
  assert.deepEqual([...query.keys()].sort(), ["bbox", "end", "start"]);
  assert.equal(query.get("start"), start);
  assert.equal(query.get("end"), end);
  assert.equal(image.inspection.start, start);
  assert.equal(image.inspection.end, end);
  assert.deepEqual(image.inspection.dates, [end, start]);
  assert.equal(image.date, end);
  assert.deepEqual(previews, [start]);
  assert.equal(logs.requests.length, 5);
  const day = await loadGlobalImagery({ frame, date: start, scenes: image.inspection.scenes });
  assert.deepEqual(day.inspection.dates, [start]);
  assert.equal(day.date, start);
  assert.equal(logs.requests.length, 7);
  const exact = await loadGlobalImagery({ frame, acquisition: rows[1].id });
  assert.equal(exact.date, start);
  assert.equal(logs.requests[7].searchParams.get("start"), start);
  assert.equal(logs.requests[7].searchParams.get("end"), start);
  assert.equal(logs.requests.length, 10);
});

test("bad dates, malformed IDs, contradictory pins or unsupported origins never reach the network", async t => {
  const logs = install(t, []);
  const start = "2024-06-02", end = "2024-06-03";
  const base = "/api/global/sentinel/56/H/KH/2024/6/" + feature(2).id;
  const scene = { date: start, epsg: frame.epsg, rgb: base + "/TCI.tif", mask: base + "/SCL.tif" };
  for (const delta of [
    { start }, { end }, { start: end, end: start }, { start: "2024-02-30", end },
    { start: "2023-01-01", end: "2024-01-06" }, { start: "2024-06-02T11:00:00Z", end },
    { date: "2024-06" }, { acquisition: "S2A_56HKH_20240631_0_L2A" },
    { date: end, acquisition: feature(2).id }, { date: "2024-06-01", start, end },
    ...[{ date: end }, { epsg: 32755 }, { mask: scene.rgb }, { rgb: "https://example.invalid/private.tif" },
      { rgb: scene.rgb + "?v=1" }, { mask: scene.mask.replace("/6/", "/7/") }].map(change => ({ scenes: [scene, { ...scene, ...change }] })),
  ]) await assert.rejects(loadGlobalImagery({ frame, ...delta }), { code: "raster-grid" });
  assert.equal(logs.requests.length, 0);
});

test("catalog ignores inconsistent collection, UTC date, tile, host or scene identities", async t => {
  const row = feature(1), other = feature(2);
  const list = [
    { ...row, id: other.id }, { ...row, collection: "sentinel-2-c1-l2a" },
    { ...row, properties: { ...row.properties, "proj:epsg": 32656 } },
    { ...row, properties: { ...row.properties, "proj:code": "EPSG:32755" } },
    ...["2024-05-32T05:00:00Z", "2024-06-02T05:00:00Z", "2024-06-01T10:00:00"].map(datetime =>
      ({ ...row, properties: { ...row.properties, datetime } })),
    ...["?v=1", "#data"].map(suffix => ({ ...row, assets: {
      visual: { href: row.assets.visual.href + suffix }, scl: row.assets.scl,
    } })),
    { ...row, assets: { ...row.assets, scl: other.assets.scl } },
    { ...row, assets: { ...row.assets, visual: { href: row.assets.visual.href.replace("https://", "https://user@") } } },
  ];
  const logs = install(t, list);
  assert.equal(await loadGlobalImagery({ frame }), null);
  assert.equal(logs.requests.length, 1);
});

test("a 12-date catalog stops before retaining more than 24 MiB at full resolution", async t => {
  const size = 1024;
  const colors = tiff(false, 75, size), classes = tiff(true, 4, size);
  const logs = install(t, Array.from({ length: 12 }, (_, i) => feature(i + 1)), (_, mask) => mask ? classes : colors);
  const budget = { remaining: 40 * MiB, requests: 32 };
  const image = await loadGlobalImagery({
    frame: { ...frame, east: size * 10, north: size * 10 }, pixels: size, planeBytes: 128 * MiB, budget,
  });
  const { inspection } = image;
  assert.equal(inspection.available, 12);
  assert.equal(inspection.checked, 4);
  assert.equal(inspection.observations.length, 4);
  assert.equal(inspection.planeBytes, 20 * MiB);
  assert.equal(inspection.planeBytes,
    inspection.observations.reduce((sum, o) => sum + o.rgba.byteLength + o.classes.byteLength, 0));
  assert.match(inspection.stop, /memory/i);
  assert.ok(logs.requests.length <= 32);
  assert.equal(32 - budget.requests, logs.requests.length);
  assert.equal(40 * MiB - budget.remaining, logs.bytes);
  t.diagnostic("1024² retained " + inspection.planeBytes + " bytes, transferred " + logs.bytes +
    " bytes in " + logs.requests.length + " reads");
});

test("one nonrenewing cap counts shared plane, read and body budgets while preserving usable results", async t => {
  const logs = install(t, [feature(1), feature(2), feature(3)]);
  const view = await loadGlobalImagery({ frame, planeBytes: 64 * 5 });
  assert.match(view.inspection.stop, /memory/i);
  assert.equal(view.inspection.planeBytes, 320);
  assert.equal(logs.requests.length, 3);
  for (const planeBytes of [319, 0, NaN, -1])
    await assert.rejects(loadGlobalImagery({ frame, planeBytes }), { code: "raster-limit" });
  assert.equal(logs.requests.length, 3);
  for (const budget of [{ remaining: MiB, requests: 3 }, { remaining: logs.bytes, requests: 30 }]) {
    const result = await loadGlobalImagery({ frame, budget });
    assert.equal(result.coverage, 1);
    assert.equal(result.inspection.observations.length, 1);
    assert.match(result.inspection.stop, /request|transfer|byte/i);
    assert.ok(budget.remaining >= 0 && budget.requests >= 0);
    await assert.rejects(loadGlobalImagery({ frame, budget }), { code: "raster-limit" });
  }
  assert.equal(logs.requests.length, 9);
});

test("all twelve masks are eligible and an unobserved scene never incurs a color read", async t => {
  const logs = install(t, Array.from({ length: 12 }, (_, i) => feature(i + 1)),
    (id, mask) => tiff(mask, mask ? id === feature(12).id ? 6 : 7 : 188));
  const image = await loadGlobalImagery({ frame });
  assert.equal(image.date, "2024-06-12");
  assert.equal(image.inspection.checked, 12);
  assert.equal(image.inspection.available, 12);
  assert.match(image.inspection.stop, /12/);
  assert.equal(logs.requests.length, 14);
  assert.equal(logs.requests.filter(url => url.pathname.endsWith("TCI.tif")).length, 1);
});

test("a clear classification cannot override a missing color channel, a gap or an incompatible raster", async t => {
  let options = {};
  const logs = install(t, [feature(1)], (_, mask) =>
    mask ? tiff(true, 4) : tiff(false, i => i === 4 ? 0 : i === 8 ? 17 : 32, 8, { GDAL_NODATA: "17\0", ...options }));
  const result = await loadGlobalImagery({ frame });
  assert.equal(result.coverage, 62 / 64);
  assert.deepEqual([...logs.displays.at(-1).slice(4, 12)], Array(8).fill(0));
  assert.match(result.inspection.sample(.16, .03), /no clear sample/i);
  for (options of [
    { ProjLinearUnitsGeoKey: 9003 }, { GeographicTypeGeoKey: 4269 }, { Orientation: 2 },
    { GTRasterTypeGeoKey: 2, ModelTiepoint: [0, 0, 0, 5, 75, 0] },
    { ModelTiepoint: [0, 0, 0, .008, 80, 0] }, { ModelPixelScale: [10.001, 10, 0] },
  ]) await assert.rejects(loadGlobalImagery({ frame }), { code: "raster-grid" });
});

test("terminal refusal after a useful image stops every later read, ordinary outage retains previous pixels", async t => {
  let reply = 401;
  const logs = install(t, [feature(1), feature(2), feature(3)], (id, mask) =>
    id === feature(1).id ? tiff(mask, mask ? 4 : 85) :
      new Response("ignored", { status: reply, headers: { "Content-Length": String(100 * MiB) } }));
  for (reply of [401, 403, 410, 429]) {
    const before = logs.requests.length;
    const budget = { remaining: MiB, requests: 20 };
    await assert.rejects(loadGlobalImagery({ frame, budget }), { status: reply });
    await assert.rejects(loadGlobalImagery({ frame, budget }), { status: reply });
    assert.equal(logs.requests.length - before, 4);
  }
  reply = 502;
  const image = await loadGlobalImagery({ frame });
  assert.equal(image.coverage, 1);
  assert.equal(image.date, "2024-06-01");
  assert.match(image.inspection.stop, /unavailable|failed/i);
});

test("an abort during the preview or final range cannot expose a late composite", async t => {
  const controller = new AbortController();
  let delayed = false;
  const logs = install(t, [feature(1), feature(2)], (_, mask) => {
    if (!mask && delayed) controller.abort();
    return tiff(mask, mask ? 4 : 128);
  });
  const preview = new AbortController();
  await assert.rejects(loadGlobalImagery({ frame, signal: preview.signal, onPreview: () => preview.abort() }), { name: "AbortError" });
  assert.equal(logs.requests.length, 3);
  delayed = true;
  await assert.rejects(loadGlobalImagery({ frame, signal: controller.signal }), { name: "AbortError" });
  assert.equal(logs.requests.length, 6);
  assert.equal(logs.displays.length, 1);
});

test("raster guards reject exhausted starts, keep counters nonnegative and fence oversized bodies", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response(Uint8Array.of(4, 5, 6, 7));
  });
  const read = (budget, cap = 5) => rasterRequest("/api/test", undefined, budget, cap);
  for (const budget of [{ remaining: 0, requests: 1 }, { remaining: 100, requests: 0 }]) {
    await assert.rejects(read(budget), { code: "raster-limit" });
    assert.ok(budget.requests >= 0);
  }
  assert.equal(calls, 0);
  for (const budget of [{ remaining: 3, requests: 10 }, { remaining: 50, requests: 10 }]) {
    const response = await read(budget, 3);
    await assert.rejects(response.arrayBuffer(), { code: "raster-limit" });
    assert.ok(budget.remaining >= 0);
    await assert.rejects(read(budget), { code: "raster-limit" });
  }
  assert.equal(calls, 2);
});

test("the original period, exact day and a reviewed 370-day interval have distinct catalog contracts", async t => {
  const legacy = feature(1);
  delete legacy.collection;
  const logs = install(t, [legacy]);
  const old = await loadGlobalImagery({ frame });
  assert.equal(old.date, "2024-06-01");
  assert.equal(await loadGlobalImagery({ frame, date: "2024-06-01" }), null);
  const start = "2024-02-29", end = "2025-03-04";
  await loadGlobalImagery({ frame, start, end });
  assert.equal(logs.requests.at(-1).searchParams.get("start"), start);
  for (const range of [
    { start, end: "2025-03-05" }, { start: "2015-06-22", end: "2015-07-01" },
    { start: "2099-01-01", end: "2099-01-01" },
  ]) await assert.rejects(loadGlobalImagery({ frame, ...range }), { code: "raster-grid" });
  assert.equal(logs.requests.length, 5);
});

test("a date-line crossing deduplicates pins, caps the entire search at twelve and stops on refusal", async t => {
  const crossing = { ...frame, lon: 180, toGeographic: (x, y) => [179.9996 + x / 1e5, -33 + y / 1e5] };
  const rows = Array.from({ length: 13 }, (_, i) => feature(i + 1));
  const logs = install(t, url => url.searchParams.get("bbox").startsWith("-180") ? rows.slice(1) : rows.slice(0, 12));
  const { inspection } = await loadGlobalImagery({ frame: crossing });
  assert.equal(inspection.checked, 12);
  assert.equal(inspection.available, 13);
  assert.equal(inspection.observations.length, 12);
  assert.equal(logs.requests.length, 26);
  assert.match(inspection.stop, /12/);
  assert.equal(new Set(inspection.observations.map(o => o.id)).size, 12);
  const checked = [];
  t.mock.method(globalThis, "fetch", async url => {
    checked.push(url);
    return new Response(null, { status: 403 });
  });
  await assert.rejects(loadGlobalImagery({ frame: crossing }), { status: 403 });
  assert.equal(checked.length, 1);
});

test("a catalog affine and the original pinned footprint catch a common shift in both assets", async t => {
  const row = feature(1);
  row.properties["proj:transform"] = [10, 0, 0, 0, -10, 80, 0, 0, 1];
  row.properties["proj:shape"] = [8, 8];
  row.assets.scl["proj:transform"] = [20, 0, 0, 0, -20, 80];
  row.assets.scl["proj:shape"] = [4, 4];
  let shift = 0;
  install(t, [row], (_, mask) => tiff(mask, mask ? 4 : 80, 8, { ModelTiepoint: [0, 0, 0, shift, 80, 0] }));
  const initial = await loadGlobalImagery({ frame });
  assert.equal(initial.coverage, 1);
  shift = 2;
  await assert.rejects(loadGlobalImagery({ frame }), { code: "raster-grid" });
  await assert.rejects(loadGlobalImagery({ frame, scenes: initial.scenes, textureOnly: true }), { code: "raster-grid" });
  shift = 0;
  row.assets.scl["proj:transform"][1] = .001;
  await assert.rejects(loadGlobalImagery({ frame }), { code: "raster-grid" });
});

test("the scene count excludes a request that could never start after exhaustion", async t => {
  const logs = install(t, [feature(1), feature(2)]);
  const image = await loadGlobalImagery({ frame, budget: { requests: 3, remaining: MiB } });
  assert.equal(image.inspection.checked, 1);
  assert.equal(logs.requests.length, 3);
  assert.match(image.inspection.stop, /request/i);
});

test("a simultaneous access refusal outranks a raster limit and a late expiration wins over both", async t => {
  const budget = { remaining: 512, requests: 4 };
  const replies = [429, 403, 401].map(() => Promise.withResolvers());
  let count = 0;
  t.mock.method(globalThis, "fetch", async () => replies[count++].promise);
  const read = () => rasterRequest("/api/test", undefined, budget, 256);
  const pending = replies.map(() => read());
  for (const [i, status] of [429,403,401].entries()) {
    replies[i].resolve(new Response(null, { status }));
    await assert.rejects(pending[i], { status });
    assert.equal(budget.stopped.status, status);
  }
  await assert.rejects(read(), { status:401 });
  assert.equal(count, 3);
});
