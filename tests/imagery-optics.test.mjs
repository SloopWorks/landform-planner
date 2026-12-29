import assert from "node:assert/strict";
import test from "node:test";
import { opticalBenchmark } from "../scripts/imagery-benchmark/optics.mjs";

const report = await opticalBenchmark();
const sharp = { contrast: [192, 192, 192, 192], equivalentM: 0.25 };
const coarse = { contrast: [0, 0, 192, 192], equivalentM: 1 };
const gap = { contrast: [null, null, null, null], equivalentM: null };

test("composed opaque pixels match the selected coverage in every case", () => {
  for (const [name, view] of Object.entries(report)) {
    if (!view.ids) continue;
    assert.equal(view.opaque, view.covered, name);
    assert.equal(view.selected.reduce((n, count) => n + count, 0), view.covered, name);
  }
});

test("adjacent fine footprints restore the bar pairs lost on the enlarged overview", () => {
  const { overview, split, recent } = report;
  assert.equal(report.gridM, 0.25);
  assert.equal(report.total, 8192);
  assert.deepEqual(report.barWidthsM, [0.25, 0.5, 1, 2]);
  assert.deepEqual(split.ids, ["usgs-naip:100", "usgs-naip:201", "usgs-naip:202"]);
  assert.deepEqual(split.dates, [null, null, null]);
  assert.deepEqual(split.recordDates, ["2025-06-12", "2023-06-12", "2023-06-12"]);
  assert.deepEqual(split.nativeM, [1, 0.25, 0.25]);
  assert.deepEqual(split.deliveredM, [1, 0.25, 0.25]);
  assert.deepEqual(split.valid, [8192, 4096, 4096]);
  assert.deepEqual(split.selected, [0, 4096, 4096]);
  assert.equal(split.covered, 8192);
  assert.equal(split.fallback, 0);
  assert.equal(split.classifiedClear, 0);
  assert.match(split.reason, /finer usable sampling.*clarity unknown/i);
  assert.deepEqual(overview.bars, [coarse, coarse]);
  assert.deepEqual(split.bars, [sharp, sharp]);
  assert.deepEqual(overview.finest, Array(8).fill(128));
  assert.deepEqual(split.finest, [32, 224, 32, 224, 32, 224, 32, 224]);
  assert.doesNotMatch(recent.reason, /later acquisition date/i);
  assert.match(recent.reason, /later catalog tile date/i);
  assert.deepEqual(recent.selected, [8192, 0, 0]);
  assert.deepEqual(recent.bars, overview.bars);
});

test("a reduced delivery cannot reproduce all patterns in the original source grid", () => {
  const { reduced } = report;
  assert.deepEqual(reduced.nativeM, [1, 0.25, 0.25]);
  assert.deepEqual(reduced.deliveredM, [1, 0.25, 0.5]);
  assert.deepEqual(reduced.selected, [0, 4096, 4096]);
  assert.deepEqual(reduced.bars, [sharp, { contrast: [0, 192, 192, 192], equivalentM: 0.5 }]);
  assert.deepEqual(reduced.finest, [32, 224, 32, 224, 128, 128, 128, 128]);
});

test("a true gradient, enlargement and a radiometric step have distinct join errors", () => {
  const { overview, split, biased } = report;
  assert.deepEqual(overview.ramp, [94, 94, 94, 94, 98, 98, 98, 98]);
  assert.equal(overview.stepError, 3);
  assert.deepEqual(split.ramp, [92, 93, 94, 95, 96, 97, 98, 99]);
  assert.deepEqual(split.sampleErrors, [0, 0]);
  assert.equal(split.stepError, 0);
  assert.deepEqual(biased.ramp, [92, 93, 94, 95, 108, 109, 110, 111]);
  assert.deepEqual(biased.sampleErrors, [0, 12]);
  assert.equal(biased.stepError, 12);
  assert.deepEqual(biased.bars, split.bars);
});

test("NoData allows mixed fallback, a collection keeps its gap and a record date cannot prove a day", () => {
  const { masked, interrupted, collection, exact } = report;
  assert.deepEqual(masked.valid, [8192, 4096, 0]);
  assert.deepEqual(masked.selected, [4096, 4096, 0]);
  assert.deepEqual(interrupted.selected, [4096, 4096]);
  for (const view of [masked, interrupted]) {
    assert.equal(view.covered, 8192);
    assert.equal(view.fallback, 4096);
    assert.deepEqual(view.bars, [sharp, coarse]);
    assert.deepEqual(view.ramp, [92, 93, 94, 95, 98, 98, 98, 98]);
    assert.equal(view.stepError, 2);
  }
  assert.deepEqual(collection.selected, [0, 4096, 0]);
  assert.equal(collection.covered, 4096);
  assert.equal(collection.fallback, 0);
  assert.deepEqual(collection.bars, [sharp, gap]);
  assert.deepEqual(collection.ramp, [92, 93, 94, 95, null, null, null, null]);
  assert.equal(collection.stepError, null);
  assert.deepEqual(exact.selected, [0, 0, 0]);
  assert.equal(exact.covered, 0);
  assert.equal(exact.fallback, 0);
  assert.deepEqual(exact.bars, [gap, gap]);
  assert.deepEqual(exact.ramp, Array(8).fill(null));
  assert.equal(exact.stepError, null);
});

test("a blurred and hazy tile wins on pitch alone and loses with measured support", () => {
  const { blurred, measured } = report;
  assert.deepEqual(blurred.resolvedM, [null, null, null]);
  assert.deepEqual(blurred.selected, [0, 4096, 4096]);
  assert.deepEqual(blurred.bars, [sharp, { contrast: [16, 16, 80, 112], equivalentM: 2 }]);
  assert.deepEqual(measured.resolvedM, [1, 0.25, 2]);
  assert.deepEqual(measured.selected, [4096, 4096, 0]);
  assert.deepEqual(measured.bars, [sharp, coarse]);
  assert.match(measured.reasons[2], /finer usable sampling/i);
});

test("identical georeferencing hides displaced content until independent marks are checked", () => {
  const { controls, aligned, unchecked, rejected, analysis } = report;
  assert.deepEqual(controls.aligned, {
    registration: "checked", checkpoints: 4, residualM: 0, maximumM: 0, overPitch: 0,
  });
  assert.deepEqual(controls.shifted, {
    registration: "failed", checkpoints: 4, residualM: 0.5, maximumM: 0.5, overPitch: 4,
  });
  assert.deepEqual(aligned.selected, [0, 8192]);
  assert.deepEqual(aligned.registration, ["grid", "checked"]);
  assert.deepEqual(unchecked.registration, ["grid", "grid"]);
  assert.deepEqual(unchecked.selected, [0, 8192]);
  assert.equal(unchecked.stepError, 0);
  assert.deepEqual(unchecked.sampleErrors, [-2, -2]);
  assert.deepEqual(unchecked.bars[0], { contrast: [192, -192, 0, 96], equivalentM: 2 });
  assert.deepEqual(rejected.selected, [8192, 0]);
  assert.deepEqual(rejected.registration, ["grid", "failed"]);
  assert.match(rejected.reasons[1], /registration failed/i);
  assert.equal(analysis.covered, 0);
  assert.match(analysis.reason, /cannot support measurements/i);
  assert.deepEqual(analysis.bars, [gap, gap]);
});
