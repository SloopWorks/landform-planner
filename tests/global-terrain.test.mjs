import { strict as assert } from "node:assert";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";

import { loadGlobalTerrain, loadGlobalImagery } from "../global-terrain.mjs";
import { handleGlobalMedia } from "../worker/global-media.mjs";

const origin = "https://planner.example";
const sentinel = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/56/H/KH/2024/6/S2A_56HKH_20240627_0_L2A";

function rangeResponse(bytes, range) {
  const [, startText, endText] = /^bytes=(\d+)-(\d+)$/.exec(range);
  const start = Number(startText);
  const end = Math.min(bytes.byteLength - 1, Number(endText));
  const body = bytes.slice(start, end + 1);
  return new Response(body, { status: 206, headers: { "Content-Type": "image/tiff",
    "Content-Range": `bytes ${start}-${end}/${bytes.byteLength}`, "Content-Length": body.byteLength } });
}

function tiff(values, west, north, spacing, bands = 1, epsg, anchor = 0) {
  const float = values instanceof Float32Array;
  const edge = Math.sqrt(values.length / bands);
  return writeArrayBuffer(values, {
    width: edge, height: edge, BitsPerSample: Array(bands).fill(float ? 32 : 8),
    SampleFormat: Array(bands).fill(float ? 3 : 1), SamplesPerPixel: bands,
    PhotometricInterpretation: bands === 3 ? 2 : 1,
    ModelPixelScale: [spacing, spacing, 0], ModelTiepoint: [anchor, 0, 0, west, north, 0],
    GTRasterTypeGeoKey: 1,
    ...(epsg ? { GTModelTypeGeoKey: 1, ProjectedCSTypeGeoKey: epsg } : { GTModelTypeGeoKey: 2, GeographicTypeGeoKey: 4326 }),
  });
}

test("global media allows published paths and rejects arbitrary or oversized requests", async () => {
  const target = `${origin}/api/global/copernicus/30/N01_00_E001_00`;
  const forward = async (url, options) => {
    assert.equal(url, "https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_N01_00_E001_00_DEM/Copernicus_DSM_COG_10_N01_00_E001_00_DEM.tif");
    assert.equal(options.redirect, "manual");
    return rangeResponse(Uint8Array.of(1, 2, 3, 4, 5, 6), options.headers.Range);
  };
  const request = (path, range = "bytes=2-16383") => new Request(path, { headers: { Range: range } });
  const response = await handleGlobalMedia(request(target), forward);
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("Content-Range"), "bytes 2-5/6");
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [3, 4, 5, 6]);
  const unused = () => assert.fail("Invalid input reached upstream.");
  for (const range of ["bytes=0-99999999", "bytes=-12", "bytes=0-1,4-9", "bytes=10-3"]) {
    assert.equal((await handleGlobalMedia(request(target, range), unused)).status, 416);
  }
  for (const path of [
    "/api/global/copernicus/30/S00_00_W000_00",
    "/api/global/copernicus/30/N90_00_E001_00",
    "/api/global/sentinel/55/H/KH/2024/6/S2A_56HKH_20240627_0_L2A/TCI.tif",
    "/api/global/sentinel/56/H/KH/2024/6/S2A_56HKH_20240627_0_L2A/B04.tif",
  ]) {
    assert.equal((await handleGlobalMedia(request(origin + path), unused)).status, 404);
  }
  assert.equal((await handleGlobalMedia(new Request(target, { method: "POST" }), unused)).status, 405);
});

test("elevation combines Copernicus products across the antimeridian", async t => {
  const westData = tiff(new Float32Array(16).fill(120), 179, 1, .25);
  const eastData = tiff(new Float32Array(16).fill(320), -180, 1, .25);
  const asked = [];
  t.mock.method(globalThis, "fetch", async (source, options) => {
    return handleGlobalMedia(new Request(origin + source, options), (url, request) => {
      asked.push(url);
      if (url.includes("E179")) return rangeResponse(westData, request.headers.Range);
      return url.includes("dem-90m")
        ? rangeResponse(eastData, request.headers.Range) : new Response(null, { status: 404 });
    });
  });
  const frame = {
    lat: .5, lon: 180, epsg: 32660, west: -3, south: -3, east: 3, north: 3, columns: 4, rows: 4,
    toGeographic: (x, y) => [180 + x / 20, .5 + y / 20],
  };
  const result = await loadGlobalTerrain({ frame });
  assert.equal(result.source.class, "surface");
  assert.equal(result.source.nativeSpacing, 90);
  assert.equal(result.source.coveragePercent, 100);
  assert.deepEqual([...result.elevations], Array(4).fill([120, 120, 320, 320]).flat());
  assert(asked.some(url => url.includes("dem-30m") && url.includes("W180")));
  assert(asked.some(url => url.includes("dem-90m") && url.includes("W180")));
  assert.deepEqual([...result.detail.tiles.values()], [[30], [90]]);
  asked.length = 0;
  const detail = await loadGlobalTerrain({ frame, tiles: result.detail.tiles });
  assert.deepEqual(detail.elevations, result.elevations);
  assert(!asked.some(url => url.includes("dem-30m") && url.includes("W180")));
});

test("Sentinel texture keeps clear RGB pixels aligned and masks cloud and NoData cells", async t => {
  const classes = [4, 2, 4, 11];
  const secondMask = tiff(Uint8Array.from(Array(4).fill([4, 5, 9, 0]).flat()), 0, 80, 20, 1, 32756);
  const secondColor = tiff(Uint8Array.from(Array(64).fill([160, 148, 132]).flat()), 0, 80, 10, 3, 32756);
  let mask = tiff(Uint8Array.from(Array(4).fill(classes).flat()), 0, 80, 20, 1, 32756);
  // Four 10 m RGB samples share each 20 m SCL cell. Keep the overview
  // on the mask grid and inspect individual colour samples when zooming.
  const rgb = tiff(Uint8Array.from(Array.from({ length: 64 }, (_, i) =>
    [20 + Math.floor(i / 16) * 4 + Math.floor(i % 8 / 2), 100 + (i % 2), 140]).flat()), 0, 80, 10, 3, 32756);
  const wrongProjection = tiff(new Uint8Array(16).fill(4), 0, 80, 20, 1, 32755);
  let catalogQueries = 0, shifted = false;
  t.mock.method(globalThis, "fetch", async (source, options) => {
    if (String(source).startsWith("/api/remote/earth?")) {
      const params = new URL(source, origin).searchParams;
      assert.deepEqual([...params.keys()], ["bbox"]);
      assert.deepEqual(params.get("bbox").split(",").map(Number), [150, -33, 150.000801, -32.9992]);
      catalogQueries++;
      return Response.json({ features: [{
      id: "S2A_56HKH_20240627_0_L2A",
      properties: { datetime: "2024-06-27T00:06:14.703Z", "proj:epsg": 32756, "eo:cloud_cover": 4 },
      assets: { visual: { href: sentinel + "/TCI.tif" }, scl: { href: sentinel + "/SCL.tif" } },
      }] });
    }
    const second = String(source).includes("20240617");
    return handleGlobalMedia(new Request(origin + source, options), (url, request) =>
      rangeResponse(url.endsWith("TCI.tif") ? (second ? secondColor : rgb) : (shifted ? wrongProjection : second ? secondMask : mask), request.headers.Range));
  });

  // Node has no Canvas. Verify exact RGBA and intercept only the browser's final PNG encoding.
  let output;
  const oldDocument = globalThis.document;
  const oldImageData = globalThis.ImageData;
  globalThis.document = { createElement: () => ({
    getContext: () => ({ putImageData: image => { output = image; } }),
    toDataURL: () => "data:image/png,fixture",
  }) };
  globalThis.ImageData = class {
    constructor(data, width, height) { Object.assign(this, { data, width, height }); }
  };
  t.after(() => {
    globalThis.document = oldDocument;
    globalThis.ImageData = oldImageData;
  });

  const frame = {
    lat: -33, lon: 150, epsg: 32756, west: 0, south: 0, east: 80, north: 80, columns: 2, rows: 2,
    toGeographic: (x, y) => [150 + x / 100_000, -33 + y / 100_000],
  };
  const image = await loadGlobalImagery({ frame, pixels: 4 });
  assert.equal(image.coveragePercent, 50);
  assert.equal(image.coverage, 0.5);
  assert.match(image.credit, /2024/);
  assert.equal(output.width, 4);
  assert.equal(output.height, 4);
  assert.deepEqual(Array.from(output.data.slice(0, 16)), [20, 101, 140, 255, 0, 0, 0, 0, 22, 101, 140, 255, 0, 0, 0, 0]);
  const detail = await loadGlobalImagery({
    frame: { ...frame, east: 20, south: 60 }, scenes: image.scenes, pixels: 512, textureOnly: true
  });
  assert.equal(catalogQueries, 1);
  assert.equal(detail.date, image.date);
  assert.deepEqual([detail.image.width, detail.image.height], [2, 2]);
  assert.equal(detail.coveragePercent, 100);
  assert.deepEqual(Array.from(output.data.slice(0, 8)), [20, 100, 140, 255, 20, 101, 140, 255]);
  // The older view can fill clear gaps only. Count original and new pixels
  // separately and keep unsupported cells transparent.
  const first = image.scenes[0];
  const older = { ...first, date: "2024-06-17", instant: "2024-06-17T00:06:14.703Z",
    rgb: first.rgb.replace("20240627", "20240617"),
    mask: first.mask.replace("20240627", "20240617") };
  const filled = await loadGlobalImagery({frame, pixels: 4, scenes: [first, older]});
  assert.equal(filled.totalPixels, 16);
  assert.equal(filled.coveragePercent, 75);
  assert.deepEqual(filled.contributions, [
    {date:"2024-06-27", pixels:8}, {date:"2024-06-17", pixels:4}
  ]);
  assert.deepEqual(Array.from(output.data.slice(0, 16)),
    [20, 101, 140, 255, 160, 148, 132, 255, 22, 101, 140, 255, 0, 0, 0, 0]);
  assert.deepEqual(filled.inspection.dates, ["2024-06-27", "2024-06-17"]);
  assert.match(filled.inspection.sample(0.375, .25), /2024-06-17.*non-vegetated/i);
  assert.match(filled.inspection.sample(.375, .25, first.date), /shadow/i);
  assert.match(filled.inspection.sample(.875, .25, first.date), /snow/i);
  assert.match(filled.inspection.sample(.625, .25, older.date), /cloud/i);
  assert.equal(filled.inspection.sample(1, 0), "Outside the overview");
  const earlier = filled.inspection.preview(older.date);
  assert.equal(earlier.coverage, .5);
  assert.deepEqual(Array.from(output.data.slice(0, 16)),
    [160, 148, 132, 255, 160, 148, 132, 255, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(filled.inspection.preview("2020-05-01"), null);
  const codes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 255, 4, 5, 6];
  mask = tiff(Uint8Array.from(codes), 0, 80, 20, 1, 32756);
  const screened = await loadGlobalImagery({ frame, pixels: 4, scenes: image.scenes });
  assert.equal(screened.coverage, 6 / 16);
  for (const [i, code] of codes.entries())
    assert.equal(output.data[i * 4 + 3], [4, 5, 6].includes(code) ? 255 : 0, "SCL " + code);
  mask = tiff(Uint8Array.from(codes), 0, 80, 20, 1, 32756, 1);
  await assert.rejects(loadGlobalImagery({ frame, pixels: 4, scenes: image.scenes }), { code: "raster-grid" });
  shifted = true;
  await assert.rejects(loadGlobalImagery({ frame, pixels: 4, scenes: image.scenes }), { code: "raster-grid" });
});

test("a denied or throttled raster stops GeoTIFF retries and resolution fallback", async t => {
  const frame = {
    lat: .5, lon: .5, epsg: 32631, west: 0, south: 0, east: 40, north: 40, columns: 2, rows: 2,
    toGeographic: (x, y) => [.5 + x / 100000, .5 + y / 100000],
  };
  let status, calls;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response(null, { status, headers: { "Retry-After": "12" } });
  });
  for (status of [401, 403, 429, 503]) {
    calls = 0;
    const signal = new AbortController().signal;
    await assert.rejects(loadGlobalTerrain({ frame, signal }), error => {
      if (status >= 429) assert.ok(error.retryAt > Date.now());
      return true;
    });
    assert.equal(calls, 1);
  }
});

test("an incomplete range cannot restart the failed block or fall through to another grid", async t => {
  const frame = {
    lat: .5, lon: .5, epsg: 32631, west: 0, south: 0, east: 40, north: 40, columns: 2, rows: 2,
    toGeographic: (x, y) => [.5 + x / 100000, .5 + y / 100000],
  };
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response(Uint8Array.of(73, 73), {
      status: 206, headers: { "Content-Length": "4", "Content-Range": "bytes 0-3/4" },
    });
  });
  await assert.rejects(loadGlobalTerrain({ frame, signal: new AbortController().signal }), { code: "raster-grid" });
  assert.equal(calls, 1);
});
