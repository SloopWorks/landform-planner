import assert from "node:assert/strict";
import test from "node:test";
import { boundedBytes } from "../shared/providers/response.ts";
import { handleAtlasClimate } from "../worker/atlas-climate.ts";
import { handleAtlasVectors } from "../worker/atlas-vectors.ts";
import { handleSoils } from "../worker/soils.ts";
import { handleGeology } from "../worker/geology.ts";

const request = (path) => new Request("https://planner.test/api/" + path);

// Leave the stream open on failure to verify prompt cancellation of the upstream.
function source(chunks, options, close = false) {
  let cancelled = false;
  const response = new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        if (close) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    }),
    options,
  );
  return { fetcher: async () => response, cancelled: () => cancelled };
}

test("binary results preserve every byte through growth and accept exactly the cap", async () => {
  const bytes = Uint8Array.from({ length: 200_000 }, (_, i) => i % 251);
  const split = [bytes.subarray(0, 63_000), bytes.subarray(63_000, 80_000), bytes.subarray(80_000)];
  for (const limit of [bytes.length, bytes.length + 500]) {
    const upstream = source(split, {}, true);
    const result = await boundedBytes(await upstream.fetcher(), limit);
    assert.deepEqual(result, bytes);
    assert.equal(result.buffer.byteLength, result.byteLength);
  }
});

test("climate cancels failed upstreams without exposing provider details", async () => {
  const upstream = source([], { status: 429, headers: { "Retry-After": "5" } });
  const result = await handleAtlasClimate(request("atlas/climate/mtbs?lat=36&lon=-80"), upstream.fetcher);
  assert.equal(result.status, 429);
  assert.equal(result.headers.get("Retry-After"), "5");
  assert.equal(upstream.cancelled(), true);
  assert.deepEqual(await result.json(), { reason: "throttled" });
});

test("provider transfer caps count actual bytes across chunks and preserve route error policies", async () => {
  const bbox = "?bbox=-80.3643,36.16597,-80.3574,36.17051";
  for (const [handler, path, status, headers] of [
    [handleAtlasVectors, "atlas/vectors/nwi" + bbox, 413],
    [handleSoils, "soils/ssurgo" + bbox, 413],
    [handleAtlasClimate, "atlas/climate/mtbs?lat=36&lon=-80", 502],
    [handleGeology, "geology/point?lat=36&lng=-80", 502, { "Content-Type": "application/json" }],
  ]) {
    const chunk = new Uint8Array(128 * 1024);
    const upstream = source(Array(17).fill(chunk), { headers: { "Content-Length": "16", ...headers } });
    assert.equal((await handler(request(path), upstream.fetcher)).status, status, path);
    assert.equal(upstream.cancelled(), true, path);
    assert.equal((await handler(request(path), async () => new Response(null))).status, 502, path);
  }
});

test("climate decodes multi-byte UTF-8 split across provider chunks", async () => {
  const csv =
    "Location_Identifier,Location_Type,Location_Latitude,Location_Longitude\nUSGS-1,Estuário,36,-80\n";
  const bytes = new TextEncoder().encode(csv);
  const split = bytes.indexOf(0xc3) + 1;
  const upstream = source([bytes.subarray(0, split), bytes.subarray(split)], {}, true);
  const result = await handleAtlasClimate(request("atlas/climate/wqp?lat=36&lon=-80"), upstream.fetcher);
  assert.equal(result.status, 200);
  assert.match((await result.json()).metrics[0][0], /Estuário/);
});

test("Worker validates the grid and locks the requested sources without consulting a shared cache", async (t) => {
  const { default: worker } = await import("../worker/index.mjs");
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push(url);
    assert.equal(options.cache, "no-store");
    if (url.pathname.endsWith("/query")) {
      const features = [9, 4].map((OBJECTID) => ({
        attributes: {
          OBJECTID,
          title: `USGS 1 Meter 17 x${OBJECTID}y401 Test_2024`,
          VerticalDatum: "NAVD88",
          AcquisitionDate: Date.UTC(2024, 2, 5),
        },
      }));
      return Response.json({ features });
    }
    assert.ok(url.pathname.endsWith("/exportImage"));
    return new Response("raster", { headers: { "Content-Type": "image/tiff" } });
  });
  const hits = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "caches");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "caches", previous);
    else delete globalThis.caches;
  });
  globalThis.caches = {
    default: {
      match(key) {
        hits.push(new URL(key));
        return new Response("raster");
      },
    },
  };
  const fields = new URLSearchParams({
    epsg: "32617",
    west: "500000",
    south: "3800000",
    east: "500010",
    north: "3800010",
    columns: "10",
    rows: "10",
    lat: "35",
    lon: "-81",
    sourceIds: "4,9",
  });
  const load = (values) =>
    worker.fetch(new Request("http://127.0.0.1/api/us/elevation?" + values), { LOCAL_TERRAIN: "1" }, {});
  for (const [field, value] of [
    ["lat", " "],
    ["west", null],
    ["columns", "0"],
    ["sourceIds", "4,4"],
  ]) {
    const invalid = new URLSearchParams(fields);
    if (value === null) invalid.delete(field);
    else invalid.set(field, value);
    assert.equal((await load(invalid)).status, 400);
  }
  assert.equal(hits.length, 0);
  assert.equal(calls.length, 0);
  const response = await load(fields);
  assert.equal(await response.text(), "raster");
  assert.equal(hits.length, 0);
  assert.equal(calls.length, 2);
  assert.match(calls[0].searchParams.get("where"), /OBJECTID IN \(4,9\)/);
  assert.deepEqual(JSON.parse(calls[1].searchParams.get("mosaicRule")).lockRasterIds, [4, 9]);
  for (const url of calls) {
    assert.equal(url.searchParams.has("lat"), false);
    assert.equal(url.searchParams.has("lon"), false);
  }
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
});
