import { maxGaussianBytes } from "../shared/gaussian.ts";
import { gaussianPlacement, maxPlacementBytes, type Placement } from "../shared/gaussian-placement.ts";
import type { Sample } from "./ar-math.ts";
import { bounds, inRing, type Site } from "./model.ts";
import { propertyFrame } from "./property-frame.ts";
import type { Ring } from "./types.ts";
import { coveredStroke } from "./workspace-paint.ts";

export type { Placement };
type XYZ = [number, number, number];

/** Bind a bounded, separate JSON file to the exact bytes of a locally opened
 * .lfgauss. A digest detects the wrong file. It does not certify the survey. */
export async function readPlacement(file: File, modelFile: File): Promise<Placement> {
  if (!(file.size > 0 && file.size <= maxPlacementBytes))
    throw Error("Choose a private Gaussian placement JSON up to 16 KiB.");
  if (!(modelFile.size > 0 && modelFile.size <= maxGaussianBytes))
    throw Error("Choose a bounded .lfgauss view first.");
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()));
  } catch {
    throw Error("Choose a readable Gaussian placement JSON.");
  }
  const parsed = gaussianPlacement.safeParse(raw);
  if (!parsed.success)
    throw Error("Recheck the Gaussian placement format, survey fit and independent checks.");
  if (!globalThis.crypto?.subtle) throw Error("Use a secure browser context to verify the Gaussian file.");
  const bytes = await crypto.subtle.digest("SHA-256", await modelFile.arrayBuffer());
  const hash = Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
  if (hash !== parsed.data.sha256) throw Error("The placement belongs to a different Gaussian file.");
  return parsed.data;
}

/** Display coordinates are dimensionless. Apply scale and row-major rotation
 * before translating to survey EUS metres. Keep the full JS number precision. */
export function toSurvey(p: Placement, [x, y, z]: XYZ): XYZ {
  const [a, b, c, d, e, f, g, h, i] = p.displayToEUS;
  const [east, up, south] = p.originEUSm,
    k = p.metresPerUnit;
  return [
    east + k * (a * x + b * y + c * z),
    up + k * (d * x + e * y + f * z),
    south + k * (g * x + h * y + i * z),
  ];
}

/** Invert the accepted matrix itself. Transposition alone would magnify any
 * rounding of the exported axes over long distances. */
export function toDisplay(p: Placement, [east, up, south]: XYZ): XYZ {
  const [a, b, c, d, e, f, g, h, i] = p.displayToEUS;
  const x = east - p.originEUSm[0],
    y = up - p.originEUSm[1],
    z = south - p.originEUSm[2];
  const m = e * i - f * h,
    n = f * g - d * i,
    o = d * h - e * g;
  const k = 1 / (p.metresPerUnit * (a * m + b * n + c * o));
  return [
    k * (m * x + (c * h - b * i) * y + (b * f - c * e) * z),
    k * (n * x + (a * i - c * g) * y + (c * d - a * f) * z),
    k * (o * x + (b * g - a * h) * y + (a * e - b * d) * z),
  ];
}

/** Inclusive fit footprint for clipping property joins and ground overlays. */
export function insidePlacement(p: Placement, east: number, south: number) {
  if (!Number.isFinite(east) || !Number.isFinite(south)) return false;
  const hull = p.hullESm;
  for (let i = 0, j = hull.length - 1; i < hull.length; j = i++) {
    const [x, y] = hull[j],
      [u, v] = hull[i];
    if ((u - x) * (south - y) < (v - y) * (east - x)) return false;
  }
  return true;
}

/** Check a placement on import or study change, never in the frame loop.
 * Hull edges must stay inside the study and cross only supported DEM cells.
 * Sampling the enclosed cell centers also catches holes entirely inside it. */
export function verifyPlacement(site: Site, sample: Sample, placement: Placement): void {
  if (!gaussianPlacement.safeParse(placement).success) throw Error("Invalid Gaussian placement.");
  const { dataset, boundary } = site;
  const frame = propertyFrame(dataset);
  if (!dataset || !frame || frame.label !== placement.frame)
    throw Error("The survey references differ. Check the projection, origin, units and vertical datum.");
  const hull: Ring = placement.hullESm.map(([x, y]) => [x / frame.localMetres, y / frame.localMetres]);
  const pitch = dataset.spacing;
  const { left, top, width, height } = bounds(hull);
  const missing = "The entire fit hull needs covered terrain inside this study outline.";
  if (
    !(pitch > 0 && Number.isFinite(pitch)) ||
    left < 0 ||
    top < 0 ||
    left + width > dataset.width ||
    top + height > dataset.height ||
    !(Math.ceil(width / pitch) * Math.ceil(height / pitch) <= 1_300_000)
  )
    throw Error(missing);
  let low = Infinity,
    high = -Infinity;
  function ground(x: number, y: number) {
    const point = sample(x, y);
    if (!point || !Number.isFinite(point[2])) throw Error(missing);
    low = Math.min(low, point[2]);
    high = Math.max(high, point[2]);
    return true;
  }
  for (let i = 0, j = hull.length - 1; i < hull.length; j = i++) {
    if (!inRing(hull[i], boundary) || !coveredStroke(hull[j], hull[i], site, ([x, y]) => ground(x, y)))
      throw Error(missing);
  }
  // Bound iteration by the local scan dimensions, including at extreme origins.
  const rows = Math.ceil(height / pitch),
    cols = Math.ceil(width / pitch);
  const x0 = (Math.ceil(left / pitch - 0.5) + 0.5) * pitch;
  const y0 = (Math.ceil(top / pitch - 0.5) + 0.5) * pitch;
  for (let row = 0; row < rows; row++) {
    const y = y0 + row * pitch;
    for (let col = 0; col < cols; col++) {
      const x = x0 + col * pitch;
      if (inRing([x, y], hull)) ground(x, y);
    }
  }
  // Display zero is the initial view target, potentially outside the hull.
  // Reject gross datum mismatches, without treating the target as ground.
  const tolerance = Math.hypot(width, height) * frame.localMetres + 1;
  const up = placement.originEUSm[1];
  if (up < low * frame.localMetres - tolerance || up > high * frame.localMetres + tolerance)
    throw Error("The heights disagree. Check the vertical datum.");
}
