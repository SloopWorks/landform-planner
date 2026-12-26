import assert from "node:assert/strict";
import test from "node:test";
import { unzipSync, strFromU8 } from "fflate";
import { fromArrayBuffer } from "geotiff";
import { terrainArchive } from "../landscape/terrain-export.ts";
import { buildTerrainModel } from "../landscape/terrain-model.ts";

const site = {
  name: "Field",
  dataset: {
    width: 30,
    height: 20,
    spacing: 1,
    extent: [100, 200, 130, 220],
    units: "US survey foot",
    verticalDatum: "NAVD88",
    crs: "EPSG:6543",
  },
  boundary: [
    [2, 3],
    [23, 3],
    [23, 18],
    [2, 18],
  ],
};
const terrain = await buildTerrainModel(
  site,
  (x, y) => (x === 12.5 && y === 12.5 ? NaN : x + y),
  new AbortController().signal,
);
const frame = { left: 3, top: 4, width: 8, height: 6, columns: 4, rows: 2 };
const online = {
  kind: "file",
  source: "Image window",
  report: { engine: "Codex", model: "example", digest: "a".repeat(64), created: "2026-01-02T00:00:00Z" },
  refined: {
    summary: "Test",
    trainedCodes: [10, 40],
    trainingPixels: 20,
    classes: { ...frame, values: Uint8Array.of(10, 40, 0, 10, 40, 0, 0, 10) },
    agreement: { ...frame, values: Float32Array.of(1, 0.8, 0.4, 0.95, 1, NaN, 0, 0.81) },
  },
};
async function read(field, data) {
  const blob = await terrainArchive(field, data);
  assert.equal(blob.type, "application/zip");
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  const info = JSON.parse(strFromU8(files["metadata.json"]));
  const image = async (name) => (await fromArrayBuffer(files[name + ".tif"].slice().buffer)).getImage();
  return { files, info, image };
}
test("GIS package preserves the DEM crop, CRS, terrain values, masks and focused image registration", async () => {
  const { files, info, image } = await read(site, { terrain, online });
  assert.equal(Object.keys(files).length, 12);
  assert.equal(info.coordinates.units, "US survey foot");
  assert.equal(info.elevation.verticalDatum, "NAVD88");
  assert.equal(info.image.digest, online.report.digest);
  assert.equal(info.image.coverNames[10], "Tree cover");
  assert.equal(info.terrain.landforms[1], "Valley bottom");
  assert.equal(info.files["areaFt2.tif"].unit, "ft²");
  for (const filename of Object.keys(info.files)) {
    const name = filename.slice(0, -4),
      tiff = await image(name);
    const band = terrain[name] ?? online.refined[name];
    assert.equal(tiff.getGeoKeys().ProjectedCSTypeGeoKey, 6543);
    assert.equal(tiff.getGeoKeys().GTRasterTypeGeoKey, 1);
    assert.deepEqual(tiff.getBoundingBox(), terrain[name] ? [102, 202, 123, 217] : [103, 210, 111, 216]);
    assert.deepEqual((await tiff.readRasters())[0], band.values);
    assert.equal(tiff.getGDALNoData(), band.values instanceof Uint8Array ? 0 : NaN);
  }
  assert.deepEqual(info.files["agreement.tif"].geoTransform, [103, 2, 0, 216, 0, -3]);
});
test("live frames convert local feet to UTM meters and leave unknown vertical datum unset", async () => {
  const dataset = {
    live: true,
    referenceFrame: [500000, 4200000, 500030, 4200020],
    width: 30 / 0.3048,
    height: 20 / 0.3048,
    spacing: 1 / 0.3048,
    crs: "EPSG:32617",
    source: { name: "DEM", date: "2020" },
  };
  const { image, info } = await read({ ...site, dataset }, { online });
  const tiff = await image("classes");
  assert.equal(tiff.getGeoKeys().ProjectedCSTypeGeoKey, 32617);
  assert.equal(tiff.getGeoKeys().VerticalCSTypeGeoKey, undefined);
  assert.deepEqual(tiff.getBoundingBox(), [
    500000 + 3 * 0.3048,
    4200020 - 10 * 0.3048,
    500000 + 11 * 0.3048,
    4200020 - 4 * 0.3048,
  ]);
  assert.equal(info.coordinates.units, "m");
  assert.equal(info.elevation.verticalDatum, null);
  assert.equal(info.terrain, undefined);
});
test("local ASCII frames keep their source extent without a fabricated WGS84 projection", async () => {
  const dataset = { width: 30, height: 20, spacing: 1, localImport: true, extent: [-5, 0, 25, 20] };
  const { image, info } = await read({ ...site, dataset }, { terrain });
  const tiff = await image("partial");
  assert.equal(info.coordinates.epsg, null);
  assert.equal(info.image, undefined);
  assert.equal(tiff.getGeoKeys().GeographicTypeGeoKey, undefined);
  assert.equal(tiff.getGeoKeys().ProjectedCSTypeGeoKey, 32767);
  assert.deepEqual(tiff.getBoundingBox(), [-3, 2, 18, 17]);
  assert.equal(tiff.getGDALNoData(), NaN);
});
test("reject empty, oversized or invalid grid exports", async () => {
  await assert.rejects(terrainArchive(site, {}), /No terrain/);
  const bad = {
    ...online,
    refined: { ...online.refined, classes: { ...online.refined.classes, columns: 5000 } },
  };
  await assert.rejects(terrainArchive(site, { online: bad }), /oversized/);
  await assert.rejects(
    terrainArchive({ ...site, dataset: { ...site.dataset, extent: [1, 1, 1, 2] } }, { terrain }),
    /Invalid source/,
  );
});
