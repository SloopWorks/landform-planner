import test from "node:test";
import assert from "node:assert/strict";
import { writeArrayBuffer } from "geotiff";
import { loadCrop } from "../landscape/atlas-crops.ts";
import { compareMaps } from "../landscape/atlas-comparison.ts";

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

test("HLS pairs registered, dated S30 observations and withholds seasonal, masked and uncertain changes", async (t) => {
  const now = new Date().getUTCFullYear();
  let month = 1,
    tile = "T17SNA",
    size = 4,
    clear = 12,
    missing,
    proof = "complete",
    corrupt = false,
    wrongDate = false;
  t.mock.method(globalThis, "fetch", async (path) => {
    if (path.includes("/scenes/")) {
      const year = +/scenes\/(\d+)/.exec(path)[1];
      const feb = year !== now && month === 2;
      return Response.json([
        {
          date: year + (feb || wrongDate ? "-02-01" : "-01-01"),
          id:
            "HLS.S30." +
            (year === now ? tile : "T17SNA") +
            "." +
            year +
            (feb ? "032" : "001") +
            "T123401.v2.0",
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
          "X-Landform-HLS-Date": (last ? now : now - 1) + (!last && month === 2 ? "-02-01" : "-01-01"),
        }),
      },
    });
  });
  const load = () => loadCrop("hls", frame, signal());
  const pair = async () => compareMaps("hls", ...(await load()).frames);
  assert.match(await pair(), /12 of 16.*\+0\.500 NDVI/);
  month = 2;
  assert.match(await pair(), /month/i);
  month = 1;
  tile = "T17SNB";
  assert.match(await pair(), /tile/i);
  tile = "T17SNA";
  clear = 3;
  assert.match(await pair(), /3 of 16.*too few/i);
  clear = 16;
  missing = 1000;
  assert.match(await pair(), /0 of 16.*too few/i);
  missing = undefined;
  size = 1;
  assert.match(await pair(), /16 of 16.*too few distinct map pixels/i);
  size = 2;
  clear = 3;
  assert.match(await pair(), /12 of 16.*too few distinct map pixels/i);
  clear = 4;
  assert.match(await pair(), /16 of 16.*\+0\.500 NDVI/);
  proof = "legacy";
  const legacy = await load();
  assert.equal(legacy.frames.length, 2);
  assert.equal(legacy.frames[1].grid.values[0], 0.5);
  assert.match(compareMaps("hls", ...legacy.frames), /Visual comparison only/);
  for (proof of ["scene", "date"]) await assert.rejects(load());
  proof = "complete";
  corrupt = true;
  await assert.rejects(load());
  corrupt = false;
  wrongDate = true;
  await assert.rejects(load());
});
