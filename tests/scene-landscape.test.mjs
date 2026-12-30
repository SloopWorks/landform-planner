import test from "node:test";
import assert from "node:assert/strict";
import {
  buildings,
  crowns,
  expanded,
  footprints,
  pick,
  returns,
  shade,
  template,
} from "../landscape/scene.ts";

const rectangle = (a, b, c, d) => [
  [a, b],
  [c, b],
  [c, d],
  [a, d],
];
const boundary = rectangle(0, 0, 100, 100);
const mesh = {
  low: 900,
  span: 100,
  bounds: [0, 0, 100, 100],
  drape: (x, y) => [(x - 50) / 100, 0, (y - 50) / 100],
  vertices: Float32Array.from(
    boundary.flatMap(([x, y]) => [(x - 50) / 100, 0, (y - 50) / 100, 0, 1, 0, 0, 0, 0, 900]),
  ),
  triangles: Uint16Array.of(0, 1, 2, 0, 2, 3),
};
const all = () => true;
const close = (n, v) => assert.ok(Math.abs(n - v) < 1e-4, n + " vs " + v);

test("structure heights are separate from terrain elevation and require supported ground", () => {
  const houses = footprints(
    [
      { rings: [rectangle(-10, 5, 20, 30)], heightFt: 20 },
      { rings: [rectangle(60, 5, 70, 30)], heightFt: null },
      { rings: [rectangle(80, 5, 100, 30)], heightFt: NaN },
      { rings: [rectangle(10, 110, 120, 150)], heightFt: 30 },
    ],
    boundary,
  );
  assert.equal(houses.length, 1);
  const { geometry, count } = buildings(mesh, houses);
  assert.equal(count, 1);
  for (let i = 0; i < geometry.length; i += 7) {
    assert.ok(geometry[i] >= -0.5 && geometry[i] <= -0.2999);
    if (geometry[i + 3]) close(geometry[i + 3] * 100, 20);
  }
  assert.equal(buildings({ ...mesh, drape: () => null }, houses).geometry.length, 0);
});

test("probe resolves oblique rooftop before the ground behind it, preserving courtyards", () => {
  const matrix = Float32Array.of(1, 0, 0, 0, 0, 1, -1, 0, 0, -1, -1, 0, 0, 0, 0, 1);
  const { geometry } = buildings(
    mesh,
    footprints([{ rings: [rectangle(40, 40, 60, 60), rectangle(48, 48, 52, 52)], heightFt: 20 }], boundary),
  );
  // x_ndc = x, y_ndc = elevation - z. With no roof, the clicked point is 20 ft farther north.
  const bare = pick(mesh, new Float32Array(), matrix, 3, 0.04, 0.15);
  close(bare[0], 54);
  close(bare[1], 35);
  const roof = pick(mesh, geometry, matrix, 3, 0.04, 0.15);
  close(roof[0], 54);
  close(roof[1], 55);
  const top = Float32Array.of(1, 0, 0, 0, 0, 0, -1, 0, 0, -1, 0, 0, 0, 0, 0, 1);
  const onlyRoofs = { ...mesh, triangles: new Uint16Array() };
  assert.equal(pick(onlyRoofs, geometry, top, 1, 0, 0), null);
  assert.equal(pick(mesh, geometry, matrix, 1, 1, 1), null);
});

test("canopy symbols are bounded, stable, clipped and anchored to refined surfaces", () => {
  const grid = {
    left: 0,
    top: 0,
    width: 100,
    height: 100,
    columns: 2,
    rows: 2,
    values: Float32Array.of(65, 0, NaN, 100),
  };
  const west = (x) => x < 50;
  const forest = crowns(mesh, grid, west);
  assert.deepEqual(forest, crowns(mesh, grid, west));
  assert.equal(forest.length, 8);
  assert.ok(forest[0] < 0 && forest[2] < 0);
  close(forest[3] * 100, 65);
  assert.equal(crowns({ ...mesh, drape: () => null }, grid, all).length, 0);
  const adjusted = crowns({ ...mesh, drape: (x, y) => [(x - 50) / 100, 0.3, (y - 50) / 100] }, grid, west);
  close(adjusted[1], 0.3);
  assert.equal(adjusted[3], forest[3]);
  assert.ok(shade(mesh, forest).data.some((v) => v > 0));
  const shape = template(),
    flat = expanded(forest, shape);
  assert.equal(flat.length, shape.length * 3);
  assert.deepEqual(flat.slice(0, 8), forest);
  assert.deepEqual(flat.slice(8, 12), shape.slice(0, 4));
  assert.ok(crowns(mesh, grid, all, 1).length <= 8);
});

test("point returns preserve absolute height at 1x and ignore masks, missing ground and invalid samples", () => {
  const points = Float32Array.of(30, 50, 957, 5, 95, 60, 921, 2, 70, 30, NaN, 6);
  const raised = { ...mesh, drape: () => [0, 0.1, 0] };
  const data = returns(raised, points, (x) => x < 90);
  assert.equal(data.length, 7);
  close((data[1] + data[3]) * mesh.span + mesh.low, 957);
  close(data[3] * mesh.span, 47);
  assert.equal(returns({ ...mesh, drape: () => null }, points, all).length, 0);
});

test("pick the same supported face with both index widths, including above 65535", () => {
  const top = Float32Array.of(1, 0, 0, 0, 0, 0, -1, 0, 0, -1, 0, 0, 0, 0, 0, 1);
  for (const offset of [0, 65536]) {
    const vertices = new Float32Array(offset * 10 + mesh.vertices.length);
    vertices.set(mesh.vertices, offset * 10);
    const triangles = (offset ? Uint32Array : Uint16Array).of(offset, offset + 1, offset + 2);
    const half = { ...mesh, vertices, triangles };
    assert.deepEqual(pick(half, new Float32Array(), top, 1, 0.25, 0.25), [75, 25]);
    assert.equal(pick(half, new Float32Array(), top, 1, -0.25, -0.25), null);
    vertices[offset * 10 + 8] = -1; // no slope tint, still ground
    assert.deepEqual(pick(half, new Float32Array(), top, 1, 0.25, 0.25), [75, 25]);
    vertices[offset * 10 + 8] = 1; // side wall
    assert.equal(pick(half, new Float32Array(), top, 1, 0.25, 0.25), null);
  }
});
