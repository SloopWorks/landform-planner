import test from "node:test";
import assert from "node:assert/strict";
import { convert, decodeMeasurement, completeRain } from "../shared/evidence/units.ts";
import { sampleColumn, differenceOfElevations, combineColumns } from "../landscape/property-fields.ts";
test("affine, area, linear, fraction, gradient and time support do not mix", () => {
  assert.ok(Math.abs(convert(1.2, "in", "mm") - 30.48) < 1e-12);
  assert.equal(convert(3937, "us-ft", "m"), 1200);
  assert.equal(convert(1, "ft", "m"), 0.3048);
  assert.equal(convert(1, "ft2", "m2"), 0.3048 ** 2);
  assert.equal(convert(32, "degF", "degC"), 0);
  assert.equal(convert(18, "deltaF", "deltaK"), 10);
  assert.equal(convert(45, "slopeDeg", "gradient").toFixed(5), "1.00000");
  assert.equal(convert(40, "%", "fraction"), 0.4);
  for (const [a, b] of [
    ["mm", "mm/h"],
    ["degC", "deltaK"],
    ["m", "m2"],
    ["xy", "m"],
    ["fraction", "degC"],
  ])
    assert.throws(() => convert(1, a, b));
  assert.throws(() => convert(NaN, "m", "m"));
  assert.equal(completeRain([0, 1, 2], 3), 3);
  assert.equal(completeRain([1, null, 0], 3), null);
  assert.equal(completeRain([1, 2], 3), null);
});
test("fill is decoded before scale or range, real zero is retained", () => {
  const source = { unit: "mm", scale: 0.1, offset: 0, fill: 32767, min: 0, max: 5000 };
  assert.equal(decodeMeasurement(32767, source, "in"), null);
  assert.equal(decodeMeasurement(0, source, "in"), 0);
  assert.ok(Math.abs(decodeMeasurement(254, source, "in") - 1) < 1e-12);
  assert.throws(() => decodeMeasurement(-1, source, "in"));
});
test("height differences require the same known reference, support and quantity", () => {
  const domain = { kind: "point", revision: "a", count: 2 };
  const field = {
    name: "z",
    unit: "m",
    quantity: "elevation",
    datum: "NAVD88",
    source: "surface",
    evidence: "mapped",
  };
  const a = sampleColumn(domain, field, (i) => i);
  const b = sampleColumn(domain, { ...field, source: "measurement" }, (i) => (i ? 3 : null));
  const diff = differenceOfElevations(b, a);
  assert.equal(diff.values[1], 2);
  assert.ok(Number.isNaN(diff.values[0]));
  assert.equal(diff.quantity, "heightDifference");
  assert.deepEqual(diff.parents, ["measurement", "surface"]);
  for (const extra of [
    { datum: undefined },
    { datum: "EGM2008" },
    { quantity: "canopyHeight" },
    { unit: "%" },
    { domain: { ...domain, revision: "reordered" } },
  ])
    assert.throws(() => differenceOfElevations(b, { ...a, ...extra }));
  for (const unit of ["heights", "", undefined])
    assert.throws(() => sampleColumn(domain, { ...field, unit }, () => 0));
  assert.throws(() => combineColumns(a, { ...b, unit: "%" }, "wrong", "m", Math.max));
});
