import { gaussianPlacement, type Placement } from "../shared/gaussian-placement.ts";
import type { ARLayer } from "../shared/ar-contract.ts";
import type { Sample } from "./ar-math.ts";
import { gridCuts } from "./analysis.ts";
import { insidePlacement, toDisplay } from "./gaussian-placement.ts";
import { propertyFrame } from "./property-frame.ts";
import { inRing, type Site } from "./model.ts";
import type { XY } from "./types.ts";

type Triple = [number, number, number];

/** One display-space row per clipped path segment, then one per pin.
 * No project identifiers, labels, camera poses or geographic data. */
export interface GaussianMarks {
  rows: Float32Array;
  segments: number;
  pins: number;
}

function rgb(text: string): Triple {
  const color = /^#[0-9a-f]{6}$/i.test(text) ? parseInt(text.slice(1), 16) : 0xffcb55;
  return [color >> 16, (color >> 8) & 255, color & 255].map((n) => n / 255) as Triple;
}

/** Return the supported interval along a segment in study units. Intersect
 * inward half-planes of the convex fit hull, including its edges. */
export function clipSurveySegment(
  hull: XY[],
  x: number,
  y: number,
  dx: number,
  dy: number,
): [number, number] | undefined {
  if (hull.length < 3 || !(dx || dy) || ![x, y, dx, dy].every(Number.isFinite)) return;
  let from = 0,
    to = 1;
  for (let i = 0; i < hull.length; ++i) {
    const [a, b] = hull[i],
      [c, d] = hull[(i + 1) % hull.length];
    const offset = (c - a) * (y - b) - (d - b) * (x - a);
    const change = (c - a) * dy - (d - b) * dx;
    if (change > 0) from = Math.max(from, -offset / change);
    else if (change < 0) to = Math.min(to, -offset / change);
    else if (offset < 0) return;
    if (to <= from) return;
  }
  return [from, to];
}

/** Use only after readPlacement, reference confirmation and verifyPlacement.
 * The caller retains ownership of project access and supplies the visible
 * subset of the committed AR layer. Never consume a landmark estimate. */
export function gaussianMarks(
  site: Site,
  placement: Placement,
  layer: ARLayer,
  sample: Sample,
): GaussianMarks | undefined {
  const frame = propertyFrame(site.dataset);
  if (
    !site.dataset ||
    !frame ||
    layer.id !== "shared-marks" ||
    !gaussianPlacement.safeParse(placement).success ||
    placement.frame !== frame.label
  )
    return;
  const pitch = site.dataset.spacing,
    k = frame.localMetres;
  if (!(pitch > 0 && Number.isFinite(pitch))) return;
  const hull = placement.hullESm.map(([x, y]): XY => [x / k, y / k]);
  const output: number[] = [];
  function ground(x: number, y: number) {
    const z = sample(x, y)?.[2];
    if (z === undefined || !Number.isFinite(z)) return;
    return toDisplay(placement, [x * k, z * k, y * k]);
  }
  // The input layer has already been split at the study boundary. Clip
  // again to the approved survey footprint, including crossing segments
  // with neither endpoint in the footprint. Recheck every raster crossing
  // since AR may have simplified adjacent segments on level ground.
  let budget = 100000;
  for (const path of layer.paths) {
    const ink = rgb(path.color ?? layer.color);
    for (let i = 1; i < path.points.length; i++) {
      const [x, y] = path.points[i - 1],
        [u, v] = path.points[i];
      const dx = u - x,
        dy = v - y;
      const interval = clipSurveySegment(hull, x, y, dx, dy);
      if (!interval) continue;
      const [from, to] = interval;
      const a: XY = [x + from * dx, y + from * dy],
        b: XY = [x + to * dx, y + to * dy];
      const cuts = gridCuts(a, b, pitch, 0.5);
      budget -= cuts.length;
      if (budget < 0) return;
      const at = (t: number) => ground(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]));
      let start = at(0);
      for (let j = 1; j < cuts.length; j++) {
        const end = at(cuts[j]);
        if (start && end && cuts[j] - cuts[j - 1] > 1e-10 && at((cuts[j] + cuts[j - 1]) / 2))
          output.push(...start, ...end, ...ink);
        start = end;
      }
    }
  }
  const segments = output.length / 9;
  for (const {
    point: [x, y],
    color,
  } of layer.pins) {
    if (!insidePlacement(placement, x * k, y * k) || !inRing([x, y], site.boundary)) continue;
    const point = ground(x, y);
    if (point) output.push(...point, ...point, ...rgb(color ?? layer.color));
  }
  if (!output.length) return;
  return { segments, pins: output.length / 9 - segments, rows: new Float32Array(output) };
}
