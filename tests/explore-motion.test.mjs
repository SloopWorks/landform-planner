import assert from "node:assert/strict";
import test from "node:test";
import { stepExplore } from "../landscape/explore-motion.ts";
import { projectPixel } from "../landscape/landmark-fit.ts";
import { parseGaussian } from "../shared/gaussian.ts";
import { gaussianFixture } from "./fixtures/gaussian.mjs";

const origin = Object.freeze([0, 0, 0]);
const forward = { forward: 1, right: 0, up: 0 };
const right = { forward: 0, right: 1, up: 0 };
const up = { forward: 0, right: 0, up: 1 };
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, actual + " vs " + expected);
const close = (actual, expected) => expected.forEach((v, i) => near(actual[i], v));

test("Explore follows the gaze, strafes horizontally and rises along display Y", () => {
  close(stepExplore(origin, 0, 0, forward, 0.05, 3.2), [0, 0, -0.064]);
  close(stepExplore(origin, 90, 30, forward, 0.05, 3.2), [0.032 * Math.sqrt(3), 0.032, 0]);
  close(stepExplore(origin, 90, 30, right, 0.05, 3.2), [0, 0, 0.064]);
  close(stepExplore(origin, -90, -75, up, 0.05, 3.2), [0, 0.064, 0]);
  close(stepExplore(origin, 0, 0, { ...forward, forward: -1 }, 0.05, 3.2), [0, 0, 0.064]);
});

test("combined movement stays within the speed budget and preserves partial input", () => {
  const diagonal = { forward: 1, right: -1, up: 1 };
  for (const pitch of [0, 45, 90]) {
    near(Math.hypot(...stepExplore(origin, 20, pitch, diagonal, 0.05, 3.2)), 0.064);
  }
  close(stepExplore(origin, 0, 0, { ...right, right: 0.25 }, 0.05, 3.2), [0.016, 0, 0]);
  close(stepExplore(origin, 0, 90, { ...forward, up: -1 }, 0.05, 3.2), origin);
});

test("travel rate is frame-independent and a stalled frame cannot jump ahead", () => {
  for (const fps of [30, 60, 90, 120]) {
    let offset = origin;
    for (let i = 0; i < fps; i++) offset = stepExplore(offset, 0, 0, forward, 1 / fps, 3.2);
    close(offset, [0, 0, -1.28]);
  }
  close(stepExplore(origin, 0, 0, forward, 10, 3.2), [0, 0, -0.064]);
  for (const invalid of [0, -1, NaN, Infinity]) {
    close(stepExplore(origin, 0, 0, forward, invalid, 3.2), origin);
    close(stepExplore(origin, 0, 0, forward, 0.01, invalid), origin);
  }
});

test("exploration is bounded around each stop even for extreme illustrative depths", () => {
  for (const [depth, scale] of [
    [0.00001, 0.8],
    [3.2, 3.2],
    [999999, 8],
  ]) {
    let offset = stepExplore(origin, 60, 15, forward, 0.05, depth);
    near(Math.hypot(...offset), 0.02 * scale);
    for (let i = 0; i < 200; i++) offset = stepExplore(offset, 60, 15, forward, 0.05, depth);
    near(Math.hypot(...offset), 1.5 * scale);
    const back = stepExplore(offset, 60, 15, { ...forward, forward: -1 }, 0.05, depth);
    near(Math.hypot(...back), 1.48 * scale);
  }
});

test("a lateral step moves near and far targets in the opposite direction by fx times baseline over depth", () => {
  const model = parseGaussian(gaussianFixture().buffer);
  const station = model.stations[model.start];
  const [x, y, z] = station.eye;
  for (const direction of [-1, 1]) {
    const offset = stepExplore(origin, 0, 0, { ...right, right: direction }, 0.05, 3.2);
    const eye = station.eye.map((value, i) => value + offset[i]);
    const shifted = { stations: [{ ...station, eye }] };
    const shifts = [1, 4].map((depth) => {
      const target = [x + 0.1, y + 0.2, z - depth];
      const before = projectPixel(model, model.start, target);
      const after = projectPixel(shifted, 0, target);
      near(after.y, before.y);
      near(after.x - before.x, (-direction * 560 * 0.064) / depth);
      return after.x - before.x;
    });
    near(shifts[0] / shifts[1], 4);
  }
  assert.deepEqual(station.eye, [x, y, z]);
});
