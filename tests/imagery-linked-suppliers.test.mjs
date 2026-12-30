import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { controlledFetch, requestScope } from "../shared/evidence/transport.ts";
import { siteRetryGate } from "../landscape/site-request.ts";
import { soilReader } from "../landscape/soils.ts";

const study = () => ({ sda: {}, terrascope: {}, elevation: {} });
const channel = services => requestScope(new AbortController().signal, services);
const life = id => "/api/atlas/life/" + id + "?cell=-99,39";
const edit = "/api/atlas/life/edit?box=-99,39,-98.99,39.01";
const ssurgo = "/api/soils/ssurgo?bbox=-99,39,-98.99,39.01";
const cereal = "/api/atlas/crops/worldcereal?bbox=-99,39,-98.99,39.01";
const read = (path, { signal }) => controlledFetch(path, { signal });
const failure = status => new Response(null, { status, headers: { "Retry-After": "120" } });
const frame = {
  left: 0, top: 0, width: 100, height: 100,
  boundary: [[0, 0], [100, 0], [100, 100], [0, 100]],
  toGeo: (x, y) => [-99 + x / 300000, 39 - y / 300000],
  toLocal: (lon, lat) => [(lon + 99) * 300000, (39 - lat) * 300000],
};

for (const [status, reason] of [[403, "denied"], [410, "retired"], [429, "throttled"]]) {
  for (const first of ["gbif", "inat", "bees"]) {
    test("GBIF occurrence stop from " + first + " reaches the other calendars · " + status, async t => {
      const calls = [];
      t.mock.method(globalThis, "fetch", async path => {
        calls.push(path);
        return calls.length === 1 ? failure(status) : Response.json({});
      });
      const scope = channel(study());
      assert.equal((await read(life(first), scope)).status, status);
      for (const id of ["gbif", "inat", "bees"])
        await assert.rejects(read(life(id), requestScope(scope.signal)), { reason });
      assert.deepEqual(calls, [life(first)]);
      assert.ok((await read(edit, scope)).ok);
      assert.ok((await read(life(first), channel(study()))).ok);
    });
  }

  test("EDIT " + status + " stops the Landscape soil survey across Retry, while FEMA remains eligible", async t => {
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    const services = study();
    const jobs = soilReader(frame, services.sda);
    const paths = [];
    t.mock.method(globalThis, "fetch", async path => {
      paths.push(path.split("?")[0]);
      return path === edit ? failure(status) : new Response(null, { status: 404 });
    });
    assert.equal((await read(edit, channel(services))).status, status);
    const retry = () => Promise.all(jobs(new AbortController().signal));
    now += 61_000;
    await retry();
    assert.ok(paths.includes("/api/soils/fema"));
    assert.ok(!paths.includes("/api/soils/ssurgo"));
    now += 60_000;
    await retry();
    assert.equal(paths.includes("/api/soils/ssurgo"), status === 429);
  });

  test("A soil survey " + status + " stops EDIT even when the Atlas opens later", async t => {
    const services = study();
    const requests = t.mock.method(globalThis, "fetch", async () => failure(status));
    await assert.rejects(siteRetryGate(services.sda).request(ssurgo, new AbortController().signal), { reason });
    await assert.rejects(read(edit, channel(services)), { reason });
    assert.equal(requests.mock.callCount(), 1);
    assert.equal((await read(edit, channel(study()))).status, status);
  });

  test("WorldCereal and the Terrascope reference share a " + status + " across fresh controls", async t => {
    const services = study();
    const requests = t.mock.method(globalThis, "fetch", async () => failure(status));
    const crop = channel(services);
    assert.equal((await read(cereal, crop)).status, status);
    crop.abort();
    if (status === 429) assert.ok(services.terrascope.retryAt > Date.now() + 60_000);
    else assert.equal(services.terrascope.refusal?.reason, reason);
    await assert.rejects(read(cereal, channel(services)), { reason });
    assert.equal(requests.mock.callCount(), 1);
  });
}

for (const [id, path, sibling] of [
  ["GBIF", life("gbif"), life("bees")],
  ["WorldCereal", cereal, cereal],
  ["EDIT", edit, edit],
]) test(id + " headers survive cancelling an unread response", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const scope = channel(study());
  const first = requestScope(scope.signal);
  let body;
  const requests = t.mock.method(globalThis, "fetch", async () => {
    if (body) return Response.json({});
    return new Response(new ReadableStream({ start(c) { body = c; } }), {
      status: id === "GBIF" ? 200 : 429, headers: { "Retry-After": "120" },
    });
  });
  const pending = read(path, first);
  await turn();
  first.abort();
  await assert.rejects(pending, { name: "AbortError" });
  body.close();
  now += 61_000;
  await assert.rejects(read(sibling, scope), { reason: "throttled" });
  assert.equal(requests.mock.callCount(), 1);
  now += 60_000;
  assert.equal((await read(sibling, scope)).status, 200);
});

test("a GBIF refusal stops waiting and running alias requests before a third dispatch", async t => {
  const a = channel(study());
  const release = Promise.withResolvers();
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (path, { signal }) => {
    requests++;
    if (path === life("gbif")) return release.promise;
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  const first = read(life("gbif"), a);
  const others = Promise.allSettled(["inat", "bees"].map(id => read(life(id), a)));
  t.after(() => a.abort());
  await turn();
  release.resolve(failure(403));
  assert.equal(requests, 2, "the third lookup should still be queued");
  assert.equal((await first).status, 403);
  for (const result of await others) {
    assert.equal(result.status, "rejected");
    assert.equal(result.reason.reason, "denied");
  }
  assert.equal(requests, 2);
});
