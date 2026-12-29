import { gridCuts } from "./analysis.ts";
import { clipRoad } from "./cover-vectors.ts";
import type { Ring, XY } from "./types.ts";
import type { Point } from "../shared/project.ts";

// A proposed patio travels as one ordinary closed path on existing ground.
// Validate both the shape and every raster interval on all four edges.
export function outlinePoints(
  path: XY[],
  site: { boundary: Ring; dataset?: { spacing: number } },
  pointAt: (point: XY) => Point | undefined,
): Point[] | undefined {
  if (!Array.isArray(path) || path.length !== 5) return;
  for (const xy of path)
    if (!Array.isArray(xy) || xy.length !== 2 || !Number.isFinite(xy[0]) || !Number.isFinite(xy[1])) return;
  const [a, b, c, d, last] = path;
  if (a[0] !== last[0] || a[1] !== last[1]) return;
  const ux = b[0] - a[0],
    uy = b[1] - a[1],
    vx = d[0] - a[0],
    vy = d[1] - a[1];
  const area = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  if (!Number.isFinite(area) || area <= 0 || Math.abs(ux * vx + uy * vy) > 1e-7 * area) return;
  if (Math.hypot(c[0] - d[0] - ux, c[1] - d[1] - uy) > 1e-6) return;
  const points: Point[] = [];
  for (let i = 0; i < 4; i++) {
    const p = pointAt(path[i]);
    if (!p || !p.every(Number.isFinite) || !coveredStroke(path[i], path[i + 1], site, pointAt)) return;
    points.push(p);
  }
  return [...points, [...points[0]]];
}

// Checking only the pen samples would connect across narrow holes when the
// pointer moves quickly. Use the same raster crossings and outline as Field AR.
export function coveredStroke(
  a: XY,
  b: XY,
  site: { boundary: Ring; dataset?: { spacing: number } },
  covered: (point: XY) => unknown,
) {
  if (!covered(a) || !covered(b)) return false;
  const parts = clipRoad([a, b], [site.boundary]);
  if (parts.length !== 1) return false;
  const start = parts[0][0],
    end = parts[0].at(-1)!;
  if (Math.hypot(a[0] - start[0], a[1] - start[1]) > 1e-6 || Math.hypot(b[0] - end[0], b[1] - end[1]) > 1e-6)
    return false;
  const cuts = gridCuts(a, b, site.dataset?.spacing ?? 3.125, site.dataset ? 0.5 : 0);
  if (cuts.length < 2) return false;
  for (let i = 1; i < cuts.length; i++) {
    const t = (cuts[i - 1] + cuts[i]) / 2;
    if (!covered([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])])) return false;
  }
  return true;
}
