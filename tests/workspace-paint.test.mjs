import assert from "node:assert/strict";
import test from "node:test";
import { coveredStroke, outlinePoints } from "../landscape/workspace-paint.ts";

const study = {
  boundary: [
    [0, 0],
    [10, 0],
    [10, 10],
    [6, 10],
    [6, 6],
    [5, 6],
    [5, 10],
    [0, 10],
  ],
  dataset: { spacing: 1 },
};
const data = ([x]) => x <= 2.5 || x >= 3.5;

test("paint rejects fast strokes spanning a missing DEM interval in either direction", () => {
  assert.equal(coveredStroke([1, 1], [9, 1], study, data), false);
  assert.equal(coveredStroke([9, 1], [1, 1], study, data), false);
  assert.equal(coveredStroke([1, 1], [2.5, 1], study, data), true);
  assert.equal(coveredStroke([3.5, 2], [7.5, 4], study, data), true);
  assert.equal(coveredStroke([3, 1], [2, 1], study, data), false);
});

test("paint stays inside a concave study and rejects malformed sampling scales", () => {
  assert.equal(coveredStroke([4, 8], [7, 8], study, data), false);
  assert.equal(coveredStroke([4, 5], [7, 5], study, data), true);
  assert.equal(coveredStroke([8, 8], [11, 8], study, data), false);
  assert.equal(coveredStroke([4, 5], [7, 5], { ...study, dataset: { spacing: 0 } }, data), false);
});

test("shared outlines accept rotated rectangles and carry ordinary sampled terrain points", () => {
  const terrain = ([x, y]) => [x, y, x + y];
  const corners = [
    [6, 2],
    [8, 4],
    [7, 5],
    [5, 3],
    [6, 2],
  ];
  assert.deepEqual(outlinePoints(corners, study, terrain), corners.map(terrain));
  assert.deepEqual(outlinePoints(corners.toReversed(), study, terrain), corners.toReversed().map(terrain));
  for (const path of [
    corners.slice(0, 4),
    [...corners, corners[0]],
    corners.with(0, [7, 2]),
    corners.with(1, [Infinity, 4]),
    corners.with(1, [8, NaN]),
    corners.with(2, [5, 3]),
    corners.with(3, [6, 3]),
    corners.map(() => [5, 3]),
    [
      [4, 5],
      [7, 5],
      [7, 8],
      [4, 8],
      [4, 5],
    ], // crosses concavity
    [
      [1, 1],
      [11, 1],
      [11, 2],
      [1, 2],
      [1, 1],
    ], // outside
    [
      [1, 1],
      [4, 1],
      [5, 2],
      [2, 2],
      [1, 1],
    ], // parallelogram
  ])
    assert.equal(outlinePoints(path, study, terrain), undefined);
  const gap = (p) => (data(p) ? terrain(p) : undefined);
  assert.equal(
    outlinePoints(
      [
        [1, 1],
        [4, 1],
        [4, 2],
        [1, 2],
        [1, 1],
      ],
      study,
      gap,
    ),
    undefined,
  );
});
