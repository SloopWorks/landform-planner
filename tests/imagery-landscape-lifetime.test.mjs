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

test("the first SoilGrids retirement stops the queued means and survives a retry during the batch", async t => {
  const reader = soilReader(frame);
  const job = new AbortController();
  const pending = Promise.withResolvers();
  const hydroStarted = Promise.withResolvers();
  let means = 0, hydro = 0;
  t.mock.method(globalThis, "fetch", async path => {
    if (path.startsWith("/api/remote/soilgrids?")) {
      means++;
      if (means === 1) return new Response(null, { status: 410 });
      if (means <= 3) await pending.promise;
    }
    if (path === "/api/remote/hihydro") {
      hydro++;
      hydroStarted.resolve();
    }
    return new Response(null, { status: 503 });
  });
  const initial = Promise.allSettled(reader(job.signal));
  await hydroStarted.promise;
  await new Promise(setImmediate);
  const beforeRetry = means;
  job.abort();
  const retry = reader(new AbortController().signal);
  pending.resolve();
  await initial;
  await Promise.all(retry);
  assert.equal(beforeRetry, 3);
  assert.equal(means, 3);
  assert.equal(hydro, 2, "a different provider can still recover");
});

// Outside the US a retry reaches the regional providers without waiting for a local survey.
const regional = {
  ...frame,
  toGeo: (x, y) => [10 + x / 300000, 51 - y / 300000],
  toLocal: (lon, lat) => [(lon - 10) * 300000, (51 - lat) * 300000],
};
for (const status of [410, 429]) {
  for (const provider of ["ssurgo", "fema", "hihydro", "river", "soilgrids"]) {
    test("retry at " + status + " headers cannot restart " + provider, async t => {
      const reader = soilReader(["ssurgo", "fema"].includes(provider) ? frame : regional);
      const refused = Promise.withResolvers();
      let starts = 0;
      t.mock.method(globalThis, "fetch", async path => {
        if (path.split(/[/?]/)[3] !== provider) return new Response(null, { status: 404 });
        starts++;
        return new Response(new ReadableStream({ cancel: () => refused.resolve() }), { status });
      });
      const first = new AbortController();
      const pending = Promise.allSettled(reader(first.signal));
      await refused.promise;
      first.abort();
      await Promise.all(reader(new AbortController().signal));
      await pending;
      assert.equal(starts, provider === "soilgrids" ? 3 : 1);
    });
  }
}

for (const status of [403, 410, 429, 503]) {
  test("soil and flood services respect " + status + " across explicit study retries", async t => {
    const reader = soilReader(frame);
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    const calls = [];
    t.mock.method(globalThis, "fetch", async path => {
      calls.push(path.split(/[/?]/)[3]);
      return new Response(null, { status, headers: { "Retry-After": "90" } });
    });
    const delays = [];
    const attempt = (read = reader) => Promise.all(read(new AbortController().signal, until => delays.push(until)));
    await attempt();
    const initial = ["fema", "hihydro", "river", "soilgrids", "soilgrids", "soilgrids", "ssurgo"];
    assert.deepEqual(calls.splice(0).sort(), initial);
    const terminal = status === 403 || status === 410;
    const until = terminal ? Infinity : now + 90_000;
    now += 89_999;
    await attempt();
    assert.deepEqual(calls, []);
    assert.deepEqual(delays, Array(5).fill(until));
    now++;
    await attempt();
    assert.deepEqual(calls.splice(0).sort(), terminal ? [] : initial);
    await attempt(soilReader({ ...frame }));
    assert.deepEqual(calls.sort(), initial, "a new study can try all five services");
  });
}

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

for (const status of [401,403,410,429,503,200]) {
  test("a study gate checks concurrent retry on abort or cancellation, status "+status, async () => {
    const { siteRetryGate } = await import("../landscape/site-request.ts");
    const scope=siteRetryGate();
    let count=0, retry, expired=0;
    const parent=new AbortController();
    const attempt=() => scope.request("/api/groundwater/wells",parent.signal,async ()=>{
      count++;
      assert.equal(count,1);
      return new Response(new ReadableStream({
        cancel() { retry=attempt().catch(error => error); },
      }), {status,headers:{"Retry-After":"150"}});
    });
    watchSiteSession(parent.signal,()=>{ expired++; parent.abort(); });
    if (status===200) {
      const result=await attempt();
      assert.ok(result.ok);
      await result.body.cancel();
    } else await assert.rejects(attempt());
    assert.ok((await retry) instanceof Error);
    assert.equal(expired,Number(status===401));
    assert.equal(count,1);
    if (status===401) return;
    let until;
    assert.equal(scope.ready(value=>{until=value;}),false);
    if ([403,410].includes(status)) assert.equal(until,Infinity);
    else assert.ok(Number.isFinite(until) && until>Date.now()+100000);
    assert.ok(siteRetryGate().ready());
  });
}
