import assert from "node:assert/strict";
import test from "node:test";
import { referenceLayers } from "../field-data.mjs";
import worker from "../worker/index.mjs";

const send = path => worker.fetch(new Request("http://localhost/api/atlas/" + path), { LOCAL_TERRAIN: "1" });
const life = id => send("life/" + id + "?cell=-80,36");
const date = "Wed, 01 Jan 2031 00:00:00 GMT";
const headers = hint => ({ "X-Private": "supplier details", ...(hint ? { "Retry-After": hint } : {}) });
const outage = (status, hint) => new Response("supplier details", { status, headers: headers(hint) });

function counts() {
  return Response.json({
    count: 3, limit: 0, results: [],
    facets: [
      { field: "MONTH", counts: [{ name: "3", count: 3 }] },
      { field: "CLASS_KEY", counts: [{ name: "212", count: 2 }, { name: "216", count: 1 }] },
      ...["DATASET_KEY", "COORDINATE_UNCERTAINTY_IN_METERS", "BASIS_OF_RECORD", "LICENSE"]
        .map(field => ({ field, counts: [] })),
    ],
  });
}

const waits = [[429, "120", "120"], [429, date, date], [429, null, "60"],
  [429, "supplier details", "60"], [503, date, date], [503, "120", "120"]];

test("GBIF and phenology keep the Life error shape and validate retry hints on required reads", async t => {
  let reply;
  t.mock.method(globalThis, "fetch", async () => reply);
  for (const id of ["gbif", "inat", "bees", "phenology"]) {
    for (const [status, hint, expected] of [...waits, [503, "supplier details", null]]) {
      reply = outage(status, hint);
      const result = await life(id);
      assert.equal(result.status, status, id);
      assert.equal(result.headers.get("Retry-After"), expected, id);
      assert.equal(result.headers.get("X-Private"), null);
      assert.deepEqual(await result.json(), { message: status === 429
        ? "The provider is temporarily limiting requests. Retry later." : "Life data unavailable." });
    }
  }
});

test("GBIF optional throttles keep completed calendar rows and send the wait with the headers", async t => {
  let replies;
  const provider = t.mock.method(globalThis, "fetch", async () => replies.shift());
  for (const id of ["gbif", "inat"]) {
    for (const [status, hint, expected] of waits) {
      replies = [counts(), counts(), outage(status, hint)];
      const start = provider.mock.callCount();
      const result = await life(id);
      assert.equal(provider.mock.callCount(), start + 3);
      assert.equal(result.status, 200);
      assert.equal(result.headers.get("Retry-After"), expected);
      assert.equal(result.headers.get("Cache-Control"), "private, no-store");
      assert.equal(result.headers.get("X-Private"), null);
      const layer = await result.json();
      assert.equal(layer.series.length, 2);
      assert.equal(layer.series[1].label, "Birds");
      assert.equal(layer.series[0].values[2], 3);
      assert.match(layer.note, /limited requests/);
      assert.doesNotMatch(JSON.stringify(layer), /supplier details|retryAt|retryAfter/i);
    }
  }
});

test("a GBIF refusal, retirement or unhinted outage cannot become a partial calendar", async t => {
  let replies;
  t.mock.method(globalThis, "fetch", async () => replies.shift());
  for (const status of [401, 403, 410, 503]) {
    replies = [counts(), outage(status, status === 503 ? "supplier details" : "120")];
    const result = await life("gbif");
    assert.equal(result.status, status === 401 ? 403 : status);
    assert.equal(result.headers.get("Retry-After"), null);
    assert.doesNotMatch(await result.text(), /series|supplier details/);
  }
});

test("MTBS recognizes HTTP and wrapped ArcGIS failures and forwards only nonterminal retry hints", async t => {
  let reply;
  t.mock.method(globalThis, "fetch", async () => reply);
  for (const [code, hint, expected, retry] of [
    [498, "120", 403, null], [499, "120", 403, null], [401, "120", 403, null],
    [403, "120", 403, null], [410, "120", 410, null], [429, date, 429, date],
    [429, "supplier details", 429, null], [503, "120", 503, "120"],
  ]) {
    for (const status of [code, 200, 502]) {
      reply = Response.json({ error: { code, message: "supplier details" }, features: [] },
        { status, headers: headers(hint) });
      const result = await send("climate/mtbs?lat=36&lon=-80");
      assert.equal(result.status, status === 502 && code === 503 ? 502 : expected, code + " in " + status);
      assert.equal(result.headers.get("Retry-After"), retry);
      assert.equal(result.headers.get("X-Private"), null);
      assert.doesNotMatch(await result.text(), /supplier details|features/);
    }
  }
  reply = Response.json({ error: { code: 498 } });
  assert.equal((await send("climate/prism?lat=36&lon=-80")).status, 502);
});

test("only local retirement of the satellite delivery identifies the 410 as delivery-specific", async t => {
  const url = "http://localhost/api/reference/satellite?epsg=3857&bbox=0,0,10,10&width=1&height=1";
  const read = () => worker.fetch(new Request(url), { LOCAL_TERRAIN: "1" });
  const upstream = t.mock.method(globalThis, "fetch", async () =>
    new Response(null, { status: 410, headers: { "X-Landform-Retired": "delivery" } }));
  const remote = await read();
  assert.equal(remote.status, 410);
  assert.equal(remote.headers.has("X-Landform-Retired"), false);
  const index = referenceLayers.findIndex(source => source.id === "satellite");
  const original = referenceLayers[index];
  t.after(() => { referenceLayers[index] = original; });
  referenceLayers[index] = { ...original, enabled: false };
  const local = await read();
  assert.equal(local.status, 410);
  assert.equal(local.headers.get("X-Landform-Retired"), "delivery");
  assert.equal(upstream.mock.callCount(), 1);
});

for (const id of ["ca", "en"]) {
  test(id + " regional elevation preserves supplier retry hints without changing coverage and access errors", async t => {
    let reply;
    t.mock.method(globalThis, "fetch", async () => reply);
    const url = "http://localhost/api/regional/" + id + "?epsg=3857&bbox=0,0,10,10&width=1&height=1";
    for (const [status, code, hint, expected, retry] of [
      [502, null, date, 502, date], [504, null, "supplier details", 502, null],
      [404, null, "120", 404, null], [401, null, "120", 403, null],
      [200, 429, "120", id === "en" ? 429 : 502, id === "en" ? "120" : null],
      [200, 410, "120", id === "en" ? 410 : 502, null],
    ]) {
      reply = Response.json({ error: { code, message: "supplier details" } },
        { status, headers: { ...headers(hint), "Content-Type": "image/tiff" } });
      const result = await worker.fetch(new Request(url), { LOCAL_TERRAIN: "1" });
      assert.equal(result.status, expected);
      assert.equal(result.headers.get("Retry-After"), retry);
      assert.equal(result.headers.get("X-Private"), null);
      assert.doesNotMatch(await result.text(), /supplier details/);
    }
  });
}
