import { z } from "zod";

// Optional proposal commands in a v1 study. Survey feet, east/south from the
// northwest corner. Positive delta adds material, negative delta cuts it.
export const gradeLimit = 32;
const distance = z.number().min(0).max(500000);
export const gradeStrokesSchema = z
  .array(
    z.strictObject({
      points: z
        .array(z.tuple([distance, distance]))
        .min(2)
        .max(256),
      radius: z.number().min(5).max(200),
      delta: z
        .number()
        .min(-5)
        .max(5)
        .refine((v) => Math.abs(v) >= 0.05),
    }),
  )
  .max(gradeLimit);
export type GradeStroke = z.infer<typeof gradeStrokesSchema>[number];
export const minimumGradeRadius = (spacing: number) =>
  Math.max(5, Math.ceil(2 * spacing));

// Bound the work to rebuild *all* edits before evaluating any of them.
// The browser visits one radius-padded rectangle per line segment.
export function gradeFits(
  grid: {
    width: number;
    height: number;
    spacing: number;
    columns: number;
    rows: number;
  },
  strokes: GradeStroke[],
) {
  const { width, height, spacing, columns, rows } = grid;
  let budget = 24_000_000;
  for (const { points, radius } of strokes) {
    if (radius < minimumGradeRadius(spacing)) return false;
    for (const [i, [x, y]] of points.entries()) {
      if (x > width || y > height) return false;
      if (!i) continue;
      const [a, b] = points[i - 1];
      if (a === x && b === y) return false;
      const cells = (span: number) =>
        Math.ceil((Math.abs(span) + 2 * radius) / spacing) + 1;
      budget -= Math.min(columns, cells(x - a)) * Math.min(rows, cells(y - b));
      if (budget < 0) return false;
    }
  }
  return true;
}
