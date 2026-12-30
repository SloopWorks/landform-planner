// Synthetic lab only. All coordinates are metres east and north in one local frame.
export function interpolate(read, x, y) {
  const i = Math.floor(x), j = Math.floor(y);
  let z = 0;
  for (const u of [i, i + 1]) for (const v of [j, j + 1]) {
    const weight = (1 - Math.abs(x - u)) * (1 - Math.abs(y - v));
    if (!weight) continue;
    const sample = read(u, v);
    if (!Number.isFinite(sample)) return null;
    z += weight * sample;
  }
  return z;
}

export function gradient(read, i, j, pitch) {
  let east = 0, north = 0;
  for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) {
    const z = read(i + u, j + v);
    if (!Number.isFinite(z)) return null;
    east += u * z;
    north += v * z;
  }
  return [east / (6 * pitch), north / (6 * pitch)];
}

export function statistics(errors) {
  const known = errors.filter(Number.isFinite);
  const valid = known.length, total = errors.length;
  if (!valid) return { valid, total, bias: null, rmse: null, p95: null, max: null };
  const bias = known.reduce((s, x) => s + x, 0) / valid;
  const rmse = Math.sqrt(known.reduce((s, x) => s + x * x, 0) / valid);
  const absolute = known.map(Math.abs).sort((a, b) => a - b);
  return { valid, total, bias, rmse, p95: absolute[Math.ceil(valid * 0.95) - 1], max: absolute.at(-1) };
}

// Compare at known positions and orientations. Never search or infer origins.
export function contrast(shape, ground, surface) {
  if (shape === "canopy") {
    const base = ground(0, 0), top = surface(0, 0);
    return [base, top].every(Number.isFinite) ? top - base : null;
  }
  if (shape === "depression" || shape === "ditch") {
    const sample = [ground(0, 0), ground(-2, 0), ground(2, 0), ground(0, -2), ground(0, 2)];
    if (!sample.every(Number.isFinite)) return null;
    const [center, west, east, south, north] = sample;
    const across = (west + east) / 2 - center;
    const along = (south + north) / 2 - center;
    return shape === "depression" ? Math.min(across, along) : across - Math.abs(along);
  }
  if (shape !== "terrace" && shape !== "bench") throw new RangeError("Unknown form");
  const sample = [-6, -1, 1, 6].map(x => ground(x, 0));
  if (!sample.every(Number.isFinite)) return null;
  const [left, west, east, right] = sample;
  const step = (east - west) - (right - left) / 6;
  return shape === "bench" ? -step : step;
}

const plane = (x, y) => 0.25 * x + 0.05 * y;
const bell = (r, width) => Math.exp(-0.5 * (r / width) ** 2);
const forms = {
  depression: (x, y) => -0.6 * bell(Math.hypot(x, y), 0.8),
  ditch: x => -0.6 * bell(x, 0.48),
  terrace: x => 0.36 * Math.tanh(x / 0.4),
  bench: x => -0.25 * x * Math.max(0, Math.min(1, (3 - Math.abs(x)) / 1.5)),
  canopy: (x, y) => 8 * bell(Math.hypot(x, y), 1.15),
};
const section = (x, y) => 0.05 * x + 0.08 * y + 0.3 * Math.sin(x) - 0.6 * bell(x, 0.48);
const derivative = x => [0.05 + 0.3 * Math.cos(x) + 0.6 * x * bell(x, 0.48) / 0.48 ** 2, 0.08];
const grade = (dx, dy) => 100 * Math.hypot(dx, dy);
// Dot product between the upward unit normal and a NW light at 45 degrees.
const shade = (dx, dy) => Math.max(0, (0.5 * (dx - dy) + Math.SQRT1_2) / Math.hypot(dx, dy, 1));

function randomSequence(seed) {
  return () => {
    seed = (seed + 0x9e3779b9) >>> 0;
    let z = Math.imul(seed ^ (seed >>> 16), 0x21f0aaad);
    z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
    return ((z ^ (z >>> 15)) >>> 0) / 2 ** 32;
  };
}

// One noisy observation per node, reused at every station. Resample only inside the grid.
function grid(truth, { pitch, sigma, fx, fy }, seed) {
  const uniform = randomSequence(seed);
  const radius = Math.ceil(6 / pitch) + 3;
  const rows = [];
  for (let j = -radius; j <= radius; j++) {
    const row = [];
    for (let i = -radius; i <= radius; i++) {
      row.push(truth((i + fx) * pitch, (j + fy) * pitch) + (2 * uniform() - 1) * Math.sqrt(3) * sigma);
    }
    rows.push(row);
  }
  const read = (i, j) => rows[j + radius]?.[i + radius];
  const at = fn => (x, y) => interpolate(fn, x / pitch - fx, y / pitch - fy);
  return { height: at(read), component: axis => at((i, j) => gradient(read, i, j, pitch)?.[axis]) };
}

function residual(observed, expected) {
  return Number.isFinite(observed) && Number.isFinite(expected) ? observed - expected : null;
}

function relief(series) {
  return series.every(Number.isFinite) ? Math.max(...series) - Math.min(...series) : null;
}

function transect(settings, seed, errors, truth, slopes) {
  const terrain = grid(truth, settings, seed);
  const east = terrain.component(0), north = terrain.component(1);
  const actual = [], expected = [];
  for (let station = -32; station <= 32; station++) {
    const x = station / 8;
    actual.push(terrain.height(x, 0));
    expected.push(truth(x, 0));
    errors.profile.push(residual(actual.at(-1), expected.at(-1)));
    const components = [east(x, 0), north(x, 0)];
    const supported = components.every(Number.isFinite);
    errors.slope.push(residual(supported ? grade(...components) : null, grade(...slopes(x))));
    errors.hillshade.push(residual(supported ? shade(...components) : null, shade(...slopes(x))));
  }
  errors.relief.push(residual(relief(actual), relief(expected)));
}

function experiment(pitch, sigma, trials) {
  const random = randomSequence(0x4d504c);
  const errors = { profile: [], slope: [], hillshade: [], relief: [] };
  const controls = { profile: [], slope: [], hillshade: [], relief: [] };
  const scores = {};
  for (const shape of Object.keys(forms)) {
    errors[shape] = [];
    scores[shape] = { hits: 0, falseAlarms: 0, validControls: 0 };
  }
  for (let trial = 0; trial < trials; trial++) {
    const settings = { pitch, sigma, fx: random(), fy: random() };
    const seed = () => Math.floor(random() * 2 ** 32);
    const sectionSeed = seed();
    transect(settings, sectionSeed, errors, section, derivative);
    transect(settings, sectionSeed, controls, plane, () => [0.25, 0.05]);
    for (const [shape, form] of Object.entries(forms)) {
      const canopy = shape === "canopy";
      const positive = (x, y) => plane(x, y) + form(x, y);
      const commonSeed = seed();
      const measured = grid(positive, settings, commonSeed).height;
      const blank = grid(plane, settings, commonSeed).height;
      const base = canopy ? grid(plane, settings, seed()).height : null;
      const truth = canopy ? contrast(shape, plane, positive) : contrast(shape, positive);
      const observed = canopy ? contrast(shape, base, measured) : contrast(shape, measured);
      const control = canopy ? contrast(shape, base, blank) : contrast(shape, blank);
      errors[shape].push(residual(observed, truth));
      const threshold = canopy ? 2 : 0.30;
      if (Number.isFinite(observed) && observed >= threshold) scores[shape].hits++;
      if (Number.isFinite(control)) {
        scores[shape].validControls++;
        if (control >= threshold) scores[shape].falseAlarms++;
      }
    }
  }
  const row = { pitch, sigma, plane: {} };
  for (const [key, values] of Object.entries(controls)) row.plane[key] = statistics(values);
  for (const [key, values] of Object.entries(errors)) row[key] = { ...statistics(values), ...scores[key] };
  return row;
}

export function benchmark(trials = 100) {
  return [0.5, 1, 2, 4].flatMap(pitch => [0, 0.05, 0.15].map(sigma => experiment(pitch, sigma, trials)));
}

export function table(rows) {
  return rows.map(({ pitch, sigma, profile, slope, hillshade, relief, depression, ditch, terrace, bench, canopy }) => {
    const values = [profile, slope, hillshade, relief].map(s => s.rmse.toFixed(3));
    const forms = [depression, ditch, terrace, bench, canopy].map(s =>
      s.rmse.toFixed(3) + " · " + s.hits + "/" + s.falseAlarms);
    return "| " + [pitch, sigma, ...values, ...forms].join(" | ") + " |";
  }).join("\n");
}

if (import.meta.main) {
  const rows = benchmark();
  console.log(process.argv.includes("--table") ? table(rows) : JSON.stringify(rows, null, 2));
}
