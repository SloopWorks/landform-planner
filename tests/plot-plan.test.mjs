import test from "node:test";
import assert from "node:assert/strict";
import { planPlot } from "../landscape/plot-plan.ts";

const k = 0.3048;
const study = {
  name: "Synthetic",
  boundary: [
    [0, 0],
    [200, 0],
    [200, 200],
    [0, 200],
  ],
  dataset: {
    width: 200,
    height: 200,
    spacing: 1,
    crs: "EPSG:32617",
    verticalDatum: "NAVD88",
    localImport: true,
    extent: [0, 0, 200 * k, 200 * k],
    planningAllowed: true,
  },
};
const plot = { center: [100, 100], widthM: 20 * k, depthM: 10 * k, bearing: 0 };
const terrain = (x, y) => [x, y, x * 0.1 + y * 0.2];
const plan = (changes = {}, sample = terrain, dataset = {}) =>
  planPlot({ ...study, dataset: { ...study.dataset, ...dataset } }, sample, { ...plot, ...changes });
const close = (x, y) => assert.ok(Math.abs(x - y) < 1e-9, `${x} ≠ ${y}`);

test("grid north points along negative study Y, bearing turns clockwise from the near edge", () => {
  const north = plan();
  assert.deepEqual(north.path, [
    [90, 105],
    [110, 105],
    [110, 95],
    [90, 95],
    [90, 105],
  ]);
  const east = plan({ bearing: 90 });
  assert.deepEqual(east.path, [
    [95, 90],
    [95, 110],
    [105, 110],
    [105, 90],
    [95, 90],
  ]);
  assert.deepEqual(plan({ bearing: -270 }), east);
  close(north.areaM2, 200 * k * k);
  close(east.perimeterM, 60 * k);
  close(north.reliefM, 4 * k);
  close(east.reliefM, 5 * k);
});

test("projected and planner units remain distinct for survey and imported grids", () => {
  const ft = 1200 / 3937;
  const survey = { localImport: false, units: "US survey foot", crs: "EPSG:6543", extent: [0, 0, 200, 200] };
  const { path, reliefM } = plan({ widthM: 20 * ft, depthM: 10 * ft }, terrain, survey);
  close(path[0][0], 90);
  close(path[0][1], 105);
  close(reliefM, 4 * ft);
  const normalized = { ...survey, localImport: true, width: (200 * ft) / k, height: (200 * ft) / k };
  const imported = plan({}, terrain, normalized);
  close(imported.path[0][0], 90);
  close(imported.reliefM, 4 * k);
});

test("oblique proposal keeps side lengths, bearings and a closed footprint", () => {
  const { path } = plan({ bearing: 37, widthM: 12, depthM: 7 });
  const delta = (a, b) => path[b].map((x, i) => k * (x - path[a][i]));
  close(Math.hypot(...delta(0, 1)), 12);
  close(Math.hypot(...delta(1, 2)), 7);
  close(Math.hypot(...delta(0, 2)), Math.hypot(12, 7));
  const [e, s] = delta(1, 2);
  close((Math.atan2(e, -s) * 180) / Math.PI, 37);
  assert.deepEqual(path[4], path[0]);
  close((path[0][0] + path[2][0]) / 2, plot.center[0]);
  close((path[0][1] + path[2][1]) / 2, plot.center[1]);
});

test("a notch in the study crossing an edge is rejected with all corners and center inside", () => {
  const boundary = [
    [0, 0],
    [102, 0],
    [102, 98],
    [103, 98],
    [103, 0],
    [200, 0],
    [200, 200],
    [0, 200],
  ];
  assert.throws(() => planPlot({ ...study, boundary }, terrain, plot), /edge/);
  assert.throws(() => plan({ center: [199, 95] }), /outline/);
  assert.throws(() => plan({ center: [100, 0] }), /outline/);
});

test("perimeter intervals, center and enclosed raster nodes all need valid terrain", () => {
  for (const [a, b] of [
    [90, 105],
    [96, 105],
    [100, 100],
    [103.5, 101.5],
  ]) {
    const sample = (x, y) => (Math.hypot(x - a, y - b) < 0.01 ? undefined : terrain(x, y));
    assert.throws(() => plan({}, sample), /coverage/);
  }
  const elevated = (x, y) => [x, y, x === 103.5 && y === 101.5 ? 120 : 100];
  close(plan({ bearing: 45 }, elevated).reliefM, 20 * k);
  const gap = (x, y) => (x === 109.5 && y === 109.5 ? [x, y, NaN] : terrain(x, y));
  assert.doesNotThrow(() => plan({ bearing: 45 }, gap));
  assert.throws(() => plan({}, () => [1, 2, Infinity]), /coverage/);
  assert.throws(() => plan({}, () => undefined, { spacing: 10 }), /coverage/);
});

test("unresolved, upsampled or coarse terrain gives no relief estimate", () => {
  for (const dataset of [
    { spacing: 4 },
    { source: { nativeSpacing: 2 } },
    { source: { effectiveSpacing: 3 } },
    { source: { class: "surface" } },
    { source: { nativeSpacing: NaN } },
    { planningAllowed: false },
    { live: true, localImport: false, referenceFrame: study.dataset.extent },
  ])
    assert.equal(plan({}, terrain, dataset).reliefM, null);
  assert.equal(plan({ widthM: 0.5, depthM: 30 }).reliefM, null);
  assert.equal(plan({ widthM: 30, depthM: 30 }, terrain, { spacing: 10 }).reliefM, null);
  assert.equal(plan({}, (x, y) => [x, y, 0]).reliefM, 0);
});

test("invalid frame, dimensions, bearing, center and unbounded grids fail before sampling", () => {
  const skip = () => assert.fail("unexpected terrain read");
  for (const dataset of [{ crs: "EPSG:4326" }, { verticalDatum: null }, { extent: [0, 0, 200, 200] }])
    assert.throws(() => plan({}, skip, dataset), /projected/);
  for (const change of [{ widthM: 0.49 }, { depthM: 30.001 }, { widthM: NaN }, { depthM: Infinity }])
    assert.throws(() => plan(change, skip), /width/);
  for (const center of [[NaN, 100], [10], null]) assert.throws(() => plan({ center }, skip), /center/);
  assert.throws(() => plan({ bearing: Infinity }, skip), /bearing/);
  for (const spacing of [0, -1, NaN, Infinity, Number.MIN_VALUE, 0.00005])
    assert.throws(() => plan({}, skip, { spacing }), /grid/);
});
