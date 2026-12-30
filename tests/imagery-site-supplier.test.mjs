import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { groundControls } from "../landscape/groundwater-controller.ts";
import { groundDefaults } from "../landscape/groundwater.ts";
import { watchSiteSession } from "../landscape/site-request.ts";
import { soilReader } from "../landscape/soils.ts";
import { handleGroundAquifers } from "../worker/groundwater-aquifers.ts";
import { handleGroundWells } from "../worker/groundwater-wells.ts";
import { handleSoils } from "../worker/soils.ts";

const frame = {
  left: 0, top: 0, width: 100, height: 100,
  boundary: [[0, 0], [100, 0], [100, 100], [0, 100]],
  toGeo: (x, y) => [-99 + x / 300000, 39 - y / 300000],
  toLocal: (lon, lat) => [(lon + 99) * 300000, (39 - lat) * 300000],
};
const ring = [...frame.boundary, frame.boundary[0]].map(p => frame.toGeo(...p));
const request = (path, init) => new Request("https://planner.invalid" + path, init);
const failure = status => new Response(null, { status });

function pastDefaultCooldown(t) {
  const later = Date.now() + 90_000;
  t.mock.method(Date, "now", () => later);
}

for (const refused of ["fema", "ssurgo"]) {
  const flood = refused === "fema";
  const refusal = flood ? "FEMA ArcGIS 498" : "SDA geometry HTTP 401";
  test(refusal + " stops only that supplier while Landscape Retry recovers the other map", async t => {
    let initial = true;
    const calls = [];
    const denied = t.mock.fn();
    t.mock.method(globalThis, "fetch", async (path, init) => {
      if (!/^\/api\/soils\/(fema|ssurgo)\?/.test(path)) return failure(404);
      return handleSoils(request(path, init), async (url, options) => {
        if (new URL(url).hostname === "hazards.fema.gov") {
          calls.push("fema");
          if (initial) return flood ? Response.json({ error: { code: 498 } }) : failure(503);
          return Response.json({ features: [{
            properties: { FLD_ZONE: "AE" }, geometry: { type: "Polygon", coordinates: [ring] },
          }] });
        }
        const { query } = JSON.parse(options.body);
        if (query.includes("FROM mapunit")) {
          calls.push("mapunit");
          if (initial && flood) return failure(503);
          return Response.json({ Table: [["mukey", "musym"], ["1", "Test"]] });
        }
        if (query.includes("FROM mupolygon")) {
          calls.push("geometry");
          if (initial) return failure(401);
          const wkt = "POLYGON ((" + ring.map(p => p.join(" ")).join(", ") + "))";
          return Response.json({ Table: [["mukey", "wkt"], ["1", wkt]] });
        }
        calls.push("profiles");
        return Response.json({});
      });
    });
    async function attempt(read) {
      const { signal } = new AbortController();
      watchSiteSession(signal, denied);
      let latest;
      await Promise.all(read(signal).map(job => job.then(data => { latest = data; })));
      return latest;
    }
    const read = soilReader(frame);
    await attempt(read);
    assert.deepEqual(calls.splice(0).sort(), flood ? ["fema", "mapunit"] : ["fema", "geometry", "mapunit"]);
    initial = false;
    pastDefaultCooldown(t);
    const recovered = await attempt(read);
    assert.deepEqual(calls.splice(0), flood ? ["mapunit", "geometry", "profiles"] : ["fema"]);
    if (flood) assert.equal(recovered.units[0].symbol, "Test");
    else assert.equal(recovered.zones[0].zone, "AE");
    const fresh = await attempt(soilReader({ ...frame }));
    assert.deepEqual(calls.sort(), ["fema", "geometry", "mapunit", "profiles"]);
    assert.equal(fresh.units[0].symbol, "Test");
    assert.equal(fresh.zones[0].zone, "AE");
    assert.equal(denied.mock.callCount(), 0);
  });
}

for (const refused of ["wells", "aquifers"]) {
  test("USGS " + refused + " refusal leaves the other Groundwater service available on Refresh", async t => {
    globalThis.location = { protocol: "https:" };
    t.after(() => delete globalThis.location);
    const state = { site: { boundary: frame.boundary }, transform: frame, gw: groundDefaults() };
    const denied = t.mock.fn();
    const controls = groundControls({
      root: new EventTarget(), state: () => state, active: () => false, render() {}, denied,
    });
    const collections = [];
    const wells = refused === "wells";
    let tiles = 0, initial = true;
    t.mock.method(globalThis, "fetch", async (path, init) => {
      if (path.includes("/wells?")) return handleGroundWells(request(path, init), async url => {
        const name = new URL(url).pathname.split("/").at(-2);
        collections.push(name);
        if (initial && name === "field-measurements") return failure(wells ? 401 : 503);
        return Response.json({ type: "FeatureCollection", features: [], numberMatched: initial && wells ? 201 : 0 });
      });
      return handleGroundAquifers(request(path, init), async url => {
        tiles++;
        if (initial && wells) return failure(503);
        if (initial && tiles === 1) return failure(401);
        const key = new URL(url).pathname.slice(1);
        return new Response("<Code>NoSuchKey</Code><Key>" + key + "</Key>", { status: 404 });
      });
    });
    async function refresh() {
      controls.click({ target: { closest: () => ({ dataset: { gw: "refresh" } }) } });
      await turn();
      assert.equal(state.gw.pending, false);
    }
    await refresh();
    const pair = ["field-measurements", "monitoring-locations"];
    assert.deepEqual(collections.splice(0).sort(), pair);
    assert.equal(state.gw.aquifers.sources[0].status, wells ? "unavailable" : "partial");
    if (!wells) assert.equal(state.gw.wells.sources[0].status, "partial");
    const firstTiles = tiles;
    initial = false;
    pastDefaultCooldown(t);
    await refresh();
    assert.deepEqual(collections.splice(0).sort(), wells ? [] : pair);
    assert.equal(tiles, wells ? 2 * firstTiles : firstTiles);
    assert.equal(state.gw[wells ? "aquifers" : "wells"].sources[0].status, "empty");
    state.gw = groundDefaults();
    await refresh();
    assert.deepEqual(collections.sort(), pair);
    assert.equal(tiles, wells ? 3 * firstTiles : 2 * firstTiles);
    assert.equal(state.gw.wells.sources[0].status, "empty");
    assert.equal(state.gw.aquifers.sources[0].status, "empty");
    assert.equal(denied.mock.callCount(), 0);
  });
}
