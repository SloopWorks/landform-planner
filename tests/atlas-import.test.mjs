import assert from "node:assert/strict";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import proj4 from "proj4";
import { importAtlas, importGuide, importIds } from "../landscape/atlas-import.ts";

const frame = {
  left: 0,
  top: 0,
  width: 400,
  height: 400,
  boundary: [
    [0, 0],
    [400, 0],
    [400, 400],
    [0, 400],
  ],
  toGeo: (x, y) => [-80 + x / 100000, 36 - y / 100000],
  toLocal: (lon, lat) => [(lon + 80) * 100000, (36 - lat) * 100000],
};
const signal = new AbortController().signal;
const load = (id, value, name = "local.csv", study = frame) =>
  importAtlas(id, new File([value], name), study, signal);
const geodata = (features, props = {}) => JSON.stringify({ type: "FeatureCollection", features, ...props });
const feature = (type, coordinates, properties = {}) => ({
  type: "Feature",
  properties,
  geometry: { type, coordinates },
});
function tiff(values, extra = {}) {
  return writeArrayBuffer(values, {
    width: 4,
    height: 4,
    ModelPixelScale: [0.001, 0.001, 0],
    ModelTiepoint: [0, 0, 0, -80, 36, 0],
    GTRasterTypeGeoKey: 1,
    GeographicTypeGeoKey: 4326,
    GDAL_NODATA: "255",
    ...extra,
  });
}

test("local time series keep dated zero, blank values and gaps distinct without a network request", async (t) => {
  t.mock.method(globalThis, "fetch", () => {
    throw Error("Unexpected network request.");
  });
  assert.equal(importIds.length, 8);
  for (const id of importIds) assert.ok(importGuide(id).includes("CSV"));
  const layer = await load(
    "ebird",
    'date,value,label,unit\r\n2023-03-01,0,"Sparrow, field",index\r\n2023-01-01,2,"Sparrow, field",index\r\n2023-02-01,,"Sparrow, field",index\r\n2023-03-01,1,Robin,index',
  );
  assert.equal(layer.scope, "regional");
  assert.equal(layer.features, undefined);
  assert.equal(layer.frames, undefined);
  assert.deepEqual(layer.series[0], {
    label: "Sparrow, field",
    unit: "index",
    dates: ["2023-01-01", "2023-02-01", "2023-03-01"],
    values: [2, null, 0],
  });
  assert.deepEqual(layer.series[1].values, [null, null, 1]);
  assert.equal(layer.date, "2023-01-01 – 2023-03-01");
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});

test("coarse or sensitive products cannot produce field geometry and reject location columns", async () => {
  for (const id of ["ebird", "smap"]) {
    await assert.rejects(load(id, "date,value,latitude,longitude\n2023,1,35,-80"), /location/);
    await assert.rejects(load(id, "{}", "location.geojson"), /Regional/);
    await assert.rejects(load(id, "binary", "2026.tif"), /Regional/);
  }
});
test("refuses misleading rows, inconsistent units, date errors and oversized inputs", async () => {
  for (const bad of [
    "date,value\n2025-02-29,2",
    "date,value\n2023,2\n2023,3",
    "date,value\n2023,NaN",
    "date,value\n2023,",
    "date,value,unit\n2021,1,mm\n2022,3,in",
    "date,value,label\n2023,12,<script>",
    'date,value,label\n2023,1,"bad',
  ]) {
    await assert.rejects(load("openet", bad));
  }
  await assert.rejects(load("openet", "x".repeat(1024 * 1024 + 1)), /MiB/);
  await assert.rejects(
    importAtlas("openet", new File(["date,value\n2023,1"], "et.csv"), frame, AbortSignal.abort()),
    { name: "AbortError" },
  );
  await assert.rejects(load("constructor", "date,value\n2023,1"), /supported/);
});
test("dated basin GeoJSON is clipped, grouped by date and strips unneeded attributes", async () => {
  const outer = [
    [-30, -30],
    [430, -30],
    [430, 430],
    [-30, 430],
    [-30, -30],
  ].map((p) => frame.toGeo(...p));
  const hole = [
    [10, 10],
    [10, 110],
    [110, 110],
    [110, 10],
    [10, 10],
  ].map((p) => frame.toGeo(...p));
  const interested = geodata(
    [
      feature("Polygon", [outer, hole], {
        date: "2025",
        label: "Basin",
        owner: "Private",
        value: 0,
        unit: "code",
        color: "#283A4B",
      }),
      feature("Point", frame.toGeo(200, 350), { label: "Outlet", date: "2024-03" }),
      feature("Point", frame.toGeo(750, 750), { label: "Other", date: "2025" }),
    ],
    { credit: "Study team" },
  );
  const layer = await load("streamstats", interested, "basins.geojson");
  assert.deepEqual(
    layer.frames.map((f) => f.date),
    ["2024-03", "2025"],
  );
  assert.equal(layer.features.length, 1);
  assert.equal(layer.features[0].paths.length, 2);
  assert.equal(layer.features[0].properties.value, 0);
  assert.ok(Math.abs(layer.features[0].properties.acres - 150000 / 43560) < 0.000001);
  assert.doesNotMatch(JSON.stringify(layer), /Private|Other/);
  assert.equal(layer.frames[0].features[0].kind, "point");
  assert.match(layer.credit, /Study team/);
  assert.equal(layer.legend[0].color, "#283A4B");
});
test("invalid GeoJSON fails clearly, including an unsupported CRS and unclosed or misplaced geometry", async () => {
  for (const bad of [
    geodata([feature("Point", [0, 0])]),
    geodata([feature("Point", [-300, 0])]),
    geodata([feature("Point", [-80, 36])], { crs: { code: 3857 } }),
    geodata([
      feature("Polygon", [
        [
          [-80, 36],
          [-80, 35],
          [-79, 35],
          [-79, 36],
        ],
      ]),
    ]),
    geodata([feature("LineString", Array(8001).fill([-80, 36]))]),
    geodata([
      feature(
        "LineString",
        [
          [-80, 36],
          [-79, 36],
        ],
        { color: "url(x)" },
      ),
    ]),
  ])
    await assert.rejects(load("streamstats", bad, "basin_2025.json"));
});
test("Dynamic World keeps zero as water, omits NoData and masks to the study", async () => {
  const input = tiff(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 0, 0, 0, 0, 0, 255, 0]));
  const layer = await load("dynamic", input, "landcover_2024-04-15.tif");
  assert.equal(layer.date, "2024-04-15");
  const grid = layer.frames[0].grid;
  assert.equal(grid.legend.length, 9);
  assert.equal(grid.legend[0].label, "Water");
  assert.deepEqual(grid.values, [0, 1, 2, 3, 4, 5, 6, 7, 8, 0, 0, 0, 0, 0, null, 0]);
  const clipped = await load("dynamic", input, "2024.tif", {
    ...frame,
    boundary: [
      [0, 0],
      [400, 0],
      [0, 400],
    ],
  });
  assert.equal(clipped.frames[0].grid.values[15], null);
  assert.equal(clipped.frames[0].grid.values[0], 0);
});
test("UTM projected GeoTIFF preserves north-south row order and binary WorldCereal codes", async () => {
  const converter = proj4("EPSG:4326", "+proj=utm +zone=17 +datum=WGS84 +units=m +no_defs");
  const [west, north] = converter.forward([-80, 36]);
  const projected = {
    ...frame,
    toGeo: (x, y) => converter.inverse([west + x * 0.3048, north - y * 0.3048]),
    toLocal: (lon, lat) => {
      const [x, y] = converter.forward([lon, lat]);
      return [(x - west) / 0.3048, (north - y) / 0.3048];
    },
  };
  const raster = tiff(new Uint8Array([100, 100, 0, 0, 100, 0, 0, 100, 100, 0, 0, 100, 0, 0, 100, 100]), {
    ModelTiepoint: [0, 0, 0, west, north, 0],
    ModelPixelScale: [30.48, 30.48, 0],
    GTModelTypeGeoKey: 1,
    ProjectedCSTypeGeoKey: 32617,
  });
  const grid = (await load("worldcereal", raster, "maize_2021.tiff", projected)).frames[0].grid;
  assert.deepEqual(grid.values.slice(0, 4), [100, 100, 0, 0]);
  assert.deepEqual(grid.values.slice(-4), [0, 0, 100, 100]);
  assert.deepEqual(
    grid.legend.map((c) => c.value),
    [0, 100],
  );
  await assert.rejects(load("gap", raster, "habitat_2021.tiff", projected), /class/);
});
test("TreeMap codes remain discrete, OpenET depth is continuous, missing dates and unknown grids fail", async () => {
  const raster = tiff(new Uint8Array(16).fill(12));
  assert.equal(
    (await load("treemap", raster, "plots_2022.tif")).frames[0].grid.legend[0].label,
    "Plot code 12",
  );
  const et = (await load("openet", raster, "ET_2026-04.tif")).frames[0].grid;
  assert.equal(et.unit, "mm");
  assert.equal(et.ramp, true);
  await assert.rejects(load("openet", raster, "ET.tif"), /date/);
  await assert.rejects(
    load("openet", tiff(new Uint8Array(16), { GeographicTypeGeoKey: 32767 }), "ET_2026.tif"),
    /WGS84/,
  );
  await assert.rejects(
    load("openet", tiff(new Uint8Array(16), { ModelTiepoint: [0, 0, 0, 0, 0, 0] }), "ET_2025.tif"),
    /overlap/,
  );
});

test("Washington North survey feet register with the same projection used by field exports", async () => {
  const { transform } = await import("../field-io.mjs");
  // Independent PROJ cs2cs result for a synthetic round longitude and latitude.
  const west = 1599613.4112785,
    north = 364813.7194783;
  const nativeSpan = (400 * 0.3048) / (1200 / 3937);
  const axes = transform({
    dataset: { crs: "EPSG:6597", width: 400, extent: [west, north - nativeSpan, west + nativeSpan, north] },
  });
  assert.ok(Math.hypot(...axes.toLocal(-121, 48)) < 0.001);
  const cells = [100, 100, 0, 0, 100, 0, 0, 100, 100, 0, 0, 100, 0, 0, 100, 100];
  const raster = tiff(new Uint8Array(cells), {
    ModelTiepoint: [0, 0, 0, west, north, 0],
    ModelPixelScale: [nativeSpan / 4, nativeSpan / 4, 0],
    GTModelTypeGeoKey: 1,
    ProjectedCSTypeGeoKey: 6597,
  });
  const grid = (await load("worldcereal", raster, "maize_2021.tiff", { ...frame, ...axes })).frames[0].grid;
  assert.deepEqual(grid.values, cells);
});
