import assert from "node:assert/strict";
import test from "node:test";
import { referenceImageUrl, regionalCandidates, referenceLayers } from "../field-data.mjs";
import { inSourceRegion, gemAsset, loadRegionalTerrain } from "../regional-terrain.mjs";
import { boundedRasterWindow } from "../global-terrain.mjs";
import { handleFieldData } from "../worker/field-data.mjs";
import { coverage } from "../assets/provider-regions.mjs";
import { makeArea, makeFrame } from "../live-terrain.mjs";

function pngResponse(width, height) {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  bytes.set([73, 72, 68, 82], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return new Response(bytes, { headers: { "Content-Type": "image/png" } });
}

test("only an enabled annual reference can request a WorldCover map", () => {
  const source = referenceLayers.find(s => s.id === "satellite");
  const d = { crs:"EPSG:3857", extent:[0,0,2000,2000], width:2000, height:2000 };
  assert.equal(source.enabled, true);
  assert.match(referenceImageUrl(source.id, d), /^\/api\/reference\/satellite\?/);
  assert.match(source.label, /2021.*median/);
  assert.match(source.credit, /modified Copernicus Sentinel data \(2021\)/);
  assert.match(source.credit, /10\.71570\/79k4-x482/);
  assert.match(source.credit, /creativecommons\.org\/licenses\/by\/4\.0\//);
  try {
    source.enabled = false;
    assert.equal(referenceImageUrl(source.id, d), null);
  } finally {
    source.enabled = true;
  }
});

test("reference crops preserve the native frame, units, and raster aspect ratio", () => {
  assert.equal(referenceImageUrl("roads", null), null);
  assert.equal(referenceImageUrl("roads", { crs: "unknown" }), null);
  assert.equal(referenceImageUrl("unlisted", {}), null);
  const dataset = { crs: "EPSG:6543", extent: [100000, 20000, 104000, 22200], width: 4000, height: 2200 };
  const url = new URL(referenceImageUrl("us-contour-2", dataset), "https://landform.example");
  assert.equal(url.searchParams.get("epsg"), "6543");
  assert.equal(url.searchParams.get("bbox"), "100000,20000,104000,22200");
  assert.equal(url.searchParams.get("width"), "1024");
  assert.equal(url.searchParams.get("height"), "563");
  assert.equal(referenceLayers.length, 6);
});

test("public raster requests are bounded and use fixed sources and rendering rules", async () => {
  const base = "https://landform.example/api/reference/";
  const frame = "?epsg=6543&bbox=100000,20000,104000,22200&width=1024&height=563";
  let fetched;
  const ok = async (url) => {
    fetched = url;
    return pngResponse(1024, 563);
  };
  assert.equal((await handleFieldData(new Request(base + "anything" + frame), ok)).status, 404);
  assert.equal((await handleFieldData(new Request(base + "roads" + frame.replace("1024", "5000")), ok)).status, 400);
  assert.equal(fetched, undefined);
  assert.equal((await handleFieldData(new Request(base + "us-contour-2" + frame), ok)).status, 200);
  assert.equal(fetched.hostname, "elevation.nationalmap.gov");
  assert.equal(fetched.searchParams.get("imageSR"), "6543");
  assert.deepEqual(JSON.parse(fetched.searchParams.get("renderingRule")), { rasterFunction: "Preset 2ft Contour Interval" });
  assert.equal((await handleFieldData(new Request(base + "roads" + frame), async () => new Response("<error/>"))).status, 502);
});

test("overlapping Nordic service envelopes cannot select Norway for Tallinn or Helsinki", () => {
  assert.ok(regionalCandidates({ lat: 59.435, lon: 24.74 }).some((s) => s.id === "no"));
  for (const [id, lon, lat] of [
    ["ee", 24.74, 59.435],
    ["fi", 24.94, 60.19],
    ["no", 10.74, 59.91],
  ]) {
    assert.ok(inSourceRegion(coverage, id, lon, lat));
    if (id !== "no") assert.equal(inSourceRegion(coverage, "no", lon, lat), false);
  }
  assert.equal(inSourceRegion(coverage, "fr", 7.445, 46.955), false);
  assert.ok(inSourceRegion(coverage, "de-bb", 13.4, 52.52)); // Berlin is served by the same DGM.
});

test("decoded regional samples are placed on the requested field and preserve missing elevations", async (t) => {
  const frame = makeFrame(makeArea({ lat: 48.8, lon: 2.32 }), 10);
  t.mock.method(globalThis, "fetch", async (raw) => {
    const req = new URL(raw, "https://landform.example");
    assert.equal(req.pathname, "/api/regional/fr");
    assert.equal(req.searchParams.get("epsg"), "2154");
    const cols = +req.searchParams.get("width"),
      rows = +req.searchParams.get("height");
    const samples = new Float32Array(cols * rows).fill(23.5);
    samples.fill(-9999, 0, Math.floor(rows / 2) * cols);
    return new Response(samples, { headers: { "Content-Type": "application/octet-stream" } });
  });
  const dem = await loadRegionalTerrain(frame);
  assert.ok(dem.source.coveragePercent > 40 && dem.source.coveragePercent < 60);
  assert.equal(dem.elevations[0], dem.nodata);
  assert.equal(dem.elevations.at(-1), 23.5);
  assert.equal(dem.source.id, "fr");
});

test("GEM requests send only integer degree cells to the Worker", () => {
  assert.equal(gemAsset(-34, 150), "/api/remote/gem?lat=-34&lon=150");
});

test("precise reference exports bypass shared caches and return the field-to-Mercator warp", async () => {
  const base = "https://landform.example/api/reference/roads?";
  const params = { epsg: "6543", bbox: "1596259,881787,1600259,884187", width: "160", height: "96" };
  let calls = 0;
  const fetcher = async (url, options) => {
    assert.equal(options.cache, "no-store");
    calls++;
    assert.equal(url.hostname, "ows.terrestris.de");
    assert.equal(url.searchParams.get("CRS"), "EPSG:3857");
    return pngResponse(160, 96);
  };
  const first = await handleFieldData(new Request(base + new URLSearchParams(params)), fetcher);
  assert.equal(first.status, 200);
  const points = JSON.parse(first.headers.get("X-Landform-Warp"));
  assert.equal(points.length, 49);
  assert.ok(points.flat().every((v) => v >= 0 && v <= 1));
  const again = await handleFieldData(new Request(base + new URLSearchParams({ ...params, extra: "ignored" })), fetcher);
  assert.equal(again.status, 200);
  assert.equal(calls, 2);
  assert.equal(again.headers.get("Cache-Control"), "no-store");
  const mismatch = await handleFieldData(new Request(base + new URLSearchParams({ ...params, width: "161" })), fetcher);
  assert.equal(mismatch.status, 502);
});

test("TIFF decompression budgets include entire intersecting tiles, even for tiny crops", () => {
  const img = (w, h, b) => ({ getTileWidth: () => w, getTileHeight: () => h, getBytesPerPixel: () => b });
  assert.ok(boundedRasterWindow(img(256, 256, 4), [3, 4, 1700, 1500]));
  assert.equal(boundedRasterWindow(img(65536, 65536, 4), [0, 0, 1, 1]), false);
  assert.equal(boundedRasterWindow(img(1024, 1024, 8), [0, 0, 4096, 4096]), false);
});

test("Swiss catalog and tile use only fixed Worker routes with outward-rounded bounds", async t => {
  const frame = makeFrame(makeArea({ lat: 46.9524, lon: 7.4396 }), 10);
  const id = "swissalti3d_2025_2600-1200", file = id + "_2_2056_5728.tif";
  const paths = [];
  t.mock.method(globalThis, "fetch", async (raw, init) => {
    const url = new URL(raw, "https://landform.example");
    paths.push(url);
    if (url.pathname === "/api/remote/swiss") {
      return Response.json({ features: [{ id, assets: { [file]: {
        href: "https://data.geo.admin.ch/ch.swisstopo.swissalti3d/" + id + "/" + file
      } } }] });
    }
    assert.ok(new Headers(init.headers).has("Range"));
    return new Response(null, { status: 404 });
  });
  assert.equal(await loadRegionalTerrain(frame), null);
  assert.deepEqual(paths.map(url => url.pathname), ["/api/remote/swiss", "/api/remote/swiss-tile"]);
  assert.equal(paths[1].search, "?id=" + id);
  const bbox = paths[0].searchParams.get("bbox").split(",");
  assert.ok(bbox.every(component => /^\d+(?:\.\d{1,6})?$/.test(component)));
  const [west, south, east, north] = bbox.map(Number);
  for (const x of [frame.west, frame.east]) for (const y of [frame.south, frame.north]) {
    const [lon, lat] = frame.toGeographic(x, y);
    assert.ok(west <= lon && east >= lon && south <= lat && north >= lat);
  }
});

test("Canadian project metadata uses only the rounded center point at the Worker", async t => {
  const frame = makeFrame(makeArea({ lat: 55, lon: -110 }), 10);
  const paths = [];
  t.mock.method(globalThis, "fetch", async raw => {
    const url = new URL(raw, "https://landform.example");
    paths.push(url);
    if (url.pathname === "/api/regional/ca") {
      return new Response(new Float32Array(+url.searchParams.get("width") * +url.searchParams.get("height")).fill(25), {
        headers: { "Content-Type": "application/octet-stream" }
      });
    }
    return Response.json({ features: [{ id: "Synthetic_25", properties: { datetime: "2024-01-02" } }] });
  });
  const result = await loadRegionalTerrain(frame, undefined, undefined, [
    { id: "ca", protocol: "bil", epsg: 3857, name: "Test DTM" }
  ]);
  assert.deepEqual(result.source.surveys, ["Synthetic 25 (2024-01-02)"]);
  assert.deepEqual(paths.map(url => url.pathname), ["/api/regional/ca", "/api/remote/canada"]);
  const [lon, lat] = frame.toGeographic((frame.west + frame.east) / 2, (frame.north + frame.south) / 2);
  assert.deepEqual([...paths[1].searchParams], [["lon", lon.toFixed(6)], ["lat", lat.toFixed(6)]]);
});
