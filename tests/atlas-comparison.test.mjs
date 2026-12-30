import test from "node:test";
import assert from "node:assert/strict";
import { writeArrayBuffer } from "geotiff";
import { loadCrop } from "../landscape/atlas-crops.ts";
import { compareMaps } from "../landscape/atlas-comparison.ts";
import { atlasCaption, atlasPanel } from "../landscape/atlas-view.ts";
import { defaultsAtlas } from "../landscape/atlas.ts";

const frame = {
  left: 0,
  top: 0,
  width: 394,
  height: 394,
  boundary: [
    [0, 0],
    [394, 0],
    [394, 394],
    [0, 394],
  ],
  toGeo: (x, y) => [-80 + x / 98500, 36 - y / 98500],
};
const signal = () => new AbortController().signal;
function crop(values, bands = 1, offset = 0, missing, size = 4, anchor = 0, extent = [0.004, 0.004]) {
  return writeArrayBuffer(values, {
    ...(missing === undefined ? {} : { GDAL_NODATA: String(missing) + "\0" }),
    width: size,
    height: size,
    SamplesPerPixel: bands,
    BitsPerSample: Array(bands).fill(bands > 1 ? 16 : 8),
    SampleFormat: Array(bands).fill(1),
    PhotometricInterpretation: 1,
    ModelPixelScale: [extent[0] / size, extent[1] / size, 0],
    ModelTiepoint: [anchor, 0, 0, -80 + offset, 36, 0],
    GTRasterTypeGeoKey: 1,
    GTModelTypeGeoKey: 2,
    GeographicTypeGeoKey: 4326,
  });
}
function coverageOnly(report, count) {
  assert.match(report, count);
  assert.match(report, /visual comparison only.*repeat.*native pixel/i);
  assert.doesNotMatch(report, /%|changed class|top change|→|distinct (delivered|native)/i);
}

for (const origin of [0, 8]) {
  test("46 m annual maps cannot establish native support at source origin " + origin, async (t) => {
    // The four 23 m delivery centers can all fall in one 30 m cell, or
    // each can fall in its own. The two exports look identical either way.
    const side = 46 / 0.3048;
    const extent = [0.00051, 0.000414];
    const small = {
      ...frame,
      width: side,
      height: side,
      boundary: [
        [0, 0],
        [side, 0],
        [side, side],
        [0, side],
      ],
      toGeo: (x, y) => [-80 + (extent[0] * x) / side, 36 - (extent[1] * y) / side],
    };
    const cells = [11.5, 34.5].map((m) => Math.floor((m - origin) / 30));
    const original = cells.flatMap((y) => cells.map((x) => y * 2 + x));
    assert.equal(new Set(original).size, origin === 0 ? 4 : 1);
    t.mock.method(globalThis, "fetch", async (path) => {
      const year = +/nlcd\/(\d+)/.exec(path)[1];
      const source = new Uint8Array(4).fill(year === 2020 ? 41 : 81);
      const values = Uint8Array.from(original, (i) => source[i]);
      return new Response(crop(values, 1, 0, undefined, 2, 0, extent), {
        headers: {
          "Content-Type": "image/tiff",
          "X-Landform-Annual-Year": String(year),
          "X-Landform-Annual-Item": String(year - 1980),
          "X-Landform-Annual-Release": "1.0",
        },
      });
    });
    const previous = await loadCrop("nlcd", small, signal(), { year: 2020 });
    const {
      frames: [left, right],
    } = await loadCrop("nlcd", small, signal(), { year: 2021, previous });
    assert.deepEqual(left.grid.values, [41, 41, 41, 41]);
    assert.deepEqual(right.grid.values, [81, 81, 81, 81]);
    coverageOnly(compareMaps("nlcd", left, right), /4 of 4 study samples/);
    coverageOnly(compareMaps("nlcd", left, right, [0, 0, side, side]), /4 of 4 selected samples/);
  });
}

test("Annual NLCD shows paired coverage only for aligned, compatible years", async (t) => {
  let offset = 0,
    anchor = 0,
    release = "1.0",
    clear = 13;
  t.mock.method(globalThis, "fetch", async (path) => {
    const year = +/nlcd\/(\d+)/.exec(path)[1];
    const values = Uint8Array.from({ length: 16 }, (_, i) =>
      year === 2020 ? (i === 0 ? 0 : 41) : i >= clear ? 0 : i < 4 ? 81 : 41,
    );
    return new Response(crop(values, 1, offset, undefined, 4, anchor), {
      headers: {
        "Content-Type": "image/tiff",
        "X-Landform-Annual-Year": String(year),
        "X-Landform-Annual-Item": String(year - 1980),
        ...(release && { "X-Landform-Annual-Release": release + ": " + year }),
      },
    });
  });
  const first = await loadCrop("nlcd", frame, signal(), { year: 2020 });
  const later = () => loadCrop("nlcd", frame, signal(), { previous: first, year: 2021 });
  const [left, right] = (await later()).frames;
  const report = compareMaps("nlcd", left, right);
  coverageOnly(report, /12 of 16/);
  coverageOnly(compareMaps("nlcd", left, right, [0, 0, 98.5, 98.5]), /0 of 1 selected sample classified/);
  coverageOnly(compareMaps("nlcd", left, right, [98.5, 0, 197, 98.5]), /1 of 1 selected sample classified/);
  coverageOnly(compareMaps("nlcd", left, right, [0, 0, 394, 197]), /7 of 8/);
  coverageOnly(compareMaps("nlcd", left, right, [49.25, 147.75, 394, 246.25]), /4 of 4/);
  assert.match(compareMaps("nlcd", left, right, [0, 0, 40, 40]), /no sample centers/i);
  assert.match(compareMaps("nlcd", left, right, [0, 0, NaN, 40]), /invalid area/i);
  coverageOnly(compareMaps("nlcd", right, left), /12 of 16/);
  assert.match(compareMaps("nlcd", left, left), /different dates/);
  assert.match(compareMaps("nlcd", left, structuredClone(right)), /visual/i);
  right.grid.left += 98.5;
  assert.match(compareMaps("nlcd", left, right), /registration/i);
  clear = 6;
  coverageOnly(compareMaps("nlcd", ...(await later()).frames), /5 of 16/);
  clear = 16;
  for (release of ["1.1", ""]) assert.match(compareMaps("nlcd", ...(await later()).frames), /release/i);
  anchor = 1;
  await assert.rejects(later(), /grid/);
  anchor = 0;
  offset = 0.001;
  await assert.rejects(later(), /grid/);
});

test("Annual NLCD never treats repeated delivered samples as distinct observations", async (t) => {
  t.mock.method(globalThis, "fetch", async (path) => {
    const year = +/nlcd\/(\d+)/.exec(path)[1];
    const values = Uint8Array.of(year === 2020 ? 41 : 81, 41, 41, 41);
    return new Response(crop(values, 1, 0, undefined, 2), {
      headers: {
        "Content-Type": "image/tiff",
        "X-Landform-Annual-Year": String(year),
        "X-Landform-Annual-Item": String(year - 1980),
        "X-Landform-Annual-Release": "1.0",
      },
    });
  });
  const previous = await loadCrop("nlcd", frame, signal(), { year: 2020 });
  const layer = await loadCrop("nlcd", frame, signal(), { year: 2021, previous });
  coverageOnly(compareMaps("nlcd", ...layer.frames), /16 of 16/);
  coverageOnly(compareMaps("nlcd", ...layer.frames, [0, 0, 197, 197]), /4 of 4/);
});

test("Legacy resized HLS stays visual even with scene and date headers", async (t) => {
  const now = new Date().getUTCFullYear();
  let size = 4,
    clear = 12,
    missing,
    proof = "complete",
    corrupt = false,
    wrongDate = false;
  t.mock.method(globalThis, "fetch", async (path) => {
    if (path.includes("/hls-native/")) return new Response(null, { status: 404 });
    if (path.includes("/scenes/")) {
      const year = +/scenes\/(\d+)/.exec(path)[1];
      return Response.json([
        {
          date: year + (wrongDate ? "-02-01" : "-01-01"),
          id: "HLS.S30.T17SNA." + year + "001T123401.v2.0",
          cloud: 1,
        },
      ]);
    }
    const id = /hls\/([^?]+)/.exec(path)[1],
      last = id.includes("." + now);
    const values = new Uint16Array(size * size * 5);
    for (let i = 0; i < size * size; i++)
      values.set([1000, last ? 3000 : 1000, 2000, i >= clear ? 2 : 0, 255], 5 * i);
    return new Response(crop(values, 5, 0, missing, size), {
      headers: {
        "Content-Type": "image/tiff",
        ...((proof === "complete" || proof === "scene") && {
          "X-Landform-HLS-Scene": corrupt ? "unexpected" : id,
        }),
        ...((proof === "complete" || proof === "date") && {
          "X-Landform-HLS-Date": (last ? now : now - 1) + "-01-01",
        }),
      },
    });
  });
  const load = () => loadCrop("hls", frame, signal());
  const pair = async () => compareMaps("hls", ...(await load()).frames);
  assert.match(await pair(), /visual comparison only.*native/i);
  clear = 16;
  missing = 1000;
  assert.ok((await load()).frames.every((f) => f.grid.values.every((n) => n === null)));
  missing = undefined;
  size = 1;
  assert.match(await pair(), /visual comparison only/i);
  size = 2;
  clear = 3;
  assert.equal((await load()).frames[0].grid.values.filter((n) => n !== null).length, 12);
  clear = 4;
  assert.match(await pair(), /visual comparison only/i);
  proof = "legacy";
  const legacy = await load();
  assert.equal(legacy.frames.length, 2);
  assert.equal(legacy.frames[1].grid.values[0], 0.5);
  assert.ok(legacy.series.filter((s) => s.unit !== "%").every((s) => s.values.every((n) => n === null)));
  assert.match(compareMaps("hls", ...legacy.frames), /Visual comparison only/);
  const atlas = {
    ...defaultsAtlas(false),
    id: "hls",
    lens: "field",
    visible: ["hls"],
    layers: { hls: legacy },
    origin: { hls: "live" },
    index: 1,
  };
  const v = {
    atlas,
    demo: true,
    site: frame,
    probe: [10, 10],
    maps: {},
    edits: { marks: [] },
    u: { factor: () => 1, symbol: (unit) => unit, format: String },
  };
  for (atlas.pin of [-1, 0]) {
    const panel = atlasPanel(v, []);
    assert.doesNotMatch(panel, /Probe NDVI|pa-sample/);
    assert.match(panel, atlas.pin < 0 ? /Probe · Visual only/ : /Left · Visual only.*Right · Visual only/);
    assert.match(atlasCaption(v), /Probe · Visual only/);
  }
  atlas.id = "cdl";
  assert.match(atlasCaption(v), /Probe · Visual only/);
  for (proof of ["scene", "date"]) await assert.rejects(load());
  proof = "complete";
  corrupt = true;
  await assert.rejects(load());
  corrupt = false;
  wrongDate = true;
  await assert.rejects(load());
});
