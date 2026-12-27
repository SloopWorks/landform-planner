import test from "node:test";
import assert from "node:assert/strict";
import { fieldAngle, fieldPosition, fieldSummary, fieldDetails } from "../landscape/field-observation.ts";
import { annotationSchema } from "../shared/schema.ts";

const dataset = { crs: "EPSG:6543" };
const now = Date.now();
const fix = { lon: 146, lat: -32, accuracyM: 7.12, timestamp: now - 400 };
const transform = {
  toGeo: (x, y) => [146 + (y - 100) / 100, -32 + (x - 100) / 100],
  toLocal: (lon, lat) => [100 + (lat + 32) * 100, 100 + (lon - 146) * 100],
};
const sample = (x, y) => (x >= 0 && x <= 200 ? [x, y, 300] : undefined);

test("capture uses a fresh fix, sampled ground and local north in a rotated grid", () => {
  const place = fieldPosition(dataset, transform, sample, fix, now);
  assert.deepEqual(place.point, [100, 100, 300]);
  assert.equal(place.correction, 90);
  assert.equal(fieldAngle(transform, place.point, 335), 65);
  assert.equal(fieldAngle(null, place.point, 90), undefined);
  for (const changed of [
    { timestamp: now + 1 },
    { timestamp: now - 15001 },
    { accuracyM: 26 },
    { accuracyM: 0 },
    { lon: NaN },
    { lat: 88 },
  ]) {
    assert.equal(fieldPosition(dataset, transform, sample, { ...fix, ...changed }, now), undefined);
  }
  assert.equal(fieldPosition({ ...dataset, proposedGrade: true }, transform, sample, fix, now), undefined);
  assert.equal(fieldPosition(dataset, null, sample, fix, now), undefined);
  assert.equal(
    fieldPosition(dataset, transform, () => undefined, fix, now),
    undefined,
  );
});

test("a reviewed file carries bounded advisory data, never raw coordinates or arbitrary attributes", () => {
  const shot = { ...fix, point: [100, 100, 300], capturedAt: now, bearing: 0, source: "compass" };
  const field = fieldDetails(shot, false);
  assert.deepEqual(field, {
    placement: "gps",
    accuracyM: 7.2,
    capturedAt: now,
    bearing: { degrees: 0, source: "compass" },
  });
  assert.match(fieldSummary(field), /N 0°/);
  assert.equal(fieldDetails(shot, true).placement, "mark");
  assert.deepEqual(fieldDetails({}, false), { placement: "map" });
  const file = { kind: "image", fileId: crypto.randomUUID(), mime: "image/jpeg", bytes: 500 };
  const mark = {
    id: crypto.randomUUID(),
    label: "Footpath",
    revision: 1,
    color: "#123456",
    points: [shot.point],
  };
  const accepts = (field) => annotationSchema.safeParse({ ...mark, media: [{ ...file, field }] }).success;
  assert.ok(accepts(field));
  assert.ok(accepts(fieldDetails(shot, true)));
  for (const changed of [
    { lat: 58 },
    { accuracyM: 26 },
    { placement: "map" },
    { bearing: { source: "compass", degrees: 360 } },
    { bearing: { source: "gps", degrees: 15 } },
    { capturedAt: -1 },
    { frame: "live" },
  ]) {
    assert.equal(accepts({ ...field, ...changed }), false);
  }
});
