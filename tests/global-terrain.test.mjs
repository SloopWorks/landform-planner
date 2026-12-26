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

function tiff(values, west, north, spacing, bands = 1) {
  const float = values instanceof Float32Array;
  return writeArrayBuffer(values, {
    width: 4, height: 4, BitsPerSample: Array(bands).fill(float ? 32 : 8),
    SampleFormat: Array(bands).fill(float ? 3 : 1), SamplesPerPixel: bands,
    PhotometricInterpretation: bands === 3 ? 2 : 1,
    ModelPixelScale: [spacing, spacing, 0], ModelTiepoint: [0, 0, 0, west, north, 0],
    GTRasterTypeGeoKey: 1, GTModelTypeGeoKey: 2, GeographicTypeGeoKey: 4326,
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
  const classes = [4, 9, 4, 0];
  const secondMask = tiff(Uint8Array.from(Array(4).fill([4, 5, 9, 0]).flat()), 0, 40, 10);
  const secondColor = tiff(Uint8Array.from(Array(16).fill([160, 148, 132]).flat()), 0, 40, 10, 3);
  const mask = tiff(Uint8Array.from(Array(4).fill(classes).flat()), 0, 40, 10);
  const rgb = tiff(Uint8Array.from(Array.from({ length: 16 }, (_, index) => [20 + index, 100, 140]).flat()), 0, 40, 10, 3);
  let catalogQueries = 0;
  t.mock.method(globalThis, "fetch", async (source, options) => {
    if (String(source).startsWith("https://earth-search.")) {
      catalogQueries++;
      return Response.json({ features: [{
      id: "S2A_56HKH_20240627_0_L2A",
      properties: { datetime: "2024-06-27T00:06:14.703Z", "proj:epsg": 32756, "eo:cloud_cover": 4 },
      assets: { visual: { href: sentinel + "/TCI.tif" }, scl: { href: sentinel + "/SCL.tif" } },
      }] });
    }
    const second = String(source).includes("20240617");
    return handleGlobalMedia(new Request(origin + source, options), (url, request) =>
      rangeResponse(url.endsWith("TCI.tif") ? (second ? secondColor : rgb) : (second ? secondMask : mask), request.headers.Range));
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
    lat: -33, lon: 150, epsg: 32756, west: 0, south: 0, east: 40, north: 40, columns: 2, rows: 2,
    toGeographic: (x, y) => [150 + x / 100_000, -33 + y / 100_000],
  };
  const image = await loadGlobalImagery({ frame });
  assert.equal(image.coveragePercent, 50);
  assert.match(image.credit, /2024/);
  assert.equal(output.width, 4);
  assert.equal(output.height, 4);
  assert.deepEqual(Array.from(output.data.slice(0, 16)), [20, 100, 140, 255, 0, 0, 0, 0, 22, 100, 140, 255, 0, 0, 0, 0]);
  const detail = await loadGlobalImagery({
    frame: { ...frame, east: 20, south: 20 }, scenes: image.scenes, pixels: 512, textureOnly: true
  });
  assert.equal(catalogQueries, 1);
  assert.equal(detail.date, image.date);
  assert.deepEqual([detail.image.width, detail.image.height], [2, 2]);
  assert.equal(detail.coveragePercent, 50);
  assert.deepEqual(Array.from(output.data.slice(0, 8)), [20, 100, 140, 255, 0, 0, 0, 0]);
  // The older view can fill clear gaps only. Count original and new pixels
  // separately and keep unsupported cells transparent.
  const first = image.scenes[0];
  const older = { ...first, date: "2024-06-17", rgb: first.rgb.replace("20240627", "20240617"),
    mask: first.mask.replace("20240627", "20240617") };
  const filled = await loadGlobalImagery({frame, scenes: [first, older]});
  assert.equal(filled.totalPixels, 16);
  assert.equal(filled.coveragePercent, 75);
  assert.deepEqual(filled.contributions, [
    {date:"2024-06-27", pixels:8}, {date:"2024-06-17", pixels:4}
  ]);
  assert.deepEqual(Array.from(output.data.slice(0, 16)),
    [20, 100, 140, 255, 160, 148, 132, 255, 22, 100, 140, 255, 0, 0, 0, 0]);
});
