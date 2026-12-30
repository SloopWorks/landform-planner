import assert from "node:assert/strict";
import test from "node:test";
import worker from "../worker/index.mjs";

const bbox = "?bbox=-80,36,-79.99,36.01";
const grid = "epsg=32617&west=557000&south=4002000&east=557512&north=4002512&columns=512&rows=512";
const elevation = "us/elevation?" + grid + "&lat=36&lon=-80";
const imagery = "us/imagery?" + grid + "&lat=36&lon=-80";
const annual = "atlas/crops/nlcd/2025" + bbox;
const map = "?epsg=3857&bbox=0,0,10,10&width=1&height=1";
const hosted = (path, env) => worker.fetch(new Request("http://localhost/api/" + path), env);
const item = attributes => Response.json({ features: [{ attributes }] });
const annualItem = () => item({ OBJECTID: 3, Year: 2025 });
const coarse = () => item({ OBJECTID: 4, title: "1/3 Arc Second", VerticalDatum: "NAVD88" });
const project = () => item({ OBJECTID: 5, title: "1 Meter x55y401 Survey" });
const naip = () => item({
  OBJECTID: 6, download_url: "https://earthexplorer.usgs.gov/download/options/naip/6",
  acquisition_date: Date.UTC(2024, 5, 17), resolution_value: 1, resolution_units: "METER",
});
const raster = () => new Response(Uint8Array.of(73, 73, 42, 0), { headers: { "Content-Type": "image/tiff" } });

for (const [name, path, before, operation] of [
  ["NLCD catalog", annual, null, "query"],
  ["NLCD export", annual, annualItem, "exportImage"],
  ["CDL export", "atlas/crops/cdl/2025" + bbox, null, "exportImage"],
  ["elevation catalog", elevation, null, "query"],
  ["optional elevation project lookup", elevation, coarse, "query"],
  ["elevation export", elevation, project, "exportImage"],
  ["NAIP catalog", imagery, null, "query"],
  ["NAIP export", imagery, naip, "exportImage"],
  ["aerial preview catalog", "imagery/nc-rgbn/catalog?v=1&" + grid, null, "query"],
  ["regional elevation", "regional/en" + map, null, "exportImage"],
  ["reference places", "reference/places" + map, null, "export"],
  ["EDDMapS", "atlas/life/eddmaps?cell=-80,36", null, "query"],
  ["LANDFIRE", "atlas/life/landfire?box=-80,36,-79.99,36.01&size=16,16", null, "exportImage"],
]) {
  test(name + " stops on an ArcGIS refusal without exposing the supplier response", async t => {
    const limit = t.mock.fn(async () => ({ success: true }));
    const env = { LOCAL_TERRAIN: "1", RASTER_RATE: { limit } };
    const calls = [];
    let refusal;
    t.mock.method(globalThis, "fetch", async input => {
      const url = new URL(input);
      calls.push(url.pathname.split("/").at(-1));
      if (before && calls.length === 1) return before();
      if (calls.length > (before ? 2 : 1)) return raster();
      return refusal;
    });
    assert.equal((await hosted(path, { RASTER_RATE: { limit } })).status, 401);
    assert.equal(limit.mock.callCount(), 0);
    assert.equal(calls.length, 0);

    let charged = 0;
    for (const [status, format, hint] of [
      [0, "http"], [200, "application/json"], [200, "text/plain"], [200, "application/octet-stream"],
      [200, "image/tiff"], [200, "application/json", "4"], [400, "application/json"], [400, "image/tiff"],
      [502, "text/plain"], [503, "application/json"],
    ]) {
      for (const code of [401, 403, 498, 499]) {
        const label = [status || code, format, code, hint].join(" ");
        calls.length = 0;
        const headers = { "X-Private": "private", "Content-Type": format };
        if (hint) headers["Retry-After"] = hint;
        // Even features alongside an error cannot authorize a follow-up.
        const body = JSON.stringify({ error: { code, message: "private" }, features: [] });
        refusal = format === "http" ? new Response("private", { status: code, headers }) :
          new Response(" \n" + body, { status, headers });
        const result = await hosted(path, env);
        assert.equal(result.status, 403, label);
        assert.equal(result.headers.get("Cache-Control"), "private, no-store");
        assert.equal(result.headers.has("X-Private"), false);
        assert.doesNotMatch(await result.text(), /private/);
        assert.deepEqual(calls, before ? ["query", operation] : [operation], label);
        assert.equal(limit.mock.callCount(), ++charged);
      }
    }
  });
}

test("terminal HTTP statuses and unrelated WMS errors cancel without inspecting the body", async t => {
  let status;
  const cancel = t.mock.fn();
  const pull = t.mock.fn(controller => controller.close());
  t.mock.method(globalThis, "fetch", async () =>
    new Response(new ReadableStream({ pull, cancel }, { highWaterMark: 0 }), { status }));
  for (status of [401, 403, 498, 499, 410, 429, 400]) {
    const result = await hosted(status === 400 ? "reference/satellite" + map : elevation, { LOCAL_TERRAIN: "1" });
    assert.equal(result.status, status === 400 ? 502 : [410, 429].includes(status) ? status : 403);
  }
  assert.equal(pull.mock.callCount(), 0);
  assert.equal(cancel.mock.callCount(), 7);
});

test("a failed HTTP response cannot supply a valid-looking catalog or raster", async t => {
  let catalog;
  const calls = t.mock.method(globalThis, "fetch", async input => {
    if (new URL(input).pathname.endsWith("/query")) return catalog;
    return new Response(raster().body, { status: 400, headers: { "Content-Type": "image/tiff" } });
  });
  for (catalog of [new Response(project().body, { status: 400 }), project()]) {
    assert.equal((await hosted(elevation, { LOCAL_TERRAIN: "1" })).status, 502);
    assert.equal(calls.mock.callCount(), catalog.ok ? 3 : 1);
  }
});

test("ordinary optional elevation outages preserve the covering terrain", async t => {
  const calls = [];
  let outage;
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input);
    calls.push(url.pathname.split("/").at(-1));
    if (url.pathname.endsWith("/exportImage")) return raster();
    return url.searchParams.get("spatialRel") === "esriSpatialRelWithin" ? coarse() : outage;
  });
  for (outage of [
    new Response("private", { status: 400 }),
    Response.json({ error: { code: 500 } }, { status: 400 }),
    new Response(null, { status: 404 }),
    new Response(null, { status: 502 }),
    new Response(null, { status: 503 }),
    Response.json({ error: { code: 500 } }),
  ]) {
    calls.length = 0;
    const result = await hosted(elevation, { LOCAL_TERRAIN: "1" });
    assert.equal(result.status, 200);
    assert.deepEqual(calls, ["query", "query", "exportImage"]);
    assert.equal(result.headers.get("X-Raster-Source-Ids"), "4");
    await result.arrayBuffer();
  }
});

test("an elevation export streams the first image chunk and checks split JSON within the catalog cap", async t => {
  let payload;
  t.mock.method(globalThis, "fetch", async input => new URL(input).pathname.endsWith("/query") ? project() : payload);
  const read = () => hosted(elevation, { LOCAL_TERRAIN: "1" });
  const headers = { "Content-Type": "image/tiff" };
  let source;
  payload = new Response(new ReadableStream({
    start(controller) {
      source = controller;
      controller.enqueue(Uint8Array.of(73, 73));
    },
  }), { headers });
  const image = await read();
  assert.equal(image.status, 200);
  const reader = image.body.getReader();
  assert.deepEqual((await reader.read()).value, Uint8Array.of(73, 73));
  source.enqueue(Uint8Array.of(42, 0));
  source.close();
  assert.deepEqual((await reader.read()).value, Uint8Array.of(42, 0));
  assert.ok((await reader.read()).done);

  payload = new Response(new Uint8Array(8 * 1024 * 1024 + 1), { headers });
  assert.equal((await read()).status, 502);

  for (const [padding, expected] of [[0, 403], [256 * 1024, 502]]) {
    payload = new Response(new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        for (const part of ["\n", " ".repeat(padding) + '{"error":', '{"code":498}}'])
          controller.enqueue(encoder.encode(part));
        controller.close();
      },
    }), { headers });
    assert.equal((await read()).status, expected);
  }
});

test("ArcGIS catalog and crop refusal checks never parse beyond the existing byte limits", async t => {
  let payload;
  t.mock.method(globalThis, "fetch", async () => payload);
  for (const [path, cap] of [
    [annual, 16384],
    ["atlas/crops/cdl/2025" + bbox, 600000],
    [elevation, 256 * 1024],
    ["imagery/nc-rgbn/catalog?v=1&" + grid, 512 * 1024],
  ]) {
    for (const status of [200, 400]) {
      payload = Response.json({ error: { code: 498 }, padding: "x".repeat(cap) }, { status });
      const result = await hosted(path, { LOCAL_TERRAIN: "1" });
      assert.equal(result.status, 502);
    }
  }
});
