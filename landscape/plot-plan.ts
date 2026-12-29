import { rad, wrap, type Sample } from "./ar-math.ts";
import { bounds, inRing, type Dataset, type Site } from "./model.ts";
import { propertyFrame } from "./property-frame.ts";
import type { XY } from "./types.ts";
import { coveredStroke } from "./workspace-paint.ts";

export type Plot = {
  /** Study-local east and south in planner feet. */
  center: XY;
  widthM: number;
  depthM: number;
  /** Grid north is zero. Rotate clockwise toward the far side. */
  bearing: number;
};

function supportsRelief(d: Dataset, pitchM: number, shortSideM: number) {
  if (d.planningAllowed === false || (d.source?.class && d.source.class !== "bare-earth")) return false;
  if (d.live && (!d.source?.nativeSpacing || d.source.class !== "bare-earth")) return false;
  // Upsampling does not add independent elevations. Require three intervals
  // across the narrow dimension, including coarser native/effective spacing.
  const scales = [pitchM, d.source?.nativeSpacing ?? pitchM, d.source?.effectiveSpacing ?? pitchM];
  const step = Math.max(...scales);
  return scales.every((n) => Number.isFinite(n) && n > 0) && step <= 3 && 3 * step <= shortSideM + 1e-9;
}

/** A proposed horizontal footprint only. Do not change the study surface or
 * infer grading, material quantities or drainage from the sampled spread. */
export function planPlot(site: Site, sample: Sample, plot: Plot) {
  const d = site.dataset;
  const frame = propertyFrame(d);
  if (!d || !frame) throw Error("A projected study with known units and vertical datum is required.");
  const { center, widthM, depthM, bearing } = plot;
  if (![widthM, depthM].every((n) => Number.isFinite(n) && n >= 0.5 && n <= 30))
    throw Error("Use a width and depth between 0.5 and 30 metres.");
  if (!Number.isFinite(bearing)) throw Error("Enter a bearing in degrees from grid north.");
  if (!Array.isArray(center) || center.length !== 2 || !center.every(Number.isFinite))
    throw Error("Choose a valid plot center.");

  // Study XY uses feet even when the projected grid is metric. In east/south
  // coordinates, right is (cos, sin) and forward is (sin, -cos).
  const k = frame.localMetres,
    halfW = widthM / (2 * k),
    halfD = depthM / (2 * k);
  const angle = wrap(bearing) * rad;
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const corner = (right: number, forward: number): XY => [
    center[0] + right * c + forward * s,
    center[1] + right * s - forward * c,
  ];
  const path = [corner(-halfW, -halfD), corner(halfW, -halfD), corner(halfW, halfD), corner(-halfW, halfD)];
  path.push([...path[0]]);

  const inside = ([x, y]: XY) =>
    x >= 0 && x <= d.width && y >= 0 && y <= d.height && inRing([x, y], site.boundary);
  if (!inside(center) || !path.every(inside)) throw Error("Keep the entire plot inside the study outline.");
  const { left, top, width, height } = bounds(path);
  const pitch = d.spacing;
  const cols = Math.ceil(width / pitch) + 1,
    rows = Math.ceil(height / pitch) + 1;
  if (
    !(pitch > 0 && Number.isFinite(pitch)) ||
    cols * rows > 1_300_000 ||
    Math.max(cols, rows) > 16_000 ||
    !Number.isSafeInteger(Math.ceil(d.width / pitch)) ||
    !Number.isSafeInteger(Math.ceil(d.height / pitch))
  )
    throw Error("The elevation grid is invalid or too fine to check this plot.");

  let low = Infinity,
    high = -Infinity;
  function check([x, y]: XY) {
    const z = sample(x, y)?.[2];
    if (z === undefined || !Number.isFinite(z))
      throw Error("Choose a plot with continuous terrain coverage.");
    low = Math.min(low, z);
    high = Math.max(high, z);
    return true;
  }
  check(center);
  // A concavity or a missing raster cell can cut an otherwise valid edge.
  for (let i = 1; i < path.length; i++)
    if (!coveredStroke(path[i - 1], path[i], site, check))
      throw Error("Keep every plot edge inside the study outline.");

  // Each bilinear raster patch either intersects an edge (checked above),
  // lies outside the plot, or has all its DEM nodes inside the rectangle.
  const col0 = Math.ceil(left / pitch - 0.5),
    row0 = Math.ceil(top / pitch - 0.5);
  for (let row = 0; row < rows; row++) {
    const y = (row0 + row + 0.5) * pitch,
      dy = y - center[1];
    for (let col = 0; col < cols; col++) {
      const x = (col0 + col + 0.5) * pitch,
        dx = x - center[0];
      if (Math.abs(dx * c + dy * s) <= halfW && Math.abs(dx * s - dy * c) <= halfD) check([x, y]);
    }
  }
  const spread = (high - low) * k;
  return {
    path,
    areaM2: widthM * depthM,
    perimeterM: 2 * (widthM + depthM),
    reliefM:
      supportsRelief(d, pitch * k, Math.min(widthM, depthM)) && Number.isFinite(spread) ? spread : null,
  };
}
