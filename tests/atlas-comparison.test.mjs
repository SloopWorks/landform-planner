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
function crop(values, bands = 1, offset = 0, missing, size = 4, anchor = 0) {
  return writeArrayBuffer(values, {
    ...(missing === undefined ? {} : { GDAL_NODATA: String(missing) + "\0" }),
    width: size,
    height: size,
    SamplesPerPixel: bands,
    BitsPerSample: Array(bands).fill(bands > 1 ? 16 : 8),
    SampleFormat: Array(bands).fill(1),
    PhotometricInterpretation: 1,
    ModelPixelScale: [0.004 / size, 0.004 / size, 0],
    ModelTiepoint: [anchor, 0, 0, -80 + offset, 36, 0],
    GTRasterTypeGeoKey: 1,
    GTModelTypeGeoKey: 2,
    GeographicTypeGeoKey: 4326,
  });
}
test("Annual NLCD compares only registered common samples and names a mapped transition", async (t) => {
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
  assert.match(report, /12 of 16/);
  assert.match(report, /3 changed class/);
  assert.match(report, /12 distinct delivered pixels/);
  assert.match(compareMaps("nlcd", left, right, [0, 0, 394, 197]), /7 of 8.*3 changed class/);
  assert.match(compareMaps("nlcd", left, right, [49.25, 147.75, 394, 246.25]), /4 of 4.*0 changed class/);
  assert.match(compareMaps("nlcd", left, right, [0, 0, 40, 40]), /no sample centers/i);
  assert.match(compareMaps("nlcd", left, right, [0, 0, NaN, 40]), /invalid area/i);
  assert.match(report, /Deciduous forest → Pasture or hay/);
  assert.match(compareMaps("nlcd", right, left), /Pasture or hay → Deciduous forest/);
  assert.match(compareMaps("nlcd", left, left), /different dates/);
  assert.match(compareMaps("nlcd", left, structuredClone(right)), /visual/i);
  right.grid.left += 98.5;
  assert.match(compareMaps("nlcd", left, right), /registration/i);
  clear = 6;
  assert.match(compareMaps("nlcd", ...(await later()).frames), /5 of 16.*too few/i);
  clear = 16;
  for (release of ["1.1", ""]) assert.match(compareMaps("nlcd", ...(await later()).frames), /release/i);
  anchor = 1;
  await assert.rejects(later(), /grid/);
  anchor = 0;
  offset = 0.001;
  await assert.rejects(later(), /grid/);
});

test("Annual NLCD counts a repeated delivered map pixel only once", async (t) => {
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
  assert.match(
    compareMaps("nlcd", ...layer.frames),
    /16 of 16.*4 distinct delivered pixels.*1 changed class \(25\.0%\).*native cell support is unknown/i,
  );
  assert.match(compareMaps("nlcd", ...layer.frames, [0, 0, 197, 197]), /4 of 4.*too few distinct/i);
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
