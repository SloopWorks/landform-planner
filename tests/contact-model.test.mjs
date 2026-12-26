import assert from "node:assert/strict";
import test from "node:test";
import { contactModel } from "../landscape/contact-model.ts";

const box = (x0, y0, x1, y1) => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
];
const boundary = box(0, 0, 1000, 1000);
const station = (x, y, topCm, contact = "weathered") => ({
  xy: [x, y],
  topCm,
  bottomCm: topCm + 20,
  material: "Weathered schist",
  source: "Field log",
  date: "2026-12-19",
  waterCm: null,
  contact,
});
const A = station(10, 10, 50),
  B = station(110, 10, 150),
  C = station(10, 110, 250);
const logs = [A, B, C];
const approximately = (a, b) =>
  assert.ok(Number.isFinite(a) && Math.abs(a - b) < 1e-7, "expected " + b + " got " + a);
const surface = (rows = logs, geology) => contactModel(rows, "weathered", boundary, geology);

test("piecewise linear depths are local to the triangle, with no fallback or extrapolation", () => {
  const m = surface();
  assert.equal(m.count, 3);
  assert.match(m.note, /Accuracy unverified/);
  assert.match(m.note, /No mapped contacts/);
  for (const p of logs) approximately(m.estimate(...p.xy), p.topCm);
  approximately(m.estimate(60, 60), 200);
  approximately(m.estimate(20, 20), 80);
  for (const xy of [
    [61, 61],
    [0, 0],
    [9.9999, 10],
    [400, 400],
    [NaN, 10],
    [10, Infinity],
  ]) {
    assert.equal(m.estimate(...xy), null);
  }
});

test("non-cocircular observations use the Delaunay diagonal of the two possible local surfaces", () => {
  const fourth = station(110, 90, 450);
  // The circle through A, B and fourth excludes C. Their common diagonal
  // is A to fourth. Flipping the diagonal changes the value at its midpoint.
  const m = surface([...logs, fourth]);
  approximately(m.estimate(60, 50), 250);
  approximately(m.estimate(10, 10), 50);
  approximately(m.estimate(110, 90), 450);
});
test("a square remains deterministic under input permutations and a large translated origin", () => {
  const fourth = station(110, 110, 5);
  const rows = [...logs, fourth];
  const a = surface(rows),
    b = surface([fourth, C, B, A]);
  const off = 4000000;
  const shift = ([x, y]) => [x + off, y - off];
  const c = contactModel(
    rows.map((r) => ({ ...r, xy: shift(r.xy) })),
    "weathered",
    boundary.map(shift),
  );
  for (let x = 10; x <= 110; x += 10)
    for (let y = 10; y <= 110; y += 10) {
      const z = a.estimate(x, y);
      assert.ok(z >= 5 && z <= 250);
      approximately(b.estimate(x, y), z);
      approximately(c.estimate(...shift([x, y])), z);
    }
});
test("only explicit matching contacts participate and water levels or material names never define a rock surface", () => {
  const noContact = logs.map((r) => ({
    ...r,
    waterCm: 12,
    material: "Weathered bedrock",
    contact: undefined,
  }));
  assert.equal(surface(noContact).count, 0);
  const hard = logs.map((r) => ({
    ...r,
    topCm: r.topCm + 200,
    bottomCm: r.bottomCm + 200,
    contact: "hard",
  }));
  const combined = [...logs, ...hard, ...noContact];
  approximately(contactModel(combined, "hard", boundary).estimate(20, 20), 280);
  approximately(surface(combined).estimate(20, 20), 80);
  assert.equal(contactModel(logs, "hard", boundary).estimate(20, 20), null);
  assert.equal(surface([A, B, { ...C, xy: [-1, -1] }]).count, 2);
  assert.equal(surface([A, B, { ...C, topCm: NaN }]).count, 2);
  assert.equal(surface([A, B, { ...C, topCm: -5 }]).count, 2);
  assert.equal(surface([A, B, { ...C, bottomCm: 60 }]).count, 2);
});
test("repeat logs cannot create a surface alone and conflicting contacts never average", () => {
  const duplicate = { ...A, source: "different log", xy: [10.001, 10] };
  assert.equal(surface([A, duplicate, B]).count, 2);
  assert.equal(surface([A, duplicate, B]).estimate(10, 10), null);
  const conflict = surface([...logs, { ...duplicate, topCm: 55 }]);
  assert.equal(conflict.estimate(20, 20), null);
  assert.match(conflict.note, /Conflicting/);
  const impossible = [...logs, station(...B.xy, 5, "hard")];
  for (const kind of ["weathered", "hard"]) {
    const m = contactModel(impossible, kind, boundary);
    assert.equal(m.estimate(20, 20), null);
    assert.match(m.note, /deeper than hard/);
  }
});
test("collinear, near-collinear, too distant or excessive observations produce no unsupported estimate", () => {
  for (const rows of [
    [A, B, station(60, 10, 40)],
    [A, B, station(60, 11, 40)],
    [A, B, station(10, 339, 40)],
    [...logs, ...Array(198).fill(A)],
  ]) {
    assert.equal(surface(rows).estimate(10, 10), null);
  }
  const cluster = surface([...logs, station(700, 700, 10)]);
  approximately(cluster.estimate(20, 20), 80);
  assert.equal(cluster.estimate(250, 300), null);
});
test("a contact or narrow mapped hole inside a triangle blocks interpolation even when all observations share one unit", () => {
  const mapped = { rings: [boundary] };
  const small = box(60, 25, 60.1, 25.1);
  const other = { rings: [small] };
  const valid = surface(logs, { units: [mapped] });
  approximately(valid.estimate(20, 20), 80);
  assert.match(valid.note, /Mapped contacts/);
  for (const units of [
    [{ rings: [boundary, small] }],
    [other, mapped],
    [mapped, other],
    [{ rings: [box(1, 0, 50, 300)] }, { rings: [box(50, 0, 300, 300)] }],
    [{ rings: [box(1, 0, 20, 300)] }],
    [other],
  ]) {
    assert.equal(surface(logs, { units }).estimate(20, 20), null);
  }
  const notch = [
    [0, 0],
    [1000, 0],
    [1000, 1000],
    [66, 1000],
    [66, 20],
    [65, 20],
    [65, 1000],
    [0, 1000],
  ];
  assert.equal(contactModel(logs, "weathered", notch).estimate(20, 20), null);
});
test("up to 200 field logs reconstruct a planar top at all supported sites", () => {
  const grid = [];
  for (let i = 0; i < 20; i++)
    for (let j = 0; j < 10; j++) {
      const x = i * 30 + 5,
        y = j * 30 + 5;
      grid.push(station(x, y, 2 * x + 3 * y));
    }
  const m = surface(grid);
  assert.equal(m.count, 200);
  for (const p of grid) approximately(m.estimate(...p.xy), p.topCm);
  for (let i = 10; i < 250; i += 10) approximately(m.estimate(i, i), 5 * i);
});
