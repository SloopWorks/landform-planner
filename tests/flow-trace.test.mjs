import assert from "node:assert/strict";
import test from "node:test";
import { gridCuts, routeWater } from "../landscape/analysis.ts";
import { traceFlow } from "../landscape/flow-trace.ts";
import { inRing } from "../landscape/model.ts";

const link = (a, b, acres, partial = false) => ({ a, b, acres, partial });
const trace = (links, probe) =>
  traceFlow({ links, threshold: 0, step: 1 }, probe, (x, y) => (x === 6 ? NaN : x + y));
const west = link([0, 0], [6, 0], 1);
const south = link([6, 7], [6, 0], 4, true);
const trunk = link([6, 0], [9, 4], 11, true);
const last = link([9, 4], [9, 12], 13, true);
const tree = [south, trunk, west, last];

test("a probe splits a link at its projection and keeps missing ground and surveyed rises", () => {
  const t = trace(tree, [3, -2]);
  assert.equal(t.offset, 2);
  assert.deepEqual(t.points, [
    [3, 0],
    [6, 0],
    [9, 4],
    [9, 12],
  ]);
  assert.deepEqual(t.distances, [0, 3, 8, 16]);
  assert.deepEqual(t.areas, [1, 11, 13, 13]);
  assert.deepEqual(t.heights, [3, null, 13, 21]);
  assert.deepEqual(t.upstream, [{ ...west, b: [3, 0] }]);
  assert.deepEqual(t.downstream, [{ ...west, a: [3, 0] }, trunk, last]);
  assert.equal(t.partial, true);
  assert.deepEqual(t.cells, []);
  assert.deepEqual(t.endCells, []);
  assert.deepEqual(t, trace(tree.toReversed(), [3, -2]));
});

test("confluences take the outgoing area once and longest traces use true route distance", () => {
  const t = trace(tree, [6, 0]);
  assert.equal(t.acres, 11);
  assert.equal(t.endAcres, 13);
  assert.deepEqual(t.upstream, [west, south]);
  assert.deepEqual(t.downstream, [trunk, last]);
  assert.deepEqual(trace(tree, "longest").distances, [0, 7, 12, 20]);
  const end = trace(tree, [9, 16]);
  assert.equal(end.offset, 4);
  assert.deepEqual(end.points, [[9, 12]]);
  assert.deepEqual(end.distances, [0]);
  assert.deepEqual(end.downstream, []);
  assert.deepEqual(new Set(end.upstream), new Set(tree));
});

test("nearby ends, crossings, cycles and conflicts never create a receiver", () => {
  const invalid = [
    link([1, 0], [2, 0], 2),
    link([2, 0], [1, 0], 3),
    link([3, 0], [4, 0], 4),
    link([3, 0], [5, 0], 5),
  ];
  assert.equal(trace(invalid, "longest"), undefined);
  assert.equal(trace([], [1, 0]), undefined);
  const links = [
    ...invalid,
    link([4, 2], [8, 2], 1),
    link([4, 2], [8, 2], 0.5, true),
    link([8.00000001, 2], [12, 2], 8),
    link([7, 1], [7, 3], 7),
  ];
  const t = trace(links, [4, 2]);
  assert.deepEqual(t.points, [
    [4, 2],
    [8, 2],
  ]);
  assert.equal(t.acres, 1);
  assert.equal(t.partial, true);
  assert.deepEqual(t, trace(links.toReversed(), [4, 2]));
});

globalThis.window = globalThis;
globalThis.document = { baseURI: "file:///index.html" };
for (const file of ["assets/transou-terrain", "terrain", "field-core"]) await import("../" + file + ".js");
const core = window.LandformFieldCore;
const ground = (site) => (x, y) => window.LandformTerrain.ground(x, y, site.dataset);

function ridge(gap) {
  // Five-foot field steps over a one-foot DEM. A one-column gap is
  // invisible at all field centers. The ridge begins away from the edge.
  return {
    boundary: [
      [0, 0],
      [640, 0],
      [640, 40],
      [0, 40],
    ],
    dataset: {
      width: 640,
      height: 40,
      columns: 640,
      rows: 40,
      spacing: 1,
      elevationOffset: 0,
      elevationScale: 1,
      elevations: Int16Array.from({ length: 640 * 40 }, (_, i) =>
        gap && i % 640 === 104 ? -32768 : 1000 - Math.abs((i % 640) - 82),
      ),
    },
  };
}

test("a narrow DEM gap cuts the route, excludes unsupported feeders and marks the remaining basin", () => {
  const intact = ridge(false),
    gap = ridge(true);
  const probe = [107.5, 22.5];
  const full = traceFlow(routeWater(intact, core, 0), probe, ground(intact));
  assert.equal(full.partial, false);
  assert.equal(full.cells.length, 6);
  const water = routeWater(gap, core, 0);
  assert.equal(water.step, 5);
  const t = traceFlow(water, probe, ground(gap));
  assert.equal(t.partial, true);
  assert.deepEqual(t.cells, [probe]);
  assert.equal(t.acres, 25 / 43560);
  assert.equal(t.endAcres, (t.endCells.length * 25) / 43560);
  assert.ok(t.endCells.every(([x]) => x >= probe[0]));
  const upper = traceFlow(water, [82.5, 22.5], ground(gap));
  assert.deepEqual(upper.points.at(-1), [102.5, 22.5]);
  const filtered = routeWater(gap, core, 100 / 43560);
  const downstream = traceFlow(filtered, [125, 22.5], ground(gap));
  assert.equal(downstream.partial, true);
  assert.equal(downstream.cells.length, 4);
  assert.equal(downstream.acres, 100 / 43560);
  assert.ok(!filtered.links.some((l) => l.a[0] >= 102.5 && l.a[0] < 122.5));
});

test("a concave study crop splits visible routes but preserves the full contributing basin", () => {
  const site = ridge(false);
  site.boundary.splice(3, 0, [105, 40], [105, 10], [104, 10], [104, 40]);
  const water = routeWater(site, core, 0);
  const upper = traceFlow(water, [102.5, 22.5], ground(site));
  const lower = traceFlow(water, [105, 22.5], ground(site));
  assert.deepEqual(upper.points.at(-1), [104, 22.5]);
  assert.deepEqual(lower.points[0], [105, 22.5]);
  assert.deepEqual(lower.upstream, []);
  assert.equal(upper.endAcres, lower.acres);
  assert.deepEqual(upper.endCells, lower.cells);
  assert.equal(lower.cells.length, 5);
});

test("a diagonal step with two known ends still requires support from its other raster corners", () => {
  const site = {
    boundary: [
      [0, 0],
      [12, 0],
      [12, 12],
      [0, 12],
    ],
    dataset: {
      width: 12,
      height: 12,
      columns: 12,
      rows: 12,
      spacing: 1,
      elevationOffset: 0,
      elevationScale: 1,
      elevations: Int16Array.from({ length: 144 }, (_, i) =>
        i === 4 * 12 + 5 ? -32768 : 1000 - (i % 12) - Math.floor(i / 12),
      ),
    },
  };
  const water = routeWater(site, core, 0);
  const upper = traceFlow(water, [0.5, 0.5], ground(site));
  const lower = traceFlow(water, [5.5, 5.5], ground(site));
  assert.deepEqual(upper.points.at(-1), [4.5, 4.5]);
  assert.deepEqual(lower.cells, [[5.5, 5.5]]);
  assert.deepEqual(gridCuts([0, 0], [5, 5], -1, 0.5), []);
  assert.deepEqual(gridCuts([0, 0], [5, 5], 1e-10, 0.5), []);
});

test("Transou keeps off-study and subthreshold cells without storing the reverse graph in water", () => {
  const dataset = window.LandformTransou;
  const site = { dataset, boundary: dataset.studyArea };
  const water = routeWater(site, core, 1);
  const trace = traceFlow(water, "longest", ground(site));
  assert.deepEqual(Object.keys(water), ["links", "step", "threshold"]);
  assert.ok(trace.points.length > 50);
  assert.ok(trace.heights.every(Number.isFinite));
  assert.ok(trace.cells.length > trace.upstream.length);
  assert.ok(trace.endCells.some((p) => !inRing(p, site.boundary)));
  assert.ok(Math.abs((trace.endCells.length * water.step ** 2) / 43560 - trace.endAcres) < 1e-8);
  assert.ok(Math.abs((trace.cells.length * water.step ** 2) / 43560 - trace.acres) < 1e-8);
});
