import assert from "node:assert/strict";
import test from "node:test";
import proj4 from "proj4";
import worker from "../worker/index.mjs";

// Synthetic 90 m square in the Mallorca dispatch mask. Mock all upstream requests.
const [x, y] = proj4("EPSG:4326", "EPSG:32631", [2.65, 39.57]).map(Math.round);
const frame = { epsg: 32631, west: x - 45, south: y - 45, east: x + 45, north: y + 45, columns: 500, rows: 500 };
const id = "es-ib-2023";
const service = "https://ideib.caib.es/geoserveis/rest/services/imatges/GOIB_Ortofoto_2023_IB/ImageServer/";
const primary = { OBJECTID: 7, NAME: "Synthetic", CATEGORY: 1, LOWPS: 0.15 };

function load({ window = frame, pin, env = { LOCAL_TERRAIN: "1" }, delivery = id } = {}) {
  const path = "/api/imagery/" + delivery + (pin ? "/image?" : "/catalog?");
  const params = new URLSearchParams({ v: "1", ...window, ...(pin ? { pins: pin } : {}) });
  return worker.fetch(new Request("http://127.0.0.1" + path + params), env, {});
}

function fixture(t) {
  const { west: w, south: s, east: e, north: n } = frame;
  const rings = [[[w, s], [w, n], [e, n], [e, s], [w, s]]];
  const row = { attributes: primary, geometry: { rings } };
  const result = { features: [row], spatialReference: { wkid: frame.epsg } };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    calls.push({ url, options });
    if (url.pathname.endsWith("/query")) return Response.json(result);
    return new Response(Uint8Array.of(73, 73, 42, 0), { headers: { "Content-Type": "image/tiff" } });
  });
  return { calls, result, row };
}

test("Balearic ortho validates the 15 cm grid, keeps 18 cm photography and locks one primary RGB raster", async (t) => {
  const { calls } = fixture(t);
  const catalog = await load();
  assert.equal(catalog.status, 200);
  assert.equal(catalog.headers.get("Cache-Control"), "private, no-store");
  const { items: [item], exposures, delivery } = await catalog.json();
  assert.equal(delivery, id);
  assert.deepEqual(exposures, []);
  assert.deepEqual([item.id, item.year, item.date, item.native], [7, 2023, null, 0.18]);
  const pin = "7." + item.revision;
  const image = await load({ pin });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("Cache-Control"), "private, no-store");
  assert.equal(image.headers.get("X-Imagery-Pins"), pin);
  assert.equal(calls.length, 3);
  for (const [i, { url, options }] of calls.entries()) {
    assert.equal(url.origin + url.pathname, service + (i === 2 ? "exportImage" : "query"));
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "manual");
    if (i === 2) continue;
    const params = url.searchParams;
    assert.equal(params.get("where"), "CATEGORY=1" + (i ? " AND OBJECTID IN (7)" : ""));
    assert.equal(params.get("outFields"), Object.keys(primary).join(","));
    assert.equal(params.get("inSR"), "32631");
    assert.equal(params.get("outSR"), "32631");
  }
  const crop = calls[2].url.searchParams;
  assert.equal(crop.get("bboxSR"), "32631");
  assert.equal(crop.get("imageSR"), "32631");
  assert.equal(crop.get("size"), "500,500");
  assert.equal(crop.get("bandIds"), "0,1,2");
  assert.equal(crop.get("pixelType"), "U8");
  assert.deepEqual(JSON.parse(crop.get("mosaicRule")), {
    mosaicMethod: "esriMosaicLockRaster", lockRasterIds: [7], mosaicOperation: "MT_FIRST",
  });
});

test("missing, changed or malformed Balearic primaries never reach export", async (t) => {
  const { calls, result, row } = fixture(t);
  const catalog = await load();
  assert.equal(catalog.status, 200);
  const pin = "7." + (await catalog.json()).items[0].revision;
  for (const delta of [
    { OBJECTID: 0 }, { NAME: " " }, { NAME: "Overview" }, { NAME: "x".repeat(201) },
    { CATEGORY: 2 }, { CATEGORY: "1" }, { CATEGORY: undefined, Category: 1 },
    { LOWPS: 0.18 }, { LOWPS: "0.15" }, { LOWPS: undefined, LowPS: 0.15 },
  ]) {
    row.attributes = { ...primary, ...delta };
    assert.equal((await load({ pin })).status, 502);
  }
  row.attributes = { ...primary, NAME: "Changed" };
  assert.equal((await load({ pin })).status, 409);
  row.attributes = primary;
  result.spatialReference.wkid = 25831;
  assert.equal((await load({ pin })).status, 502);
  result.spatialReference.wkid = frame.epsg;
  result.features = [];
  assert.deepEqual((await (await load()).json()).items, []);
  assert.equal((await load({ pin })).status, 409);
  assert.ok(calls.every(({ url }) => url.pathname.endsWith("/query")));
});

test("unapproved, out-of-region and 15 cm requests stop before disclosing a Balearic window", async (t) => {
  const { calls } = fixture(t);
  for (const pin of [undefined, "7." + "a".repeat(64)]) {
    assert.equal((await load({ pin, env: {} })).status, 401);
    assert.equal((await load({ pin, delivery: "es-ib-2024" })).status, 410);
    assert.equal((await load({ pin, window: { ...frame, epsg: 32630 } })).status, 400);
    assert.equal((await load({ pin, window: { ...frame, columns: 600 } })).status, 400);
  }
  assert.equal(calls.length, 0);
});
