import { maxSurveyCells } from "./survey-grid.ts";
import { scanline } from "./terrain-model.ts";
import type { Dataset, Site } from "./model.ts";
import type { XY } from "./types.ts";

// First center at or east of a cut. Dividing by a fractional spacing can
// round either side of an integer, so compare the coordinates we will emit.
function firstColumn(cut: number, spacing: number) {
  const i = Math.ceil(cut / spacing - 0.5);
  if ((i - 0.5) * spacing >= cut) return i - 1;
  return (i + 0.5) * spacing < cut ? i + 1 : i;
}

// A single cut through the original ring. Never connect separate spans, even
// when the exit and re-entry both fall between adjacent grid centers.
export function* stations(site: Site, [x, y]: XY) {
  const cuts = scanline(site.boundary, y);
  const spacing = site.dataset?.spacing ?? 3.125;
  if (!cuts.every(Number.isFinite) || !(spacing > 0 && Number.isFinite(spacing))) return;
  const columns = site.dataset?.columns ?? maxSurveyCells;
  const min = site.dataset ? 0 : -maxSurveyCells * spacing;
  const max = columns * spacing;
  for (let j = 1; j < cuts.length; j += 2) {
    const left = Math.max(min, cuts[j - 1]),
      right = Math.min(max, cuts[j]);
    if (right <= left) continue;
    const first = firstColumn(left, spacing);
    const end = firstColumn(right, spacing);
    if (first >= end) {
      yield { east: x >= left && x < right ? x : (left + right) / 2, start: true };
      continue;
    }
    // A cut through an edge cell can depend on an out-of-outline
    // neighbor. Include the actual probe if the centers do not bracket it.
    const leading = x >= left && x < (first + 0.5) * spacing;
    if (leading) yield { east: x, start: true };
    for (let i = first; i < end; i++) yield { east: (i + 0.5) * spacing, start: !leading && i === first };
    if (x > (end - 0.5) * spacing && x < right) yield { east: x, start: false };
  }
}

export function sampling(d: Dataset, x: number, y: number) {
  const col = x / d.spacing - 0.5,
    row = y / d.spacing - 0.5;
  const columns = d.columns ?? Math.round(d.width / d.spacing),
    rows = d.rows ?? Math.round(d.height / d.spacing);
  const edge = (at: number, count: number) => at < 0.5 * d.spacing || at > (count - 0.5) * d.spacing;
  if (edge(x, columns) || edge(y, rows)) return "Grid edge";
  const center = (v: number) => Math.abs(Math.round(v) - v) < 1e-9;
  return center(col) && center(row) ? "Grid center" : "Interpolated";
}
