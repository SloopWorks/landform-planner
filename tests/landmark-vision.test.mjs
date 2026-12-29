import assert from "node:assert/strict";
import test from "node:test";
import { corners, matchPatch } from "../landscape/landmark-vision.ts";

// Canvas-independent grayscale fixture, undefined represents a transparent hole.
function image(fn, width = 180, height = 132) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const value = fn(x, y),
        i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = value;
      data[i + 3] = value === undefined ? 0 : 255;
    }
  return { width, height, data };
}
function corner(x, y) {
  if (x < 0 || y < 0) return 30;
  return x >= 4 && x < 8 && y >= 3 ? 105 : 211;
}
const original = image((x, y) => corner(x - 50, y - 42));
function at(p, x, y, tolerance = 0.2) {
  assert.ok(p);
  assert.ok(Math.hypot(p.x - x, p.y - y) < tolerance, JSON.stringify({ p, x, y }));
  assert.ok(p.score > 0 && p.score <= 1);
}

test("bright and dark rectangular outlines give four distinct subpixel suggestions", () => {
  for (const a of [0, 255]) {
    const data = image((x, y) => (x >= 20 && x < 94 && y >= 30 && y < 71 ? a : 255 - a));
    const result = corners(data);
    assert.equal(result.length, 4);
    for (const x of [20, 94])
      for (const y of [30, 71])
        at(
          result.find((p) => Math.abs(p.x - x) < 1 && Math.abs(p.y - y) < 1),
          x,
          y,
        );
    assert.deepEqual(corners(data, 2), result.slice(0, 2));
  }
});
test("corner hints remain dispersed, deterministic and bounded on a textured surface", () => {
  const data = image((x, y) => (((x >> 3) ^ (y >> 3)) & 1 ? 220 : 20), 600, 380);
  const hints = corners(data, 24);
  assert.equal(hints.length, 24);
  for (const p of hints) for (const q of hints) if (p !== q) assert.ok(Math.hypot(p.x - q.x, p.y - q.y) >= 6);
  for (const x of [true, false])
    for (const y of [true, false]) assert.ok(hints.some((p) => p.x > 300 === x && p.y > 190 === y));
  assert.deepEqual(corners(data, 24), hints);
  assert.equal(corners(data, Infinity).length, 0);
  assert.equal(corners(data, -1).length, 0);
  assert.ok(corners(data, 2000).length <= 128);
});
test("blank images, a long straight edge and missing pixel boundaries produce no candidates", () => {
  for (const data of [
    image(() => 0),
    image((x, y) => (x > 70 ? 50 : 100)),
    image((x, y) => (x > 80 && y > 20 ? undefined : 177)),
    image(() => 138, 10, 8),
  ]) {
    assert.deepEqual(corners(data), []);
    assert.equal(matchPatch(data, 70, 42, data), undefined);
  }
});
test("adjacent frames retain a fractional click under translation and exposure changes", () => {
  const target = image((x, y) => corner(x - 78, y - 37) * 0.66 + 54);
  const frozen = original.data.slice();
  at(matchPatch(original, 50.25, 42.75, target), 78.25, 37.75);
  at(matchPatch(original, 50.25, 42.75, target, { x: 70, y: 40 }), 78.25, 37.75);
  assert.deepEqual(original.data, frozen);
});
test("small viewpoint changes can still produce a nearby suggestion", () => {
  const rotated = image((x, y) =>
    corner((x - 65) * 0.99 - (y - 61) * 0.055, (x - 65) * 0.055 + (y - 61) * 0.99),
  );
  at(matchPatch(original, 50, 42, rotated), 65, 61, 1.6);
});
test("repeated locations in either direction, transparent patch pixels and missing neighborhoods fail closed", () => {
  const repeated = image((x, y) => corner((x % 77) - 27, y - 42));
  const hole = image((x, y) => (x === 52 && y === 43 ? undefined : corner(x - 50, y - 42)));
  assert.equal(matchPatch(original, 50, 42, repeated), undefined);
  assert.equal(matchPatch(repeated, 27, 42, original), undefined);
  assert.equal(matchPatch(original, 50, 42, hole), undefined);
  assert.equal(matchPatch(hole, 50, 42, original), undefined);
  assert.equal(
    matchPatch(
      original,
      50,
      42,
      image(() => 44),
    ),
    undefined,
  );
  assert.equal(matchPatch(original, 1, 2, original), undefined);
});
test("projection narrows the adjacent-view search but cannot make an invalid match valid", () => {
  const moved = image((x, y) => corner(x - 266, y - 55), 400, 132);
  assert.equal(matchPatch(original, 50, 42, moved), undefined);
  at(matchPatch(original, 50, 42, moved, { x: 270, y: 56 }), 266, 55);
  assert.equal(matchPatch(original, 50, 42, moved, { x: 20, y: 60 }), undefined);
  for (const value of [NaN, Infinity, -23, 11111]) {
    assert.equal(matchPatch(original, 50, value, moved), undefined);
    assert.equal(matchPatch(original, 50, 42, moved, { x: value, y: 56 }), undefined);
  }
});
test("malformed or over-budget images are not analyzed", () => {
  const data = new Uint8ClampedArray(16);
  for (const [width, height] of [
    [32, 32],
    [14.2, 72],
    [1, 20000000],
    [1700, 1250],
  ]) {
    const malformed = { width, height, data };
    assert.deepEqual(corners(malformed), []);
    assert.equal(matchPatch(malformed, 50, 42, original), undefined);
  }
});
test("projection and click units survive changes in render resolution", () => {
  const enlarged = image((x, y) => corner((x >> 1) - 57, (y >> 1) - 35), 360, 264);
  at(matchPatch(original, 50.25, 42.75, enlarged, { x: 125, y: 75 }), 114.5, 71.5);
  at(matchPatch(enlarged, 114.5, 71.5, original), 50.25, 42.75);
});
test("a repeated checker cannot supply an unambiguous match, even with a prediction", () => {
  const checks = image((x, y) => (((x >> 3) ^ (y >> 3)) & 1 ? 203 : 25), 600, 380);
  const hints = corners(checks, 4);
  for (const x of [true, false])
    for (const y of [true, false]) assert.ok(hints.some((p) => p.x > 300 === x && p.y > 190 === y));
  assert.equal(matchPatch(checks, 96, 80, checks, { x: 96, y: 80 }), undefined);
});
