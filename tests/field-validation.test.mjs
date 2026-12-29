import assert from "node:assert/strict";
import test from "node:test";
import { evaluate } from "../explorations/data-sources/validation/evaluate.mjs";
import { fixture } from "../explorations/data-sources/validation/synthetic.mjs";

test("paired scoring counts missing forecasts separately from missing observations", () => {
  const cases = fixture("moisture");
  const report = evaluate("moisture", cases);
  assert.equal(report.eligible, 5);
  assert.equal(report.unverified, 1);
  assert.equal(report.abstention, 1 / 5);
  assert.equal(report.paired, 4);
  assert.equal(report.visits[4].reason, "missing evidence");
  assert.equal(report.visits[1].reason, "control");
  for (const row of cases.rows) row.inputs.rainMm = null;
  const empty = evaluate("moisture", cases);
  assert.equal(empty.paired, 0);
  assert.equal(empty.abstention, 1);
  assert.equal(empty.model, null);
  assert.equal(empty.baseline, null);
  for (const row of cases.rows) row.observation.quality = "missing";
  assert.equal(evaluate("moisture", cases).abstention, null);
});

test("numeric bias, MAE and RMSE use identical cases, including measured zeros", () => {
  const cases = fixture("frost");
  cases.rows.length = 2;
  for (const [i, row] of cases.rows.entries()) {
    row.inputs.forecastC = i ? -1 : 2;
    row.inputs.hollow = false;
    row.observation.value = 0;
  }
  const { baseline, model } = evaluate("frost", cases);
  assert.deepEqual(model, baseline);
  assert.equal(model.bias, 0.5);
  assert.equal(model.mae, 1.5);
  assert.equal(model.rmse, Math.sqrt(2.5));
});

test("crossing errors, reliability and Brier loss retain unflagged controls", () => {
  const cases = fixture("crossing");
  const { model, visits } = evaluate("crossing", cases);
  assert.equal(model.falsePositives, 1);
  assert.equal(model.falseNegatives, 1);
  assert.deepEqual(
    model.calibration.map((b) => b.n),
    [2, 2],
  );
  assert.equal(model.calibration[0].observed, 0.5);
  assert.equal(model.calibration[1].predicted, 0.75);
  assert.equal(model.brier, 0.3125);
  for (const row of cases.rows) row.observation.value = 0;
  assert.deepEqual(evaluate("crossing", cases).visits, visits);
});

test("whole sites, blocks, seasons, issue times and evidence lineage must be independent", () => {
  for (const mutate of [
    (r, c) => (r.site = r.observation.site = c.development[0].site),
    (r, c) => (r.block = c.development[0].block),
    (r, c) => (c.through = r.issued),
    (r) => (r.inputs.available = r.observation.time),
    (r) => (r.inputs.available = "2026-02-30T06:00:00Z"),
    (r) => (r.inputs.version = ""),
    (r) => (r.inputs.depthCm = 10),
    (r) => (r.inputs.unit = "%"),
    (r, c) => (c.rows[1].inputs.source = r.observation.source),
    (r) => (r.observation.source = r.inputs.source),
    (r) => (r.observation.confirmed = false),
    (r) => (r.observation.site = "unrelated"),
    (r) => (r.observation.time = r.issued),
    (r) => (r.observation.unit = "%"),
    (r) => (r.observation.depthCm = 20),
    (r) => (r.observation.uncertaintyM = -1),
    (r) => (r.observation.uncertaintyM = 6),
    (r) => (r.observation.quality = "unknown"),
    (r) => (r.observation.value = NaN),
    (r) => (r.observation.value = 1.2),
    (r, c) => c.rows.push(r),
  ]) {
    const cases = fixture("moisture");
    mutate(cases.rows[0], cases);
    assert.throws(() => evaluate("moisture", cases), String(mutate));
  }
  const spring = fixture("vegetation");
  spring.rows[0].observation.method = "station";
  assert.throws(() => evaluate("vegetation", spring));
  const cold = fixture("frost");
  cold.rows[0].observation.heightCm = 10;
  assert.throws(() => evaluate("frost", cold));
});

test("insufficient controls on standing water and vegetation force abstention", () => {
  for (const [kind, field] of [
    ["persistence", "waterAtIssue"],
    ["vegetation", "sameStage"],
  ]) {
    const cases = fixture(kind);
    assert.equal(evaluate(kind, cases).paired, 4);
    cases.rows[0].inputs[field] = false;
    assert.equal(evaluate(kind, cases).paired, 3);
  }
});
