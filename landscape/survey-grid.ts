import type { Dataset } from "./model.ts";

type Samples = Int16Array | Float32Array;
interface Grid extends Dataset {
  columns: number;
  rows: number;
  elevations: Samples | Float64Array;
}

export interface ElevationGrid extends Grid {
  elevationOffset: number;
}

export interface Survey extends ElevationGrid {
  elevations: Samples;
}

/** The display needs the original cell layout even when a grade preview
 * uses a double-precision working surface. Never reinterpret a partial row. */
export function hasGrid(d: Dataset): d is Grid {
  const { columns, rows, elevations, spacing, noData, elevationOffset, elevationScale } = d;
  return (
    columns !== undefined &&
    rows !== undefined &&
    Number.isInteger(columns) &&
    Number.isInteger(rows) &&
    Math.min(columns, rows) >= 2 &&
    Math.max(columns, rows) <= 2500 &&
    Number.isFinite(spacing) &&
    spacing >= 0.05 &&
    Math.abs(d.width - columns * spacing) < 0.01 &&
    Math.abs(d.height - rows * spacing) < 0.01 &&
    (noData === undefined || Number.isFinite(noData)) &&
    (elevationOffset === undefined || Number.isFinite(elevationOffset)) &&
    (elevationScale === undefined || (Number.isFinite(elevationScale) && elevationScale > 0)) &&
    (elevations instanceof Int16Array ||
      elevations instanceof Float32Array ||
      (d.proposedGrade === true && elevations instanceof Float64Array)) &&
    elevations.length === columns * rows &&
    elevations.length <= 1_300_000
  );
}

export function hasSurvey(d?: Dataset): d is Survey {
  return !!d && !d.proposedGrade && hasGrid(d) && d.elevationOffset !== undefined;
}
