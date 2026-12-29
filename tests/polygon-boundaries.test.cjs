"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const host = vm.createContext({ window: {}, document: { baseURI: "file:///index.html" }, URL });
for (const file of ["terrain.js", "explorer.js"]) {
  vm.runInContext(fs.readFileSync(require.resolve("../" + file), "utf8"), host, { filename: file });
}
const { LandformTerrain: terrain, LandformExplorer: explorer } = host.window;
const polygon = (...rings) => explorer.readGeoJSON(JSON.stringify({ type: "Polygon", coordinates: rings }));

test("study and geographic rings reject crossing, touching and repeated nonadjacent corners", () => {
  for (const tolerance of [1e-6, 1e-12]) {
    const valid = (points) => terrain.simplePolygon(points, tolerance);
    assert.ok(valid([[0, 0], [1, 0], [1, 1], [0.5, 0.5], [0, 1]]));
    assert.ok(!valid([[0, 0], [1, 1], [1, 0], [0, 1]]));
    assert.ok(!valid([[0, 0], [2, 0], [2, 2], [1, 0], [0, 2]]));
    assert.ok(!valid([[0, 0], [2, 0], [2, 2], [2, 0], [0, 2]]));
  }
});

test("cross-product tolerances depend on the coordinate system", () => {
  const near = [[0, 0], [1, 1], [2, 0], [1, 0.05], [0.5, 0.49999999]];
  assert.equal(terrain.simplePolygon(near, 1e-6), false);
  assert.equal(terrain.simplePolygon(near, 1e-12), true);
  assert.equal(polygon([...near, near[0]]).length, 5);
});

test("simple rings still need enough area, and geographic imports need one closed outline", () => {
  const square = (w) => [[0, 0], [w, 0], [w, w], [0, w]];
  assert.ok(terrain.acreage(square(36)) < 0.03);
  assert.ok(terrain.acreage(square(37)) > 0.03);
  const large = [...square(0.001), [0, 0]];
  assert.equal(polygon(large).length, 4);
  assert.throws(() => polygon([...square(0.00001), [0, 0]]), /usable area/);
  assert.throws(() => polygon(large, large), /holes/);
  assert.throws(() => polygon(large.slice(0, -1)), /Close/);
  assert.throws(() => polygon([large[0], ...large]), /usable area/);
});
