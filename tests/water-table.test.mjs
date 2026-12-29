import assert from "node:assert/strict";
import test from "node:test";
import { studyTable } from "../landscape/study-table.ts";
import { routeStops, waterMesh, pickFlow } from "../landscape/water-table.ts";

const site = {
  boundary: [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
  ],
};
const box = { left: 0, top: 0, width: 4, height: 4, columns: 4, rows: 4 };
const sample = (x, y) => [x, y, x === y ? 0 : 10];

test("diagonal flow splits at the same ridge as the two terrain triangles", () => {
  const model = studyTable(site, sample, box);
  const mesh = waterMesh(
    model,
    [
      [1.5, 1.5],
      [-1, 1],
    ],
    1,
  );
  const segments = [];
  assert.equal(mesh.indices.length, 54);
  assert.equal(mesh.data.filter((n, i) => i % 7 === 6 && n === 1).length, 1);
  const len = mesh.drape([0.5, 0.5], [1.5, 1.5], (...args) => segments.push(args));
  assert.equal(len, Math.SQRT2);
  assert.equal(segments.length, 2);
  assert.deepEqual(segments[0][1], segments[1][0]);
  assert.equal(segments[0][3], len / 2);
  assert.equal(segments[1][3], len);
  assert.ok(Math.abs(segments[0][1][1] - segments[0][0][1] - 10 * 0.3048) < 1e-6);
  assert.deepEqual(mesh.onMesh([1, 1]), segments[0][1]);
});

test("no water triangles, route segments or shaded cells span missing support", () => {
  const model = studyTable(site, (x, y) => (x === 1.5 ? undefined : sample(x, y)), box);
  const mesh = waterMesh(model, [[1.5, 1.5]], 1);
  assert.equal(mesh.indices.length, 18);
  assert.equal(mesh.data.filter((n, i) => i % 7 === 6 && n === 1).length, 0);
  const pieces = [];
  mesh.drape([0.5, 2], [3.5, 2], (a, b, start, end) => pieces.push([start, end]));
  assert.deepEqual(pieces, [
    [2, 2.5],
    [2.5, 3],
  ]);
  assert.equal(mesh.onMesh([1.5, 2]), undefined);
  const water = { links: [{ a: [0.5, 2], b: [3.5, 2] }] };
  // Look straight down on the clipped span. The middle of the missing
  // strip must not pick the link. The visible third still maps to study XY.
  const clip = new Float32Array([1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1]);
  assert.equal(pickFlow(mesh.drape, clip, water, 84.76, 100, 200, 200), undefined);
  const hit = pickFlow(mesh.drape, clip, water, 130.48, 100, 200, 200);
  assert.ok(Math.abs(hit[0] - 3) < 1e-6 && hit[1] === 2);
});

test("route camera stands at eye height and faces upstream only at the last stop", () => {
  const { frame } = studyTable(site, sample, box);
  const trace = {
    points: [
      [0.5, 0.5],
      [1.5, 0.5],
      [2.5, 0.5],
    ],
    distances: [0, 1, 2],
    heights: [1, 1, 1],
  };
  const { stations } = routeStops(trace, frame);
  assert.equal(stations.length, 3);
  assert.ok(Math.abs(stations[0].eye[1] - (1.65 + (1 - frame.cz) * frame.k)) < 1e-7);
  assert.ok(stations[0].forward[0] > 0 && stations[2].forward[0] < 0);
  assert.deepEqual(routeStops({ ...trace, heights: [null, null, null] }, frame).stations, []);
  assert.deepEqual(routeStops({ ...trace, points: [trace.points[0]] }, frame).stations, []);
});

test("table pick uses perspective distance and ignores the back of the eye", () => {
  const links = [{ a: [0, 0], b: [1, 1] }];
  const clip = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1]);
  const flat = (_a, _b, emit) => emit([0, 0, 0], [1, 0, 1], 0, Math.SQRT2);
  const p = pickFlow(flat, clip, { links }, 125, 100, 200, 200);
  assert.deepEqual(p, [1 / 3, 1 / 3]);
  clip[15] = -2;
  assert.equal(pickFlow(flat, clip, { links }, 125, 100, 200, 200), undefined);
});
