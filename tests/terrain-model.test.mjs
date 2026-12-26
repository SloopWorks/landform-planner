import assert from "node:assert/strict";
import test from "node:test";
import { emptyEdits, emptyEvidence, groundValue, inRing } from "../landscape/model.ts";
import { decodeStudy, encodeStudy } from "../landscape/offline-codec.ts";
import {
  buildTerrainModel,
  landformColors,
  landforms,
  terrainProbe,
  wetnessColor,
  wetnessLegend,
} from "../landscape/terrain-model.ts";

const close = (a, b, tolerance = 1e-5) => {
  assert.ok(Number.isFinite(a) && Math.abs(a - b) < tolerance, a + " vs " + b);
};
const grid = (columns, rows = columns, spacing = 1) => {
  const width = columns * spacing,
    height = rows * spacing;
  return {
    name: "Survey",
    dataset: { columns, rows, width, height, spacing },
    boundary: [
      [0, 0],
      [width, 0],
      [width, height],
      [0, height],
    ],
  };
};
const model = (site, ground) => buildTerrainModel(site, ground, new AbortController().signal);
const blank = (p) =>
  assert.ok(
    Object.values(p).every((v) => v === null),
    JSON.stringify(p),
  );

test("a georeferenced plane preserves rise/run, north-clockwise downslope aspect and zero detrended roughness", async () => {
  const site = grid(65, 65, 2);
  const tilt = (x, y) => 19000 + 0.03 * x - 0.04 * y;
  const m = await model(site, tilt);
  assert.deepEqual(await model(site, tilt), m);
  const p = terrainProbe(m, 65, 65);
  close(p.slopePct, 5);
  close(p.aspectDeg, 216.869898);
  close(p.nearTpiFt, 0);
  close(p.farTpiFt, 0);
  close(p.roughnessFt, 0);
  close(p.wetness, Math.log((p.areaFt2 * 0.3048) / (2 * 0.05)));
  assert.equal(p.landform, "Open slope");
  assert.equal(p.partial, true);
  assert.equal(terrainProbe(m, 1, 1).slopePct, null);
  blank(terrainProbe(m, 130, 65));
  for (const [surface, degrees] of [
    [(_x, y) => y, 0],
    [(x) => -x, 90],
    [(_x, y) => -y, 180],
    [(x) => x, 270],
  ]) {
    const s = await model(grid(7), surface);
    close(terrainProbe(s, 3.5, 3.5).aspectDeg, degrees);
  }
});

test("flat cells and pits keep their area but have no fictitious wetness, aspect or downstream route", async () => {
  const site = grid(33);
  const m = await model(site, () => -3);
  assert.equal(m.wetnessCells, 0);
  assert.deepEqual(terrainProbe(m, 16.5, 16.5), {
    areaFt2: 1,
    partial: false,
    slopePct: 0,
    roughnessFt: 0,
    aspectDeg: null,
    wetness: null,
    nearTpiFt: 0,
    farTpiFt: 0,
    landform: "Nearly level",
  });
  for (const sign of [1, -1]) {
    const z = (x, y) => sign * ((x - 16.5) ** 2 + (y - 16.5) ** 2);
    const surface = await model(site, z);
    const p = terrainProbe(surface, 16.5, 16.5);
    assert.equal(p.landform, sign === 1 ? "Valley bottom" : "Ridge");
    assert.equal(p.areaFt2, sign === 1 ? 33 * 33 : 1);
    assert.equal(p.partial, sign === 1);
    assert.equal(p.wetness, null);
    assert.equal(p.aspectDeg, null);
    close(p.roughnessFt, 2 / 3);
    // Independently enumerate each complete square neighborhood excluding its center.
    for (const [r, actual] of [
      [surface.nearRadiusFt, p.nearTpiFt],
      [surface.farRadiusFt, p.farTpiFt],
    ]) {
      let sum = 0;
      for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) sum += z(16.5 + i, 16.5 + j);
      close(actual, -sum / ((r * 2 + 1) ** 2 - 1));
    }
  }
  const almostFlat = await model(grid(7), (x, y) => 100 + x * 1e-14 + y * 1e-14);
  assert.equal(almostFlat.wetnessCells, 0);
  assert.equal(terrainProbe(almostFlat, 3.5, 3.5).aspectDeg, null);
});

test("multiple-flow fractions conserve contributing area, account for diagonal length and never bridge NoData corners", async () => {
  const site = grid(3);
  const high = (x, y) => Number(x === 1.5 && y === 1.5);
  const m = await model(site, high);
  const diagonal = Math.SQRT1_2 ** 1.1,
    sum = 4 + 4 * diagonal;
  close(terrainProbe(m, 1.5, 0.5).areaFt2, 1 + 1 / sum);
  close(terrainProbe(m, 0.5, 0.5).areaFt2, 1 + diagonal / sum);
  close(
    m.areaFt2.values.reduce((s, v, i) => (i === 4 ? s : s + v), 0),
    9,
  );
  const gaps = await model(site, (x, y) => (x === 1.5 && y === 0.5 ? NaN : high(x, y)));
  close(terrainProbe(gaps, 0.5, 0.5).areaFt2, 1);
  assert.equal(terrainProbe(gaps, 1.5, 1.5).partial, true);
  blank(terrainProbe(gaps, 1.5, 0.5));
});

test("flow uses terrain outside a concave study before cropping, while probes and summaries respect the study mask", async () => {
  const site = grid(29);
  const tilt = (_x, y) => 30 - y;
  const reference = await model(site, tilt);
  site.boundary = [
    [3.2, 6.9],
    [27.3, 6.9],
    [27.3, 21.4],
    [15.9, 21.4],
    [15.9, 13.2],
    [3.2, 13.2],
  ];
  const crop = await model(site, tilt);
  assert.equal(crop.slopePct.left, 3);
  assert.equal(crop.slopePct.top, 6);
  let n = 0;
  for (let x = 0.5; x < 29; x++)
    for (let y = 0.5; y < 29; y++) {
      const p = terrainProbe(crop, x, y);
      if (inRing([x, y], site.boundary)) {
        assert.deepEqual(p, terrainProbe(reference, x, y));
        n++;
      } else blank(p);
    }
  assert.equal(crop.totalCells, n);
  assert.equal(crop.validCells, n);
  assert.equal(crop.partialCells, n);
  assert.ok(terrainProbe(crop, 12.5, 7.5).areaFt2 > 6);
});

test("each neighborhood is withheld independently across gaps and edges", async () => {
  const m = await model(grid(65), (x, y) => (x === 30.5 && y === 30.5 ? NaN : y));
  assert.equal(m.validCells, m.totalCells - 1);
  blank(terrainProbe(m, 30.5, 30.5));
  assert.equal(groundValue(m.partial, 30.5, 30.5), null);
  const neighbor = terrainProbe(m, 31.5, 30.5);
  assert.equal(neighbor.partial, true);
  for (const key of ["slopePct", "wetness", "nearTpiFt", "farTpiFt", "landform", "roughnessFt"])
    assert.equal(neighbor[key], null);
  const nearby = terrainProbe(m, 30.5 + m.nearRadiusFt + 1, 30.5);
  close(nearby.nearTpiFt, 0);
  assert.equal(nearby.farTpiFt, null);
  assert.equal(nearby.landform, null);
  assert.equal(terrainProbe(m, 30.5 + m.farRadiusFt + 1, 30.5).landform, "Open slope");
  assert.equal(terrainProbe(m, 1.5, 1.5).farTpiFt, null);
});

test("live source spacing in metres limits resolution, incomplete blocks retain gaps, and wide grids stay bounded", async () => {
  const site = grid(61);
  Object.assign(site.dataset, {
    live: true,
    planningAllowed: false,
    source: { nativeSpacing: 0.5, effectiveSpacing: 0.9144 },
  });
  const m = await model(site, (x, y) => (x === 15.5 && y === 15.5 ? NaN : -0.1 * x));
  close(m.sourceSpacingFt, 3);
  close(m.spacingFt, 3);
  assert.equal(m.areaFt2.columns, 20);
  assert.equal(m.validCells, 399);
  assert.match(m.notes.join(" "), /Overview/);
  blank(terrainProbe(m, 17.5, 17.5));
  blank(terrainProbe(m, 60.5, 25.5));
  close(terrainProbe(m, 30, 30).slopePct, 10);
  const large = await model(grid(5000, 12), (x) => x);
  assert.ok(large.areaFt2.columns <= 4096);
  assert.equal(large.spacingFt, 2);
});

test("reject unsupported terrain and abandon cancelled work without a fallback to simulated data", async () => {
  let calls = 0;
  const sample = () => ++calls;
  await assert.rejects(model({}, sample), /elevation grid/);
  await assert.rejects(model(grid(2), sample), /Too few/);
  await assert.rejects(model(grid(2000), sample), /1.3 million/);
  await assert.rejects(model(grid(3, 3, NaN), sample), /invalid/);
  await assert.rejects(
    model(grid(16), () => NaN),
    /No terrain/,
  );
  const ctl = new AbortController();
  ctl.abort();
  await assert.rejects(buildTerrainModel(grid(5), sample, ctl.signal), { name: "AbortError" });
  assert.equal(calls, 0);
  const running = new AbortController();
  await assert.rejects(
    buildTerrainModel(
      grid(512),
      () => {
        if (++calls === 2123) running.abort();
        return 10;
      },
      running.signal,
    ),
    { name: "AbortError" },
  );
  assert.ok(calls < 512 * 512);
});

test("map classes match the wetness legend and leave unsupported cells transparent", () => {
  for (const [i, v] of [-1, 4, 6, 8, 10].entries())
    assert.equal(wetnessColor(v), wetnessLegend[i].color);
  for (const gap of [null, NaN, Infinity, -Infinity]) assert.equal(wetnessColor(gap), undefined);
  assert.deepEqual(Object.keys(landformColors), Object.keys(landforms));
  assert.equal(landformColors[0], undefined);
});

// Use the app's real projection-aligned terrain accessors and bundled DEM.
globalThis.window = globalThis;
globalThis.document = { baseURI: "file:///index.html" };
for (const name of ["assets/transou-terrain", "terrain", "dem-import"])
  await import("../" + name + ".js");

test("imported metric ASCII elevation and an offline replay give identical terrain and preserve the original gap", async () => {
  const data = Array.from({ length: 41 * 41 }, (_, i) => (i === 840 ? -9999 : 100 + (i % 41)));
  const dataset = window.LandformDEM.parse(
    "ncols 41 nrows 41 xllcorner 100 yllcorner 10 cellsize 1 nodata_value -9999\n" + data.join(" "),
    { horizontal: "m", vertical: "m", crs: "EPSG:32617", name: "field.asc" },
  );
  const site = { dataset, boundary: dataset.studyArea };
  const restored = decodeStudy(
    encodeStudy({
      version: 1,
      site,
      data: emptyEvidence(),
      edits: emptyEdits(),
      maps: {},
      settings: {},
      probe: [35, 35],
    }),
  );
  const m = await model(site, window.LandformTerrain.ground);
  assert.deepEqual(m, await model(restored.site, window.LandformTerrain.ground));
  close(m.spacingFt, 1 / 0.3048);
  close(terrainProbe(m, 35, 35).slopePct, 100, 0.001);
  blank(terrainProbe(m, 20.5 * dataset.spacing, 20.5 * dataset.spacing));
});

test("Transou survey retains the 3.125 ft source pitch with a check against independent point differences", async () => {
  const dataset = window.LandformTransou,
    ground = window.LandformTerrain.ground;
  const site = { dataset, boundary: dataset.studyArea };
  const m = await model(site, ground);
  const [x, y] = dataset.address,
    s = dataset.spacing;
  assert.equal(m.sourceSpacingFt, 3.125);
  assert.equal(m.spacingFt, s);
  assert.equal(m.validCells, 333592);
  assert.equal(m.landformCells, m.validCells);
  assert.ok(m.partialCells > 0 && m.partialCells < m.validCells);
  assert.ok(m.wetnessCells > 330000 && m.wetnessCells < m.validCells);
  assert.ok(m.aspectDeg.values.every((v) => Number.isNaN(v) || (v >= 0 && v < 360)));
  assert.ok(m.wetness.values.every((v) => Number.isNaN(v) || (v > -5 && v < 25)));
  const cx = (Math.floor(x / s) + 0.5) * s,
    cy = (Math.floor(y / s) + 0.5) * s;
  let dx = 0,
    dy = 0;
  for (const off of [-s, 0, s]) {
    dx += ground(cx + s, cy + off, dataset) - ground(cx - s, cy + off, dataset);
    dy += ground(cx + off, cy + s, dataset) - ground(cx + off, cy - s, dataset);
  }
  const p = terrainProbe(m, x, y);
  close(p.slopePct, (100 * Math.hypot(dx, dy)) / (6 * s));
  assert.equal(p.landform, "Ridge");
  close(p.nearTpiFt, 0.486409);
  close(p.farTpiFt, 1.361459);
  close(p.wetness, 4.356217);
  assert.equal(p.partial, false);
});
