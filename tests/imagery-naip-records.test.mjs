import assert from "node:assert/strict";
import test from "node:test";
import worker from "../worker/index.mjs";
import { imageryPath, readImageryCatalog } from "../shared/providers/imagery-contract.ts";

const frame = { epsg: 32617, west: 557000, south: 4002000, east: 557512, north: 4002512, columns: 512, rows: 512 };
const overview = "/api/us/imagery?" + new URLSearchParams({ ...frame, lat: 36, lon: -80 });
const masked = overview + "&mask=1";
const local = { LOCAL_TERRAIN: "1" };
const get = (path, env = local) => worker.fetch(new Request("http://localhost" + path), env);
const header = "X-Imagery-Records";
const usgs = {
  OBJECTID: 42,
  download_url: "https://earthexplorer.usgs.gov/download/options/naip/123",
  resolution_value: 0.6,
  resolution_units: "METER",
  acquisition_date: Date.UTC(2025, 5, 27),
};
const fpac = {
  OBJECTID: 42,
  Name: "m_3608054_sw_17_060_20250627",
  QQNAME: "3608054SW060",
  QQDATE: usgs.acquisition_date,
};

function provider(t, rows) {
  const fixture = { rows, west: frame.west, calls: [], partial: false };
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    fixture.calls.push(url);
    const params = url.searchParams;
    if (url.pathname.endsWith("/query")) {
      const polygon = params.get("returnGeometry") === "true";
      const within = params.get("spatialRel") === "esriSpatialRelWithin";
      const { south: s, east: e, north: n } = frame, w = fixture.west;
      const rings = [[[w, s], [w, n], [e, n], [e, s], [w, s]]];
      const features = fixture.partial && within ? [] : fixture.rows.map((row) =>
        polygon ? { attributes: { Category: 1, ...row }, geometry: { rings } } : { attributes: row });
      return Response.json({ spatialReference: { wkid: frame.epsg }, features });
    }
    const type = { png32: "image/png", jpg: "image/jpeg", tiff: "image/tiff" }[params.get("format")];
    return new Response(Uint8Array.of(73, 73, 42, 0), { headers: { "Content-Type": type } });
  });
  return fixture;
}

function records(response, ids) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  const value = response.headers.get(header);
  assert.ok(value && value.length <= 911);
  const pairs = value.split(",").map((pair) => {
    assert.match(pair, /^[1-9]\d{0,9}\.[a-f0-9]{64}$/);
    return pair.split(".");
  });
  assert.deepEqual(pairs.map(([id]) => Number(id)), ids);
  return pairs.map(([, hash]) => hash);
}

test("the masked original, sharper crop and first catalog share the exact USGS record", async (t) => {
  const fixture = provider(t, [usgs]);
  const original = await get(masked);
  const [hash] = records(original, [42]);
  assert.equal(original.headers.get("X-Raster-Source-Ids"), "42");
  assert.equal(original.headers.get("Content-Type"), "image/png");
  const path = imageryPath("usgs-naip", frame);
  const catalog = await get(path);
  assert.deepEqual(records(catalog, [42]), [hash]);
  const { items } = readImageryCatalog(await catalog.json(), "usgs-naip", frame);
  // Captured from the prior Worker. The projected pin remains usable by older clients.
  assert.equal(items[0].revision, "09c5ed5dc1136985de82445ebcb9b5840e82d91a70a358623035d1e049daf486");
  const pinned = await get(imageryPath("usgs-naip", frame, items));
  assert.equal(pinned.status, 200);
  assert.equal(pinned.headers.has(header), false);
  assert.equal(fixture.calls.length, 5);

  fixture.west -= 10;
  const expanded = await get(path);
  assert.deepEqual(records(expanded, [42]), [hash]);
  assert.notEqual((await expanded.json()).items[0].revision, items[0].revision);
  const sharper = masked.replace("columns=512&rows=512", "columns=768&rows=768") + "&sourceIds=42";
  assert.deepEqual(records(await get(sharper), [42]), [hash]);
  for (const change of [
    { download_url: usgs.download_url + "4" },
    { acquisition_date: usgs.acquisition_date + 1 },
    { resolution_units: "meters" },
    { resolution_value: "0.6" },
  ]) {
    fixture.rows = [{ ...usgs, ...change }];
    const crop = await get(sharper);
    for (const key of ["X-Acquisition-Date", "X-Imagery-Native-Meters", "X-Raster-Source-Ids"])
      assert.equal(crop.headers.get(key), original.headers.get(key));
    const [changed] = records(crop, [42]);
    assert.notEqual(changed, hash);
    assert.deepEqual(records(await get(path), [42]), [changed]);
  }
});

test("FPAC records keep the high bit only on legacy pins and include the precise name and date", async (t) => {
  const fixture = provider(t, [fpac]);
  const id = 2 ** 31 + 42;
  const seen = new Set();
  for (const row of [fpac, { ...fpac, Name: fpac.Name + ".tif" }, { ...fpac, QQDATE: fpac.QQDATE + 1 }]) {
    fixture.rows = [row];
    const legacy = await get(masked + "&sourceIds=" + id);
    assert.equal(legacy.headers.get("X-Raster-Source-Ids"), String(id));
    const [hash] = records(legacy, [id]);
    assert.deepEqual(records(await get(imageryPath("fpac-naip", frame)), [42]), [hash]);
    seen.add(hash);
  }
  assert.equal(seen.size, 3);
  assert.ok(fixture.calls.every((url) => url.host === "apps.geo.fpac.usda.gov"));
  assert.equal(fixture.calls.length, 9);
});

test("catalog and masked mosaic hashes follow each bounded selection in its own order", async (t) => {
  const fixture = provider(t, Array.from({ length: 13 }, (_, i) => ({ ...usgs, OBJECTID: i + 1 })));
  fixture.partial = true;
  const legacy = await get(masked);
  const ids = [13, 12, 11, 10, 9, 8, 7, 6];
  assert.equal(legacy.headers.get("X-Raster-Source-Ids"), ids.join(","));
  const hashes = records(legacy, ids);
  fixture.rows.reverse();
  const catalog = await get(imageryPath("usgs-naip", frame));
  const { items, limited } = await catalog.json();
  assert.equal(limited, true);
  assert.equal(items.length, 12);
  const sorted = records(catalog, items.map((i) => i.id));
  assert.equal(new Set(sorted).size, 12);
  assert.deepEqual(hashes.slice(1), sorted.slice(5).reverse());
  assert.deepEqual(records(await get(masked + "&sourceIds=6,12"), [6, 12]), [sorted[5], sorted[11]]);
  assert.equal(fixture.calls.length, 6);
});

test("conflicting or unverified NAIP records cannot select a raster or expose a hash", async (t) => {
  const fixture = provider(t, []);
  for (const rows of [[usgs, { ...usgs, download_url: usgs.download_url + "4" }],
    [{ ...usgs, download_url: "https://example.invalid/private" }]]) {
    fixture.rows = rows;
    for (const path of [masked, masked + "&sourceIds=42,43", imageryPath("usgs-naip", frame)]) {
      const response = await get(path);
      assert.ok([404, 502].includes(response.status));
      assert.equal(response.headers.has(header), false);
    }
  }
  assert.ok(fixture.calls.every((url) => url.pathname.endsWith("/query")));
});

test("unmasked, empty, denied and retired requests never gain record metadata", async (t) => {
  const fixture = provider(t, [usgs]);
  const jpeg = await get(overview);
  assert.equal(jpeg.status, 200);
  assert.equal(jpeg.headers.get("Content-Type"), "image/jpeg");
  assert.equal(jpeg.headers.has(header), false);
  fixture.rows = [];
  const catalog = imageryPath("usgs-naip", frame);
  const empty = await get(catalog);
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.has(header), false);
  for (const path of [masked, catalog, catalog.replace("usgs-naip", "retired")]) {
    const guest = await get(path, {});
    assert.equal(guest.status, 401);
    assert.equal(guest.headers.has(header), false);
  }
  const gone = await get(catalog.replace("usgs-naip", "retired"));
  assert.equal(gone.status, 410);
  assert.equal(gone.headers.has(header), false);
  assert.equal(fixture.calls.length, 3);
});

for (const [row, id, invalid] of [
  [fpac, 2**31+42, { ...fpac, QQDATE:null }],
  [usgs, 42, { ...usgs, download_url:"https://example.invalid/" }],
]) test("only ineligible duplicates are empty, an ambiguous eligible pin stops the query • " + id, async t => {
  const fixture = provider(t,[invalid, { ...invalid }]);
  const path = masked + "&sourceIds=" + id;
  assert.equal((await get(path)).status,404);
  assert.equal(fixture.calls.length,2);
  for (const rows of [[row,invalid],[invalid,row],[row,row]]) {
    fixture.rows=rows;
    const response=await get(path);
    assert.equal(response.status,502);
    assert.equal(response.headers.has(header),false);
  }
  assert.equal(fixture.calls.length,5);
  assert.ok(fixture.calls.every(url => url.pathname.endsWith("/query")));
});
