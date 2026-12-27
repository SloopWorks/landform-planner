import { gridCuts } from "./analysis.ts";
import { clipRoad } from "./cover-vectors.ts";
import type { Ring, XY } from "./types.ts";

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
