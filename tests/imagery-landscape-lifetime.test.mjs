import assert from "node:assert/strict";
import test from "node:test";
import { coverReader } from "../landscape/cover.ts";
import { geologyReader } from "../landscape/geology.ts";
import { loadAquifers } from "../landscape/groundwater-aquifers.ts";
import { loadWells } from "../landscape/groundwater-wells.ts";
import { watchSiteSession } from "../landscape/site-request.ts";
import { soilReader } from "../landscape/soils.ts";
import { bindProviderProfile } from "../shared/evidence/transport.ts";

const frame = {
  left: 0, top: 0, width: 100, height: 100,
  boundary: [[0, 0], [100, 0], [100, 100], [0, 100]],
  toGeo: (x, y) => [-80 + x / 300000, 36 - y / 300000],
  toLocal: (lon, lat) => [(lon + 80) * 300000, (36 - lat) * 300000],
};
bindProviderProfile("river");
const catalog = "/api/remote/planet";
const version = () => Response.json({ tiles: ["https://tiles.openfreemap.org/planet/edition/{z}/{x}/{y}.pbf"] });
const endpoints = [
  "remote/planet?", "cover/worldcover/", "cover/canopy/", "soils/fema?", "soils/ssurgo?",
  "soils/river/", "remote/hihydro", "remote/soilgrids?", "geology/point?", "geology/tile/",
  "groundwater/wells?", "groundwater/aquifers?",
];

async function read(signal) {
  await Promise.allSettled([
    ...coverReader(frame)(signal),
    ...soilReader(frame)(signal),
    ...geologyReader(frame)(signal),
    loadWells(frame, signal),
    loadAquifers(frame, signal),
  ]);
}

test("every Landscape study and groundwater lookup stays bound to the original profile", async t => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (path, init) => {
    requests.push({ path, init });
    if (path === catalog) return version();
    return new Response(null, { status: 404 });
  });
  await read(new AbortController().signal);
  for (const prefix of endpoints) {
    assert.ok(requests.some(({ path }) => path.startsWith("/api/" + prefix)), prefix);
  }
  for (const { path, init } of requests) {
    assert.ok(path.startsWith("/api/"));
    const headers = new Headers(init.headers);
    assert.equal(headers.get("X-Landform-Profile"), "river", path.split("?")[0]);
    if (path.startsWith("/api/cover/")) assert.match(headers.get("Range"), /^bytes=0-/);
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.equal(init.cache, "no-store");
  }
});

test("a provider refusal or retirement leaves the rest of the session active", async t => {
  const job = new AbortController();
  const denied = t.mock.fn(() => job.abort());
  watchSiteSession(job.signal, denied);
  for (const status of [403, 410]) {
    const mock = t.mock.method(globalThis, "fetch", async () => new Response(null, { status }));
    await read(job.signal);
    mock.mock.restore();
    assert.equal(denied.mock.callCount(), 0);
  }
});

for (const endpoint of endpoints) {
  test("a current 401 from " + endpoint + " ends the study even alongside provider refusals", async t => {
    const job = new AbortController();
    const denied = t.mock.fn(() => job.abort());
    watchSiteSession(job.signal, denied);
    const late = [];
    t.mock.method(globalThis, "fetch", async path => {
      if (job.signal.aborted) late.push(path.split("?")[0]);
      if (path === catalog) return version();
      return new Response(null, { status: path.startsWith("/api/" + endpoint) ? 401 : 403 });
    });
    await read(job.signal);
    assert.equal(denied.mock.callCount(), 1);
    assert.deepEqual(late, []);
  });
}
