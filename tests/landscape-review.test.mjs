import assert from "node:assert/strict";
import test from "node:test";
import { matchingCrowns, imageCrossings, reviewPoint } from "../landscape/review.ts";
import { emptyEdits, emptyEvidence } from "../landscape/model.ts";

const grid = (values) => ({
  columns: values.length,
  rows: 1,
  left: 20,
  top: 0,
  width: 100,
  height: 10,
  values: new Float32Array(values),
});
const heights = grid([12, 13, 14, 15, 16]);
const classes = grid([10, 10, 10, 0, 50, 50, 50, 0, 80, 50]);
const evidence = {
  ...emptyEvidence(),
  inference: { classes, agreement: grid(new Array(10).fill(0.8)) },
};
const link = (x, acres, partial = false) => ({ a: [x, 5], b: [x + 2, 5], acres, partial });
const water = {
  step: 3,
  threshold: 1,
  links: [link(65, 7), link(105, 22), link(75, 9, true), link(115, 3), link(55, 2)],
};

test("display canopy mask uses height cell centers and preserves the original clearance data", () => {
  const shown = matchingCrowns(heights, classes);
  assert.deepEqual([...shown.values], [12, NaN, NaN, NaN, NaN]);
  assert.deepEqual([...heights.values], [12, 13, 14, 15, 16]);
  assert.equal(shown, matchingCrowns(heights, classes));
});
test("built-up intersections prioritize distinct larger drainage paths and preserve incomplete catchment flags", () => {
  assert.deepEqual(imageCrossings(evidence, water), [
    { point: [75, 5], acres: 9, partial: true },
    { point: [115, 5], acres: 3, partial: false },
  ]);
  assert.deepEqual(imageCrossings(emptyEvidence(), water), []);
  assert.equal(water.links[0].acres, 7);
  const p = reviewPoint(evidence, emptyEdits(), water, [75, 5]);
  assert.equal(p.name, "Built-up");
  assert.equal(p.soil, "Unknown");
  assert.equal(p.drainage, "Unknown");
  assert.match(p.notes.join(" "), /drains.*modeled flow path/);
  assert.equal(reviewPoint(evidence, emptyEdits(), water, [55, 5]).name, "Unclassified");
});

import { greenness, analysisPhoto } from "../landscape/spectral.ts";
test("four-band analysis preserves NIR and marks undefined ratios as missing", () => {
  const photo = {
    columns: 3,
    rows: 1,
    width: 21,
    height: 7,
    left: 10,
    top: 15,
    rgbn: new Uint8Array([30, 40, 20, 90, 90, 70, 60, 30, 0, 0, 0, 0]),
  };
  assert.deepEqual([...greenness(photo).values], [0.5, -0.5, NaN]);
  const { rgba, bands } = analysisPhoto(photo);
  assert.deepEqual([...rgba], [30, 40, 20, 255, 90, 70, 60, 255, 0, 0, 0, 0]);
  assert.deepEqual([...bands[0]], [90, 30, 0]);
  assert.equal(photo.rgbn[3], 90);
  assert.throws(() => greenness({ ...photo, rows: 2 }), /does not match/);
});

import { runoffChecks } from "../landscape/vision-view.ts";
const panel = (data, mode, streams = water) =>
  runoffChecks({
    data,
    maps: { mode },
    water: streams,
    u: { format: String },
    site: {
      boundary: [
        [20, 0],
        [120, 0],
        [120, 10],
        [20, 10],
      ],
    },
  });

test("Water keeps usable local checks when an online review lacks support for a built surface map", () => {
  for (const refined of [
    { trainedCodes: [], classes: grid([0, 0]) },
    { trainedCodes: [10, 30], classes: grid([30, 10]) },
    { trainedCodes: [30, 50], classes: grid([0, 0]) },
  ]) {
    const e = { ...evidence, online: { refined } };
    assert.deepEqual(imageCrossings(e, water, "water"), imageCrossings(evidence, water, "ai"));
    assert.match(panel(e, "water"), /Image AI/);
    assert.deepEqual(imageCrossings(e, water, "online"), []);
    assert.match(panel(e, "online"), /Online AI · Insufficient cover evidence/);
    assert.match(
      panel({ ...emptyEvidence(), online: { refined } }, "water"),
      /Insufficient cover evidence/,
    );
  }
});

test("a focused runoff screen distinguishes hits, missing overlap and surveyed image extent", () => {
  const refined = { trainedCodes: [30, 50], classes: { ...grid([30, 50, 0]), left: 60, width: 30 } };
  const e = { ...evidence, online: { refined } };
  assert.deepEqual(imageCrossings(e, water, "water"), [{ point: [75, 5], acres: 9, partial: true }]);
  for (const mode of ["online", "water"]) {
    const hits = panel(e, mode);
    assert.match(hits, /Online AI/);
    assert.match(hits, /Only the focused image/);
    assert.match(hits, /ai-check:0/);
    const uncovered = panel(e, mode, { ...water, links: [link(85, 3), link(115, 5)] });
    assert.match(uncovered, /No sampled flow points overlap classified pixels/);
    assert.match(uncovered, /rest of the study remains unassessed/);
    const grass = panel(e, mode, { ...water, links: [link(65, 7)] });
    assert.match(grass, /suggested built surfaces in classified pixels/);
    assert.match(grass, /rest of the study remains unassessed/);
  }
  assert.doesNotMatch(panel(e, "ai"), /focused image/);
});
