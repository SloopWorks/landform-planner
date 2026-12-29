import assert from "node:assert/strict";
import test from "node:test";
import { fromArrayBuffer, writeArrayBuffer } from "geotiff";
import proj4 from "proj4";
import { coverage } from "../assets/provider-regions.mjs";
import {
  coversImageryFrame,
  coversImageryRegion,
  imageryAffine,
  imageryCheckpoints,
  imageryRegionPoint,
  intersectsImagery,
  validateImageryGrid,
} from "../shared/evidence/imagery-grid.ts";

const frame = {
  epsg: 32617, west: 557000, south: 4002000, east: 557512, north: 4002512, columns: 512, rows: 512,
};

function around(point, halfWidth = 256, halfHeight = halfWidth, zone = 1 + Math.floor((point[0] + 180) / 6)) {
  const epsg = (point[1] < 0 ? 32700 : 32600) + zone;
  const [x, y] = proj4("EPSG:4326", "EPSG:" + epsg, point);
  return { ...frame, epsg, west: x - halfWidth, east: x + halfWidth, south: y - halfHeight, north: y + halfHeight };
}

const domestic = {
  nc: [-80, 36], ct: [-72.65, 41.75], dc: [-77.03, 38.9], ky: [-84.5, 38],
  or: [-121, 44], in: [-86, 40], ma: [-72, 42.4],
  nh: [-71.55, 43.2], vt: [-72.58, 44.26], "tx-brazos": [-96.32, 30.63], "tx-smith": [-95.3, 32.35],
};

test("regional dispatch uses the entire projected window, independently of any supplied pin", () => {
  for (const region of ["nc", "us", "conus"]) assert.ok(coversImageryRegion(region, frame));
  for (const [region, p] of Object.entries(domestic)) {
    const crop = { ...around(p, 465), lon: 0, lat: 0 };
    assert.ok(imageryRegionPoint(region, p), region);
    assert.ok(coversImageryRegion(region, crop), region);
    assert.ok(coversImageryRegion("conus", crop), region);
    assert.ok(coversImageryRegion("us", crop), region);
    for (const other of Object.keys(domestic).filter((r) => r !== region))
      assert.equal(coversImageryRegion(other, crop), false, other);
  }
  const crossing = around([-77.03, 38.9], 12000);
  assert.equal(coversImageryRegion("dc", crossing), false);
  assert.equal(coversImageryRegion("nc", { ...around([-80, 37]), lon: -80, lat: 36 }), false);
  assert.equal(imageryRegionPoint("nc", [36, -80]), false);
  assert.equal(imageryRegionPoint("us", [182, 53]), false);
  assert.equal(imageryRegionPoint("unknown", [-80, 36]), false);
  for (const delta of [{ epsg: 32717 }, { epsg: 4326 }, { west: NaN }, { west: frame.east },
    { south: -1 }, { rows: 0 }, { columns: 0.5 }, { east: frame.west + 100001 }])
    assert.equal(coversImageryRegion("us", { ...frame, ...delta }), false);
});

const international = {
  "on-drape": [-75.75, 45.3], "on-swoop": [-81.25, 42.99], "on-scoop": [-78.32, 44.3],
  "on-algonquin": [-78.5, 45.6], "on-coop": [-81, 46.5], "on-nwoop": [-89.3, 48.4], "nz-dunedin": [170.5, -45.87],
};

test("Ontario projects and the Dunedin geometry are separate from US dispatch and from each other", () => {
  for (const [region, p] of Object.entries(international)) {
    const window = around(p, 465);
    assert.ok(imageryRegionPoint(region, p), region);
    assert.ok(coversImageryRegion(region, window), region);
    for (const other of ["us", "conus", ...Object.keys(international)]) {
      if (region === other) continue;
      assert.equal(imageryRegionPoint(other, p), false, region + " to " + other);
      assert.equal(coversImageryRegion(other, window), false, region + " to " + other);
    }
    const opposite = window.epsg + (p[1] < 0 ? -100 : 100);
    for (const epsg of [opposite, window.epsg - 1, window.epsg + 1, 3857, 2193])
      assert.equal(coversImageryRegion(region, { ...window, epsg }), false, region + " " + epsg);
  }
  const south = around(international["nz-dunedin"], 465);
  assert.equal(south.epsg, 32759);
  assert.ok(south.south > 4_900_000 && south.north < 5_000_000);
  // Even a fresh projection of the same position in the adjoining zone is unavailable.
  assert.equal(coversImageryRegion("nz-dunedin", around(international["nz-dunedin"], 465, 465, 58)), false);
});

test("uncertain strips, neighboring states and counties, and incomplete windows stay out", () => {
  for (const [region, edge, outside] of [
    ["nh", [-71.6, 42.8], [-71.6, 42.7]],
    ["vt", [-72.8, 42.8], [-72.32, 43.65]],
    ["tx-brazos", [-96.35, 30.78], [-96.15, 30.52]],
    ["tx-smith", [-95.3, 32.47], [-95.64, 32.3]],
    ["on-drape", [-76.5, 44.9], [-75.7, 45.5]],
    ["on-swoop", [-81.2, 42.72], [-83, 42.33]],
    ["on-scoop", [-79.8, 44.3], [-79.1, 43.3]],
    ["on-algonquin", [-78.62, 45.6], [-78.98, 45.6]],
    ["on-coop", [-81.35, 46.5], [-81, 47.2]],
    ["on-nwoop", [-89.5, 48.4], [-89, 48]],
    ["nz-dunedin", [170.47, -45.87], [170.63, -45.9]],
  ]) {
    assert.equal(imageryRegionPoint(region, edge), false, region);
    assert.equal(coversImageryRegion(region, around(edge)), false, region);
    // Move the center a few metres inside. A larger window around the same center still crosses.
    const interior = domestic[region] ?? international[region];
    const near = edge.map((v, i) => v + Math.sign(interior[i] - v) * 0.0002);
    assert.ok(coversImageryRegion(region, around(near, 4)), region);
    assert.equal(coversImageryRegion(region, around(near)), false, region);
    assert.equal(imageryRegionPoint(region, outside), false, region);
    assert.equal(coversImageryRegion(region, around(outside)), false, region);
  }
  for (const region of ["unknown", "mo", "constructor", "__proto__", null, ["nh"], {}]) {
    assert.equal(imageryRegionPoint(region, [-71.55, 43.2]), false);
    assert.equal(coversImageryRegion(region, around([-71.55, 43.2])), false);
  }
});

test("a concave regional exclusion cuts the south edge despite all four UTM corners passing", () => {
  const box = around([-82.255, 35.23], 29000, 4000);
  for (const x of [box.west, box.east]) for (const y of [box.south, box.north])
    assert.ok(imageryRegionPoint("nc", proj4("EPSG:32617", "EPSG:4326", [x, y])));
  assert.equal(coversImageryRegion("nc", box), false);
  assert.equal(coversImageryRegion("nc", { ...box, south: box.south + 1000 }), true);
});

test("national dispatch includes separate islands and handles both sides of the antimeridian", () => {
  for (const p of [[-156, 20], [-66.5, 18.4], [145, 14], [-150, 62], [179.999, 52], [-179.999, 52]]) {
    assert.ok(imageryRegionPoint("us", p));
    assert.ok(coversImageryRegion("us", around(p)));
    assert.equal(coversImageryRegion("conus", around(p)), false);
  }
  for (const p of [[-71, 54], [10, 35], [-80, 51], [-150, 23], [170, 52]])
    assert.equal(coversImageryRegion("us", around(p)), false);
  // At the central meridian the northern edge reaches farther north than either outer corner.
  const top = around([-99, 48.9495], 48000, 100);
  for (const x of [top.west, top.east])
    assert.ok(imageryRegionPoint("us", proj4("EPSG:32614", "EPSG:4326", [x, top.north])));
  assert.equal(coversImageryRegion("us", top), false);
  assert.equal(coversImageryRegion("us", around([-99, 49.9995], 48000, 100)), false);
});

test("national dispatch declines Canadian and Mexican windows and cross-border crops", () => {
  for (const region of ["us", "conus"]) {
    for (const p of [[-123.1, 49.25], [-110, 49.001], [-79.38, 43.66], [-73.6, 45.5],
      [-71.35, 45.3], [-117, 32.5], [-114.92, 32.7], [-106.5, 31.7], [-100.3, 25.7]]) {
      assert.equal(imageryRegionPoint(region, p), false, String(p));
      assert.equal(coversImageryRegion(region, around(p)), false, String(p));
    }
    const crossing = around([-110, 48.94], 1000, 8000);
    assert.ok(imageryRegionPoint(region, [-110, 48.94]));
    assert.equal(coversImageryRegion(region, crossing), false);
    // The Ontario tip cuts the north edge of a Great Lakes window between its four valid corners.
    const lake = around([-82.65, 41.57], 40000, 8000);
    for (const x of [lake.west, lake.east]) for (const y of [lake.south, lake.north])
      assert.ok(imageryRegionPoint(region, proj4("EPSG:32617", "EPSG:4326", [x, y])));
    assert.equal(coversImageryRegion(region, lake), false);
  }
});

test("US searches omit Canadian border vertices on the mainland, islands and Alaska panhandle", () => {
  for (const [, outer] of coverage.ca) {
    for (const p of outer) {
      if (p[1] <= 50 || p[0] <= -129) assert.equal(imageryRegionPoint("us", p), false, String(p));
    }
  }
});

const point = (x, y) => [frame.west + x, frame.south + y];
const box = (w, s, e, n) => [point(w, s), point(w, n), point(e, n), point(e, s), point(w, s)];

test("projected footprints use positive area, even-odd holes, islands and multipart exteriors", () => {
  const outer = box(-20, -20, 600, 600);
  const hole = box(-5, -5, 555, 555);
  const island = box(40, 60, 41, 61);
  const remote = box(700, 700, 760, 900);
  assert.ok(intersectsImagery(frame, [outer]));
  assert.ok(intersectsImagery(frame, [remote, island]));
  assert.ok(intersectsImagery(frame, [island, hole, outer]));
  assert.equal(intersectsImagery(frame, [outer, hole]), false);
  assert.equal(intersectsImagery(frame, [hole.toReversed(), outer]), false);
  assert.equal(intersectsImagery(frame, [outer, outer]), false);
  assert.ok(intersectsImagery(frame, [box(-5, 40, 600, 40.00001)]));
  assert.ok(intersectsImagery(frame, [box(511.99999, 510, 600, 600)]));
  for (const ring of [box(512, 10, 600, 14), box(512, 512, 600, 600), remote,
    [point(500, 540), point(540, 540), point(540, 500), point(500, 540)]])
    assert.equal(intersectsImagery(frame, [ring]), false);
});

test("invalid geometry cannot qualify a catalog record", () => {
  const ring = box(0, 0, 20, 20);
  for (const bad of [[], [ring.slice(1)], [box(2, 2, 2, 5)], [box(NaN, 2, 3, 4)],
    [[ring[0], ring[2], ring[1], ring[3], ring[0]]], [ring, [[1, 2], null, [3, 4], [1, 2]]],
    [Array(4097).fill(ring[0])]])
    assert.equal(intersectsImagery(frame, bad), false);
});

test("a multi-pin analysis crop must have no unsupported area, including tiny seam gaps and holes", () => {
  const left = [box(-50, -20, 256, 520)], right = [box(256, -2, 600, 600)];
  const outer = box(-10, -10, 530, 530), hole = box(5, 6, 6, 7);
  assert.ok(coversImageryFrame(frame, [left, right]));
  assert.ok(coversImageryFrame(frame, [right, [box(-2, -3, 309, 530)]]));
  assert.ok(coversImageryFrame(frame, [[hole, outer], [hole]]));
  assert.equal(coversImageryFrame(frame, [[hole, outer]]), false);
  assert.equal(coversImageryFrame(frame, [left, [box(256.00001, 0, 512, 512)]]), false);
  assert.equal(coversImageryFrame(frame, [left, right, [box(512, 0, 540, 30)]]), false);
  assert.equal(coversImageryFrame(frame, [[outer], [hole.slice(1)]]), false);
  assert.equal(coversImageryFrame(frame, []), false);
});

const grid = { ...frame, east: frame.west + 8, south: frame.north - 6, columns: 4, rows: 2 };
const affine = { west: grid.west, north: grid.north, dx: 2, dy: -3, cx: grid.west + 1, cy: grid.north - 1.5 };

async function tiff(changes = {}) {
  // The stock writer omits keys 2050 and 5120. Exercise their raw GeoTIFF entries.
  const { GeogGeodeticDatumGeoKey: datum, epoch, ...options } = changes;
  const bytes = writeArrayBuffer(new Uint8Array(8), {
    width: 4, height: 2, GTModelTypeGeoKey: 1, GTRasterTypeGeoKey: 1, ProjectedCSTypeGeoKey: 32617,
    ModelPixelScale: [2, 3, 0], ModelTiepoint: [0, 0, 0, grid.west, grid.north, 0], ...options,
  });
  const image = await (await fromArrayBuffer(bytes)).getImage();
  const tags = image.fileDirectory.actualizedFields;
  const keys = [...tags.get(34735)];
  if (datum !== undefined) keys.push(2050, 0, 1, datum);
  if (epoch !== undefined) {
    keys.push(5120, 34736, 1, 0);
    tags.set(34736, Float64Array.of(epoch));
  }
  keys[3] = keys.length / 4 - 1;
  tags.set(34735, Uint16Array.from(keys));
  return image;
}

test("a southern UTM grid retains its false northing and rejects the northern CRS for the same zone", async () => {
  const south = { ...around(international["nz-dunedin"], 4, 3), columns: 4, rows: 2 };
  const tie = [0, 0, 0, south.west, south.north, 0];
  const image = await tiff({ ProjectedCSTypeGeoKey: 32759, ModelTiepoint: tie });
  assert.deepEqual(validateImageryGrid(image, south), { ...imageryAffine(south), epoch: null, noData: null });
  assert.equal(validateImageryGrid(image, { ...south, epsg: 32659 }), undefined);
  assert.equal(validateImageryGrid(await tiff({ ProjectedCSTypeGeoKey: 32659, ModelTiepoint: tie }), south), undefined);
  const mirrored = [...tie];
  mirrored[4] = 10_000_000 - south.north;
  assert.equal(validateImageryGrid(await tiff({ ProjectedCSTypeGeoKey: 32759, ModelTiepoint: mirrored }), south), undefined);
});

test("a GeoTIFF uses the northwest outer corner, east and south pixel centres, and independent fill metadata", async () => {
  assert.deepEqual(imageryAffine(grid), affine);
  const image = await tiff();
  assert.deepEqual(validateImageryGrid(image, grid), { ...affine, epoch: null, noData: null });
  assert.equal(validateImageryGrid(image, grid, { noData: 0 }), undefined);
  const filled = await tiff({ GDAL_NODATA: "0\0" });
  assert.deepEqual(validateImageryGrid(filled, grid, { noData: 0, epoch: 2020.5, expectedEpoch: 2020.5 }),
    { ...affine, epoch: 2020.5, noData: 0 });
  assert.equal(validateImageryGrid(filled, grid, { noData: null }), undefined);
  for (const text of ["nan\0", "255.7.1\0", " \0", "0x10\0"])
    assert.equal(validateImageryGrid(await tiff({ GDAL_NODATA: text }), grid), undefined);
  for (const options of [{ epoch: NaN }, { epoch: 2024, expectedEpoch: 2023 }, { expectedEpoch: 2023 }])
    assert.equal(validateImageryGrid(image, grid, options), undefined);
  const dated = await tiff({ epoch: 2021.25 });
  assert.equal(validateImageryGrid(dated, grid).epoch, 2021.25);
  assert.equal(validateImageryGrid(dated, grid, { epoch: 2022 }), undefined);
  assert.equal(validateImageryGrid(dated, grid, { expectedEpoch: 2021 }), undefined);
  assert.equal(validateImageryGrid(await tiff({ epoch: NaN }), grid), undefined);
});

test("duplicate projection keys, non-double scales and incompatible custom axes fail closed", async () => {
  for (const entry of [[3072, 0, 1, 32617], [2054, 0, 1, 9101], [2057, 34736, 1, 0], [3077, 34736, 1, 0]]) {
    const image = await tiff();
    const tags = image.fileDirectory.actualizedFields;
    const directory = Uint16Array.from([...tags.get(34735), ...entry]);
    directory[3]++;
    tags.set(34735, directory);
    tags.set(34736, Float64Array.of(0.3048));
    assert.equal(validateImageryGrid(image, grid), undefined, "key " + entry[0]);
  }
  const image = await tiff();
  image.fileDirectory.actualizedFields.set(33550, Uint16Array.of(2, 3, 0));
  assert.equal(validateImageryGrid(image, grid), undefined);
});

test("wrong CRS, units, datum, axis, corner, raster anchor or full-width drift fail registration", async () => {
  const { north, west } = grid;
  for (const delta of [
    { GTModelTypeGeoKey: 2 }, { GTRasterTypeGeoKey: 2 }, { ProjectedCSTypeGeoKey: 32618 },
    { GeographicTypeGeoKey: 4269 }, { GeogGeodeticDatumGeoKey: 6269 }, { ProjLinearUnitsGeoKey: 9003 },
    { ModelTiepoint: [0, 0, 0, north, west, 0] }, { ModelTiepoint: [0, 0, 0, west + 1, north, 0] },
    { ModelTiepoint: [1, 0, 0, west, north, 0] }, { ModelPixelScale: [2, -3, 0] },
    { ModelPixelScale: [2.0005, 3, 0] }, { width: 8 }, { Orientation: 2 },
  ]) assert.equal(validateImageryGrid(await tiff(delta), grid), undefined, JSON.stringify(delta));
  const ok = await tiff({ GeographicTypeGeoKey: 4326, GeogGeodeticDatumGeoKey: 6326, ProjLinearUnitsGeoKey: 9001 });
  assert.ok(validateImageryGrid(ok, grid));
  assert.equal(validateImageryGrid(ok, { ...grid, north: grid.north + 0.01 }), undefined);
});

test("an unrotated matrix must be requested explicitly and cannot override a scale or tie", async () => {
  const image = await tiff();
  const tags = image.fileDirectory.actualizedFields;
  const matrix = Float64Array.from([2, 0, 0, grid.west, 0, -3, 0, grid.north, 0, 0, 0, 0, 0, 0, 0, 1]);
  tags.set(34264, matrix);
  const check = () => validateImageryGrid(image, grid, { allowMatrix: true });
  assert.equal(check(), undefined);
  tags.delete(33550);
  tags.delete(33922);
  assert.equal(validateImageryGrid(image, grid), undefined);
  assert.ok(check());
  for (const index of [1, 2, 4, 6, 12, 13, 14]) {
    matrix[index] = 0.01;
    assert.equal(check(), undefined);
    matrix[index] = 0;
  }
});

const checks = [[20, 20], [490, 20], [490, 490], [20, 490]].map(([x, y], i) => ({
  id: "check-" + i, independent: true, pixel: [x, y], ground: [frame.west + x + 0.5, frame.north - y - 0.5],
}));

test("independent residuals use original centres and all checks, with no fitting or outlier removal", () => {
  assert.deepEqual(imageryCheckpoints(frame, []),
    { registration: "grid", checkpoints: 0, residualM: null, maximumM: null });
  assert.deepEqual(imageryCheckpoints(frame, checks),
    { registration: "checked", checkpoints: 4, residualM: 0, maximumM: 0 });
  const shift = (c, dx) => ({ ...c, ground: [c.ground[0] + dx, c.ground[1]] });
  assert.deepEqual(imageryCheckpoints(frame, checks.map((c) => shift(c, 2))),
    { registration: "failed", checkpoints: 4, residualM: 2, maximumM: 2 });
  const one = checks.map((c, i) => i === 0 ? shift(c, 0.5) : c);
  assert.deepEqual(imageryCheckpoints(frame, one),
    { registration: "checked", checkpoints: 4, residualM: 0.25, maximumM: 0.5 });
  assert.equal(imageryCheckpoints(frame, checks.map((c) => shift(c, 0.75))).registration, "failed");
  const outlier = [...checks, { id: "middle", independent: true, pixel: [255, 255], ground: point(256.6, 256.5) }];
  const result = imageryCheckpoints(frame, outlier);
  assert.ok(result.residualM < 0.5 && result.maximumM > 1);
  assert.equal(result.registration, "failed");
  assert.equal(imageryCheckpoints(frame, [shift(checks[0], 2)]).registration, "failed");
  assert.equal(imageryCheckpoints(frame, checks.slice(1)).registration, "grid");
});

test("repeated, missing, clustered and training controls cannot establish content accuracy", () => {
  const first = checks[0];
  for (const delta of [{ independent: false }, { pixel: [-3, 2] }, { ground: [NaN, 5] }, { pixel: checks[1].pixel },
    { ground: checks[1].ground }, { id: checks[1].id }, { id: "" }]) {
    const result = imageryCheckpoints(frame, [{ ...first, ...delta }, ...checks.slice(1)]);
    assert.notEqual(result.registration, "checked");
  }
  const clustered = checks.map((c, i) => ({ ...c, pixel: [20 + i, 20], ground: [first.ground[0] + i, first.ground[1]] }));
  assert.equal(imageryCheckpoints(frame, clustered).registration, "grid");
});

test("the Balearic map service requires a whole window over one island in UTM 31N", () => {
  for (const point of [[2.65,39.57], [4.08,39.94], [1.42,38.95], [1.44,38.7]]) {
    const grid = around(point, 510);
    assert.equal(imageryRegionPoint("es-ib", point), true);
    assert.ok(coversImageryRegion("es-ib", grid));
    assert.ok(!coversImageryRegion("us", grid));
    for (const epsg of [25831, 32630, 32731]) assert.ok(!coversImageryRegion("es-ib", {...grid,epsg}));
  }
  for (const p of [[2.1,41.4],[3.6,39.9],[1.42,38.8],[0.2,39.8]]) {
    assert.equal(imageryRegionPoint("es-ib", p), false);
    assert.ok(!coversImageryRegion("es-ib", around(p)));
  }
  assert.ok(!coversImageryRegion("es-ib", around([1.44,38.7],12000)));
});
