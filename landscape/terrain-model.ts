import { workSlice } from "./cover-work.ts";
import { bounds, groundValue, type Dataset, type Site } from "./model.ts";
import { drainage } from "./terrain-model-flow.ts";
import type { Grid, Ring } from "./types.ts";
import type { Ground } from "./view.ts";

export interface TerrainModel {
  sourceSpacingFt: number;
  spacingFt: number;
  nearRadiusFt: number;
  farRadiusFt: number;
  totalCells: number;
  validCells: number;
  landformCells: number;
  wetnessCells: number;
  partialCells: number;
  slopePct: Grid;
  aspectDeg: Grid;
  roughnessFt: Grid;
  nearTpiFt: Grid;
  farTpiFt: Grid;
  areaFt2: Grid;
  wetness: Grid;
  partial: Grid;
  landform: Grid;
  summary: string;
  notes: string[];
}

export const landforms: Record<number, string> = {
  1: "Valley bottom",
  2: "Lower slope",
  3: "Local hollow",
  4: "Nearly level",
  5: "Open slope",
  6: "Local rise",
  7: "Upper slope",
  8: "Ridge",
};
export const landformColors: Record<number, string> = {
  1: "#284d82",
  2: "#569eac",
  3: "#25836c",
  4: "#c7dca1",
  5: "#ebdcab",
  6: "#eca747",
  7: "#be7746",
  8: "#823e35",
};
export const wetnessLegend = [
  { max: 4, color: "#a5683b", label: "<4" },
  { max: 6, color: "#e6c783", label: "4–<6" },
  { max: 8, color: "#94c9bc", label: "6–<8" },
  { max: 10, color: "#338ab0", label: "8–<10" },
  { max: Infinity, color: "#234781", label: "≥10" },
] as const;
export function wetnessColor(v: number | null) {
  if (v === null || !Number.isFinite(v)) return undefined;
  return wetnessLegend.find((band) => v < band.max)?.color;
}

export function terrainProbe(model: TerrainModel, x: number, y: number) {
  const at = (grid: Grid) => groundValue(grid, x, y);
  const areaFt2 = at(model.areaFt2);
  return {
    slopePct: at(model.slopePct),
    aspectDeg: at(model.aspectDeg),
    roughnessFt: at(model.roughnessFt),
    nearTpiFt: at(model.nearTpiFt),
    farTpiFt: at(model.farTpiFt),
    areaFt2,
    wetness: at(model.wetness),
    partial: areaFt2 === null ? null : at(model.partial) === 1,
    landform: landforms[at(model.landform) ?? 0] ?? null,
  };
}

const metersPerFoot = 0.3048;
const maxCells = 1_300_000; // same admission limit as live, imported and offline DEMs
const maxSide = 4096;

function geometry(d: Dataset, ring: Ring) {
  const { spacing, width, height } = d;
  if (![spacing, width, height].every((v) => Number.isFinite(v) && v > 0))
    throw new Error("This elevation grid has invalid dimensions.");
  const nx = Math.round(width / spacing);
  const ny = Math.round(height / spacing);
  if (
    nx * ny > maxCells ||
    Math.abs(width / spacing - nx) > 1e-6 ||
    Math.abs(height / spacing - ny) > 1e-6
  )
    throw new Error("Use a regular elevation grid with up to 1.3 million cells.");

  // Live metadata is metric. Grid geometry and the ground sampler use feet.
  const source = d.source as { nativeSpacing?: number; effectiveSpacing?: number } | undefined;
  const sourceSpacingFt = Math.max(
    spacing,
    (source?.nativeSpacing ?? 0) / metersPerFoot,
    (source?.effectiveSpacing ?? 0) / metersPerFoot,
  );
  const block = Math.max(
    1,
    Math.ceil(sourceSpacingFt / spacing - 1e-9),
    Math.ceil(Math.max(nx, ny) / maxSide),
  );
  const step = spacing * block;
  const cols = Math.floor(nx / block);
  const rows = Math.floor(ny / block);
  if (!Number.isFinite(step) || Math.min(cols, rows) < 3)
    throw new Error("Too few terrain cells for a slope estimate at this resolution.");
  const b = bounds(ring);
  const x = Math.max(0, Math.floor(b.left / step));
  const y = Math.max(0, Math.floor(b.top / step));
  const endX = Math.min(cols, Math.ceil((b.left + b.width) / step));
  const endY = Math.min(rows, Math.ceil((b.top + b.height) / step));
  if (!(x < endX && y < endY)) throw new Error("The study does not overlap the elevation grid.");
  const frame = {
    left: x * step,
    top: y * step,
    width: (endX - x) * step,
    height: (endY - y) * step,
    columns: endX - x,
    rows: endY - y,
  };
  return { sourceSpacingFt, block, step, cols, rows, stride: cols + 2, x, y, frame };
}
type Geometry = ReturnType<typeof geometry>;

async function elevations(d: Dataset, g: Geometry, ground: Ground, signal: AbortSignal) {
  const check = workSlice(signal);
  const { block, stride, cols, rows } = g;
  const values = new Float64Array(stride * (rows + 2)).fill(NaN);
  // A single missing source center invalidates its whole aggregate cell.
  for (let row = 0; row < rows; row++) {
    const start = (row + 1) * stride + 1;
    values.fill(0, start, start + cols);
    for (let r = 0; r < block; r++) {
      const wait = check();
      if (wait) await wait;
      const y = (row * block + r + 0.5) * d.spacing;
      for (let col = 0; col < cols; col++) {
        let sum = 0;
        for (let c = 0; c < block; c++) {
          const z = ground((col * block + c + 0.5) * d.spacing, y, d);
          sum += Number.isFinite(z) ? z : NaN;
        }
        values[start + col] += sum / (block * block);
      }
    }
  }
  return values;
}

// Summed-area tables give constant-time means for both scales. Require full
// square support so a tilted plane does not look like a ridge at a gap.
async function positions(z: Float64Array, g: Geometry, signal: AbortSignal) {
  const check = workSlice(signal);
  const { cols, rows, stride } = g;
  const sum = new Float64Array(z.length);
  const gaps = new Uint32Array(z.length);
  for (let r = 1; r <= rows; r++) {
    const wait = check();
    if (wait) await wait;
    let height = 0,
      missing = 0;
    for (let c = 1; c <= cols; c++) {
      const i = r * stride + c;
      if (Number.isFinite(z[i])) height += z[i];
      else missing++;
      sum[i] = sum[i - stride] + height;
      gaps[i] = gaps[i - stride] + missing;
    }
  }
  return (col: number, row: number, radius: number) => {
    if (col < radius || row < radius || col + radius >= cols || row + radius >= rows) return NaN;
    const side = 2 * radius + 1;
    const nw = (row - radius) * stride + col - radius,
      ne = nw + side;
    const sw = nw + side * stride,
      se = sw + side;
    if (gaps[se] - gaps[sw] - gaps[ne] + gaps[nw]) return NaN;
    const center = z[(row + 1) * stride + col + 1];
    const total = sum[se] - sum[sw] - sum[ne] + sum[nw];
    return center - (total - center) / (side * side - 1);
  };
}

// Least-squares plane over a complete 3 × 3 neighborhood. Centering heights
// before taking moments keeps the residual stable at large absolute elevations.
function plane(z: Float64Array, i: number, stride: number, step: number) {
  let sum = 0,
    square = 0,
    east = 0,
    south = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const h = z[i + dy * stride + dx] - z[i];
      sum += h;
      square += h * h;
      east += dx * h;
      south += dy * h;
    }
  }
  // A symmetric surface can retain a tiny nonzero gradient from the elevation
  // encoding. Do not turn roundoff into an aspect or extreme wetness value.
  const gradient = Math.hypot(east, south) / (6 * step);
  const slope = gradient < 1e-10 ? 0 : gradient;
  const aspect =
    slope > 0 ? Math.fround(((Math.atan2(-east, south) * 180) / Math.PI + 360) % 360) % 360 : NaN;
  const residual = square - (sum * sum) / 9 - (east * east + south * south) / 6;
  return { slope, aspect, roughness: Math.sqrt(Math.max(0, residual) / 9) };
}

// Local screening thresholds, expressed in rise per window half-width.
function classify(near: number, far: number, slope: number) {
  if (near < -0.01) return far < -0.01 ? 1 : 3;
  if (near > 0.01) return far > 0.01 ? 8 : 6;
  if (far < -0.01) return 2;
  if (far > 0.01) return 7;
  return slope < 0.02 ? 4 : 5;
}

// Match inRing's half-open edge convention without testing every polygon
// segment for each of up to 1.3 million cells.
export function scanline(ring: Ring, y: number) {
  const cuts: number[] = [];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x0, y0] = ring[i],
      [x1, y1] = ring[j];
    if (y0 > y !== y1 > y) cuts.push(x0 + ((x1 - x0) * (y - y0)) / (y1 - y0));
  }
  return cuts.sort((a, b) => a - b);
}

export async function buildTerrainModel(
  site: Site,
  ground: Ground,
  signal: AbortSignal,
): Promise<TerrainModel> {
  signal.throwIfAborted();
  const d = site.dataset;
  if (!d) throw new Error("Load an elevation grid to inspect terrain.");
  const g = geometry(d, site.boundary);
  const { frame, step, stride, sourceSpacingFt } = g;
  const z = await elevations(d, g, ground, signal);
  const flow = await drainage(z, stride, step, signal);
  const tpi = await positions(z, g, signal);
  const limit = Math.floor(Math.min(g.cols, g.rows) / 8);
  const far = Math.max(2, Math.min(limit, Math.max(6, Math.round(40 / metersPerFoot / step))));
  const near = Math.max(
    1,
    Math.min(Math.floor(far / 2), Math.max(2, Math.round(10 / metersPerFoot / step))),
  );
  const nearRadiusFt = near * step,
    farRadiusFt = far * step;
  const size = frame.columns * frame.rows;
  const continuous = () => ({ ...frame, values: new Float32Array(size).fill(NaN) });
  const discrete = () => ({ ...frame, values: new Uint8Array(size) });
  const slopePct = continuous(),
    aspectDeg = continuous(),
    roughnessFt = continuous();
  const nearTpiFt = continuous(),
    farTpiFt = continuous(),
    areaFt2 = continuous(),
    wetness = continuous();
  const partial = continuous(),
    landform = discrete();
  let validCells = 0,
    totalCells = 0,
    wetnessCells = 0,
    landformCells = 0,
    partialCells = 0;
  const check = workSlice(signal);
  for (let row = g.y; row < g.y + frame.rows; row++) {
    const wait = check();
    if (wait) await wait;
    const cuts = scanline(site.boundary, (row + 0.5) * step);
    let edge = 0;
    for (let col = g.x; col < g.x + frame.columns; col++) {
      while (edge < cuts.length && (col + 0.5) * step >= cuts[edge]) edge++;
      if (edge % 2 === 0) continue;
      totalCells++;
      const i = (row + 1) * stride + col + 1;
      if (!Number.isFinite(z[i])) continue;
      const j = (row - g.y) * frame.columns + col - g.x;
      validCells++;
      areaFt2.values[j] = flow.area[i];
      partial.values[j] = flow.partial[i];
      partialCells += flow.partial[i];
      const { slope, aspect, roughness } = plane(z, i, stride, step);
      if (!Number.isFinite(slope)) continue;
      slopePct.values[j] = slope * 100;
      aspectDeg.values[j] = aspect;
      roughnessFt.values[j] = roughness;
      if (slope > 0 && flow.outgoing[i]) {
        const specificAreaM = (flow.area[i] * metersPerFoot) / step;
        wetness.values[j] = Math.log(specificAreaM / slope);
        wetnessCells++;
      }
      const n = tpi(col, row, near),
        f = tpi(col, row, far);
      nearTpiFt.values[j] = n;
      farTpiFt.values[j] = f;
      if (Number.isFinite(n) && Number.isFinite(f)) {
        landform.values[j] = classify(n / nearRadiusFt, f / farRadiusFt, slope);
        landformCells++;
      }
    }
  }
  signal.throwIfAborted();
  if (!validCells) throw new Error("No terrain cell centers with elevation inside this study.");
  const notes = [
    "Landforms compare elevation with two neighborhoods. Gaps and edges can leave a window incomplete.",
    "Wetness is a terrain index. Check actual moisture, drainage and soil properties in the field.",
    "Flow splits downhill and stops at flats or pits. An edge or gap upstream can change the contributing area.",
  ];
  if (d.planningAllowed === false)
    notes.unshift(
      "Overview terrain only. Coarse spacing or surface features can hide or distort ground relief.",
    );
  if (g.block > 1)
    notes.push("Elevation is averaged in complete blocks of " + g.block + " × " + g.block + " cells.");
  return {
    sourceSpacingFt,
    spacingFt: step,
    nearRadiusFt,
    farRadiusFt,
    validCells,
    totalCells,
    wetnessCells,
    landformCells,
    partialCells,
    slopePct,
    aspectDeg,
    roughnessFt,
    nearTpiFt,
    farTpiFt,
    areaFt2,
    partial,
    wetness,
    landform,
    summary:
      validCells.toLocaleString("en-US") +
      " of " +
      totalCells.toLocaleString("en-US") +
      " study cells have elevation.",
    notes,
  };
}
