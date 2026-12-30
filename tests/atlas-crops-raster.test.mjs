import assert from "node:assert/strict";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import { compareMaps } from "../landscape/atlas-comparison.ts";
import { layout, raster } from "../landscape/atlas-crops-raster.ts";
import { loadCrop } from "../landscape/atlas-crops.ts";

const study = {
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
const plan = layout(study, 30);
const matrix = [0.001, 0, 0, -80, 0, -0.001, 0, 36, 0, 0, 0, 0, 0, 0, 0, 1];
const short = (id, value) => [id, 0, 1, value];
const double = (id, offset = 0) => [id, 34736, 1, offset];
const keys = [short(1024, 2), short(1025, 1), short(2048, 4326)];

// Supply the raw directory. Some of these keys (including epoch) have no writer alias.
function crop({ directory = keys, extra = [], bands = 1, values, ...tags } = {}) {
  const all = [...directory, ...extra];
  return writeArrayBuffer(values ?? new Uint8Array(16).fill(41), {
    width: 4,
    height: 4,
    BitsPerSample: Array(bands).fill(8),
    SampleFormat: Array(bands).fill(1),
    SamplesPerPixel: bands,
    PhotometricInterpretation: bands === 3 ? 2 : 1,
    GeographicTypeGeoKey: 4326,
    GeoKeyDirectory: [1, 1, 1, all.length, ...all.flat()],
    ...(!tags.ModelTransformation && {
      ModelPixelScale: [0.001, 0.001, 0],
      ModelTiepoint: [0, 0, 0, -80, 36, 0],
    }),
    ...tags,
  });
}

function image(data, year = 2020) {
  return new Response(data, {
    headers: {
      "Content-Type": "image/tiff",
      "X-Landform-Annual-Year": String(year),
      "X-Landform-Annual-Item": String(year - 1980),
      "X-Landform-Annual-Release": "1.0",
    },
  });
}

test("geographic crops require an unambiguous WGS 84 degree grid before registration", async (t) => {
  let data;
  t.mock.method(globalThis, "fetch", async () => image(data));
  const read = () => raster("nlcd/2020", plan, new AbortController().signal);
  const good = {
    Orientation: 1,
    GeoAsciiParams: "WGS 84|",
    extra: [
      [2049, 34737, 7, 0],
      short(2050, 6326),
      short(2051, 8901),
      short(2052, 9001),
      double(2053),
      short(2054, 9102),
      double(2055, 1),
      short(2056, 7030),
      double(2057, 2),
      double(2058, 3),
      double(2059, 4),
      double(2061, 5),
    ],
    GeoDoubleParams: [1, Math.PI / 180, 6378137, 6356752.314245, 298.257223563, 0],
  };
  data = crop(good);
  assert.deepEqual((await read()).values, Array(16).fill(41));
  for (const bad of [
    { extra: [short(2050, 6269)] }, // NAD83 under a WGS 84 code
    { extra: [short(2050, 32767)] },
    { extra: [[2049, 34737, 20, 0]], GeoAsciiParams: "WGS 84|" },
    { extra: [short(2060, 9101)] },
    { extra: [short(6000, 1)] },
    { extra: [short(2051, 8903)] },
    { extra: [short(2052, 9003)] },
    { extra: [short(2054, 9101)] },
    { extra: [short(2056, 7019)] },
    { extra: [short(3072, 32617)] },
    { extra: [short(3076, 9001)] },
    { extra: [short(2048, 4326)] },
    { extra: [short(5120, 2020)] },
    { extra: [double(5120)], GeoDoubleParams: [1800] },
    { extra: [double(5120)], GeoDoubleParams: [NaN] },
    { extra: [double(5120, 1)], GeoDoubleParams: [2020] },
    { extra: [double(2053)], GeoDoubleParams: [0.3048] },
    { extra: [double(2055)], GeoDoubleParams: [1] },
    { extra: [double(2057)], GeoDoubleParams: [6371000] },
    { extra: [double(2059)], GeoDoubleParams: [298.257222101] },
    { extra: [double(2061)], GeoDoubleParams: [2] },
    { extra: [double(2062)], GeoDoubleParams: [1] },
    { directory: [short(1024, 1), ...keys.slice(1)] },
    { directory: [keys[0], short(1025, 0), keys[2]] },
    { directory: [keys[0], short(1025, 2), keys[2]] },
    { directory: [keys[0], keys[2]] },
    { directory: [keys[0], keys[1], short(2048, 4269)] },
  ]) {
    data = crop(bad);
    await assert.rejects(read(), /grid/, JSON.stringify(bad));
  }
});

test("geographic transforms require north-up outer edges and top-left orientation", async (t) => {
  let data;
  t.mock.method(globalThis, "fetch", async () => image(data));
  const read = () => raster("nlcd/2020", plan, new AbortController().signal);
  for (const bad of [
    { Orientation: 2 },
    { Orientation: 6 },
    { ModelTiepoint: [0, 0, 0, 36, -80, 0] },
    { ModelTiepoint: [0, 0, 0, -80, 36, NaN] },
    { ModelPixelScale: [0.001, 0.001, NaN] },
    { ModelPixelScale: [0.001000003, 0.001, 0] },
    { ModelTransformation: matrix, ModelPixelScale: [0.001, 0.001, 0] },
    { ModelTransformation: matrix.with(2, 1) },
    { ModelTransformation: matrix.with(5, 0.001).with(7, 35.996) },
  ]) {
    data = crop(bad);
    await assert.rejects(read(), /grid/, JSON.stringify(bad));
  }
  const values = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
  data = crop({ ModelTransformation: matrix, values });
  assert.deepEqual((await read()).values, [...values]);
});

test("geographic samples honor the half-open pixel edges without clamping uncovered centers", async (t) => {
  const values = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
  t.mock.method(globalThis, "fetch", async () => image(crop({ values })));
  const points = [
    [-80, 36],
    [-79.999, 36],
    [-80, 35.999],
    [-79.998, 35.998],
    [-79.996, 36],
    [-80, 35.996],
    [-80.00000001, 36],
    [-80, 36.00000001],
    [-79.99800000000002, 35.998000000000005],
    [-79.99600000000001, 35.99600000000001],
  ];
  const positions = Float64Array.from(points.flat());
  const indices = points.map((_, i) => i);
  const result = await raster("nlcd/2020", { ...plan, positions, indices }, new AbortController().signal);
  assert.deepEqual(result.values, [1, 2, 5, 11, null, null, null, null, 6, 16]);
});

test("a verified year and release cannot promote a conflicting second grid to an annual comparison", async (t) => {
  let tags;
  t.mock.method(globalThis, "fetch", async (path) => {
    const year = Number(/nlcd\/(\d+)/.exec(path)[1]);
    return image(crop(tags), year);
  });
  const signal = new AbortController().signal;
  const previous = await loadCrop("nlcd", study, signal, { year: 2020 });
  for (tags of [{ extra: [short(2050, 6269)] }, { Orientation: 4 }]) {
    await assert.rejects(loadCrop("nlcd", study, signal, { year: 2021, previous }), /grid/);
    assert.deepEqual(
      previous.frames.map((frame) => frame.date),
      ["2020"],
    );
  }
});

test("annual comparison keeps coordinate epochs local and requires agreement across both areas", async (t) => {
  let epoch;
  t.mock.method(globalThis, "fetch", async (path) => {
    const year = Number(/nlcd\/(\d+)/.exec(path)[1]);
    const values = new Uint8Array(16).fill(year === 2020 ? 41 : 81);
    return image(
      crop({
        values,
        ...(epoch !== undefined && { extra: [double(5120)], GeoDoubleParams: [epoch] }),
      }),
      year,
    );
  });
  async function annual(year, previous, coordinateEpoch) {
    epoch = coordinateEpoch;
    return loadCrop("nlcd", study, new AbortController().signal, { year, previous });
  }
  const first = await annual(2020, undefined, 2018.5);
  for (const value of [2018.5, 2018, undefined]) {
    const { frames } = await annual(2021, first, value);
    assert.doesNotMatch(JSON.stringify(frames), /2018\.5|epoch/i);
    for (const region of [undefined, [0, 0, 197, 197]]) {
      const result = compareMaps("nlcd", ...frames, region);
      if (value === 2018.5) {
        assert.match(result, region ? /4 of 4 selected samples/ : /16 of 16 study samples/);
        assert.match(result, /visual comparison only.*native/i);
        assert.doesNotMatch(result, /changed class|%|→/i);
      } else assert.match(result, /visual comparison only.*epoch/i);
    }
  }
});

// geotiff.js writes big-endian classic TIFFs and always terminates ASCII tags.
// Edit the fixture directory to exercise legacy and conflicting encodings.
function editTag(data, id, edit) {
  const view = new DataView(data);
  const start = view.getUint32(4);
  for (let i = 0; i < view.getUint16(start); i++) {
    const pos = start + 2 + i * 12;
    if (view.getUint16(pos) === id) return edit(view, pos);
  }
  assert.fail("Missing TIFF tag " + id);
}

test("duplicate TIFF tags fail registration and legacy unterminated NoData keeps its last digit", async (t) => {
  let data = crop({ Orientation: 1 });
  t.mock.method(globalThis, "fetch", async () => image(data));
  const read = () => raster("nlcd/2020", plan, new AbortController().signal);
  editTag(data, 305, (view, pos) => view.setUint16(pos, 274));
  await assert.rejects(read(), /grid/);
  data = crop({ GDAL_NODATA: "41" });
  editTag(data, 42113, (view, pos) => view.setUint32(pos + 4, 2));
  assert.deepEqual((await read()).values, Array(16).fill(null));
});

test("OPERA masks the complete RGB NoData tuple before classifying exact palette colors", async (t) => {
  const white = [255, 255, 255],
    blue = [0, 0, 255],
    green = [0, 255, 0],
    black = [0, 0, 0];
  const values = Uint8Array.from(Array(4).fill([white, blue, green, black]).flat(2));
  const date = "2025-01-08";
  let data;
  t.mock.method(globalThis, "fetch", async (path) =>
    path.includes("/radar?") ? Response.json([date]) : image(data),
  );
  const load = () => loadCrop("opera", study, new AbortController().signal);
  for (const fill of ["255", "0", undefined]) {
    data = crop({ bands: 3, values, ...(fill && { GDAL_NODATA: fill }) });
    const [map] = (await load()).frames;
    const land = fill === "255" ? null : 0;
    assert.deepEqual(map.grid.values, Array(4).fill([land, 1, 3, null]).flat());
    assert.equal(
      map.summary,
      "8 water or inundated vegetation samples out of " + (land === null ? 8 : 12) + " mapped",
    );
  }
  data = crop({ bands: 3, values: new Uint8Array(48).fill(255), GDAL_NODATA: "255" });
  assert.equal((await load()).empty, true);
  for (const tags of [{ GDAL_NODATA: "0xff" }, { GDAL_NODATA: "255.5" }, { PhotometricInterpretation: 1 }]) {
    data = crop({ bands: 3, values, ...tags });
    await assert.rejects(raster("opera/" + date, plan, new AbortController().signal), /Unexpected satellite/);
  }
});
