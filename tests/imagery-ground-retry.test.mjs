import assert from "node:assert/strict";
import test from "node:test";
import { geologyReader } from "../landscape/geology.ts";
import { groundControls } from "../landscape/groundwater-controller.ts";
import { groundPanel } from "../landscape/groundwater-view.ts";
import { groundDefaults } from "../landscape/groundwater.ts";
import { watchSiteSession } from "../landscape/site-request.ts";

// Synthetic outline straddling a tile seam.
const frame = {
  left: 0, top: 0, width: 100, height: 100,
  boundary: [[0, 0], [100, 0], [100, 100], [0, 100]],
  toGeo: (x, y) => [-90 + (x - 50) / 300000, 35 - y / 300000],
  toLocal: (lon, lat) => [50 + (lon + 90) * 300000, (35 - lat) * 300000],
};
const endpoint = path => path.split(/[/?]/)[3];
const outage = () => new Response(null, { status: 503 });
const stopped = (status, seconds = 90) =>
  new Response(null, { status, headers: { "Retry-After": String(seconds) } });
const emptyAquifer = () => new Response(null, { status: 204, headers: { "X-Retrieved": "2026-01-01" } });
const wells = { sources: [{ id: "usgs", status: "empty" }], wells: [] };

for (const [target, status] of [["tile", 403], ["point", 410], ["point", 429], ["tile", 503]]) {
  test("Dashboard Retry honors a Macrostrat " + target + " HTTP " + status + " across both routes", async t => {
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    const calls = [], delays = [];
    const denied = t.mock.fn();
    t.mock.method(globalThis, "fetch", async path => {
      const route = endpoint(path);
      calls.push(route);
      return route === target ? stopped(status) : outage();
    });
    const read = geologyReader(frame);
    function attempt(reader = read) {
      const { signal } = new AbortController();
      watchSiteSession(signal, denied);
      return Promise.all(reader(signal, until => delays.push(until)));
    }
    await attempt();
    const initial = calls.splice(0).sort();
    assert.deepEqual(initial, ["point", "tile", "tile"]);
    now += 89999;
    await attempt();
    assert.deepEqual(calls, []);
    const terminal = status === 403 || status === 410;
    assert.deepEqual(delays, [terminal ? Infinity : now + 1]);
    now++;
    await attempt();
    assert.deepEqual(calls.splice(0).sort(), terminal ? [] : initial);
    await attempt(geologyReader({ ...frame }));
    assert.deepEqual(calls.sort(), initial);
    assert.equal(denied.mock.callCount(), 0);
  });
}

test("a rejected tile stops retry before its body is cancelled and keeps valid center records", async t => {
  const read = geologyReader(frame);
  let starts = 0, retried;
  t.mock.method(globalThis, "fetch", async path => {
    starts++;
    if (endpoint(path) === "point")
      return Response.json([{ sourceId: 1, mapId: 2, name: "Chalk", source: "Test map" }]);
    if (starts !== 1) return outage();
    return new Response(new ReadableStream({
      cancel() {
        retried = read(new AbortController().signal);
      },
    }), { status: 410 });
  });
  const [map, center] = await Promise.all(read(new AbortController().signal));
  await Promise.all(retried);
  assert.deepEqual(retried, []);
  assert.equal(starts, 3);
  assert.equal((map.point ?? center.point).records[0].name, "Chalk");
});

test("cancelled geology responses cannot expire the session or block the new read", async t => {
  const read = geologyReader(frame);
  const prior = new AbortController(), current = new AbortController();
  const denied = t.mock.fn();
  watchSiteSession(prior.signal, denied);
  watchSiteSession(current.signal, denied);
  const late = Promise.withResolvers();
  let starts = 0;
  t.mock.method(globalThis, "fetch", async path => {
    if (++starts > 3) return outage();
    await late.promise;
    return new Response(null, { status: endpoint(path) === "point" ? 401 : 403 });
  });
  const stale = Promise.allSettled(read(prior.signal));
  prior.abort();
  late.resolve();
  await stale;
  await Promise.all(read(current.signal));
  assert.equal(starts, 6);
  assert.equal(denied.mock.callCount(), 0);
});

function groundwater(t) {
  globalThis.location = { protocol: "https:" };
  t.after(() => delete globalThis.location);
  const v = {
    site: { boundary: frame.boundary }, transform: frame, gw: groundDefaults(),
    probe: [0, 0], u: { symbol: () => "ft" },
  };
  const cancel = () => {
    controls.reset();
    v.gw.pending = false;
  };
  const denied = t.mock.fn(cancel);
  const controls = groundControls({
    root: new EventTarget(), state: () => v, render() {}, active: () => false, denied,
  });
  const click = () => controls.click({ target: { closest: () => ({ dataset: { gw: "refresh" } }) } });
  const refresh = async () => {
    click();
    await new Promise(setImmediate);
    assert.equal(v.gw.pending, false);
  };
  return { v, cancel, click, refresh, denied };
}

for (const target of ["wells", "aquifers"]) {
  for (const status of [403, 410, 429, 503]) {
    test("Groundwater Refresh isolates " + target + " HTTP " + status + " to this service and study", async t => {
      let now = Date.now();
      t.mock.method(Date, "now", () => now);
      const { v, refresh, cancel, denied } = groundwater(t);
      const calls = [];
      t.mock.method(globalThis, "fetch", async path => {
        const route = endpoint(path);
        calls.push(route);
        if (route === target) return stopped(status);
        return route === "wells" ? Response.json(wells) : emptyAquifer();
      });
      await refresh();
      const initial = calls.splice(0).sort();
      assert.ok(initial.includes("wells") && initial.filter(r => r === "aquifers").length > 1);
      const independent = initial.filter(r => r !== target);
      const terminal = status === 403 || status === 410;
      cancel();
      now += 89999;
      await refresh();
      assert.deepEqual(calls.splice(0).sort(), independent);
      assert.match(groundPanel(v), terminal ? /stopped for this study/ : /Refresh after/);
      now++;
      await refresh();
      assert.deepEqual(calls.splice(0).sort(), terminal ? independent : initial);
      cancel();
      v.gw = groundDefaults();
      await refresh();
      assert.deepEqual(calls.sort(), initial);
      assert.equal(denied.mock.callCount(), 0);
    });
  }
}

test("partial well data remains available while a water-level Retry-After delays Refresh", async t => {
  let now = Date.now(), starts = 0;
  t.mock.method(Date, "now", () => now);
  const { v, refresh } = groundwater(t);
  t.mock.method(globalThis, "fetch", async path => {
    if (endpoint(path) === "aquifers") return emptyAquifer();
    starts++;
    return Response.json({ sources: [{ id: "usgs", status: "partial" }], wells: [] }, {
      headers: { "Retry-After": "75" },
    });
  });
  await refresh();
  const prior = v.gw.wells;
  assert.equal(prior.sources[0].status, "partial");
  now += 74999;
  await refresh();
  assert.equal(starts, 1);
  assert.equal(v.gw.wells, prior);
  now++;
  await refresh();
  assert.equal(starts, 2);
});

test("aquifer tiles keep the longest delay and wells recover separately after an unhinted 429", async t => {
  let now = Date.now(), tiles = 0, sites = 0;
  t.mock.method(Date, "now", () => now);
  const { refresh } = groundwater(t);
  t.mock.method(globalThis, "fetch", async path => {
    if (endpoint(path) === "wells") {
      sites++;
      return new Response(null, { status: 429 });
    }
    return ++tiles === 1 ? stopped(503, 100) : stopped(429, 15);
  });
  await refresh();
  const count = tiles;
  now += 59999;
  await refresh();
  assert.deepEqual([sites, tiles], [1, count]);
  now += 40000;
  await refresh();
  assert.deepEqual([sites, tiles], [2, count]);
  now++;
  await refresh();
  assert.deepEqual([sites, tiles], [2, 2 * count]);
});

test("two terminal responses retain saved evidence and disable only this study's Refresh", async t => {
  const { v, refresh } = groundwater(t);
  const previous = { sources: [], aquifers: [{ id: "test", polygons: [] }] };
  v.gw.wells = wells;
  v.gw.aquifers = previous;
  const calls = t.mock.method(globalThis, "fetch", async path => stopped(endpoint(path) === "wells" ? 403 : 410));
  await refresh();
  const count = calls.mock.callCount();
  await refresh();
  assert.equal(calls.mock.callCount(), count);
  assert.equal(v.gw.wells, wells);
  assert.equal(v.gw.aquifers, previous);
  assert.match(groundPanel(v), /data-gw="refresh" disabled/);
  assert.doesNotMatch(groundPanel(v), /Try refreshing|Use Refresh|Invalid Date/);
  assert.doesNotMatch(JSON.stringify(v.gw), /retryAt|refusal|stopped for this study/);
});

test("suspending at an aquifer refusal cannot restart its tiles during body cancellation", async t => {
  const { cancel, click, refresh } = groundwater(t);
  let tiles = 0, sites = 0;
  t.mock.method(globalThis, "fetch", async path => {
    if (endpoint(path) === "wells") {
      sites++;
      return Response.json(wells);
    }
    if (++tiles !== 1) return emptyAquifer();
    return new Response(new ReadableStream({
      cancel() {
        cancel();
        click();
      },
    }), { status: 403 });
  });
  await refresh();
  assert.deepEqual([sites, tiles], [2, 4]);
});

for (const route of ["wells", "aquifers"]) {
  test("only a current " + route + " HTTP 401 expires Groundwater", async t => {
    const { v, denied, click, cancel, refresh } = groundwater(t);
    const late = Promise.withResolvers();
    let active = false;
    t.mock.method(globalThis, "fetch", async path => {
      if (!active) return late.promise;
      return new Response(null, { status: endpoint(path) === route ? 401 : 403 });
    });
    click();
    cancel();
    v.gw = groundDefaults();
    late.resolve(new Response(null, { status: 401 }));
    await new Promise(setImmediate);
    assert.equal(denied.mock.callCount(), 0);
    active = true;
    await refresh();
    assert.equal(denied.mock.callCount(), 1);
  });
}
