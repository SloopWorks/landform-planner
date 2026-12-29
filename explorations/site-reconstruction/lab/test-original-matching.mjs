import assert from "node:assert/strict";
import test from "node:test";
import "./original-matching.js";

const { match, valid } = globalThis.OriginalMatching;
const middle = [319.5, 239.5];
function camera([a, b, c], yaw = 0, k = 0) {
  const x = Math.cos(yaw),
    z = Math.sin(yaw);
  return {
    K: [
      [420, 0, middle[0]],
      [0, 470, middle[1]],
      [0, 0, 1],
    ],
    R: [
      [x, 0, z],
      [0, 1, 0],
      [-z, 0, x],
    ],
    t: [-x * a - z * c, -b, z * a - x * c],
    dist: [k, 0, 0, 0],
    size: [640, 480],
  };
}
function project({ R, K, t, dist }, [a, b, c]) {
  const [u, v, w] = R.map(([x, y, z], i) => a * x + b * y + c * z + t[i]);
  const m = 1 + (dist[0] * (u * u + v * v)) / (w * w);
  return [K[0][2] + (K[0][0] * u * m) / w, K[1][2] + (K[1][1] * v * m) / w];
}
const origin = camera([0, 0, 0]);
const cameras = {
  left: camera([-1.4, 0.3, 0.4], -0.07, -0.095),
  right: camera([1.3, 0.05, 0.15], 0.11, 0.24),
  middle: camera([0.2, -0.2, 0.1]),
  target: camera([-0.35, 1, 0.3], -0.04, -0.18),
};
const world = [0.7, 0.15, 7];
const picks = Object.fromEntries(
  ["left", "right", "middle"].map((key) => [key, project(cameras[key], world)]),
);
function near(p, q, tolerance = 1e-6) {
  assert.equal(p.length, q.length);
  p.forEach((x, i) => assert.ok(Math.abs(x - q[i]) < tolerance, x + " vs " + q[i]));
}

test("distorted and rotated original cameras predict a withheld pixel with no output coordinates in 3D", () => {
  const before = structuredClone({ cameras, picks });
  for (const obs of [{ left: picks.left, right: picks.right }, picks]) {
    const result = match(cameras, obs, "target");
    near(result.point, project(cameras.target, world));
    assert.ok(result.angleDeg > 20 && result.targetAngleDeg > 10);
    assert.deepEqual(Object.keys(result.errors), Object.keys(obs));
    assert.ok(result.maxPx < 1e-8);
    assert.equal(result.lines, undefined);
    assert.deepEqual(Object.keys(result).sort(), [
      "angleDeg",
      "errors",
      "maxPx",
      "point",
      "targetAngleDeg",
      "uncertaintyPx",
    ]);
    assert.ok(result.uncertaintyPx > 0);
    let largest = 0;
    for (const key in obs)
      for (const step of [-1, 1])
        for (const axis of [0, 1]) {
          const moved = structuredClone(obs);
          moved[key][axis] += step;
          const q = match(cameras, moved, "target").point;
          largest = Math.max(largest, Math.hypot(...q.map((x, i) => x - result.point[i])));
        }
    near([result.uncertaintyPx], [largest]);
  }
  const used = match(cameras, picks, "right");
  assert.equal(used.point, undefined);
  assert.equal(used.lines, undefined);
  assert.ok(used.maxPx < 1e-8);
  assert.deepEqual({ cameras, picks }, before);
});

test("one click limits the guide to the visible forward half-ray in pixel-center coordinates", () => {
  const c = { left: origin, right: camera([1, 0, 0]) };
  const r = match(c, { left: middle }, "right");
  assert.equal(r.point, undefined);
  assert.equal(r.lines.length, 1);
  near(r.lines[0][0], [0, middle[1]]);
  near(r.lines[0].at(-1), middle);
  const reverse = match(c, { right: middle }, "left");
  near(reverse.lines[0][0], [639, middle[1]]);
  near(reverse.lines[0].at(-1), middle);
  for (const target of [camera([0, 0, 0]), camera([0, 0, 3]), camera([1, 0, -3], Math.PI)]) {
    const invisible = match({ a: origin, target }, { a: middle }, "target");
    assert.equal(invisible.lines, undefined);
    assert.ok(invisible.reason);
  }
  const used = match(c, { left: middle }, "left");
  assert.equal(used.lines, undefined);
  assert.equal(used.point, undefined);
});

function distance([x, y], [a, b], [u, v]) {
  const dx = u - a,
    dy = v - b;
  const t = Math.max(0, Math.min(1, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - a - t * dx, y - b - t * dy);
}
test("the clipped epipolar curve follows actual lens distortion at different depths", () => {
  const at = (d) => [0.28 * d, 0.2 * d, d];
  for (const k of [0.4, -0.22]) {
    const a = camera([0, 0, 0], 0, 0.25),
      target = camera([1, 0, 0], 0.1, k);
    const { lines } = match({ a, target }, { a: project(a, at(5)) }, "target");
    assert.ok(lines?.[0].length > 3);
    for (const line of lines) for (const [x, y] of line) assert.ok(x >= 0 && x <= 639 && y >= 0 && y <= 479);
    for (const depth of [1.5, 2, 4, 7, 500]) {
      const expected = project(target, at(depth));
      const ds = lines.flatMap((line) => line.slice(1).map((b, i) => distance(expected, line[i], b)));
      assert.ok(Math.min(...ds) < 0.13);
    }
  }
});

test("weak baselines and disagreeing clicks retain diagnostics and only the first ray", () => {
  const c = { a: origin, b: camera([0.08, 0, 0]), target: camera([1, 0, 0]) };
  const first = match(c, { a: middle }, "target").lines;
  for (const b of [middle, project(c.b, [0, 0, 8])]) {
    const weak = match(c, { a: middle, b }, "target");
    assert.equal(weak.point, undefined);
    assert.ok(weak.angleDeg < 5);
    assert.match(weak.reason, /parallax/);
    assert.deepEqual(weak.lines, first);
  }
  const noisy = structuredClone(picks);
  noisy.middle[1] += 22;
  const result = match(cameras, noisy, "target");
  assert.ok(result.maxPx > 3);
  assert.equal(Object.keys(result.errors).length, 3);
  assert.equal(result.maxPx, result.errors.middle);
  assert.match(result.reason, /disagree/);
  assert.equal(result.point, undefined);
  assert.deepEqual(result.lines, match(cameras, { left: noisy.left }, "target").lines);
  assert.equal(match(cameras, noisy, "middle").lines, undefined);
});

test("rotating the lens at the same camera center cannot supply parallax", () => {
  const position = [2.1, 0.25, -0.37];
  const c = { a: camera(position), b: camera(position, 0.21), target: origin };
  const observations = { a: project(c.a, world) };
  assert.equal(match(c, observations, "b").lines, undefined);
  const r = match(c, { ...observations, b: project(c.b, world) }, "target");
  assert.ok(!r.point && !r.lines && r.reason);
});

test("hidden or inverted projections do not produce suggestions", () => {
  const a = camera([-1, 0, 0]),
    b = camera([1, 0, 0]);
  const behind = { a: project(a, [0, 0, -8]), b: project(b, [0, 0, -8]) };
  const r = match({ a, b, target: origin }, behind, "target");
  assert.ok(!r.point && !r.lines && r.reason);
  for (const target of [camera([0, 0, 10]), camera([100, 0, 0]), camera([-4, 0, 0], 0, -1)]) {
    const result = match({ ...cameras, target }, picks, "target");
    assert.ok(!result.point && !result.lines && result.reason);
    assert.ok(result.maxPx < 1e-8);
  }
});

test("missing data, invalid cameras, folded lenses and invalid picks fail closed", () => {
  assert.ok(valid(origin));
  const bad = [
    null,
    undefined,
    {},
    { ...origin, t: [0, NaN, 0] },
    {
      ...origin,
      K: [
        [0, 0, 320],
        [0, 420, 240],
        [0, 0, 1],
      ],
    },
    { ...origin, dist: [0, 0, 0.1, 0] },
    { ...origin, dist: [NaN, 0, 0, 0] },
    {
      ...origin,
      R: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, -1],
      ],
    },
    {
      ...origin,
      R: [
        [1, 1, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
    },
    { ...origin, size: [0, 20] },
    { ...origin, size: [1e8, 480] },
    { ...origin, size: [640, 400.2] },
  ];
  for (const target of bad) {
    assert.equal(valid(target), false);
    assert.ok(match({ ...cameras, target }, picks, "target").reason);
  }
  for (const obs of [
    null,
    {},
    [],
    { other: middle },
    { left: [640, 100] },
    { left: [-1, 0] },
    { left: [1, NaN] },
    { left: [Infinity, 0] },
    { right: ["2", 3] },
    { ...picks, other: middle },
    Object.fromEntries(Array.from({ length: 49 }, (_, i) => [String(i), middle])),
  ]) {
    const r = match(cameras, obs, "target");
    assert.ok(!r.point && !r.lines && r.reason);
  }
  assert.ok(match(cameras, picks, "missing").reason);
  assert.ok(match(null, null, null).reason);
  const folded = match({ a: camera([0, 0, 0], 0, -1), target: cameras.target }, { a: [0, 0] }, "target");
  assert.ok(!folded.point && !folded.lines && folded.reason);
});
