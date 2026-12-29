import assert from "node:assert/strict";
import test from "node:test";
import { cameraClip, referenceLines } from "../landscape/landmark-images.ts";
import { projectPixel } from "../landscape/landmark-fit.ts";

test("the full off-axis lens projects to the same pixels as the camera picking rays", () => {
  const lens = [950, 920, 498, 362, 1024, 740];
  const c = { eye: [2, 1, -2], forward: [0, -0.6, -0.8], right: [1, 0, 0], lens };
  const m = cameraClip(c);
  for (const p of [
    [2, -0.2, -3.6],
    [2.38, 0.2, -4.1],
    [1.8, -0.6, -3.5],
  ]) {
    const ref = projectPixel({ stations: [c] }, 0, p);
    const q = (i) => m[i] * p[0] + m[i + 4] * p[1] + m[i + 8] * p[2] + m[i + 12];
    assert.ok(Math.abs(((1 + q(0) / q(3)) * lens[4]) / 2 - ref.x) < 0.0002);
    assert.ok(Math.abs(((1 - q(1) / q(3)) * lens[5]) / 2 - ref.y) < 0.0002);
  }
});
test("mapped outer corners stay within the study and estimated objects cannot snap", () => {
  const ring = [
    [2, 2],
    [6, 2],
    [6, 8],
    [2, 8],
    [2, 2],
  ];
  const building = { rings: [ring], name: "Barn" };
  const refs = referenceLines({
    site: {
      boundary: [
        [0, 0],
        [5, 0],
        [5, 10],
        [0, 10],
      ],
    },
    data: {
      cover: {
        sources: [{ label: "Building polygons", date: "2021" }],
        buildings: [
          building,
          {
            rings: [
              [
                [1, 1],
                [2, 3],
                [2, 1],
              ],
            ],
            estimated: true,
          },
        ],
      },
    },
    atlas: { layers: {} },
  });
  assert.equal(refs.lines.length, 1);
  assert.equal(refs.targets.length, 2);
  assert.deepEqual(refs.targets[0], {
    point: [0.6096, 0.6096],
    label: "Barn",
    source: "Building polygons",
    date: "2021",
  });
});

test("mapped classes are counted by sample, with separate gaps and zero height", async () => {
  const { comparisonReport } = await import("../landscape/site-model-panel.ts");
  const field = (values) => ({
    domain: { kind: "gaussian", count: values.length },
    values: new Float32Array(values),
  });
  const report = comparisonReport({
    delta: field([1, 1, 1, 1, NaN]),
    landCover: field([10, 10, 50, NaN, NaN]),
    canopy: field([0, 2, 2, NaN, NaN]),
  });
  assert.match(report, /Tree cover<\/dt><dd>2/);
  assert.match(report, /Class unknown<\/dt><dd>1/);
  assert.match(report, /3 of 4/);
  assert.match(report, /1.3 m · 3 samples/);
});
