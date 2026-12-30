import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.mjs";
import { loadGlobalImagery } from "../global-terrain.mjs";
import { beginImagery } from "../landscape/imagery-session.ts";
import { guardProjectImage } from "../landscape/project-imagery.ts";
import { modelImage } from "../landscape/imagery-regions.ts";
import { feature, frame, install, studyImages, tiff } from "./fixtures/sentinel-scenes.mjs";

const day = "2024-06-01", other = "2024-06-02";
const period = { start:day, end:day };

async function open(t, pixels = 8) {
  const image = await loadGlobalImagery({ frame, pixels, ...period });
  const { context } = studyImages(frame, image.inspection);
  const d = context.dataset;
  Object.assign(d, { aerial:image.url, aerialType:"Satellite imagery", aerialCredit:image.credit });
  const session = beginImagery(context, () => {});
  t.after(() => session.dispose());
  await session.ready();
  const guard = guardProjectImage(d);
  assert.equal(modelImage(d), image.url);
  return { image, d, session, guard, context };
}

function throughWorker(page) {
  const paths = [], statuses = [];
  const client = globalThis.fetch;
  globalThis.fetch = async (path, init) => {
    if (String(path).startsWith("/api/remote/earth?")) {
      const request = new Request(new URL(path, "http://localhost"), init);
      const result = await worker.fetch(request, { LOCAL_TERRAIN:"1" });
      statuses.push(result.status);
      return result;
    }
    if (String(path).startsWith("/api/")) return client(path, init);
    paths.push(new URL(path).hostname);
    return Response.json({ features:page(paths.length) });
  };
  return {paths, statuses};
}

for (const [visit, change, extra = false] of [
  [day, "day"], [other, "day"], [other, "day", true],
  [day, "offset"], [other, "offset"], [day, "SCL projection", true],
  [day, "asset date", true], [day, "duplicate", true], [day, "same offset"], [day, "same offset", true],
  [day, "instant", true], [day, "grid", true], [day, "fill", true], [day, "path", true],
]) {
  test("a Worker review of " + change + " on " + visit + " during a staged save, rejected sibling " + extra, async t => {
    const entry = feature(1);
    const logs = install(t, [entry]);
    const { session, d, guard } = await open(t);
    // Exercise the real catalog handler and private response wrapper.
    const {paths,statuses} = throughWorker(() => {
      const features = extra ? [null, entry] : [entry];
      if (change === "duplicate") {
        const other = feature(1);
        other.properties.datetime = day + "T10:43:41.782Z";
        features.push(other);
      }
      return features;
    });
    if (change === "instant") entry.properties.datetime = day + "T10:23:41.782000001Z";
    if (change === "grid") entry.assets.scl["proj:transform"] = [20,0,1,0,-20,80];
    if (change === "fill") entry.assets.scl.nodata = 4;
    if (change === "path") {
      for (const a of Object.values(entry.assets)) a.href = a.href.replace("/2024/6/", "/2024/06/");
    }
    if (change === "day") entry.properties.datetime = other + "T10:23:41.782Z";
    if (change === "offset") entry.properties.datetime = day + "T23:23:41.782-02:00";
    if (change === "same offset") entry.properties.datetime = day + "T11:23:41.782+01:00";
    if (change === "SCL projection") entry.assets.scl["proj:epsg"] = 32755;
    if (change === "asset date") entry.assets.visual.datetime = other + "T10:23:41.782Z";
    await session.search("sentinel-2", { start:visit, end:visit });
    assert.deepEqual(paths, ["earth-search.aws.element84.com"]);
    const same = change === "same offset";
    assert.deepEqual(statuses, [extra || (visit === day && !same) ? 502 : 200]);
    assert.equal(logs.requests.length, same && !extra ? 5 : 3);
    if (same) {
      guard();
      assert.equal(session.choice.clear, 64);
      assert.equal(modelImage(d), d.aerial);
      return;
    }
    assert.equal(session.choice.clear, 0);
    assert.equal(d.aerialClipped, true);
    assert.throws(guard, /imagery changed/);
    assert.equal(modelImage(d), undefined);
  });
}

for (const field of ["item", "visual", "SCL interval"]) {
  test("a Worker recheck keeps today's UTC acquisition when the " + field + " uses tomorrow at +14:00", async t => {
    t.mock.method(Date, "now", () => Date.parse(day + "T10:24:00Z"));
    const entry = feature(1);
    const logs = install(t, [entry]);
    const { session, guard, image } = await open(t);
    session.select({ priority:"detail", date:day });
    const offset = other + "T00:23:41.782+14:00";
    if (field === "item") entry.properties.datetime = offset;
    if (field === "visual") entry.assets.visual.datetime = offset;
    if (field === "SCL interval") Object.assign(entry.assets.scl, {
      start_datetime: offset, end_datetime: other + "T00:23:42+14:00",
    });
    const { statuses } = throughWorker(() => [entry]);
    await session.search("sentinel-2", period);
    assert.deepEqual(statuses, [200]);
    assert.equal(session.choice.clear, 64);
    assert.equal(session.library.scenes.get(entry.id)?.date, day);
    assert.equal(session.displayLabels().credit, image.credit);
    assert.equal(logs.requests.length, 5);
    guard();
  });
}

test("a Worker recheck rejects a future instant even on the requested UTC day", async t => {
  t.mock.method(Date, "now", () => Date.parse(day + "T10:24:00Z"));
  const entry = feature(1);
  const logs = install(t, [entry]);
  const { session } = await open(t);
  entry.properties.datetime = other + "T00:24:00.001+14:00";
  const { statuses } = throughWorker(() => [entry]);
  await session.search("sentinel-2", period);
  assert.deepEqual(statuses, [502]);
  assert.equal(logs.requests.length, 3);
});

const crossing = { ...frame, lon:180, toGeographic:(x,y) => [179.9996 + x/1e5,-33 + y/1e5] };
for (const invalidFirst of [false,true]) for (const changed of [false,true]) {
  test("a rejected page can disprove a date-line pin without supplying one, invalid first " + invalidFirst +
    ", changed " + changed, async t => {
    const amended = feature(1);
    const logs = install(t, []);
    if (changed) amended.properties.datetime = day + "T10:23:41.782000001Z";
    const {statuses} = throughWorker(i => (i === 1) === invalidFirst ? [null,amended] : [feature(1)]);
    const options = {frame:crossing, pixels:8, ...period};
    if (changed) {
      let notice;
      assert.equal(await loadGlobalImagery({...options, onEmpty:text => { notice=text; }}), null);
      assert.match(notice,/Conflicting records/);
      assert.equal(logs.requests.length, 0);
    } else {
      const result = await loadGlobalImagery(options);
      assert.equal(result.coverage, 1);
      assert.equal(logs.requests.length, 2);
    }
    assert.deepEqual(statuses, invalidFirst ? [502,200] : [200,502]);
  });
}

for (const change of ["day","instant","path","unchanged"]) {
  test("catalog evidence survives a date-line budget stop after the first page · " + change, async t => {
    const entry = feature(1);
    const logs = install(t, [entry]);
    const {inspection} = await loadGlobalImagery({frame,pixels:8,...period});
    const {statuses} = throughWorker(() => [entry]);
    if (change === "day") entry.properties.datetime = other + "T10:23:41.782Z";
    if (change === "instant") entry.properties.datetime = day + "T10:23:41.782000001Z";
    if (change === "path")
      for (const a of Object.values(entry.assets)) a.href = a.href.replace("/2024/6/", "/2024/06/");
    const withdrawn = [];
    const recheck = id => ({scene:inspection.scenes[0], withdraw:() => withdrawn.push(id)});
    await assert.rejects(loadGlobalImagery({frame:crossing,pixels:8,...period,recheck,
      budget:{requests:1,remaining:40*1024**2}}), {code:"raster-limit"});
    assert.deepEqual(statuses, [change === "day" ? 502 : 200]);
    assert.deepEqual(withdrawn, change === "unchanged" ? [] : [entry.id]);
    assert.equal(logs.requests.length, 3);
  });
}

for (const mask of [false, true]) for (const tag of [33922, 33550]) {
  test("missing affine tag " + tag + " in " + (mask ? "SCL" : "TCI") + " prevents a stale save", async t => {
    let changed = false;
    install(t, [feature(1)], (_, scl) => {
      if (!changed || scl !== mask) return tiff(scl, scl ? 4 : 120);
      const bytes = Buffer.from(tiff(scl, scl ? 4 : 120, 8, { ProjectedCSTypeGeoKey:32755 }));
      // Rewrite a directory tag without touching offsets or pixel bytes.
      const start = bytes.readUInt32BE(4);
      for (let i = 0; i < bytes.readUInt16BE(start); i++) {
        const p = start + 2 + 12*i;
        if (bytes.readUInt16BE(p) === tag) {
          bytes.writeUInt16BE(tag + 1, p);
          return Uint8Array.from(bytes).buffer;
        }
      }
      throw Error("Missing fixture tag");
    });
    const { d, guard, session } = await open(t);
    changed = true;
    await session.search("sentinel-2", period);
    assert.equal(session.choice.clear, 0);
    assert.equal(d.aerialClipped, true);
    assert.throws(guard, /imagery changed/);
    assert.equal(modelImage(d), undefined);
  });
}

for (const largeFirst of [true, false]) {
  test("a local crop limit leaves room for another Sentinel tile, oversized first " + largeFirst, async t => {
    const area = { ...frame, east:12000, north:12000, columns:600, rows:600 };
    const small = feature(2), large = feature(1);
    large.properties["eo:cloud_cover"] = largeFirst ? 1 : 3;
    const logs = install(t, [large,small], (id, mask) => tiff(mask, mask ? 4 : 100, id === large.id ? 1200 : 400));
    const budget = { requests:32, remaining:40*1024**2 };
    const image = await loadGlobalImagery({ frame:area, pixels:600, budget });
    const result = image.inspection;
    assert.equal(result.checked, 2);
    assert.equal(image.coverage, 1/9);
    assert.equal(result.observations.length, 1);
    assert.equal(result.observations[0].id, small.id);
    assert.match(result.stop, /crop limit/);
    assert.equal(result.unavailable, true);
    assert.ok(budget.requests > 0 && budget.remaining > 0);
    assert.equal(budget.requests + logs.requests.length, 32);
    assert.equal(budget.stopped, undefined);
  });
}

for (const mask of [true, false]) for (const lookup of ["search", "zoom"]) {
  test("a new TIFF-only " + (mask ? "SCL" : "TCI") + " fill cannot disappear after " + lookup, async t => {
    const entry = feature(1);
    let phase = 0;
    const missing = mask ? 6 : 17;
    install(t, [entry], (_, scl) => {
      const tagged = mask === scl;
      return tiff(scl, i => tagged && phase === 2 && i === 0 ? missing : (scl ? 4 : 120), 8,
        tagged && phase === 1 ? { GDAL_NODATA:String(missing) + "\0" } : {});
    });
    const { session, image, d, guard, context } = await open(t, 4);
    phase = 1;
    if (lookup === "search") {
      await session.search("sentinel-2", period);
      const pin = session.library.scenes.get(entry.id);
      assert.equal(pin?.[mask ? "maskNoData" : "rgbNoData"], missing);
      phase = 2;
      const result = await loadGlobalImagery({
        frame, pixels:8, scenes:[pin], nativeZoom:true, textureOnly:true,
      });
      assert.equal(result.coverage, (mask ? 60 : 63) / 64);
      assert.match(result.sample(0,0), /No clear sample/);
    } else {
      await assert.rejects(loadGlobalImagery({
        frame, pixels:8, scenes:image.scenes, nativeZoom:true, textureOnly:true,
        overview:{ grid:session.grid, observations:image.inspection.observations },
        onConflict:context.onSceneConflict,
      }), { name:"AbortError" });
      assert.equal(session.choice.clear, 0);
    }
    assert.equal(d.aerialClipped, true);
    assert.throws(guard, /imagery changed/);
    assert.equal(modelImage(d), undefined);
  });
}

test("cancelling or rechecking unchanged imagery retains the selected texture and zoom reader", async t => {
  install(t,[feature(1)]);
  const {session} = await open(t);
  session.select({priority:"detail",date:day});
  const selected = session.view, reports = session.reports.length;
  assert.ok(selected?.url);
  const pending = session.search("sentinel-2",period);
  session.cancel();
  await pending;
  assert.ok(session.view === selected, "cancel replaced the selected view");
  assert.match(session.notice,/cancelled/);
  await session.search("sentinel-2",period);
  assert.ok(session.view === selected, "unchanged result replaced the selected view");
  assert.ok(session.reports.length > reports, "the completed search still appears in the history");
});
