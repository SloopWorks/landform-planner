// Convert raw values once. Coordinates and existing wire values keep their own units.
// A dimension controls conversion. Quantity, time and reference control arithmetic.
const units = {
  m: ["length", 1],
  ft: ["length", 0.3048],
  "us-ft": ["length", 1200 / 3937],
  cm: ["length", 0.01],
  mm: ["length", 0.001],
  in: ["length", 0.0254],
  km: ["length", 1000],
  m2: ["area", 1],
  ft2: ["area", 0.3048 ** 2],
  "us-ft2": ["area", (1200 / 3937) ** 2],
  km2: ["area", 1e6],
  "mm/h": ["rate", 1],
  "in/h": ["rate", 25.4],
  degC: ["absolute", 1],
  degF: ["absolute", 5 / 9],
  K: ["absolute", 1],
  deltaK: ["difference", 1],
  deltaF: ["difference", 5 / 9],
  fraction: ["ratio", 1],
  "%": ["ratio", 0.01],
  gradient: ["slope", 1],
  slopePct: ["slope", 0.01],
  slopeDeg: ["slope", 1],
} as const;
export type Unit = keyof typeof units;
export const metresPerInternationalFoot = units.ft[1];
export const metresPerSurveyFoot = units["us-ft"][1];
function finite(n: number) {
  if (!Number.isFinite(n)) throw new Error("Invalid measurement.");
  return n;
}
export function convert(value: number, from: Unit, to: Unit): number {
  finite(value);
  if (!Object.hasOwn(units, from) || !Object.hasOwn(units, to) || units[from][0] !== units[to][0])
    throw new Error("Incompatible units.");
  if (from === "slopeDeg" && Math.abs(value) >= 90) throw new Error("Slope must be below vertical.");
  if (from === to) return value;
  const amount =
    from === "slopeDeg"
      ? Math.tan((value * Math.PI) / 180)
      : (from === "degF" ? value - 32 : from === "K" ? value - 273.15 : value) * units[from][1];
  const n = amount / units[to][1];
  return finite(
    to === "degF" ? n + 32 : to === "K" ? n + 273.15 : to === "slopeDeg" ? (Math.atan(n) * 180) / Math.PI : n,
  );
}
interface Decoding {
  unit: Unit;
  scale: number;
  offset: number;
  fill: number | null;
  min: number;
  max: number;
}
export function decodeMeasurement(raw: number | null, spec: Decoding, to: Unit) {
  if (raw == null || raw === spec.fill) return null;
  const value = finite(raw) * finite(spec.scale) + finite(spec.offset);
  if (value < finite(spec.min) || value > finite(spec.max)) throw new Error("Out-of-range measurement.");
  return convert(value, spec.unit, to);
}
// Sum a complete sequence of daily or monthly depths in mm. The decoder checks the calendar.
export function completeRain(samples: readonly (number | null)[], expectedCount: number) {
  if (!Number.isInteger(expectedCount) || expectedCount < 1 || samples.length !== expectedCount) return null;
  let amount = 0;
  for (const v of samples) {
    if (v == null) return null;
    if (finite(v) < 0) throw new Error("Invalid precipitation.");
    amount += v;
  }
  return finite(amount);
}
