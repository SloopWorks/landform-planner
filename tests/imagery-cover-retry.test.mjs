import assert from "node:assert/strict";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import { coverReader } from "../landscape/cover.ts";
import { watchSiteSession } from "../landscape/site-request.ts";

// Two tiles for each raster and four for OpenFreeMap, all synthetic.
const frame = {
  left: 0, top: 0, width: 130, height: 130,
  boundary: [[0, 0], [130, 0], [130, 130], [0, 130]],
  toGeo: (x, y) => [(x - 65) / 2500, -0.001 - y / 65000],
  toLocal: (lon, lat) => [65 + lon * 2500, (-0.001 - lat) * 65000],
};
const planet = "/api/remote/planet";
const world = "/api/cover/worldcover/";
const canopy = "/api/cover/canopy/";
const catalog = () => Response.json({ tiles: ["https://tiles.openfreemap.org/planet/v1/{z}/{x}/{y}.pbf"] });

async function finish(read) {
  let cover;
  await Promise.all(read(new AbortController().signal).map(job => job.then(value => (cover = value))));
  return cover;
}

for (const status of [403, 410, 429, 503]) {
  test("cover retry after HTTP " + status + " respects the provider stop across load tokens", async t => {
    const calls = [], delays = [];
    const denied = t.mock.fn();
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    t.mock.method(globalThis, "fetch", async path => {
      calls.push(path);
      return new Response(null, { status, headers: { "Retry-After": "90" } });
    });
    const read = coverReader(frame);
    function attempt(reader) {
      const { signal } = new AbortController();
      watchSiteSession(signal, denied);
      return Promise.all(reader(signal, until => delays.push(until)));
    }
    await attempt(read);
    const initial = calls.splice(0).sort();
    assert.equal(initial.length, 3);
    assert.ok(initial[0].startsWith(canopy) && initial[1].startsWith(world));
    assert.equal(initial[2], planet);
    const terminal = status === 403 || status === 410;
    const until = terminal ? Infinity : now + 90000;
    now += 89999;
    await attempt(read);
    assert.deepEqual(calls, []);
    assert.deepEqual(delays, [until, until, until]);
    now++;
    await attempt(read);
    assert.deepEqual(calls.splice(0).sort(), terminal ? [] : initial);
    await attempt(coverReader({ ...frame }));
    assert.deepEqual(calls.sort(), initial, "a new study can try each provider again");
    assert.equal(denied.mock.callCount(), 0);
  });
}

function westTile() {
  const bytes = writeArrayBuffer(new Uint8Array(16).fill(30), {
    width: 4, height: 4, BitsPerSample: [8], SampleFormat: [1], SamplesPerPixel: 1,
    PhotometricInterpretation: 1, ModelPixelScale: [0.01, 0.01, 0],
    ModelTiepoint: [0, 0, 0, -0.04, 0, 0],
    GTRasterTypeGeoKey: 1, GTModelTypeGeoKey: 2, GeographicTypeGeoKey: 4326,
  });
  return new Response(bytes, { status: 206, headers: {
    "Content-Range": "bytes 0-" + (bytes.byteLength - 1) + "/" + bytes.byteLength,
    "Content-Length": String(bytes.byteLength),
  } });
}

test("a refusal after usable cover stops queued tiles and retries only the unrelated outage", async t => {
  let classes = 0, vectors = 0, trees = 0;
  t.mock.method(globalThis, "fetch", async path => {
    if (path.startsWith(world)) return ++classes === 1 ? westTile() : new Response(null, { status: 410 });
    if (path === planet) return catalog();
    if (path.startsWith(planet + "?"))
      return ++vectors === 1 ? new Response(new Uint8Array()) : new Response(null, { status: 403 });
    trees++;
    return new Response(null, { status: trees <= 2 ? 503 : 404 });
  });
  const read = coverReader(frame);
  const cover = await finish(read);
  assert.deepEqual([classes, vectors, trees], [2, 2, 2]);
  assert.deepEqual([...cover.classes.values], Array(4).fill([30, 30, 0, 0]).flat());
  assert.ok(cover.sources.some(source => source.label === "OpenFreeMap"));
  const recovered = await finish(read);
  await finish(read);
  assert.deepEqual([classes, vectors, trees], [2, 2, 4]);
  assert.equal(recovered.classes, cover.classes);
  assert.ok(recovered.sources.some(source => source.label === "OpenFreeMap"));
  for (const result of [cover, recovered]) {
    for (const label of ["WorldCover", "OpenFreeMap"]) {
      const notes = result.notes.filter(note => note.includes(label)).join(" ");
      assert.match(notes, /stopped/);
      assert.doesNotMatch(notes, /retry|invalid date/i);
    }
  }
});

for (const prefix of [world, planet]) {
  for (const status of [403, 429, 503]) {
    test("retry between HTTP " + status + " headers and completion respects the stop on " + prefix, async t => {
      const stopped = Promise.withResolvers();
      let starts = 0, now = Date.now();
      t.mock.method(Date, "now", () => now);
      t.mock.method(globalThis, "fetch", async path => {
        if (!path.startsWith(prefix)) return new Response(null, { status: 404 });
        starts++;
        return new Response(new ReadableStream({ cancel: () => stopped.resolve() }), {
          status, headers: { "Retry-After": "90" },
        });
      });
      const read = coverReader(frame);
      const first = new AbortController();
      const pending = Promise.allSettled(read(first.signal));
      await stopped.promise;
      first.abort();
      now += 89999;
      await finish(read);
      await pending;
      assert.equal(starts, 1);
      now++;
      await finish(read);
      assert.equal(starts, status === 403 ? 1 : 2);
    });
  }
}

test("an interrupted refusal supersedes retry advice held with an earlier tile", async t => {
  const refused = Promise.withResolvers();
  const read = coverReader(frame);
  let tiles = 0, paused = false;
  t.mock.method(globalThis, "fetch", async path => {
    if (path === planet) return catalog();
    if (path.startsWith(planet + "?")) {
      tiles++;
      if (tiles === 1) return new Response(new Uint8Array());
      if (paused) return new Response(new ReadableStream({ cancel: () => refused.resolve() }), { status: 410 });
    }
    return new Response(null, { status: 503 });
  });
  const before = await finish(read);
  assert.ok(before.notes.some(note => /OpenFreeMap.*Retry/.test(note)));
  const retry = new AbortController();
  paused = true;
  const pending = Promise.allSettled(read(retry.signal));
  await refused.promise;
  retry.abort();
  await pending;
  const after = await finish(read);
  assert.ok(after.sources.some(source => source.label === "OpenFreeMap"));
  assert.ok(after.notes.some(note => /OpenFreeMap.*stopped/.test(note)));
  assert.ok(!after.notes.some(note => /OpenFreeMap.*Retry/.test(note)));
  assert.equal(tiles, 5);
});
