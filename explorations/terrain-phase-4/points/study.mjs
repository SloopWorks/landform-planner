import { decode, encode, frame } from "./las.mjs";

// Rows in this local experiment increase northward. No planner coordinates.
const width = 12,
  height = 8,
  size = width * height;
const targets = [
  [0.25, 0.25],
  [6.75, 0.25],
  [0.25, 7.75],
  [6.75, 7.75],
];
const ditch = 4,
  ridge = 8;

// Prescribed independently of any decoded sample or fitted transform.
// [column, row, ideal elevation at the cell centre in metres]
export const checkpoints = Object.freeze(
  [
    [0, 0, 30],
    [4, 0, 30.07],
    [8, 0, 30.98],
    [11, 0, 30.88],
    [0, 3, 29.85],
    [4, 3, 29.92],
    [8, 3, 30.83],
    [11, 3, 30.73],
    [0, 7, 29.65],
    [4, 7, 29.72],
    [8, 7, 30.63],
    [11, 7, 30.53],
  ].map(Object.freeze),
);

export function records(strip) {
  const start = strip * 5;
  // Class 64 is the fixture's user-defined horizontal target. Its Z is unused.
  const rows = targets.map(([x, y], n) => ({ x: x + start, y, z: 32, classification: 64, id: n + 1 }));
  for (let col = start; col < start + 7; col++) {
    for (let row = 0; row < height; row++) {
      if (row === 1 && col === 1) continue; // missing pulse coverage
      const centre = 30 + 0.08 * col - 0.05 * row - (col === ditch ? 0.25 : 0) + (col === ridge ? 0.34 : 0);
      const noise = (((3 * col + 5 * row + strip * 3) % 9) - 4) * 0.002;
      for (const dx of [-0.2, 0, 0.2]) {
        const dy = dx === 0 ? 0.16 : -0.08;
        const point = {
          x: col + 0.5 + dx,
          y: row + 0.5 + dy,
          z: centre + 0.08 * dx - 0.05 * dy + noise,
          classification: 2,
          flags: 0,
        };
        if (row === 1 && col === 2) point.flags = 4; // withheld
        if (row === 1 && col === 3) point.flags = 8; // overlap
        if (row === 2 && col === 1) point.classification = 17; // bridge only
        if (row === 2 && col === 2 && dx === 0) point.z += 10; // misclassified spike
        if (row === 2 && col === 3) {
          if (dx !== 0) continue;
          rows.push(point, point); // three records at only one position
        }
        rows.push(point);
      }
    }
  }
  for (const [classification, flags] of [
    [3, 0],
    [4, 0],
    [5, 0],
    [6, 0],
    [7, 0],
    [18, 0],
    [2, 1],
    [2, 4],
    [2, 8],
  ]) {
    rows.push({ x: start + 0.6, y: 0.6, z: 80, classification, flags });
  }
  return rows;
}

function stripGrid(bytes, strip, ref, signal) {
  const start = strip * 5;
  const cells = Array.from({ length: size }, () => new Map());
  const found = new Set();
  let horizontalMax = 0;
  decode(
    bytes,
    ref,
    ({ x, y, z, flags, classification, id }) => {
      if (flags & 13) return; // synthetic, withheld or overlap
      if (classification === 64) {
        const target = targets[id - 1];
        if (!target || found.has(id)) throw new Error("Ambiguous registration target");
        found.add(id);
        horizontalMax = Math.max(horizontalMax, Math.hypot(x - (target[0] + start), y - target[1]));
        return;
      }
      if (classification !== 2 || x < start || x >= start + 7 || y < 0 || y >= height) return;
      const cell = cells[Math.floor(y) * width + Math.floor(x)];
      const key = x + "," + y;
      // Coincident observations cannot increase support. Conflicting heights veto a cell.
      cell.set(key, cell.has(key) && cell.get(key) !== z ? NaN : z);
    },
    signal,
  );
  if (found.size !== targets.length || horizontalMax > 0.01) throw new Error("Failed registration");
  const grid = cells.map((cell) => {
    if (cell.size < 3) return null;
    const values = [...cell.values()].sort((a, b) => a - b);
    if (!values.every(Number.isFinite) || values.at(-1) - values[0] > 0.25) return null;
    const mid = Math.floor(values.length / 2);
    return (values[mid] + values[Math.floor((values.length - 1) / 2)]) / 2;
  });
  return { grid, horizontalMax, density: cells.map((cell) => cell.size) };
}

function metrics(values) {
  const count = values.length;
  const absolute = values.map(Math.abs).sort((a, b) => a - b);
  return {
    count,
    bias: values.reduce((a, b) => a + b, 0) / count,
    rmse: Math.sqrt(values.reduce((a, b) => a + b * b, 0) / count),
    p95: absolute[Math.ceil(0.95 * count) - 1],
    max: absolute.at(-1),
  };
}

function compare(west, east) {
  const pairs = [],
    steps = [],
    quadrants = new Set();
  for (let row = 0; row < height; row++) {
    const i = row * width + 5;
    for (const k of [i, i + 1]) {
      if (west[k] === null || east[k] === null) continue;
      pairs.push(east[k] - west[k]);
      quadrants.add((k - i) * 2 + Number(row >= height / 2));
    }
    if (west[i] !== null && east[i + 1] !== null) steps.push(east[i + 1] - west[i]);
  }
  const overlap = metrics(pairs);
  if (pairs.length < 8 || quadrants.size !== 4 || !steps.length || overlap.max > 0.05) {
    throw new Error("Unsupported or inconsistent seam");
  }
  return { ...overlap, steps: metrics(steps) };
}

function evaluate(grid, checks) {
  if (!Array.isArray(checks) || checks.length !== checkpoints.length) throw new Error("Missing checkpoints");
  const residuals = checkpoints.map(([col, row, expected], i) => {
    const check = checks[i];
    const sample = grid[row * width + col];
    if (col !== check?.[0] || row !== check[1] || expected !== check[2] || !Number.isFinite(sample))
      throw new Error("Invalid checkpoint support");
    return sample - expected;
  });
  const result = metrics(residuals);
  if (result.max > 0.05) throw new Error("Failed checkpoint tolerance");
  return result;
}

export function study(
  westBytes,
  eastBytes,
  { westFrame = frame, eastFrame = frame, checks = checkpoints, signal } = {},
) {
  const west = stripGrid(westBytes, 0, westFrame, signal);
  const east = stripGrid(eastBytes, 1, eastFrame, signal);
  const seam = compare(west.grid, east.grid);
  const owners = Array.from({ length: size }, (_, i) => (i % width < 6 ? west : east));
  const grid = owners.map((owner, i) => owner.grid[i]);
  const density = owners.map((owner, i) => owner.density[i]);
  return {
    bytes: westBytes.length + eastBytes.length,
    horizontalMax: Math.max(west.horizontalMax, east.horizontalMax),
    seam,
    checks: evaluate(grid, checks),
    meanDistinctGroundPerM2: density.reduce((a, b) => a + b, 0) / size,
    valid: grid.filter(Number.isFinite).length,
    cells: size,
    grid,
  };
}

if (import.meta.main) {
  const { grid, ...report } = study(encode(records(0)), encode(records(1)));
  console.log(JSON.stringify(report, null, 2));
}
