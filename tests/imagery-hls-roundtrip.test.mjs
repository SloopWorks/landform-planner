import assert from "node:assert/strict";
import test from "node:test";
import { deflateSync } from "node:zlib";
import { loadCrop } from "../landscape/atlas-crops.ts";
import { compareMaps, hlsProbe } from "../landscape/atlas-comparison.ts";
import worker from "../worker/index.mjs";

const bands = ["B04", "B8A", "B11", "B03", "Fmask"];
const year = new Date().getUTCFullYear();
const frame = {
  left: 0,
  top: 0,
  width: 2953,
  height: 3642,
  boundary: [
    [0, 0],
    [2953, 0],
    [2953, 3642],
    [0, 3642],
  ],
  toGeo: (x, y) => [-80 + x / 295300, 36.01 - y / 364200],
};
function item(id, extent = [-80.01, 35.99, -79.98, 36.02]) {
  const day = id.split(".")[3].slice(0, 4) + "-01-01";
  const [w, s, e, n] = extent;
  return {
    type: "Feature",
    stac_version: "1.0.0",
    collection: "hls2-s30",
    id,
    bbox: [w, s, e, n],
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [w, s],
          [w, n],
          [e, n],
          [e, s],
          [w, s],
        ],
      ],
    },
    properties: {
      datetime: day + "T00:00:00Z",
      "eo:cloud_cover": 12,
      platform: "sentinel-2a",
      "proj:epsg": 32617,
      "proj:shape": [3660, 3660],
      "proj:transform": [30, 0, 499980, 0, -30, 4000020],
    },
    assets: Object.fromEntries(
      bands.map((b) => [b, { href: "https://unused.invalid/" + id + "." + b + ".tif" }]),
    ),
  };
}

// A little-endian Deflate strip, independent of geotiff.js's big-endian
// writer. Its fixed 32 × 38 grid is the expected result for this exact box.
function crop(later, shift = 0) {
  const data = Buffer.alloc(32 * 38 * 12);
  for (let i = 0; i < 32 * 38; i++) {
    const dn = [1000, later ? 3000 : 1000, 2000, 4000, 64, 255];
    dn.forEach((v, j) => data.writeInt16LE(v, i * 12 + j * 2));
  }
  const strip = deflateSync(data);
  const tags = [
    [256, 4, 32],
    [257, 4, 38],
    [258, 3, ...Array(6).fill(16)],
    [259, 3, 8],
    [262, 3, 1],
    [273, 4, 512],
    [277, 3, 6],
    [278, 4, 38],
    [279, 4, strip.length],
    [284, 3, 1],
    [338, 3, 0, 0, 0, 0, 2],
    [339, 3, ...Array(6).fill(2)],
    [33550, 12, 30, 30, 0],
    [33922, 12, 0, 0, 0, 590100 + shift, 3985530, 0],
    [34735, 3, 1, 1, 0, 4, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, 32617, 3076, 0, 1, 9001],
  ];
  const tiff = Buffer.alloc(512 + strip.length);
  tiff.write("II");
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(tags.length, 8);
  let next = 256;
  tags.forEach(([id, format, ...values], j) => {
    const entry = 10 + 12 * j;
    tiff.writeUInt16LE(id, entry);
    tiff.writeUInt16LE(format, entry + 2);
    tiff.writeUInt32LE(values.length, entry + 4);
    const [size, write] = { 3: [2, "writeUInt16LE"], 4: [4, "writeUInt32LE"], 12: [8, "writeDoubleLE"] }[
      format
    ];
    const bytes = size * values.length;
    const start = bytes > 4 ? next : entry + 8;
    if (bytes > 4) {
      tiff.writeUInt32LE(start, entry + 8);
      next += bytes;
    }
    values.forEach((value, i) => tiff[write](value, start + i * size));
  });
  assert.ok(next <= 512);
  strip.copy(tiff, 512);
  return new Response(tiff, { headers: { "Content-Type": "image/tiff" } });
}

test("The browser and isolated Worker agree on S30 shape, band order, masks and calibration", async (t) => {
  const calls = [];
  let shift = 0;
  let laterItem = item;
  t.mock.method(globalThis, "fetch", async (path, init) => {
    if (path.startsWith("/api/atlas/crops/")) {
      const request = new Request("http://localhost" + path, init);
      return worker.fetch(request, { LOCAL_TERRAIN: "1" }, {});
    }
    const url = new URL(path);
    assert.equal(url.origin, "https://planetarycomputer.microsoft.com");
    const query = url.searchParams;
    if (url.pathname.endsWith("/search")) {
      calls.push("search");
      const y = query.get("datetime").slice(0, 4);
      return Response.json({ features: [item("HLS.S30.T17SNV." + y + "001T000000.v2.0")] });
    }
    if (url.pathname.includes("/items/")) {
      calls.push("item");
      const id = url.pathname.split("/").at(-1);
      return Response.json(id.includes("." + year) ? laterItem(id) : item(id));
    }
    calls.push("crop");
    assert.equal(url.pathname, "/api/data/v1/item/bbox/590100,3984390,591060,3985530/32x38.tif");
    assert.deepEqual(query.getAll("assets"), bands);
    return crop(query.get("item").includes("." + year), shift);
  });
  const load = () => loadCrop("hls", frame, new AbortController().signal);
  const layer = await load();
  assert.deepEqual(calls.sort(), ["crop", "crop", "item", "item", "search", "search"]);
  assert.match(compareMaps("hls", ...layer.frames), /1110 of 1110.*\+0\.500 NDVI/);
  assert.match(hlsProbe(layer.frames[1], [100, 100]), /Fmask 64.*NDMI 0\.200.*MNDWI 0\.333/);
  // The same well-formed TIFF cannot authorize pixels beyond the actual item.
  for (laterItem of [
    (id) => item(id, [-80.01, 35.99, -79.9999, 36.02]),
    (id) => {
      const scene = item(id);
      scene.geometry.coordinates.push(item(id, [-79.997, 36.003, -79.993, 36.007]).geometry.coordinates[0]);
      return scene;
    },
  ]) {
    calls.length = 0;
    const partial = await load();
    assert.deepEqual(
      partial.frames.map((f) => f.date),
      [year - 1 + "-01-01"],
    );
    assert.deepEqual(calls.sort(), ["crop", "item", "item", "search", "search"]);
  }
  laterItem = item;
  shift = 15;
  await assert.rejects(load(), /registration/);
});
