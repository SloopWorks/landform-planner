import assert from "node:assert/strict";
import test from "node:test";
import { parseCameraDates, sourceTime, sourceSummary } from "../shared/camera-dates.ts";
const digest = "a".repeat(64);
const sample = {
  format: "landform-camera-dates-1",
  sha256: digest,
  sources: [
    { sha256: null, acquired: null },
    { sha256: "b".repeat(64), acquired: "2024-02-29T17:22:59.123456789-07:00" },
  ],
  cameras: [1, 1, 0],
};
const parse = (d) => parseCameraDates(JSON.stringify(d), digest, 3);
test("source ordinals, offsets and unknown acquisition times are preserved", () => {
  const d = parse(sample);
  assert.deepEqual(d, sample);
  assert.match(sourceTime(d, 1), /2024-02-29 17:22:59.123456789-07:00$/);
  assert.match(sourceTime(d, 2), /Date unknown/);
  assert.equal(sourceSummary(d), "1 of 2 sources dated");
  const unzoned = parse({
    ...d,
    sources: [d.sources[0], { sha256: null, acquired: "2025-03-03T08:30:00" }],
    cameras: [1, 1, 1],
  });
  assert.match(sourceTime(unzoned, 2), /Zone unknown/);
  assert.equal(sourceSummary(unzoned), "2025-03-03");
});
test("invalid timestamps, extra fields, sizes, source indices, model and count mismatch fail", () => {
  for (const acquired of [
    "2023-02-29T12:23:34",
    "2025-01-01T22:23:34-00:00",
    "2025-05-01T12:00:00+14:01",
    "2022-05-03",
    0,
  ]) {
    assert.throws(() => parse({ ...sample, sources: [{ sha256: null, acquired }, sample.sources[1]] }));
  }
  for (const change of [
    { sha256: "e".repeat(64) },
    { cameras: [1, 1] },
    { cameras: [1, 2, 1] },
    { cameras: [1, 0.5, 0] },
    { unknown: true },
    { sources: [{ sha256: digest, acquired: null, xyz: [0, 0, 0] }, sample.sources[1]] },
  ]) {
    assert.throws(() => parse({ ...sample, ...change }));
  }
  assert.throws(() => parseCameraDates(" ".repeat(16384) + JSON.stringify(sample), digest, 3));
});
