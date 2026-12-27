import {
  gradeFits,
  gradeLimit,
  gradeStrokesSchema,
  minimumGradeRadius,
  type GradeStroke,
} from "../shared/grade.ts";
import { fineSurvey } from "../shared/survey.ts";
import { type Dataset, type Site } from "./model.ts";
import { scanline } from "./terrain-model.ts";
import type { Ground } from "./view.ts";
import type { XY } from "./types.ts";
import { coveredStroke } from "./workspace-paint.ts";

export type { GradeStroke };
export interface GradeInfo {
  available: boolean;
  reason: string;
  minRadius: number;
  count: number;
  limit: number;
  minChange: number;
  maxChange: number;
  changedCells: number;
}

interface Survey extends Dataset {
  columns: number;
  rows: number;
  elevations: Int16Array | Float32Array;
  elevationOffset: number;
  elevationScale?: number;
  noData?: number;
  detailSource?: { elevationSpacing?: number };
}

// Keep the working surface disposable. Every restore and undo starts with
// the original samples. No survey bytes enter the command list.
const proposals = new WeakMap<
  Dataset,
  { source: Survey; strokes: GradeStroke[]; info: GradeInfo }
>();
export const surveyDataset = (d?: Dataset) =>
  d && (proposals.get(d)?.source ?? d);
export const gradeStrokes = (d?: Dataset) => d && proposals.get(d)?.strokes;

function usable(d?: Dataset): d is Survey {
  const g = d as Survey | undefined;
  return (
    !!g &&
    !g.proposedGrade &&
    g.planningAllowed !== false &&
    (fineSurvey(g) ||
      (!g.live &&
        !g.localImport &&
        g.crs === "EPSG:6543" &&
        g.spacing === 3.125)) &&
    g.spacing >= 0.05 &&
    Number.isFinite(g.elevationOffset) &&
    (g.elevationScale ?? 0.01) > 0 &&
    Number.isInteger(g.columns) &&
    Number.isInteger(g.rows) &&
    Math.min(g.columns, g.rows) >= 2 &&
    Math.max(g.columns, g.rows) <= 2500 &&
    Math.abs(g.width - g.columns * g.spacing) < 0.01 &&
    Math.abs(g.height - g.rows * g.spacing) < 0.01 &&
    (g.elevations instanceof Int16Array ||
      g.elevations instanceof Float32Array) &&
    g.elevations.length === g.columns * g.rows &&
    g.elevations.length <= 1_300_000
  );
}

export function gradeInfo(dataset?: Dataset): GradeInfo {
  const current = dataset && proposals.get(dataset);
  if (current) return { ...current.info };
  const available = usable(dataset);
  return {
    available,
    reason: available
      ? ""
      : "Use a fine elevation grid with working and source spacing of 3 m or less.",
    minRadius: minimumGradeRadius(dataset?.spacing ?? 0),
    count: 0,
    limit: gradeLimit,
    minChange: 0,
    maxChange: 0,
    changedCells: 0,
  };
}

// Integral of (1 - r²)² along a stroke, in brush-radius units. Each point
// accumulates the same change however densely a mouse or touch device sampled
// the drag. A full pass through the center has integral 16/15. Both value
// and slope vanish at the rim, so reversing the stroke builds up smoothly.
function primitive(t: number, c: number) {
  const square = t * t;
  return t * (c * c - (2 / 3) * c * square + (square * square) / 5);
}

// Cross section for a single complete pass, measured in brush radii.
// Use the same integral as paintSegment, from one rim to the other.
export function gradePassWeight(distance: number) {
  const c = Math.max(0, 1 - distance * distance);
  const span = Math.sqrt(c);
  return (15 / 16) * (primitive(span, c) - primitive(-span, c));
}

function paintSegment(
  grid: Survey,
  offsets: Float64Array,
  [x0, y0]: XY,
  [x1, y1]: XY,
  { radius, delta }: GradeStroke,
) {
  const { columns, rows, spacing } = grid;
  const first = (a: number, b: number) =>
    Math.max(0, Math.ceil((Math.min(a, b) - radius) / spacing - 0.5));
  const end = (a: number, b: number) =>
    Math.floor((Math.max(a, b) + radius) / spacing - 0.5);
  const left = first(x0, x1),
    right = Math.min(columns - 1, end(x0, x1));
  const top = first(y0, y1),
    bottom = Math.min(rows - 1, end(y0, y1));
  const length = Math.hypot(x1 - x0, y1 - y0);
  const ux = (x1 - x0) / length,
    uy = (y1 - y0) / length;
  for (let row = top; row <= bottom; row++) {
    const y = ((row + 0.5) * spacing - y0) / radius;
    for (let col = left; col <= right; col++) {
      const x = ((col + 0.5) * spacing - x0) / radius;
      const c = 1 - (x * uy - y * ux) ** 2;
      if (c <= 0) continue;
      const along = x * ux + y * uy,
        span = Math.sqrt(c);
      const lo = Math.max(-span, -along),
        hi = Math.min(span, length / radius - along);
      if (lo < hi)
        offsets[row * columns + col] +=
          (15 / 16) * delta * (primitive(hi, c) - primitive(lo, c));
    }
  }
}

export function replayGrade(
  site: Site,
  commands: GradeStroke[],
  ground: Ground,
): Dataset {
  const source = surveyDataset(site.dataset);
  if (!usable(source)) throw Error(gradeInfo(source).reason);
  if (!commands.length) return source;
  const parsed = gradeStrokesSchema.safeParse(commands);
  if (!parsed.success)
    throw Error(
      "Check the radius, elevation change and number of grade strokes.",
    );
  const strokes = parsed.data;
  if (!gradeFits(source, strokes))
    throw Error(
      "Use a shorter stroke or a smaller brush within the allowed range, or undo an earlier stroke.",
    );
  const offsets = new Float64Array(source.elevations.length);
  const covered = ([x, y]: XY) => Number.isFinite(ground(x, y, source));
  for (const stroke of strokes) {
    const path = stroke.points;
    for (let i = 1; i < path.length; i++) {
      if (!coveredStroke(path[i - 1], path[i], site, covered))
        throw Error(
          "Keep the entire grade stroke inside the outline and on known terrain.",
        );
      paintSegment(source, offsets, path[i - 1], path[i], stroke);
    }
  }

  const { columns, rows, spacing, elevations, detailSource } = source;
  const scale = source.elevationScale ?? 0.01;
  const missing = source.noData ?? -32768;
  const info = gradeInfo(source);
  info.count = strokes.length;
  // Reuse the scratch buffer as the derived grid. Retain native encoding
  // (including Int16 source scale) so unaffected samples stay exact.
  for (let row = 0; row < rows; row++) {
    const cuts = scanline(site.boundary, (row + 0.5) * spacing);
    let edge = 0;
    for (let col = 0; col < columns; col++) {
      const i = row * columns + col;
      const delta = offsets[i],
        raw = elevations[i];
      offsets[i] = raw;
      if (Math.abs(delta) < 1e-9 || raw === missing || !Number.isFinite(raw))
        continue;
      while (edge < cuts.length && (col + 0.5) * spacing >= cuts[edge]) edge++;
      if (!(edge % 2)) continue;
      const next = raw + delta / scale;
      if (
        Math.abs(delta) > 20.000001 ||
        next === missing ||
        Math.abs(next * scale + source.elevationOffset) > 50000
      )
        throw Error(
          "Reduce the stroke. Proposed ground must stay within 20 ft of the original elevation.",
        );
      offsets[i] = next;
      info.changedCells++;
      info.minChange = Math.min(info.minChange, delta);
      info.maxChange = Math.max(info.maxChange, delta);
    }
  }
  const derived = {
    ...source,
    proposedGrade: true,
    elevations: offsets,
    // Refine imagery only. A finer original DEM would overwrite the grade.
    detailSource: detailSource && {
      ...detailSource,
      elevationSpacing: spacing,
    },
  };
  proposals.set(derived, { source, strokes, info });
  return derived;
}

export function editGrade(
  site: Site,
  action: GradeStroke | "undo" | "clear",
  ground: Ground,
) {
  const previous = gradeStrokes(site.dataset) ?? [];
  const strokes =
    action === "clear"
      ? []
      : action === "undo"
        ? previous.slice(0, -1)
        : [...previous, action];
  return replayGrade(site, strokes, ground);
}
