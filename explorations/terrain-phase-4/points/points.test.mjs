import test from "node:test";
import assert from "node:assert/strict";
import { decode, encode, frame, metres } from "./las.mjs";
import { checkpoints, records, study } from "./study.mjs";

const west = (mutate = (rows) => rows, options) => encode(mutate(records(0)), options);
const east = () => encode(records(1));

test("extracts a narrow ditch and ridge without filling gaps or using non-ground returns", () => {
  const result = study(west(), east());
  assert.equal(result.bytes, 12516);
  assert.equal(result.valid, 90);
  assert.equal(result.meanDistinctGroundPerM2, 274 / 96);
  for (const [row, col] of [
    [1, 1],
    [1, 2],
    [1, 3],
    [2, 1],
    [2, 2],
    [2, 3],
  ]) {
    assert.equal(result.grid[row * 12 + col], null);
  }
  assert.ok(result.grid[4] < result.grid[3] - 0.1);
  assert.ok(result.grid[8] > result.grid[9] + 0.2);
  assert.equal(result.seam.count, 16);
  assert.equal(result.checks.count, 12);
  assert.equal(result.checks.bias.toFixed(6), "-0.008167");
  assert.equal(result.checks.rmse.toFixed(6), "0.010472");
  assert.equal(result.checks.max.toFixed(6), "0.016000");
  assert.equal(result.checks.p95.toFixed(6), "0.016000");
  assert.equal(result.seam.max.toFixed(6), "0.012000");
  assert.equal(result.seam.steps.count, 8);
  assert.equal(result.seam.steps.max.toFixed(6), "0.092000");
  assert.equal(result.grid.length, 96);
  assert.deepEqual(
    study(
      west((rows) => rows.reverse()),
      east(),
    ).grid,
    result.grid,
  );
});

test("keeps half-open cell and strip edges, excludes conflicting duplicates and never borrows a missing owner", () => {
  const edge = { x: 1, y: 1, z: 30.1, classification: 2 };
  const boundary = west((rows) => [
    ...rows,
    edge,
    { ...edge, y: 1.1 },
    { ...edge, x: 1.1 },
    { ...edge, x: 7, z: 1000 },
    { ...edge, y: 8, z: 1000 },
  ]);
  const result = study(boundary, east());
  assert.equal(result.valid, 91);
  assert.equal(result.grid[13], 30.1);
  assert.equal(result.meanDistinctGroundPerM2, 277 / 96);
  const conflict = west((rows) => {
    const original = rows.find((p) => Math.floor(p.x) === 2 && Math.floor(p.y) === 4);
    return [...rows, { ...original, z: original.z + 0.01 }];
  });
  assert.equal(study(conflict, east()).grid[50], null);
  const gap = west((rows) => rows.filter((p) => Math.floor(p.x) !== 5 || Math.floor(p.y) !== 1));
  assert.equal(study(gap, east()).grid[17], null);
});

test("checks LAS raw header and point offsets independently of the decoder", () => {
  const b = west();
  const start = b.readUInt32LE(96);
  assert.equal(b.readUInt16LE(94), 375);
  assert.equal(b.readUInt16LE(393), 2112);
  assert.equal(b[start - 1], 0);
  assert.equal(b.readBigUInt64LE(247), 178n);
  assert.equal(b.length - start, 178 * 30);
  assert.equal(b.readDoubleLE(155), 6_000_003);
  assert.equal(b.readInt32LE(start), -2750);
  assert.equal(b.readInt32LE(start + 4), -3750);
  assert.equal(b.readInt32LE(start + 8), 1000);
  assert.equal(b[start + 16], 64);
  assert.equal(b[start + 17], 1);
  assert.equal(b[start + 120 + 16], 2);
});

test("uses signed integers, XYZ offsets and separate legacy survey foot and international foot units", () => {
  assert.equal(metres("us-ft"), 1200 / 3937);
  assert.equal(metres("ft"), 0.3048);
  const units = { ...frame, xy: "us-ft", z: "ft" };
  const data = west(undefined, { reference: units, scale: [0.002, 0.003, 0.004] });
  assert.ok(study(data, east(), { westFrame: units }).checks.max < 0.02);
  assert.throws(() => study(data, east(), { westFrame: { ...units, xy: "ft" } }), /WKT/);
  assert.throws(() => study(data, east(), { westFrame: { ...units, z: "us-ft" } }), /WKT/);
  const mixed = { ...frame, xy: "ft", z: "us-ft" };
  assert.ok(study(west(), encode(records(1), { reference: mixed }), { eastFrame: mixed }).checks.max < 0.02);
});

test("fails closed on incompatible units, reference, axes, geoid, epoch and missing metadata", () => {
  for (const change of [
    { xy: "degree" },
    { z: "fathom" },
    { axes: "NEU" },
    { horizontal: "other" },
    { vertical: "ellipsoid" },
    { geoid: undefined },
    { geoid: "unknown" },
    { epoch: 2025 },
    { survey: null },
  ]) {
    assert.throws(() => study(west(), east(), { westFrame: { ...frame, ...change } }), /reference|unit/);
  }
});

test("rejects a self-consistent header over shifted returns and missing or duplicated targets", () => {
  for (const key of ["x", "y"]) {
    const changed = west((rows) => rows.map((p) => ({ ...p, [key]: p[key] + 0.04 })));
    assert.throws(() => study(changed, east()), /registration/);
  }
  const missing = west((rows) => rows.filter((p) => p.classification !== 64));
  assert.throws(() => study(missing, east()), /registration/);
  const duplicate = west((rows) => [...rows, rows.find((p) => p.classification === 64)]);
  assert.throws(() => study(duplicate, east()), /registration/);
});

test("requires distributed seam support and rejects vertical disagreement before selecting samples", () => {
  const changed = west((rows) => rows.map((p) => (p.x >= 5 && p.x < 7 ? { ...p, z: p.z + 0.1 } : p)));
  assert.throws(() => study(changed, east()), /seam/);
  const sparse = west((rows) => rows.filter((p) => p.classification === 64 || p.x < 5 || p.y < 4));
  assert.throws(() => study(sparse, east()), /seam/);
});

test("withholds a result for missing, reused, unsupported or failed elevation checks", () => {
  const { grid } = study(west(), east());
  for (const checks of [
    checkpoints.slice(1),
    Array(12),
    Array(12).fill(checkpoints[0]),
    [[1, 1, 30], ...checkpoints.slice(1)],
    [[0, 0, NaN], ...checkpoints.slice(1)],
    checkpoints.map(([x, y]) => [x, y, grid[y * 12 + x]]),
  ]) {
    assert.throws(() => study(west(), east(), { checks }), /checkpoint/);
  }
  const shifted = west((rows) => rows.map((p) => (p.x < 5 ? { ...p, z: p.z + 1 } : p)));
  assert.throws(() => study(shifted, east()), /checkpoint/);
  const gap = west((rows) => rows.filter((p) => p.classification === 64 || p.x >= 1 || p.y >= 1));
  assert.throws(() => study(gap, east()), /checkpoint/);
});

test("limits decoded records even inside the byte budget", () => {
  const points = Array(4096).fill(records(0)[0]);
  const data = encode(points);
  let count = 0;
  decode(data, frame, () => count++);
  assert.equal(count, 4096);
  assert.throws(() => encode([...points, points[0]]), /budget/);
  const tooMany = Buffer.concat([data, data.subarray(-30)]);
  tooMany.writeBigUInt64LE(4097n, 247);
  tooMany.writeBigUInt64LE(4097n, 255);
  assert.throws(() => decode(tooMany, frame, () => count++), /count/);
  assert.equal(count, 4096);
});

test("requires usable return metadata and ignores only the intended class flags", () => {
  const changed = (flags) =>
    west((rows) =>
      rows.map((p) => (p.classification === 2 && p.x < 1 && p.y < 1 && !p.flags ? { ...p, flags } : p)),
    );
  for (const flags of [1, 4, 8, 6, 12]) assert.throws(() => study(changed(flags), east()), /checkpoint/);
  assert.equal(study(changed(2), east()).valid, 90); // key point
  const malformed = west();
  malformed[malformed.readUInt32LE(96) + 14] = 0;
  assert.throws(() => study(malformed, east()), /return/);
});

test("corrupt or compressed headers, invalid counts, nonfinite scales and an interrupted decode fail closed", () => {
  for (const corrupt of [
    (b) => b.subarray(0, -1),
    (b) => b.subarray(0, 30),
    () => Buffer.alloc(131073),
    (b) => b.fill(0, 0, 4),
    (b) => b.fill(134, 104, 105),
    (b) => b.fill(0, 96, 100),
    (b) => b.fill(255, 247, 255),
    (b) => b.fill(0, 255, 263),
    (b) => b.fill(255, 131, 139),
    (b) => b.fill(0, 147, 155),
    (b) => b.fill(0, 155, 163),
    (b) => b.fill(0, 179, 187),
    (b) => b.fill(0, 429, 430),
    (b) => b.fill(0, 105, 107),
  ])
    assert.throws(() => decode(corrupt(west()), frame, () => {}));
  const controller = new AbortController();
  let read = 0;
  assert.throws(
    () =>
      decode(
        west(),
        frame,
        () => {
          if (++read === 10) controller.abort();
        },
        controller.signal,
      ),
    /abort/i,
  );
  assert.equal(read, 10);
});
