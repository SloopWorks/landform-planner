import type { ARPoint } from "../shared/ar-contract.ts";

/** WebXR is right-handed: X, up, Z in metres. Local study coordinates are east, south, up in feet. */
export type XYZ = [number, number, number];
export const metre = 0.3048;
export const position = (m: Float32Array): XYZ => [m[12], m[13], m[14]];
export const finite = (p: XYZ) => p.every(Number.isFinite);
export function baseline(a: ARPoint, b: ARPoint) {
  return Math.hypot(b[0] - a[0], b[1] - a[1]) * metre;
}
export function rotation([x, y, z]: XYZ, cos = 1, sin = 0) {
  return new Float32Array([cos, 0, sin, 0, 0, 1, 0, 0, -sin, 0, cos, 0, x, y, z, 1]);
}

export function tableHeading(viewer: Float32Array): [number, number] | null {
  // Map north points away from the person placing the tabletop.
  const n = Math.hypot(viewer[8], viewer[10]);
  return n > 0.08 ? [viewer[10] / n, -viewer[8] / n] : null;
}

type Fit = { matrix: Float32Array; error: number } | { problem: string };
export function registerFlags(a: ARPoint, b: ARPoint, p: XYZ, q: XYZ): Fit {
  const mapped = baseline(a, b);
  const x = q[0] - p[0],
    z = q[2] - p[2];
  const observed = Math.hypot(x, z);
  if (![a, b, p, q].every(finite) || mapped < 3)
    return { problem: "Choose ground flags at least 3 m apart." };
  const error = Math.abs(observed - mapped);
  if (error > Math.min(0.65, Math.max(0.25, 0.03 * mapped)))
    return {
      problem:
        "Flags measure " +
        observed.toFixed(2) +
        " m across. Expected " +
        mapped.toFixed(2) +
        " m. Aim at B again.",
    };
  // Compare the vertical delta independently. Never tilt or stretch the terrain to make the match.
  if (Math.abs(q[1] - p[1] - (b[2] - a[2]) * metre) > 0.5)
    return { problem: "Flag heights differ from the terrain. Check both bases and reset." };
  const dx = (b[0] - a[0]) * metre,
    dz = (b[1] - a[1]) * metre;
  const divisor = mapped * observed;
  return { matrix: rotation(p, (dx * x + dz * z) / divisor, (dx * z - dz * x) / divisor), error };
}

export interface Plane {
  planeSpace: object;
  polygon: ReadonlyArray<{ x: number; z: number }>;
  orientation?: string | null;
}

/** Fallback for devices with a saved room mesh and planes but no WebXR hit-test source.
 * Intersect the viewer's local -Z ray with a transformed plane, then test the bounded polygon.
 */
export function intersectPlane(
  viewer: Float32Array,
  model: Float32Array,
  polygon: Plane["polygon"],
): XYZ | null {
  if (polygon.length < 3 || polygon.length > 2048 || Math.abs(model[5]) < 0.84) return null;
  const origin = position(viewer),
    dir: XYZ = [-viewer[8], -viewer[9], -viewer[10]];
  const axis = (p: XYZ, i: number) => p[0] * model[i] + p[1] * model[i + 1] + p[2] * model[i + 2];
  const delta: XYZ = [origin[0] - model[12], origin[1] - model[13], origin[2] - model[14]];
  const denom = axis(dir, 4);
  if (Math.abs(denom) < 0.08) return null;
  const t = -axis(delta, 4) / denom;
  if (!Number.isFinite(t) || t < 0.2 || t > 8) return null;
  const x = axis(delta, 0) + t * axis(dir, 0),
    z = axis(delta, 8) + t * axis(dir, 8);
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i],
      b = polygon[j];
    if (a.z > z !== b.z > z && x < a.x + ((b.x - a.x) * (z - a.z)) / (b.z - a.z)) inside = !inside;
  }
  if (!inside) return null;
  return [origin[0] + t * dir[0], origin[1] + t * dir[1], origin[2] + t * dir[2]];
}

/** A low, level miniature in front of the wearer, independent of head pitch.
 * Survey alignment and explicit surface hits never pass through this transform.
 */
export function lowTable(viewer: Float32Array) {
  const heading = tableHeading(viewer);
  if (!heading) return;
  const [cos, sin] = heading;
  const point: XYZ = [viewer[12] + 1.2 * sin, viewer[13] - 0.9, viewer[14] - 1.2 * cos];
  return { point, heading };
}
