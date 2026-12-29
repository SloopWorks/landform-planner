import assert from "node:assert/strict";
import test from "node:test";
import {
  applyStudyFocus,
  lerpView,
  hitStudy,
  projectStudy,
  readStudyView,
  setStudyView,
} from "../landscape/live-study-frame.ts";

const frame = { cx: 240, cy: 120, cz: 500, k: 0.3048 };
const sample = (x, y) => [x, y, 505];
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, a + " vs " + b);
test("nonsquare survey, off-center focus, 90° east-facing and 2× zoom round trip without sharing tilt", () => {
  const orbit = { mode: "table", heading: 0, distance: 130, pitch: -30 };
  assert.deepEqual(readStudyView(orbit, frame, 130), {
    x: 240,
    y: 120,
    yaw: 0,
    zoom: 1,
    relief: 1,
  });
  const incoming = { x: 300, y: 90, yaw: 90, zoom: 2, relief: 3 };
  setStudyView(orbit, incoming, 130);
  assert.equal(orbit.pitch, -30);
  assert.equal(orbit.distance, 65);
  assert.deepEqual(readStudyView(orbit, frame, 130), incoming);
  // A level camera looking east has south on the right, with up along screen Y.
  const clip = new Float32Array([0, 0, -0.02, 0, 0, 0.02, 0, 0, 0.02, 0, 0, 0, 0, 0, 0, 1]);
  applyStudyFocus(clip, frame, orbit, sample);
  const center = projectStudy(clip, frame, sample(300, 90), 800, 400);
  close(center[0], 400);
  close(center[1], 200);
  close(projectStudy(clip, frame, [300, 100, 505], 800, 400)[0], 400 + 8 * 10 * frame.k);
  close(projectStudy(clip, frame, [300, 90, 506], 800, 400)[1], 200 - 4 * 3 * frame.k);
  assert.equal(projectStudy(clip, frame, [300, 90, 990], 800, 400), undefined);
});
test("turn follows the short arc, settles exactly and leaves latest frame untouched", () => {
  const from = { x: 10, y: 20, yaw: 178, zoom: 1, relief: 1 };
  const to = { x: 12, y: 24, yaw: -178, zoom: 2, relief: 3 };
  assert.deepEqual(lerpView(from, to, 0.5), {
    x: 11,
    y: 22,
    yaw: -180,
    zoom: 1.5,
    relief: 2,
  });
  assert.deepEqual(lerpView(from, to, 1), to);
  assert.equal(from.yaw, 178);
});
test("pointer selects only visible study samples and the nearest depth when samples overlap", () => {
  const clip = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const xy = hitStudy(clip, frame, new Float32Array([0, 0, 0.3, 0, 0, -0.3, 0, 0, -1.5]), 200, 100, 400, 200);
  close(xy[0], 240);
  close(xy[1], 120 - 0.3 / frame.k);
  assert.equal(hitStudy(clip, frame, new Float32Array([0, 0, 0]), 280, 120, 400, 200), undefined);
});
