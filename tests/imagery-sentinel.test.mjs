import assert from "node:assert/strict";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import { loadGlobalImagery, rasterRequest, satelliteReport } from "../global-terrain.mjs";
import { sentinelInstant, validSentinelDay } from "../shared/providers/sentinel-scene.ts";
import { fieldMask } from "../landscape/imagery-window.ts";
import { zoomRead } from "../landscape/imagery-zoom.ts";
import { chooseImagery } from "../landscape/imagery-choice.ts";
import { describeObservation } from "../landscape/imagery-inspect.ts";
import { feature, frame, install, MiB, studyImages, tiff } from "./fixtures/sentinel-scenes.mjs";

test("Sentinel validates the terrain frame separately from the smaller image and TIFF crops", async t => {
  const log = install(t, [feature(1)], (_, mask) => tiff(mask, mask ? 4 : 120, 220));
  const area = { ...frame, east:2200, north:2200 };
  const period = { start:"2024-06-01", end:"2024-06-01" };
  for (const columns of [1024, 1100]) {
    const library = studyImages({ ...area, columns, rows:columns });
    await library.load("sentinel-2", library.context.signal, period);
    const [item] = library.items;
    assert.equal(item.delivered, 10);
    assert.equal(item.support.color.columns, 220);
    assert.equal(item.support.color.rows, 220);
    assert.equal(item.rgba[3], 255);
  }
  const before = log.requests.length;
  await assert.rejects(loadGlobalImagery({ frame:{ ...area, columns:1301, rows:1000 } }), {code:"frame-limit"});
  await assert.rejects(loadGlobalImagery({ frame:{ ...area, columns:1100, rows:1100 }, pixels:1025 }), {code:"raster-limit"});
  assert.equal(log.requests.length, before);
});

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

test("only the UTC acquisition instant is bounded by launch and the current clock", t => {
  t.mock.method(Date, "now", () => Date.parse("2026-12-30T15:00:00.567Z"));
  assert.ok(!validSentinelDay("2026-12-31"));
  assert.ok(!validSentinelDay("2015-06-22"));
  assert.ok(validSentinelDay("2026-12-30"));
  for (const [value, utc] of [
    ["2026-12-31T01:00:00+12:00", "2026-12-30T13:00:00.000000000Z"],
    ["2026-12-31T03:30:00.566999999+12:30", "2026-12-30T15:00:00.566999999Z"],
    ["2026-12-31T03:00:00.567+12:00", "2026-12-30T15:00:00.567000000Z"],
    ["2015-06-22T23:00:00-01:00", "2015-06-23T00:00:00.000000000Z"],
    ["2024-02-29T23:15:00.12-03:30", "2024-03-01T02:45:00.120000000Z"],
  ]) assert.equal(sentinelInstant(value), utc, value);
  for (const value of [
    "2015-06-23T00:01:00+01:00", "2026-12-30T14:01:00-01:00", "2026-12-30T15:00:00.567000001Z",
    "2026-02-29T01:00:00+12:00", "2024-04-31T09:00:00Z", "2026-12-30T00:00:00+24:00",
  ]) assert.equal(sentinelInstant(value), undefined, value);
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
  let notice;
  assert.equal(await loadGlobalImagery({ frame, onEmpty: text => { notice = text; } }), null);
  assert.equal(logs.requests.length, 1);
  assert.match(notice, /11 records returned.*11 rejected.*No eligible scenes to check/);
  assert.doesNotMatch(notice, /Checked all returned/);
});

test("the search receipt separates rejected, filtered and duplicate records from attempted scenes", async t => {
  const row = feature(1), other = feature(2);
  const logs = install(t, [row, {...row, collection:"unknown"}, other, row, feature(3)]);
  const { inspection } = await loadGlobalImagery({ frame, start:"2024-06-01", end:"2024-06-02" });
  assert.deepEqual(inspection.catalog, { returned:5, rejected:1, filtered:1, duplicates:1 });
  assert.equal(inspection.available, 2);
  assert.equal(inspection.checked, 2);
  assert.equal(logs.requests.length, 5);
  assert.match(satelliteReport(inspection), /5 records returned.*1 rejected.*1 outside the filter.*1 duplicate.*2 of 2 eligible scenes/);
  assert.match(satelliteReport(inspection), /Earth Search can omit acquisitions/, "a short page cannot prove complete historical coverage");
});

test("the automatic receipt distinguishes the requested interval from older eligible results", async t => {
  const legacy = feature(1);
  delete legacy.collection;
  const rows = [legacy, feature(2)];
  const logs = install(t, rows);
  let now = Date.parse("2026-12-29T15:00Z");
  t.mock.method(Date, "now", () => now);
  const automatic = await loadGlobalImagery({ frame });
  assert.deepEqual([...logs.requests[0].searchParams.keys()], ["bbox"]);
  assert.deepEqual(automatic.inspection.dates, ["2024-06-02", "2024-06-01"]);
  assert.match(satelliteReport(automatic.inspection), /Prior 370 days requested.*earlier than requested/i);
  const history = await loadGlobalImagery({ frame, start:"2024-06-01", end:"2024-06-02" });
  assert.deepEqual(history.inspection.dates, ["2024-06-02"]);
  assert.match(satelliteReport(history.inspection), /2024-06-01 to 2024-06-02 UTC/);
  assert.doesNotMatch(satelliteReport(history.inspection), /370 days|earlier than requested/i);

  // The Worker rounds the lower bound down to the second, not the UTC day.
  now = Date.parse(legacy.properties.datetime) + 370 * 86400000;
  rows.push({...legacy, collection:"unsupported", properties:{...legacy.properties, datetime:"2023-01-01T00:00:00Z"}});
  assert.doesNotMatch(satelliteReport((await loadGlobalImagery({frame})).inspection), /earlier than requested/i);
  now += 1000;
  assert.match(satelliteReport((await loadGlobalImagery({frame})).inspection), /earlier than requested/i);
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

const shifted = { ModelTiepoint: [0, 0, 0, 2, 80, 0] };

for (const badDay of [1, 2]) {
  test("discovery keeps the verified scene when the incompatible grid is read " + (badDay === 1 ? "first" : "last"), async t => {
    const bad = feature(badDay), good = feature(3 - badDay);
    const logs = install(t, [feature(1), feature(2)], (id, mask) =>
      tiff(mask, mask ? 4 : 120, 8, !mask && id === bad.id ? shifted : {}));
    const previews = [];
    const image = await loadGlobalImagery({ frame, onPreview:view => previews.push(view) });
    assert.equal(image.coverage, 1);
    assert.equal(image.date, good.properties.datetime.slice(0, 10));
    assert.deepEqual(image.inspection.observations.map(o => o.id), [good.id]);
    assert.deepEqual(image.contributions, [{ date:image.date, pixels:64 }]);
    assert.match(satelliteReport(image.inspection), /2 of 2 eligible scenes.*1 scene excluded.*grid/i);
    assert.deepEqual(previews.map(view => view.date), badDay === 1 ? [] : [image.date]);
    assert.equal(logs.requests.length, 5);
  });
}

test("all incompatible grids fail after checking the other candidates and keep pinned reads strict", async t => {
  let reject = false;
  const logs = install(t, [feature(1), feature(2)], (_, mask) =>
    tiff(mask, mask ? 4 : 120, 8, reject && !mask ? shifted : {}));
  const initial = await loadGlobalImagery({ frame });
  reject = true;
  let notice;
  await assert.rejects(loadGlobalImagery({ frame, onEmpty:text => { notice = text; } }), {
    code:"raster-grid", message:/2 of 2 eligible scenes.*2 scenes excluded.*grid/i,
  });
  assert.match(notice, /2 of 2 eligible scenes.*2 scenes excluded.*grid.*No usable imagery/i);
  assert.equal(logs.requests.length, 10);
  const lookup = t.mock.fn();
  await assert.rejects(loadGlobalImagery({ frame, scenes:initial.inspection.scenes, textureOnly:true, recheck:lookup }),
    { code:"raster-grid" });
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(logs.requests.length, 12, "pinned zoom stops at the first grid mismatch");
});

test("a verified cloudy result still reports the excluded grid in an empty search", async t => {
  const cloudy = feature(2);
  const logs = install(t, [feature(1), cloudy], (id, mask) =>
    tiff(mask, mask ? (id === cloudy.id ? 9 : 4) : 120, 8, mask ? {} : shifted));
  let notice;
  const image = await loadGlobalImagery({ frame, onEmpty:text => { notice = text; } });
  assert.equal(image, null);
  assert.match(notice, /2 of 2 eligible scenes.*1 scene excluded.*grid.*No usable imagery/i);
  assert.equal(logs.requests.length, 4);
});

test("a scene exclusion cannot hide a later access denial, throttle or caller cancellation", async t => {
  let status, controller;
  const logs = install(t, [feature(1), feature(2), feature(3), feature(4)], (id, mask) => {
    if (id === feature(3).id) {
      if (!status) controller.abort();
      return new Response(null, { status:status || 503 });
    }
    return tiff(mask, mask ? 4 : 120, 8, !mask && id === feature(2).id ? shifted : {});
  });
  for (status of [403, 429, 0]) {
    const before = logs.requests.length;
    controller = new AbortController();
    await assert.rejects(loadGlobalImagery({ frame, signal:controller.signal }),
      status ? { status } : { name:"AbortError" });
    assert.equal(logs.requests.length - before, 6);
    assert.equal(logs.displays.length, 0);
  }
});

test("a rechecked scene withdraws a confirmed empty classification, empty colour or incompatible grid once", async t => {
  const row = feature(1);
  let mode;
  const logs = install(t, [row], (_, mask) => tiff(mask, mask ? (mode === "cloud" ? 9 : 4) :
    (mode === "fill" ? 0 : 120), 8, mode === "both shifted" || !mask && mode === "grid" ? shifted : {}));
  const held = (await loadGlobalImagery({ frame })).inspection.observations[0];
  const original = structuredClone(held);
  for (mode of ["cloud", "fill", "grid", "both shifted"]) {
    const before = logs.requests.length;
    const reasons = [], ids = [];
    const read = loadGlobalImagery({ frame, recheck(id) {
      ids.push(id);
      return { support:held.support, withdraw:why => reasons.push(why) };
    } });
    if (mode === "grid" || mode === "both shifted") await assert.rejects(read, { code:"raster-grid" });
    else assert.equal(await read, null);
    assert.deepEqual(ids, [row.id]);
    assert.equal(reasons.length, 1);
    assert.match(reasons[0], mode === "cloud" ? /mask|class|clear/i : mode === "fill" ? /colou?r/i : /grid/i);
    assert.equal(logs.requests.length - before, mode === "cloud" || mode === "both shifted" ? 2 : 3);
    assert.deepEqual(held, original);
  }
});

for (const sparse of ["mask", "colour", "both"]) {
  test("a coarser recheck can miss unchanged native coverage · " + sparse, async t => {
    const area = {...frame, east:120, north:120};
    const logs = install(t, [feature(1)], (_, mask) => tiff(mask, mask
      ? i => sparse === "colour" || i === 1 || (sparse === "both" && i === 35) ? 4 : 9
      : i => sparse !== "mask" && Math.floor(i / 3) !== 2 ? 0 : 100, 12));
    const initial = await loadGlobalImagery({ frame:area, pixels:12 });
    assert.ok(initial.coverage > 0);
    const withdraw = t.mock.fn();
    const recheck = () => ({ support:initial.inspection.observations[0].support, withdraw });
    assert.equal(await loadGlobalImagery({ frame:area, pixels:4, recheck }), null);
    assert.equal(withdraw.mock.callCount(), 0);
    assert.equal(logs.requests.length, sparse === "mask" ? 5 : 6);
  });
}

test("native mask disagreement withdraws before colour even between display centres and through a TCI outage", async t => {
  const area = {...frame, east:120, north:120};
  let changed = false, outage = false;
  const events = [];
  const logs = install(t, [feature(1)], (_, mask) => {
    if (mask) return tiff(true, i => i === 2 ? 6 : changed && i === 1 ? 9 : 4, 12);
    events.push("colour");
    return outage ? new Response(null, {status:503}) : tiff(false, changed ? 99 : 120, 12);
  });
  const initial = await loadGlobalImagery({ frame:area, pixels:4 });
  const held = initial.inspection.observations[0];
  const original = structuredClone(held);
  const recheck = () => ({ support:held.support, withdraw:() => events.push("withdraw") });
  for (changed of [false, true]) {
    events.length = 0;
    outage = true;
    await assert.rejects(loadGlobalImagery({ frame:area, pixels:4, recheck }), { status:503 });
    assert.deepEqual(events, changed ? ["withdraw", "colour"] : ["colour"]);
    assert.deepEqual(held, original);
  }
  events.length = 0;
  outage = false;
  const fresh = await loadGlobalImagery({ frame:area, pixels:4, recheck });
  assert.deepEqual(events, ["withdraw", "colour"]);
  assert.equal(fresh.inspection.observations[0].support.classes[1], 9);
  assert.equal(fresh.inspection.observations[0].rgba[0], 99);
  assert.deepEqual(held, original);
  assert.equal(logs.requests.length, 12);
});

test("an unconfirmed mask outage or a successful unchanged recheck leaves the held observation alone", async t => {
  let outage = false;
  const logs = install(t, [feature(1)], (_, mask) =>
    outage && mask ? new Response(null, {status:503}) : tiff(mask, mask ? 4 : 120));
  const initial = await loadGlobalImagery({ frame });
  const withdraw = t.mock.fn();
  const recheck = () => ({ support:initial.inspection.observations[0].support, withdraw });
  outage = true;
  await assert.rejects(loadGlobalImagery({ frame, recheck }), { status:503 });
  outage = false;
  const fresh = await loadGlobalImagery({ frame, recheck });
  assert.equal(fresh.coverage, 1);
  assert.equal(withdraw.mock.callCount(), 0);
  assert.equal(logs.requests.length, 8);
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

test("a cloudy capped search still reports its interval, checks and incomplete coverage", async t => {
  const features = Array.from({length:12}, (_,i) => feature(i+1));
  const logs = install(t,{features,numberMatched:47},(_,mask) => tiff(mask,9));
  const library = studyImages(frame);
  await library.load("sentinel-2", library.context.signal, {start:"2024-06-01", end:"2024-06-30"});
  assert.equal(library.items.length,0);
  assert.equal(logs.requests.length,13);
  assert.equal(logs.requests.some(url => url.pathname.endsWith("TCI.tif")),false);
  assert.match(library.reports.at(-1),/2024-06-01 to 2024-06-30 UTC.*12 of 12.*limit.*[Mm]ore.*No usable/i);
});

test("a fine Sentinel window can be entirely cloudy or lack TCI between two clear overview centers", async t => {
  const grid = {...frame,east:120,north:120,columns:4,rows:4};
  const scene = feature(1);
  let outage = false;
  // Overview centers x=15,45,75,105 miss the entire cloud and the RGB hole.
  const logs = install(t,[scene],(_,mask) => outage ? new Response(null,{status:503}) : mask
    ? tiff(true, i => i % 6 === 1 ? 9 : 4, 12)
    : tiff(false, i => [8,9].includes(Math.floor(i/3)%12) ? 0 : 122, 12));
  const original = await loadGlobalImagery({frame:grid,pixels:4});
  assert.equal(original.coverage,1);
  const library = studyImages(grid,original.inspection);
  await library.addOriginal(library.context.signal);
  const {site,signal} = library.context;
  const pref = {priority:"recent",date:"2024-06-01"};
  const choice = chooseImagery(library.items,fieldMask(site,library.grid),pref);
  const read = zoomRead(library,choice,pref,signal);
  async function crop(left) {
    const bounds = [left,20,left+20,40].map(m => m/.3048);
    const result = await read(bounds,32,signal);
    assert.equal(result.replace,true);
    return {result,probe:result.sample((left+5)/.3048,25/.3048)};
  }
  for (const [left,label,requests] of [[20,/Cloud/,4],[80,/Vegetation/,6]]) {
    const {result,probe} = await crop(left);
    assert.equal(result.degraded,false);
    assert.deepEqual([...logs.displays.at(-1)], Array(16).fill(0));
    assert.equal(logs.requests.length,requests);
    assert.deepEqual(result.credits,[]);
    assert.match(probe,/No clear sample/);
    assert.match(probe,/2024-06-01/);
    assert.match(probe,label);
    result.close();
  }
  outage = true;
  for (const left of [20,80,40]) {
    const {result,probe} = await crop(left);
    assert.equal(result.degraded,true);
    assert.match(probe,left === 40 ? /Overview fallback/i : /No clear sample/);
    assert.equal(logs.displays.at(-1)[3],left === 40 ? 255 : 0);
    result.close();
  }
});

test("the original zoom identifies the actual finer winner and preserves classified gaps without a color read", async t => {
  const old = feature(1), recent = feature(2);
  const logs = install(t,[old,recent],(id,mask) => mask
    ? tiff(true,i => i%4 === 1 ? 9 : id === old.id ? 6 : 5)
    : tiff(false,i => id === old.id ? 50 : [0,4,5,6,7].includes(Math.floor(i/3)%8) ? 0 : 100));
  const before = await loadGlobalImagery({frame,pixels:4});
  const pins = before.scenes;
  assert.equal(pins.length,2);
  assert.match(before.inspection.sample(.05,.05),/2024-06-02/);
  const result = await loadGlobalImagery({frame,pixels:8,scenes:pins,textureOnly:true});
  assert.deepEqual([...logs.displays.at(-1).slice(0,12)],[50,50,50,255,100,100,100,255,0,0,0,0]);
  assert.match(result.sample(.05,.05),/2024-06-01.*Water.*S2A_56HKH_20240601/);
  assert.match(result.sample(.05,.05),/fallback.*10 m at source.*10 m delivered/i);
  assert.equal(result.contributors.find(item => item.id === old.id).fallback, true);
  assert.ok(!result.contributors.find(item => item.id === recent.id).fallback);
  assert.doesNotMatch(result.sample(.15,.05),/fallback/i);
  assert.match(result.sample(.15,.05),/2024-06-02.*Non-vegetated.*S2A_56HKH_20240602/);
  assert.match(result.sample(.30,.05),/Cloud.*No clear sample/);
  const count = logs.requests.length;
  const gap = await loadGlobalImagery({
    frame:{...frame,west:20,east:40,south:20,north:40},scenes:pins,textureOnly:true,
  });
  assert.equal(gap.coverage,0);
  assert.match(gap.sample(0,0),/Cloud.*No clear sample/);
  assert.deepEqual(gap.contributions,[]);
  assert.deepEqual([...logs.displays.at(-1)], Array(16).fill(0));
  assert.equal(logs.requests.length-count,2);
  assert.equal(logs.requests.slice(count).every(url => url.pathname.endsWith("SCL.tif")),true);
});

test("pinned native zoom samples the centers of the actual output texels with unequal axes", async t => {
  const logs = install(t,[feature(1)],(_,mask) => mask ? tiff(true,4) :
    tiff(false,i => 10 + Math.floor(i/3) % 8 + Math.floor(i/24)*10));
  const {scenes} = await loadGlobalImagery({frame,pixels:4});
  // Three output centers at +7.5,+19.5,+31.5, two at +6.25,+18.75.
  const window = {...frame,west:1.5,east:37.5,south:55};
  const zoom = await loadGlobalImagery({frame:window,scenes,textureOnly:true,nativeZoom:true});
  assert.deepEqual([zoom.image.width,zoom.image.height],[3,2]);
  assert.deepEqual([...logs.displays.at(-1).filter((_,i) => i%4===0)],[10,11,13,20,21,23]);
});

for (const textureOnly of [false, true]) {
  test("a live pinned zoom reports a changed mask, lost colour or grid before touching the original, texture " + textureOnly, async t => {
    const row = feature(1);
    let mode;
    const logs = install(t, [row], (_, mask) => tiff(mask, mask
      ? i => mode === "cloud" && i === 0 ? 9 : mode === "water" && i === 0 ? 6 : 4
      : i => mode === "fill" && i < 3 ? 0 : 120, 8, mode === "grid" ? shifted : {}));
    const initial = await loadGlobalImagery({ frame, pixels:4 });
    const {observations} = initial.inspection;
    const saved = structuredClone(observations);
    const zoom = {
      frame:{...frame,east:20,south:60}, scenes:initial.scenes, nativeZoom:true, textureOnly,
      overview:{grid:{...frame,columns:4,rows:4},observations},
    };
    for (mode of ["cloud", "water", "fill", "grid"]) {
      const before = logs.requests.length, ids = [];
      const controller = new AbortController();
      const onConflict = id => {
        assert.deepEqual(observations, saved);
        ids.push(id);
        if (mode === "water") controller.abort();
      };
      await assert.rejects(loadGlobalImagery({...zoom, signal:controller.signal, onConflict}), {name:"AbortError"});
      assert.deepEqual(ids, [row.id]);
      assert.deepEqual(observations, saved);
      assert.equal(logs.displays.length, 1, "no stale zoom was painted");
      assert.equal(logs.requests.length - before, mode === "fill" ? 2 : 1);
    }
  });
}

for (const change of ["classification", "colour"]) {
  test("a live zoom checks changed native " + change + " between its new display centres", async t => {
    const area = {...frame, east:120, north:120, columns:2, rows:2};
    let changed = false;
    // The old sample at (30, 90) is between the new samples at x = 15 and 45.
    // It belongs to native SCL cell 7 and TCI cell 39.
    const logs = install(t, [feature(1)], (_, mask) => tiff(mask, mask
      ? i => changed && change === "classification" && i === 7 ? 9 : 4
      : i => changed && change === "colour" && Math.floor(i / 3) === 39 ? 0 : 120, 12));
    const initial = await loadGlobalImagery({ frame:area, pixels:2 });
    const {observations} = initial.inspection;
    const onConflict = t.mock.fn();
    changed = true;
    await assert.rejects(loadGlobalImagery({
      frame:area, pixels:4, scenes:initial.scenes, nativeZoom:true, textureOnly:true,
      overview:{grid:area,observations}, onConflict,
    }), {name:"AbortError"});
    assert.equal(onConflict.mock.callCount(), 1);
    assert.equal(logs.requests.length, change === "classification" ? 4 : 5);
    assert.equal(observations[0].support.changed, undefined);
  });
}

test("a live zoom leaves a matching scene alone on unchanged evidence, no overlap, outage and cancellation", async t => {
  const controller = new AbortController();
  let mode;
  const logs = install(t, [feature(1)], (_, mask) => {
    if (mode === "mask outage" || mode === "colour outage" && !mask) return new Response(null, {status:503});
    if (mode === "cancel") controller.abort();
    return tiff(mask, mask ? (mode === "cancel" ? 9 : 4) : 120);
  });
  const initial = await loadGlobalImagery({ frame, pixels:4 });
  const {observations} = initial.inspection;
  const saved = structuredClone(observations);
  const onConflict = t.mock.fn();
  const zoom = {
    frame:{...frame,east:20,south:60}, scenes:initial.scenes, nativeZoom:true, textureOnly:true, onConflict,
    overview:{grid:{...frame,columns:4,rows:4},observations},
  };
  const outside = await loadGlobalImagery({...zoom, frame:{...frame,west:80,east:100}});
  assert.equal(outside.coverage, 0);
  assert.equal(logs.requests.length, 3);
  for (mode of ["match", "mask outage", "colour outage"]) {
    const result = await loadGlobalImagery(zoom);
    assert.equal(result.coverage, 1);
    assert.equal(result.degraded, mode !== "match");
  }
  mode = "cancel";
  await assert.rejects(loadGlobalImagery({...zoom, signal:controller.signal}), {name:"AbortError"});
  assert.equal(onConflict.mock.callCount(), 0);
  assert.deepEqual(observations, saved);
  assert.equal(logs.requests.length, 9);
});

test("a pinned zoom without a live observer continues to disable cached support after a contradiction", async t => {
  let changed = false;
  install(t, [feature(1)], (_, mask) => tiff(mask, mask ? (changed ? 9 : 4) : 120));
  const initial = await loadGlobalImagery({ frame, pixels:4 });
  const {observations} = initial.inspection;
  changed = true;
  const result = await loadGlobalImagery({
    frame:{...frame,east:20,south:60}, scenes:initial.scenes, nativeZoom:true, textureOnly:true,
    overview:{grid:{...frame,columns:4,rows:4},observations},
  });
  assert.equal(result.coverage, 0);
  assert.equal(observations[0].support.changed, true);
  assert.equal(observations[0].classes[0], 4);
});

test("a reviewed footprint ends between overview centers and zoom cannot extend its last good pixel", async t => {
  const grid = {...frame,east:120,north:120,columns:4,rows:4};
  const logs = install(t,[feature(1)]);
  const first = await loadGlobalImagery({frame:grid,pixels:4});
  assert.match(first.inspection.sample(85/120,75/120),/Vegetation/);
  const count = logs.requests.length;
  const library = studyImages(grid,first.inspection);
  await library.addOriginal(library.context.signal);
  const {site,signal} = library.context;
  const pref = {priority:"recent",date:"2024-06-01"};
  const choice = chooseImagery(library.items,fieldMask(site,library.grid),pref);
  const bounds = [80,60,100,80].map(m => m/.3048);
  const result = await zoomRead(library,choice,pref,signal)(bounds,32,signal);
  assert.equal(result.replace,true);
  assert.deepEqual([...logs.displays.at(-1)],Array(16).fill(0));
  assert.match(result.sample(85/.3048,75/.3048),/No eligible/);
  assert.equal(result.degraded,false);
  const empty = await loadGlobalImagery({frame:{...grid, west:80,south:40,north:60,east:100},
    scenes:first.scenes,textureOnly:true,nativeZoom:true});
  assert.equal(empty.coverage,0);
  assert.equal(logs.requests.length,count,"validated pinned extent alone excludes the crop");
  result.close();
});

test("a short Earth Search page can still be incomplete without reaching the 12-scene cap", async t => {
  const page = {features:[feature(1)],limited:true};
  install(t,page);
  for (const clue of [{limited:true},{numberMatched:3}]) {
    delete page.limited;
    Object.assign(page,clue);
    const {inspection} = await loadGlobalImagery({frame});
    assert.equal(inspection.checked,1);
    assert.equal(inspection.available,1);
    assert.match(inspection.stop,/incomplete.*more/i);
    assert.doesNotMatch(inspection.stop,/limit of 12/i);
  }
});

test("a mask-only search stopped by the study allowance reports how far it got", async t => {
  const logs = install(t,[feature(1),feature(2),feature(3)],(_,mask) => tiff(mask,9));
  const library = studyImages(frame);
  library.context.discovery.requests = 2;
  await library.load("sentinel-2",library.context.signal,{start:"2024-06-01",end:"2024-06-03"});
  assert.equal(logs.requests.length,2);
  assert.equal(library.items.length,0);
  assert.match(library.reports.at(-1),/2024-06-01.*2024-06-03.*1 of 3.*request limit.*No usable/i);
});

test("a native 10 m classification TIFF cannot stand in for the published 20 m SCL raster", async t => {
  const ten = writeArrayBuffer(new Uint8Array(64).fill(4), {
    width: 8, height: 8, BitsPerSample: [8], SampleFormat: [1], SamplesPerPixel: 1,
    PhotometricInterpretation: 1, GTRasterTypeGeoKey: 1, GTModelTypeGeoKey: 1, ProjectedCSTypeGeoKey: 32756,
    ModelPixelScale: [10, 10, 0], ModelTiepoint: [0, 0, 0, 0, 80, 0],
  });
  const logs = install(t, [feature(1)], (_, mask) => mask ? ten : tiff(false, 44));
  await assert.rejects(loadGlobalImagery({ frame }), { code: "raster-grid" });
  assert.equal(logs.requests.length, 2, "Stop before colour");
});

for (const reverse of [false, true]) {
  test("overlapping acquisitions on one day agree with the inspected pixels, reversed " + reverse, async t => {
    const { ImagerySession } = await import("../landscape/imagery-session.ts");
    const a = feature(1), b = feature(1, 1);
    const logs = install(t, reverse ? [b, a] : [a, b], (id, mask) => mask
      ? tiff(true, i => id === a.id && i % 4 >= 2 ? 9 : 4)
      : tiff(false, id === a.id ? 111 : 222));
    const initial = await loadGlobalImagery({ frame });
    const { context } = studyImages(frame, initial.inspection);
    context.dataset.aerial = initial.url;
    const session = new ImagerySession(context, () => {});
    await session.ready();
    assert.equal(session.choice.total, 64);
    const index = session.items.findIndex(item => item.id === b.id);
    assert.equal(session.choice.selected[index], 64, "Comparison favors more in-outline coverage");
    assert.equal(session.choice.selected[1-index], 0);
    assert.match(session.probe(5, 5), new RegExp(b.id));
    assert.match(session.probe(200, 5), new RegExp(b.id));
    assert.equal(logs.displays.at(-1)[0], 222);
    assert.equal(logs.displays.at(-1)[28], 222);
    assert.equal(context.dataset.aerial, initial.url);
    session.restore();
    assert.equal(session.view, undefined);
    assert.match(session.probe(5, 5), new RegExp(a.id));
    assert.equal(logs.requests.length, 5);
    session.dispose();
  });
}

for (const status of [503, 429, 404]) {
  test("a verified cloud veto survives a failed colour read on one UTC day, status " + status, async t => {
    const grid = {...frame,east:120,north:120,columns:4,rows:4};
    const scene = feature(1);
    let outage = false;
    const logs = install(t, [scene], (_,mask) => mask
      ? tiff(true,i => i % 6 === 1 ? 9 : 4,12)
      : outage ? new Response(null,{status}) : tiff(false,122,12));
    const initial = await loadGlobalImagery({frame:grid,pixels:4});
    const library = studyImages(grid,initial.inspection);
    await library.addOriginal(library.context.signal);
    const {site,signal} = library.context;
    const pref = {priority:"recent",date:"2024-06-01"};
    const choice = chooseImagery(library.items,fieldMask(site,library.grid),pref);
    const read = zoomRead(library,choice,pref,signal);
    outage = true;
    const result = await read([20,20,60,40].map(m=>m/.3048),32,signal);
    assert.equal(result.degraded,true);
    assert.deepEqual([...logs.displays.at(-1).slice(0,16)], [0,0,0,0,0,0,0,0,122,122,122,255,122,122,122,255]);
    assert.match(result.sample(25/.3048,25/.3048),/No clear sample.*2024-06-01.*Cloud/);
    assert.match(result.sample(45/.3048,25/.3048),/Vegetation.*Overview fallback.*30 m delivered/);
    assert.equal(logs.requests.length,5);
    result.close();
    if (status !== 429) return;
    for (const left of [20,19]) {
      const next = await read([left,20,left+40,40].map(m=>m/.3048),32,signal);
      assert.match(next.sample(25/.3048,25/.3048),/No clear sample.*Cloud/);
      assert.match(next.sample(45/.3048,25/.3048),/Vegetation.*Overview fallback/);
      assert.equal(logs.displays.at(-1)[3],0);
      next.close();
    }
    const restored = await loadGlobalImagery({
      frame:{...grid,west:20,east:60,north:100,south:80}, pixels:32,
      scenes:initial.scenes, textureOnly:true, nativeZoom:true, budget:library.context.zoom,
      overview:{grid,observations:initial.inspection.observations},
    });
    assert.match(restored.sample(.125,.25),/Cloud.*No clear sample/);
    assert.match(restored.sample(.625,.25),/Vegetation.*Overview fallback/);
    assert.equal(logs.requests.length,5);
  });
}

test("original pin recovery retains only compatible cached samples with their own credits, dates and support", async t => {
  const area = {...frame, east:120, north:120, columns:4, rows:4};
  const earlier = feature(1), later = feature(2);
  let outage;
  const logs = install(t,[earlier,later],(id,mask) => {
    if (outage && id === outage.id && mask === outage.mask) return new Response(null,{status:outage.status});
    if (!mask) return tiff(false,id === earlier.id ? 20 : 100,12);
    return tiff(true,i => {
      const water = [1,3].includes(i % 6);
      return id === earlier.id ? (water ? 6 : 9) : (water ? 9 : 4);
    },12);
  });
  const image = await loadGlobalImagery({frame:area,pixels:4});
  assert.equal(image.scenes.length,2);
  const { observations } = image.inspection;
  const original = observations.map(o => [o.rgba.slice(),o.classes.slice()]);
  const crop = {
    frame:{...area,west:20,east:100,south:40,north:80},pixels:32,
    overview:{grid:area,observations},nativeZoom:true,textureOnly:true,scenes:image.scenes,
  };
  const at = (view, x) => view.sample((x-20)/80,.5);
  outage = {id:earlier.id,mask:true,status:503};
  const missing = await loadGlobalImagery(crop);
  assert.equal(missing.degraded,true);
  assert.match(at(missing,25),/2024-06-02.*Cloud.*No clear sample/);
  assert.match(at(missing,75),/2024-06-01.*Water.*20240601.*Overview fallback.*30 m delivered/);
  assert.match(at(missing,45),/2024-06-02.*Vegetation.*10 m delivered/);
  assert.deepEqual(missing.contributions.map(c=>c.date),["2024-06-02","2024-06-01"]);
  outage = {id:later.id,mask:false,status:503};
  const colour = await loadGlobalImagery(crop);
  assert.match(at(colour,25),/2024-06-01.*Water.*Fallback.*10 m delivered/);
  assert.match(at(colour,45),/2024-06-02.*Vegetation.*Overview fallback.*30 m delivered/);
  let prior = logs.requests.length;
  outage.status = 429;
  const limited = await loadGlobalImagery(crop);
  assert.equal(logs.requests.length,prior+2);
  assert.match(at(limited,25),/2024-06-02.*Cloud.*No clear sample/);
  assert.match(at(limited,75),/2024-06-01.*Water.*Overview fallback.*30 m delivered/);
  for (const status of [401,403,410]) {
    prior = logs.requests.length;
    const draws = logs.displays.length;
    outage.status = status;
    const budget = {remaining:MiB,requests:8};
    await assert.rejects(loadGlobalImagery({...crop,budget}),{status});
    await assert.rejects(loadGlobalImagery({...crop,budget}),{status});
    assert.equal(logs.requests.length,prior+2);
    assert.equal(logs.displays.length,draws);
  }
  assert.deepEqual(observations.map(o => [o.rgba,o.classes]), original);
});

test("a spent zoom allowance cannot expand the last clear center beyond a Sentinel tile", async t => {
  const grid = {...frame,east:120,north:120,columns:4,rows:4};
  const logs = install(t,[feature(1)]);
  const first = await loadGlobalImagery({frame:grid,pixels:4});
  const starts = logs.requests.length;
  const library = studyImages(grid,first.inspection);
  await library.addOriginal(library.context.signal);
  const {site,signal,zoom} = library.context;
  const pref = {priority:"recent",date:"2024-06-01"};
  const choice = chooseImagery(library.items,fieldMask(site,library.grid),pref);
  zoom.stopped = Object.assign(Error("spent"),{code:"raster-limit"});
  const crop = await zoomRead(library,choice,pref,signal)([60,60,100,80].map(m=>m/.3048),32,signal);
  assert.match(crop.sample(75/.3048,75/.3048),/Vegetation.*Overview fallback/);
  assert.match(crop.sample(85/.3048,75/.3048),/No eligible/);
  assert.deepEqual([...logs.displays.at(-1).filter((_,i)=>i%4===3)], [255,255,0,0,255,255,0,0]);
  assert.equal(logs.requests.length,starts);
  crop.close();
  const original = await loadGlobalImagery({
    frame:{...grid,west:60,east:100,north:60,south:40}, pixels:32,
    scenes:first.scenes, textureOnly:true, nativeZoom:true, budget:zoom,
    overview:{grid,observations:first.inspection.observations},
  });
  assert.equal(original.degraded,true);
  assert.equal(original.coverage,.5);
  assert.match(original.sample(.375,.5),/Vegetation.*Overview fallback/);
  assert.match(original.sample(.625,.5),/No clear sample/);
  assert.equal(logs.requests.length,starts);
});

async function mixedStudy(t, pixels, eastOnly, count, classes) {
  const { primaryFrame, imageryService } = await import("./fixtures/imagery-service.mjs");
  const { default: worker } = await import("../worker/index.mjs");
  const { west, north } = primaryFrame;
  const grid = {...primaryFrame,lat:36,lon:-80.4,
    toGeographic:(x,y)=>[-80.4+(x-west)/1e5,36+(y-north)/1e5]};
  const scenes = Array.from({length:count}, (_,i) => feature(i+1,0,"17/S/PA",grid.epsg));
  let outage = false;
  const logs = install(t,scenes,(_,mask) => !mask && outage ? new Response(null,{status:503}) :
    tiff(mask, mask ? classes : 122,52,{
      ProjectedCSTypeGeoKey:32617, ModelTiepoint:[0,0,0,west,north,0],
    }));
  const first = await loadGlobalImagery({frame:grid,pixels});
  const context = {...studyImages(grid,first.inspection).context,domestic:true};
  context.dataset.aerial = first.url;
  const { ImagerySession } = await import("../landscape/imagery-session.ts");
  const session = new ImagerySession(context, () => {});
  await session.ready();
  assert.ok(session.grid.columns > pixels);
  t.after(() => session.dispose());
  const remote = globalThis.fetch;
  const {provider} = imageryService({
    frame:primaryFrame,
    onQuery(id, features) {
      if (eastOnly && id === "usgs-naip")
        features.splice(0, features.length, ...features.filter(f => f.attributes.OBJECTID === 202));
    },
  });
  t.mock.method(globalThis, "fetch", (raw,init) => {
    if (String(raw).startsWith("/api/global/sentinel/")) return remote(raw,init);
    if (!String(raw).startsWith("/api/")) return provider(raw,init);
    return worker.fetch(new Request("http://127.0.0.1"+raw,init),{LOCAL_TERRAIN:"1"},{});
  });
  return {session, context, logs, first, setOutage(value) { outage = value; }};
}

for (const [pixels, fail, eastOnly = false] of [[17,false],[17,true],[52,false],[17,false,true],[52,false,true]]) {
  test("an aerial display uses the actual Sentinel centers, overview " + pixels +
    ", colour unavailable " + fail + ", adjacent flight only " + eastOnly, async t => {
    const {session, context, logs, first, setOutage} = await mixedStudy(t,pixels,eastOnly,1,i => i % 26 === 1 ? 9 : 4);
    for (const preference of [{priority:"detail"},{priority:"recent",date:"2024-06-01"}]) {
      session.select(preference);
      assert.match(session.probe(19.6/.3048,25/.3048), /Vegetation/);
      assert.match(session.probe(39.6/.3048,25/.3048), /Cloud/);
      assert.equal(session.items[0].rgba[4*49+3],0);
      assert.equal(session.items[0].classes[49],9);
      assert.equal(logs.displays.at(-1)[4*49+3],0);
    }
    assert.equal(logs.requests.length,3);
    session.restore();
    assert.equal(session.view, undefined);
    assert.equal(context.dataset.aerial,first.url);
    session.select({priority:"detail"});
    await session.search("usgs-naip");
    assert.equal(session.items.length,eastOnly ? 2 : 4);
    setOutage(fail);
    session.select({priority:"recent"});
    for (const left of [3,16]) {
      // The east flight can set the display pitch for the entire screen,
      // even if the western piece has only one coarser optical observation.
      const crop = await session.view.request([left,20,left+40,40].map(m=>m/.3048),40,context.signal);
      assert.equal(crop.image.width,40);
      const row = logs.displays.at(-1);
      for (let i=0; i<40; ++i) {
        const x = left+i+.5;
        const cloud = x >= 20 && x < 40;
        const probe = crop.sample(x/.3048,25/.3048);
        const gap = eastOnly ? /No clear sample.*Cloud/ : /usgs-naip:/;
        assert.match(probe, cloud ? gap : /Sentinel-2.*Vegetation/, "x = "+x+" m · "+probe);
        assert.equal(row[4*i]===122,!cloud);
        assert.equal(row[4*i+3],eastOnly && cloud ? 0 : 255);
      }
      crop.close();
    }
  });
}

for (const [pixels, eastOnly, priority] of [
  [17,false,"detail"], [52,false,"detail"], [17,true,"detail"], [52,false,"recent"],
]) {
  test("pan budget with five clear Sentinel days, " + pixels + " px, east only " + eastOnly +
    ", " + priority, async t => {
    const {session, context, logs} = await mixedStudy(t, pixels, eastOnly, 5, 4);
    await session.search("usgs-naip");
    assert.equal(session.items.length,eastOnly ? 6 : 8);
    session.select({priority});
    const satellite = eastOnly || priority === "recent";
    const starts = logs.requests.length;
    const probes = [];
    for (const left of [3,44,85,126]) {
      const crop = await session.view.request([left,20,left+40,40].map(m => m/.3048),120,context.signal);
      probes.push(crop.sample((left+10)/.3048,25/.3048));
      crop.close();
    }
    // Every center in the western window either has the superior fine
    // flight, or still needs the actual native mask of the newest scene.
    for (const probe of probes)
      assert.match(probe, satellite ? /2024-06-05.*Vegetation.*10 m delivered/ : /usgs-naip:201.*0\.3333 m delivered/);
    assert.equal(logs.requests.length - starts,satellite ? 8 : 0);
    assert.equal(context.zoom.requests,32 - (satellite ? 8 : 4));
  });
}

test("native mask storage shares the observation cap and an unretained mask cannot support a finer grid", async t => {
  const { retainedBytes, planeLimit } = await import("../landscape/imagery-window.ts");
  const { mapSatellitePlane } = await import("../global-terrain.mjs");
  const logs = install(t,[feature(1)],(_,mask) => mask
    ? tiff(true,i => i === 5 ? 9 : 4)
    : tiff(false,i => Math.floor(i/3) === 4 ? 0 : 82));
  const larger = {...frame,columns:80,rows:80};
  for (const limit of [344,343]) {
    const { inspection:s } = await loadGlobalImagery({frame,planeBytes:limit});
    assert.equal(s.planeBytes,320);
    assert.equal(s.supportBytes,limit === 344 ? 24 : 0);
    const memory = retainedBytes(s.observations);
    assert.equal(memory,s.planeBytes+s.supportBytes);
    assert.ok(memory<=limit);
    const library = studyImages(frame,s);
    await library.addOriginal(library.context.signal);
    assert.equal(planeLimit-library.remainingBytes,memory);
    const plane = await mapSatellitePlane(s.observations[0],s.scenes[0],frame,larger,library.context.signal);
    assert.equal(retainedBytes([s.observations[0],plane]),memory+5*80*80);
    if (limit === 344) {
      assert.equal(plane.classes[20*80+20],9);
      assert.equal(plane.rgba[4*(20*80+20)+3],0);
      assert.equal(plane.rgba[4*40+3],0);
      assert.equal(plane.rgba[3],255);
    } else {
      assert.match(s.stop,/memory/i);
      assert.ok(plane.rgba.every(x=>x===0));
    }
  }
  assert.equal(logs.requests.length,6);
});

test("regridding an offset TCI uses the actual source column at a half-cell tie", async t => {
  const { mapSatellitePlane } = await import("../global-terrain.mjs");
  const grid = {...frame,west:5,east:85,north:95,south:15};
  install(t,[feature(1)],(_,mask) => mask
    ? tiff(true,4,10)
    : tiff(false,i=>1+Math.floor(i/3),10));
  const { inspection:s } = await loadGlobalImagery({frame:grid,pixels:8});
  const target = {...grid,columns:80,rows:80};
  const plane = await mapSatellitePlane(s.observations[0],s.scenes[0],grid,target);
  for (let row=0;row<80;row++) for (let col=0;col<80;col++) {
    const y = Math.floor((5+row+.5)/10);
    const x = Math.floor((5+col+.5)/10);
    const i = row*80+col;
    // The outer half cells were decoded too. Preserve them without
    // assigning the adjacent parent's colour to the edge of the display.
    assert.equal(plane.rgba[4*i],1 + y*10 + x,"wrong TCI at "+[col,row]);
    assert.equal(plane.rgba[4*i+3],255);
  }
});

for (const difference of ["colour", "class"]) {
  test("the same scene ID can supply a different " + difference + " at the new regional grid centers", async t => {
    const { primaryFrame } = await import("./fixtures/imagery-service.mjs");
    const { ImagerySession } = await import("../landscape/imagery-session.ts");
    const { west, north } = primaryFrame;
    const grid = {...primaryFrame,lat:36,lon:-80.4,
      toGeographic:(x,y)=>[-80.4+(x-west)/1e5,36+(y-north)/1e5]};
    const logs = install(t,[feature(1,0,"17/S/PA",grid.epsg)],(_,mask) => tiff(mask,
      mask ? i => difference==="class" && i%26===1 ? 6 : 4
        : i => difference==="colour" ? 60 + Math.floor(i/3)%52 : 60,52,{
        ProjectedCSTypeGeoKey:32617, ModelTiepoint:[0,0,0,west-4,north,0],
      }));
    const first = await loadGlobalImagery({frame:grid,pixels:52});
    const context = {...studyImages(grid,first.inspection).context,domestic:true};
    context.dataset.aerial = first.url;
    const session = new ImagerySession(context, () => {});
    t.after(() => session.dispose());
    await session.ready();
    assert.equal(session.items.length,1);
    assert.equal(session.grid.columns,640);
    assert.ok(session.view?.url, "Preview must reflect changed source samples even with one clear scene");
    // A native boundary at 6 or 16 m lies west of the old pixel edge.
    if (difference==="colour") assert.equal(logs.displays.at(-1)[4*8],61);
    else assert.match(session.probe(16.4/.3048,5/.3048),/Water/);
    session.restore();
    assert.equal(session.view,undefined);
    assert.equal(context.dataset.aerial,first.url);
    assert.equal(logs.requests.length,3);
  });
}

// Both scenes own overview centres. In the northeast crop the first
// covers just two columns, while the second covers all six.
for (const reverse of [false, true]) {
  for (const outage of [false, true]) {
    test("Finest detail compares overlapping Sentinel scenes on the zoom grid, reversed " + reverse +
      ", newer colour unavailable " + outage, async t => {
      const { ImagerySession } = await import("../landscape/imagery-session.ts");
      const grid = { ...frame, east:120, north:120, columns:4, rows:4 };
      const a = feature(outage ? 2 : 1), b = feature(1, 1);
      let zoom = false;
      const logs = install(t, reverse ? [b, a] : [a, b], (id, mask) => {
        if (mask) return tiff(true, i => (id === a.id ? i % 6 <= 3 : i % 6 >= 3) ? 4 : 9, 12);
        if (outage && zoom && id === a.id) return new Response(null, {status:503});
        return tiff(false, id === a.id ? 111 : 222, 12);
      });
      const initial = await loadGlobalImagery({ frame:grid, pixels:4, start:"2024-06-01", end:"2024-06-02" });
      const { context } = studyImages(grid, initial.inspection);
      context.dataset.aerial = initial.url;
      const session = new ImagerySession(context, () => {});
      t.after(() => session.dispose());
      await session.ready();
      assert.deepEqual(Array.from(session.choice.selected), [12, 4]);
      zoom = true;
      const bounds = [60, 0, 120, 60].map(m => m / .3048);
      const check = async () => {
        assert.ok(session.view?.request, "Matching overview winners cannot fix the order at zoom");
        const crop = await session.view.request(bounds, 6, context.signal);
        assert.match(crop.sample(65 / .3048, 5 / .3048), new RegExp(b.id));
        assert.equal(logs.displays.at(-1)[0], 222);
        crop.close();
      };
      await check();
      if (!outage) {
        session.select({priority:"detail", date:"2024-06-01"});
        await check();
        session.restore();
        assert.equal(session.view, undefined);
        const original = await loadGlobalImagery({
          frame:{...grid, west:60, south:60}, pixels:6, scenes:initial.scenes,
          nativeZoom:true, textureOnly:true, overview:{grid, observations:initial.inspection.observations},
        });
        assert.match(original.sample(1/12, 1/12), new RegExp(a.id));
        assert.equal(logs.displays.at(-1)[0], 111);
      }
      assert.equal(context.dataset.aerial, initial.url);
    });
  }
}

for (const reverse of [false, true]) {
  test("native Sentinel fallback keeps its probe and legend in Detail and Recent, reversed " + reverse, async t => {
    const { ImagerySession } = await import("../landscape/imagery-session.ts");
    const a = feature(2), b = feature(1);
    install(t, reverse ? [b,a] : [a,b], (id, mask) => tiff(mask,
      mask ? i => id === a.id && i % 4 === 0 ? 9 : 4 : id === a.id ? 111 : 222));
    const initial = await loadGlobalImagery({frame, pixels:8, start:"2024-06-01", end:"2024-06-02"});
    const { context } = studyImages(frame, initial.inspection);
    context.dataset.aerial = initial.url;
    const session = new ImagerySession(context, () => {});
    t.after(() => session.dispose());
    await session.ready();
    for (const mode of ["default", "recent", "detail"]) {
      if (mode !== "default") session.select({priority:mode});
      assert.equal(session.choice.fallback[0], 1);
      assert.match(session.probe(5/.3048,5/.3048), /2024-06-01 UTC.*Vegetation.*Fallback.*10 m delivered/);
      assert.doesNotMatch(session.probe(55/.3048,5/.3048), /Fallback/);
      assert.match(session.displayLabels().legend, /2024-06-01.*2024-06-02/);
      assert.equal(session.displayLabels().fallback, true);
    }
    session.restore();
    assert.equal(session.view, undefined);
    assert.match(session.probe(5/.3048,5/.3048), /Overview pixel.*2024-06-01.*Fallback.*10 m delivered/);
    assert.doesNotMatch(session.probe(55/.3048,5/.3048), /Fallback/);
    assert.doesNotMatch(initial.inspection.sample(.05,.05,b.id), /Fallback/);
    assert.equal(context.dataset.aerial, initial.url);
  });
}
