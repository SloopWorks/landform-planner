import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { canopyPlan, paintCanopy } from "../landscape/atlas-canopy.ts";
import { createRenderer, expanded, proposedCrowns, template } from "../landscape/scene.ts";
import { emptyEvidence, emptyEdits } from "../landscape/model.ts";
import { decodeStudy } from "../landscape/study.ts";
import { study } from "../scripts/atlas-crops-frame.mjs";
import { sampleVectors } from "../landscape/atlas-vectors.ts";

const box = (w, s, e, n) => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
];
function model(values = Array(10).fill(0)) {
  const data = emptyEvidence();
  data.lidar = {
    left: 0,
    top: 0,
    width: 200,
    height: 100,
    columns: values.length,
    rows: 1,
    values: Float32Array.from(values),
  };
  return {
    site: { boundary: box(0, 0, 200, 100) },
    maps: { trees: false, chm: false },
    edits: emptyEdits(),
    data,
    ground: () => 201,
    u: { format: (n, unit) => n.toFixed(1) + " " + unit },
  };
}
const line = [
  [10, 50],
  [190, 50],
];
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, a + " vs " + b);
test("a row changes crown footprints but keeps stem locations, elevation and the original evidence", () => {
  const v = model(),
    before = structuredClone(v.data);
  const start = canopyPlan(v, line, 0, 18),
    sapling = canopyPlan(v, line, 1, 18),
    grown = canopyPlan(v, line, 2, 18);
  assert.deepEqual(v.data, before);
  assert.equal(start.trees.length, 0);
  assert.equal(start.placements, 10);
  assert.equal(grown.trees.length, 10);
  assert.deepEqual(
    sapling.trees.map((t) => t.point),
    grown.trees.map((t) => t.point),
  );
  assert.equal(sapling.trees[0].radiusFt, 3);
  assert.equal(grown.trees[0].heightFt, 26);
  close(start.beforeFt, 0);
  close(start.afterFt, 0);
  close(start.gapAfterFt, 180);
  close(sapling.afterFt, 60);
  close(sapling.gapAfterFt, 12);
  close(grown.afterFt, 180);
  close(grown.gapAfterFt, 0);
  close(grown.lengthFt, grown.knownFt);
  // Densifying the same polyline must not reset spacing or reset open gaps.
  const split = canopyPlan(
    v,
    [
      [10, 50],
      [70, 50],
      [73, 50],
      [190, 50],
    ],
    1,
    18,
  );
  assert.equal(split.trees.length, sapling.trees.length);
  for (const [i, tree] of split.trees.entries()) {
    close(tree.point[0], sapling.trees[i].point[0]);
    close(tree.point[1], sapling.trees[i].point[1]);
  }
  close(split.afterFt, sapling.afterFt);
  close(split.gapAfterFt, sapling.gapAfterFt);
});
test("coverage does not bridge canopy data gaps or count unknown cells as open land", () => {
  const v = model([80, 0, NaN, 0, 60]);
  const p = canopyPlan(
    v,
    [
      [0, 50],
      [200, 50],
    ],
    2,
    20,
  );
  close(p.lengthFt, 200);
  close(p.knownFt, 160);
  close(p.beforeFt, 80);
  close(p.afterFt, 160);
  close(p.gapBeforeFt, 40);
  close(p.gapAfterFt, 0);
  assert.equal(p.conflicts.filter((t) => t.reason === "Unknown canopy").length, 2);
  assert.equal(p.conflicts.filter((t) => t.reason === "Existing canopy").length, 4);
  v.maps.chm = true;
  const missing = canopyPlan(v, line, 2);
  assert.equal(missing.gapAfterFt, null);
  assert.equal(missing.trees.length, 0);
  assert.match(missing.note, /unavailable/);
  v.data.cover.canopy = { ...v.data.lidar, values: Float32Array.of(13, 13, 18, 18, 18) };
  const modeled = canopyPlan(
    v,
    [
      [0, 50],
      [200, 50],
    ],
    0,
    20,
  );
  close(modeled.beforeFt, 120);
  assert.match(modeled.note, /Modeled/);
});
test("NWI, roads, structures, exclusions and unsupported ground block planting positions", () => {
  const v = model();
  v.data.cover.buildings.push({ rings: [box(10, 40, 19, 60)] });
  v.data.cover.roads.push({
    points: [
      [50, 30],
      [50, 70],
    ],
  });
  v.data.cover.water = [[box(88, 48, 92, 52)]];
  v.edits.patches.push({ kind: "avoid", ring: box(169, 45, 173, 54) });
  v.ground = (x) => (x === 150 ? NaN : 123);
  const p = canopyPlan(
    v,
    [
      [0, 50],
      [200, 50],
    ],
    2,
    20,
    [{ kind: "polygon", paths: [box(122, 40, 139, 60)] }],
  );
  assert.deepEqual(
    p.conflicts.map((c) => c.reason),
    ["Building", "Road axis", "Water", "Mapped wetland or water", "Missing ground", "Exclusion"],
  );
  assert.equal(p.placements, 4);
  assert.ok(p.afterFt <= p.knownFt);
});
test("concave study clipping, crossing rows and bounded work", () => {
  const v = model();
  v.site.boundary = [
    [0, 0],
    [200, 0],
    [200, 100],
    [120, 100],
    [120, 20],
    [80, 20],
    [80, 100],
    [0, 100],
  ];
  const cut = canopyPlan(
    v,
    [
      [0, 50],
      [200, 50],
    ],
    2,
    20,
  );
  close(cut.lengthFt, 160);
  close(cut.gapBeforeFt, 80);
  assert.equal(cut.paths.length, 2);
  assert.ok(cut.trees.every((t) => t.point[0] <= 70 || t.point[0] >= 130));
  assert.equal(canopyPlan(v, [], 2).lengthFt, 0);
  assert.equal(canopyPlan(v, line, 2, 0.01).trees.length, 0);
  assert.equal(canopyPlan(v, line, 2, NaN).trees.length, 0);
  const overlap = canopyPlan(
    model(),
    [
      [10, 50],
      [190, 50],
      [10, 50],
    ],
    2,
    18,
  );
  assert.equal(overlap.placements, 10);
  assert.equal(overlap.conflicts.length, 10);
});
test("the public study yields usable positions without contaminating the measured layer", async () => {
  const encoded = await readFile(new URL("../assets/transou-landscape.js", import.meta.url), "utf8");
  const data = decodeStudy(JSON.parse(encoded.split("window.LandformStudyData=")[1].trim().replace(/;$/, "")));
  const masks = sampleVectors(study).find((l) => l.id === "nwi").features;
  const v = { ...model(), site: study, data };
  const c = canopyPlan(
    v,
    [
      [1413.04, 1021.02],
      [2699.44, 1021.02],
    ],
    2,
    18,
    masks,
  );
  assert.ok(c.placements > 30 && c.conflicts.length > 8);
  assert.ok(c.gapAfterFt < c.gapBeforeFt && c.afterFt > c.beforeFt);
  assert.equal(c.placements, c.trees.length);
});
test("2D draws proposed crowns only on flat map and uses clipped paths", () => {
  const p = canopyPlan(model(), line, 2, 20);
  const events = [];
  const context = new Proxy(
    {},
    {
      get:
        (_, name) =>
        (...a) =>
          events.push([name, ...a]),
    },
  );
  paintCanopy(context, p, 1, false);
  assert.equal(events.filter(([name]) => name === "arc").length, 0);
  paintCanopy(context, p, 1, true);
  assert.equal(events.filter(([name]) => name === "arc").length, p.trees.length * 2);
  assert.equal(events.at(-1)[0], "restore");
});
const mesh = {
  low: 0,
  span: 200,
  bounds: [0, 0, 200, 100],
  drape: (x, y) => [(x - 100) / 200, 0, (y - 50) / 200],
};
test("3D drapes exact stems with a distinct palette, dropping invalid anchors and honoring fallback", () => {
  const trees = canopyPlan(model(), line, 2, 18).trees;
  const packet = proposedCrowns(mesh, trees, () => true);
  assert.equal(packet.length, 8 * trees.length);
  assert.deepEqual(
    packet,
    proposedCrowns(mesh, trees, () => true),
  );
  close(packet[0] * mesh.span + 100, trees[0].point[0]);
  close(packet[3] * mesh.span, 26);
  close(packet[4] * mesh.span, 10);
  assert.ok(packet[5] < 0);
  assert.deepEqual(expanded(packet, template()).slice(0, 8), packet.slice(0, 8));
  assert.equal(proposedCrowns({ ...mesh, drape: () => null }, trees, () => true).length, 0);
  assert.equal(proposedCrowns(mesh, trees, () => false).length, 0);
});
test("switching measured and proposed trees on and off does not leave stale 3D symbols", () => {
  const v = model([10, 0, 0, 0, 0]);
  const trees = canopyPlan(v, line, 2, 18).trees;
  const canvas = { dataset: {} };
  const gl = new Proxy({ canvas }, { get: (obj, k) => obj[k] ?? (() => {}) });
  const renderer = createRenderer(
    gl,
    () => ({}),
    () => ({}),
  );
  const update = (scene) => renderer.update(mesh, v.site.boundary, scene, () => true);
  update({ proposal: trees });
  assert.equal(canvas.dataset.proposedCrowns, String(trees.length));
  assert.equal(canvas.dataset.landscapeCrowns, "0");
  update({ proposal: trees, canopy: v.data.lidar });
  assert.equal(canvas.dataset.proposedCrowns, String(trees.length));
  assert.equal(canvas.dataset.landscapeCrowns, "1");
  update({ canopy: v.data.lidar });
  assert.equal(canvas.dataset.proposedCrowns, "0");
  update(null);
  assert.equal(canvas.dataset.landscapeCrowns, "0");
  renderer.destroy();
});
