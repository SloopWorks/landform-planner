import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { benchmark, contrast, gradient, interpolate, statistics, table } from "./benchmark.mjs";

test("a zero or an oblique plane survives, a missing support does not", () => {
  const plane = (i, j) => 0.25 * i - 0.5 * j;
  assert.equal(interpolate(plane, 0, 0), 0);
  assert.equal(interpolate(plane, -0.25, 1.5), -0.8125);
  assert.deepEqual(gradient(plane, 0, 0, 2), [0.125, -0.25]);
  for (const value of [null, undefined, NaN]) {
    const gap = (i, j) => i === 1 && j === 1 ? value : plane(i, j);
    assert.equal(interpolate(gap, 0, 0), 0);
    assert.equal(interpolate(gap, 0.5, 0.5), null);
    assert.equal(gradient(gap, 0, 0, 1), null);
    const missingCenter = (x, y) => x === 0 && y === 0 ? value : plane(x, y);
    for (const shape of ["depression", "ditch"]) assert.equal(contrast(shape, missingCenter), null);
    for (const shape of ["terrace", "bench"]) {
      assert.equal(contrast(shape, (x, y) => x === 6 ? value : plane(x, y)), null);
    }
    assert.equal(contrast("canopy", missingCenter, plane), null);
    assert.equal(contrast("canopy", plane, () => value), null);
  }
});

test("along-axis support separates a confined bowl from a long trough", () => {
  const trough = x => x === 0 ? -0.6 : 0;
  const bowl = (x, y) => y === 0 ? trough(x) : 0;
  assert.equal(contrast("depression", bowl), 0.6);
  assert.equal(contrast("ditch", trough), 0.6);
  assert.equal(contrast("depression", trough), 0);
  assert.equal(contrast("ditch", bowl), 0);
  for (const shape of ["depression", "ditch", "terrace", "bench"]) {
    assert.ok(Math.abs(contrast(shape, (x, y) => 0.2 * x - 0.3 * y)) < 1e-12);
  }
});

test("bias is signed, tail statistics absolute, coverage includes abstentions", () => {
  assert.deepEqual(statistics([-3, 0, 4, null]), {
    valid: 3, total: 4, bias: 1 / 3, rmse: Math.sqrt(25 / 3), p95: 4, max: 4,
  });
  assert.equal(statistics([null]).rmse, null);
});

test("paired phases repeat and all nine quantities respond to spacing or noise", () => {
  const run = benchmark(32);
  assert.deepEqual(run, benchmark(32));
  const fine = run.find(r => r.pitch === 0.5 && r.sigma === 0);
  const rough = run.find(r => r.pitch === 0.5 && r.sigma === 0.15);
  const coarse = run.find(r => r.pitch === 4 && r.sigma === 0);
  for (const name of ["profile", "slope", "hillshade", "relief", "depression", "terrace", "ditch", "bench", "canopy"]) {
    assert.ok(fine[name].rmse < coarse[name].rmse, name);
    assert.ok(fine[name].rmse < rough[name].rmse, name);
    assert.equal(fine[name].valid, fine[name].total);
  }
  for (const name of ["depression", "terrace", "ditch", "bench", "canopy"]) {
    assert.equal(fine[name].hits, 32);
    assert.equal(fine[name].falseAlarms, 0);
  }
  assert.ok(rough.ditch.hits < fine.ditch.hits || rough.ditch.falseAlarms > 0);
  for (const row of run.filter(row => row.sigma === 0)) {
    for (const metric of Object.values(row.plane)) assert.ok(metric.max < 1e-10);
  }
  assert.equal(fine.profile.total, 65 * 32);
});

test("reported table reproduces, including coverage and noisy plane behavior", () => {
  const rows = benchmark();
  const report = readFileSync(new URL("./README.md", import.meta.url), "utf8");
  assert.ok(report.includes(table(rows)));
  assert.equal(rows.length, 12);
  for (const { pitch, sigma, plane, ...metrics } of rows) {
    for (const metric of Object.values(metrics)) {
      assert.equal(metric.valid, metric.total);
      if ("validControls" in metric) assert.equal(metric.validControls, 100);
    }
  }
  const noisy = rows.filter(row => row.sigma === 0.15);
  assert.ok(noisy[0].plane.slope.rmse > noisy.at(-1).plane.slope.rmse);
});
