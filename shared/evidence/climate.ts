import { z } from "zod";
import { completeRain, convert } from "./units.ts";

export const climateIds = ["atlas14", "prism", "gridmet", "econet", "mtbs", "wqp"];
export const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
export const monthLengths = months.map((_, i) => new Date(Date.UTC(2025, i + 1, 0)).getUTCDate());

const depth = z.number().nonnegative().nullable();
const month = z.strictObject({ sum: depth, dailyMax: depth, validDays: z.int().min(0).max(31) });
const gridMet = z
  .strictObject({
    version: z.literal(1),
    id: z.literal("gridmet"),
    period: z.literal("2025"),
    retrieved: z.iso.date(),
    cell: z.strictObject({ row: z.int().min(0).max(584), column: z.int().min(0).max(1385) }),
    quantity: z.literal("precipitationDepth"),
    unit: z.literal("mm"),
    months: z.array(month).length(12),
  })
  .refine(
    (data) =>
      data.months.some((m) => m.validDays > 0) &&
      data.months.every(({ sum, dailyMax, validDays }, i) => {
        const days = monthLengths[i];
        if (validDays !== days) return validDays < days && sum === null && dailyMax === null;
        return (
          sum !== null &&
          dailyMax !== null &&
          dailyMax <= 3276.6 &&
          sum >= dailyMax &&
          sum <= dailyMax * days + 1e-8
        );
      }),
  );
export type GridMet = z.infer<typeof gridMet>;

export function gridCell(lat: number, lon: number) {
  const row = Math.round((49.4 - lat) * 24),
    column = Math.round((lon + 124.76666663333) * 24);
  if (
    !Number.isInteger(row) ||
    !Number.isInteger(column) ||
    row < 0 ||
    row >= 585 ||
    column < 0 ||
    column >= 1386
  )
    throw Error("Outside gridMET coverage.");
  return { row, column };
}

export function parseWeather(value: unknown, center: { lat: number; lon: number }) {
  const parsed = gridMet.safeParse(value);
  if (!parsed.success) throw Error("Unexpected precipitation series.");
  const data = parsed.data;
  const { row, column } = gridCell(center.lat, center.lon);
  if (data.cell.row !== row || data.cell.column !== column) throw Error("Unexpected weather reporting cell.");
  return data;
}

// Compatibility representation for the original response and local snapshot.
// New clients keep the validated monthly depths alongside this presentation.
export function presentWeather(data: GridMet, legacy = true): ClimateLayer {
  const inches = (n: number | null) => (n === null ? null : +convert(n, "mm", "in").toFixed(2));
  const total = completeRain(
    data.months.map((m) => m.sum),
    12,
  );
  return {
    id: data.id,
    scope: "regional",
    evidence: "modeled",
    date: data.period,
    credit: "gridMET · University of Idaho / Climatology Lab",
    summary:
      total === null
        ? "Incomplete year"
        : convert(total, "mm", "in").toFixed(2) + " in estimated precipitation",
    note: "Daily estimates from a ~4 km cell. A missing day leaves its month blank.",
    series: [
      {
        label: legacy ? "Monthly rain" : "Monthly precipitation",
        unit: "in",
        dates: months,
        values: data.months.map((m) => inches(m.sum)),
      },
      { label: "Wettest day", unit: "in", dates: months, values: data.months.map((m) => inches(m.dailyMax)) },
    ],
  };
}

const text = z.string().min(1).max(512);
const series = z.strictObject({
  label: text,
  unit: text,
  dates: z.array(text).max(12),
  values: z.array(z.number().nullable()).max(12),
});
const layerSchema = z.strictObject({
  id: z.string(),
  scope: z.enum(["regional", "nearby"]),
  evidence: z.enum(["observed", "modeled", "mapped", "reference"]),
  date: text,
  credit: text,
  summary: text,
  note: text,
  series: z.array(series).max(9).optional(),
  metrics: z
    .array(z.tuple([text, text]))
    .max(8)
    .optional(),
  empty: z.boolean().optional(),
});
export type ClimateLayer = z.infer<typeof layerSchema>;

export function parseClimate(
  id: string,
  raw: unknown,
  center: { lat: number; lon: number },
): ClimateLayer & { weather?: GridMet } {
  if (id === "gridmet") {
    const weather = parseWeather(raw, center);
    return { ...presentWeather(weather, false), weather };
  }
  const invalid = (): never => {
    throw Error("Unexpected climate result.");
  };
  const parsed = layerSchema.safeParse(raw);
  if (!parsed.success) return invalid();
  const layer = parsed.data;
  if (layer.id !== id || !climateIds.includes(id)) return invalid();
  if (id === "atlas14" || id === "prism") {
    const atlas = id === "atlas14",
      dates = atlas ? "1 2 5 10 25 50 100 200 500 1000".split(" ").map((s) => s + " yr") : months;
    const labels = atlas
      ? [1, 6, 24].flatMap((h) => ["", " low", " high"].map((s) => h + " h" + s))
      : ["Normal rainfall", "Mean temperature"];
    if (
      layer.evidence !== "modeled" ||
      layer.scope !== "regional" ||
      layer.empty !== undefined ||
      layer.metrics ||
      layer.series?.length !== (atlas ? 9 : 2) ||
      layer.series.some(
        (s, i) =>
          s.label !== labels[i] ||
          s.unit !== (!atlas && i === 1 ? "°F" : "in") ||
          s.dates.length !== dates.length ||
          s.values.length !== dates.length ||
          s.dates.some((d, j) => d !== dates[j]) ||
          s.values.some((v) => v !== null && (v < (!atlas && i === 1 ? -100 : 0) || v > 300)),
      ) ||
      layer.series[atlas ? 6 : 0].values.every((v) => v === null)
    )
      return invalid();
  } else {
    if (!layer.metrics || layer.series) return invalid();
    if (id === "econet") {
      if (
        layer.evidence !== "observed" ||
        layer.scope !== "regional" ||
        layer.metrics.length !== 5 ||
        layer.empty !== undefined
      )
        return invalid();
    } else if (
      layer.evidence !== (id === "mtbs" ? "mapped" : "reference") ||
      layer.scope !== "nearby" ||
      layer.empty !== (layer.metrics.length === 0)
    )
      return invalid();
  }
  return layer;
}
