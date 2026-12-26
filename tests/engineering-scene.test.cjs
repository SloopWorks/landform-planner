const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const context = { window: {} };
vm.runInNewContext(fs.readFileSync(require.resolve("../engineering-scene.js"), "utf8"), context);
const scene = context.window.LandformEngineeringScene;
const mesh = {
  spacing: 2,
  span: 10,
  low: 100,
  xs: [0, 5, 10],
  ys: [0, 5, 10],
  normalize: (x, y, z) => [x / 10, (z - 100) / 10, y / 10],
  drape: (x, y, lift) => [x / 10, lift / 10, y / 10],
};
const heights = (vertices) =>
  Array.from(vertices)
    .filter((_, i) => i % 7 === 1)
    .map((v) => Math.round((100 + v * 10) * 100) / 100);
test("pipe inverts and outlet elevation use the absolute field datum; banks reach their crest", () => {
  const pipe = {
    kind: "main",
    points: [
      [0, 5],
      [10, 5],
    ],
    elevations: [96, 95],
    footprintWidth: 1,
  };
  const z = heights(scene.solids(mesh, [pipe]));
  assert.equal(Math.min(...z), 95);
  assert.equal(Math.max(...z), 97);
  const outlet = {
    kind: "outlet",
    points: [[5, 5]],
    elevations: [95],
    baseElevation: 95,
    topElevation: 101,
    footprintWidth: 1,
  };
  const riser = heights(scene.solids(mesh, [outlet]));
  assert.equal(Math.min(...riser), 95);
  assert.equal(Math.max(...riser), 101);
  const bank = heights(
    scene.solids(mesh, [{ ...pipe, kind: "levee", baseElevations: [99, 99], elevations: [102, 103] }]),
  );
  assert.equal(Math.min(...bank), 99);
  assert.equal(Math.max(...bank), 103);
});
test("the independent water surface preserves dry holes and changes elevation without changing the ground mesh", () => {
  const water = (z) => scene.water(mesh, (x, y) => (x === 5 && y === 5 ? NaN : z));
  const frame = water(103);
  assert.ok(frame.length && frame.length < 8 * 3 * 7);
  assert.ok(heights(frame).every((z) => z === 103));
  assert.ok(heights(water(99)).every((z) => z === 99));
  assert.equal(scene.water(mesh, () => NaN).length, 0);
});
