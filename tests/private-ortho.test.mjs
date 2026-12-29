import test from "node:test";
import assert from "node:assert/strict";
import { readOrtho } from "../landscape/private-ortho.ts";
import { syntheticOrtho } from "./fixtures/private-ortho.mjs";

const site = {
  name: "Synthetic",
  boundary: [],
  dataset: {
    width: 4 / 0.3048,
    height: 4 / 0.3048,
    spacing: 1,
    crs: "EPSG:32617",
    extent: [100, 221, 104, 225],
    verticalDatum: "NAVD88",
    localImport: true,
  },
};
const read = (buffer, study = site, signal = new AbortController().signal) =>
  readOrtho(new File([buffer], "synthetic.tif"), study, signal);
const fixture = (options) => syntheticOrtho(site, { width: 4, height: 4, ...options });
const pixel = (canvas, x, y) => {
  const i = (x + y * canvas.width) * 4;
  return [...canvas.data.slice(i, i + 4)];
};
function mockCanvas(t) {
  const before = Object.getOwnPropertyDescriptor(globalThis, "document");
  t.after(() => {
    if (before) Object.defineProperty(globalThis, "document", before);
    else delete globalThis.document;
  });
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, "canvas");
      const canvas = {
        getContext: () => ({
          createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: (image) => {
            canvas.data = image.data;
          },
        }),
      };
      return canvas;
    },
  };
}

test("study edges use the projected reference, nonzero pixel tiepoint and north-up source spacing", async (t) => {
  mockCanvas(t);
  const study = {
    ...site,
    dataset: { ...site.dataset, live: true, referenceFrame: site.dataset.extent, extent: [0, 0, 1, 1] },
  };
  const buffer = fixture({
    width: 12,
    height: 6,
    pixel: (x, y) => [x, y, 0],
    tags: { ModelTiepoint: [2, 1, 0, 100, 225, 0], ModelPixelScale: [0.5, 1, 0] },
  });
  const result = await read(buffer, study);
  assert.deepEqual(Object.keys(result).sort(), ["canvas", "coverage", "crs", "missing", "spacingM"]);
  assert.deepEqual(result.spacingM, [0.5, 1]);
  assert.equal(result.crs, "EPSG:32617");
  assert.equal(result.coverage, 1);
  assert.equal(result.missing, 0);
  assert.deepEqual([result.canvas.width, result.canvas.height], [8, 4]);
  assert.deepEqual(pixel(result.canvas, 0, 0), [2, 1, 0, 255]);
  assert.deepEqual(pixel(result.canvas, 7, 3), [9, 4, 0, 255]);
});

test("partial tiles, no-data and alpha leave holes without erasing valid dark pixels", async (t) => {
  mockCanvas(t);
  const result = await read(
    fixture({
      extent: [102, 219, 106, 223],
      tags: { GDAL_NODATA: "0" },
      pixel: (x, y) => [x, y, 0],
    }),
  );
  assert.deepEqual(pixel(result.canvas, 0, 0), [0, 0, 0, 0]);
  assert.deepEqual(pixel(result.canvas, 2, 2), [0, 0, 0, 0]);
  assert.deepEqual(pixel(result.canvas, 2, 3), [0, 1, 0, 255]);
  assert.equal(result.coverage, 3 / 16);
  assert.equal(result.missing, 13);
  const rgba = await read(fixture({ channels: 4, pixel: (x) => [0, 0, 0, x ? 255 : 0] }));
  assert.deepEqual(pixel(rgba.canvas, 0, 0), [0, 0, 0, 0]);
  assert.deepEqual(pixel(rgba.canvas, 1, 0), [0, 0, 0, 255]);
  assert.equal(rgba.coverage, 0.75);
  await assert.rejects(read(fixture({ channels: 4, pixel: () => [2, 3, 4, 0] })), /No visible/);
});

test("native survey feet are converted to metres and a small tile cannot inflate the display", async (t) => {
  mockCanvas(t);
  const study = {
    ...site,
    dataset: {
      ...site.dataset,
      localImport: false,
      units: "US survey foot",
      width: 4,
      height: 4,
      crs: "EPSG:6543",
    },
  };
  const buffer = syntheticOrtho(study, {
    width: 16,
    height: 4,
    extent: [100, 221, 100 + 1 / 128, 225],
    tags: { ProjLinearUnitsGeoKey: 9003 },
  });
  const result = await read(buffer, study);
  assert.equal(result.canvas.width, 4096);
  assert.equal(result.canvas.height, 2);
  assert.deepEqual(result.spacingM, [1200 / 3937 / 2048, 1200 / 3937]);
  assert.equal(result.coverage, 1 / 512);
});

test("reject unregistered, wrong-unit, unsupported, non-overlapping and ambiguous sources", async () => {
  for (const tags of [
    { ProjectedCSTypeGeoKey: 32618 },
    { ProjLinearUnitsGeoKey: 9003 },
    { GTModelTypeGeoKey: 2 },
    { GTRasterTypeGeoKey: 2 },
    { ModelTransformation: Array(16).fill(0) },
    { ModelPixelScale: [1, -1, 0] },
    { ModelTiepoint: [0, 0, 0, 100, 225, 0, 1, 1, 0, 101, 224, 0] },
    { SampleFormat: [2, 2, 2] },
    { BitsPerSample: [16, 16, 16] },
    { Orientation: 4 },
    { Compression: 8 },
    { PhotometricInterpretation: 1 },
    { PlanarConfiguration: 2 },
    { GDAL_NODATA: "-1" },
  ])
    await assert.rejects(read(fixture({ tags })), /projection|north-up|8-bit/, JSON.stringify(tags));
  await assert.rejects(read(fixture({ extent: [104, 221, 108, 225] })), /overlap/);
  await assert.rejects(
    read(fixture(), { ...site, dataset: { ...site.dataset, verticalDatum: null } }),
    /reference/,
  );
  await assert.rejects(read(fixture({ channels: 4, tags: { ExtraSamples: [1] } })), /8-bit/);
});

// The fixture writer emits one big-endian classic TIFF directory.
function entry(bytes, tag) {
  for (let i = 0; i < bytes.readUInt16BE(8); i++) {
    const p = 10 + i * 12;
    if (bytes.readUInt16BE(p) === tag) return p;
  }
  assert.fail("fixture tag missing");
}

test("bound allocation before reading, reject broken IFDs and pixel ranges, honor cancellation", async () => {
  const controller = new AbortController();
  const tooLarge = {
    size: 24 * 1024 * 1024 + 1,
    arrayBuffer() {
      assert.fail("oversize input read");
    },
  };
  await assert.rejects(readOrtho(tooLarge, site, controller.signal), /24 MiB/);
  const bytes = fixture();
  await assert.rejects(read(bytes.subarray(0, -1)), /complete/);
  for (const edit of [
    (b) => b.writeUInt32BE(0xffff_ffff, entry(b, 258) + 4),
    (b) => b.writeUInt32BE(8, entry(b, 273) + 8),
    (b) => b.writeUInt32BE(12, entry(b, 279) + 8),
    (b) => b.writeUInt32BE(0, entry(b, 278) + 8),
    (b) => b.writeUInt16BE(1024, b.readUInt32BE(entry(b, 34735) + 8) + 16),
    (b) => b.writeUInt32BE(8, 10 + b.readUInt16BE(8) * 12),
    (b) => b.writeUInt16BE(4097, entry(b, 256) + 8),
    (b) => b.writeUInt16BE(43, 2),
  ]) {
    const copy = Buffer.from(bytes);
    edit(copy);
    await assert.rejects(read(copy), /complete|4096/);
  }
  const pending = read(bytes, site, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await assert.rejects(read(bytes, site, controller.signal), { name: "AbortError" });
});

test("independent strip offsets map rows, overlapping block references fail", async (t) => {
  mockCanvas(t);
  const bytes = fixture({ tags: { RowsPerStrip: 2, StripByteCounts: [24, 24] }, pixel: (x, y) => [x, y, 7] });
  const p = entry(bytes, 273);
  bytes.writeUInt32BE(2, p + 4);
  bytes.writeUInt32BE(900, p + 8);
  bytes.writeUInt32BE(1024, 900);
  bytes.writeUInt32BE(1000, 904);
  const { canvas } = await read(bytes);
  assert.deepEqual(pixel(canvas, 2, 0), [2, 2, 7, 255]);
  assert.deepEqual(pixel(canvas, 2, 2), [2, 0, 7, 255]);
  bytes.writeUInt32BE(1001, 900);
  await assert.rejects(read(bytes), /complete/);
});

test("tiles on the same row are sampled from distinct blocks", async (t) => {
  mockCanvas(t);
  // Convert two strip-sized runs into adjacent 16x16 tiles.
  const bytes = fixture({
    width: 32,
    height: 16,
    pixel: (x, y) => [x, y, 7],
    tags: { StripByteCounts: [768, 768] },
  });
  const offsets = entry(bytes, 273),
    tileWidth = entry(bytes, 305);
  bytes.writeUInt16BE(324, offsets);
  bytes.writeUInt32BE(2, offsets + 4);
  bytes.writeUInt32BE(900, offsets + 8);
  bytes.writeUInt32BE(1000, 900);
  bytes.writeUInt32BE(1768, 904);
  bytes.writeUInt16BE(325, entry(bytes, 279));
  bytes.writeUInt16BE(323, entry(bytes, 278));
  bytes.writeUInt16BE(322, tileWidth);
  bytes.writeUInt16BE(4, tileWidth + 2);
  bytes.writeUInt32BE(1, tileWidth + 4);
  bytes.writeUInt32BE(16, tileWidth + 8);
  const { canvas } = await read(bytes);
  assert.deepEqual(pixel(canvas, 15, 1), [31, 0, 7, 255]);
  assert.deepEqual(pixel(canvas, 16, 1), [16, 8, 7, 255]);
  assert.deepEqual(pixel(canvas, 31, 15), [31, 15, 7, 255]);
});

test(
  "local browser wipe clears old pixels, respects gaps and leaves both sources untouched",
  { skip: process.env.LANDFORM_OFFLINE_BROWSER !== "1" },
  async (t) => {
    const { chromium } = await import("playwright");
    const { build } = await import("esbuild");
    const { outputFiles } = await build({
      entryPoints: ["landscape/private-ortho.ts"],
      bundle: true,
      write: false,
      format: "iife",
      globalName: "Compare",
      target: "es2022",
    });
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ offline: true });
    const requests = [];
    page.on("request", (req) => requests.push(req.url()));
    await page.addScriptTag({ content: outputFiles[0].text });
    const bytes = fixture({ channels: 4, pixel: (x) => [200, 0, 0, x ? 255 : 0] });
    const result = await page.evaluate(
      async ({ site, bytes }) => {
        const file = new File([Uint8Array.from(bytes)], "local.tif");
        const tile = await Compare.readOrtho(file, site, new AbortController().signal);
        const old = document.createElement("canvas"),
          ctx = old.getContext("2d");
        old.width = 2;
        old.height = 2;
        ctx.fillStyle = "#00ff00";
        ctx.fillRect(0, 0, 2, 2);
        const inspect = (canvas) => [...canvas.getContext("2d").getImageData(0, 0, canvas.width, 1).data];
        const out = Compare.wipeOrtho(tile, old, 0);
        const a = inspect(out);
        const b = inspect(Compare.wipeOrtho(tile, old, 0.5, out));
        const c = inspect(Compare.wipeOrtho(tile, undefined, 0, out));
        return { a, b, c, newRow: inspect(tile.canvas), oldRow: inspect(old) };
      },
      { site, bytes: [...bytes] },
    );
    const old = [0, 255, 0, 255],
      fresh = [200, 0, 0, 255],
      clear = [0, 0, 0, 0];
    assert.deepEqual(result.a, [...old, ...old, ...old, ...old]);
    assert.deepEqual(result.b, [...clear, ...fresh, ...old, ...old]);
    assert.deepEqual(result.c, [...clear, ...fresh, ...fresh, ...fresh]);
    assert.deepEqual(result.c, result.newRow);
    assert.deepEqual(result.oldRow, [...old, ...old]);
    assert.deepEqual(requests, []);
  },
);
