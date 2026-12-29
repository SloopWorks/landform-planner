// Private local sidecar. Never include the survey, hull or digest in a project.
import { z } from "zod";
import { surveyAxes } from "./survey-axes.cjs";

export const maxPlacementBytes = 16 * 1024;
const metres = z.number().min(-1e6).max(1e6);
const error = z.number().min(0).max(0.3);
const axis = z.number().min(-1.00001).max(1.00001);
// The lab checks the same projected label. The browser additionally compares
// the full string with propertyFrame(dataset).label, without normalization.
const frame = z
  .string()
  .min(5)
  .max(200)
  .refine((label) => {
    const match =
      /^EPSG:([1-9]\d{3,5}) NW (\S+) (\S+) (m|ft|us-ft) EUS metres absolute up (\S+)$/.exec(
        label,
      );
    if (
      !match ||
      match[0] !== label ||
      !surveyAxes(+match[1], match[4], match[5])
    )
      return false;
    return [match[2], match[3]].every(
      (n) => Number.isFinite(Number(n)) && String(Number(n)) === n,
    );
  });
const rotation = z
  .tuple([axis, axis, axis, axis, axis, axis, axis, axis, axis])
  .refine((r) => {
    // R Rᵀ ≈ I excludes shear and anisotropic scale. A positive unit determinant
    // also excludes mirrored displays, even if each axis is a unit vector.
    for (let i = 0; i < 9; i += 3)
      for (let j = i; j < 9; j += 3) {
        const dot = r[i] * r[j] + r[i + 1] * r[j + 1] + r[i + 2] * r[j + 2];
        if (Math.abs(dot - (i === j ? 1 : 0)) > 1e-5) return false;
      }
    const [a, b, c, d, e, f, g, h, i] = r;
    return (
      Math.abs(
        a * (e * i - f * h) + b * (f * g - d * i) + c * (d * h - e * g) - 1,
      ) <= 1e-5
    );
  });
// register.py computes area on the float32 hull, but span on the original
// coordinates. Bound each coordinate's rounding by half a float32 step.
function halfStep(n: number) {
  if (Math.fround(n) !== n) return 0;
  return 2 ** (Math.max(-126, Math.floor(Math.log2(Math.abs(n)))) - 24);
}

const hull = z
  .array(z.tuple([metres, metres]))
  .min(3)
  .max(30)
  .refine((points) => {
    if (points.length < 3 || points.length > 30) return false;
    const [east, south] = points[0];
    const rounding = points.map(([x, y]) => [halfStep(x), halfStep(y)]);
    const eastError = 2 * Math.max(...rounding.map(([x]) => x));
    const southError = 2 * Math.max(...rounding.map(([, y]) => y));
    let area2 = 0,
      diameter = 0,
      maximumSpan = 0,
      minimumSpan = 3;
    for (let i = 0; i < points.length; i++) {
      const j = (i + 1) % points.length;
      const [x, y] = points[i],
        [u, v] = points[j];
      area2 += (x - east) * (v - south) - (y - south) * (u - east);
      // Test every vertex against every edge. A consistent local turn alone
      // would accept stars, repeated vertices and overlapping polygons.
      for (let k = 0; k < points.length; k++) {
        const [p, q] = points[k];
        if (k !== i && k !== j && (u - x) * (q - y) - (v - y) * (p - x) <= 0)
          return false;
        if (k <= i) continue;
        const dx = Math.abs(p - x),
          dy = Math.abs(q - y);
        diameter = Math.max(diameter, Math.hypot(dx, dy));
        maximumSpan = Math.max(
          maximumSpan,
          Math.hypot(dx + eastError, dy + southError),
        );
        minimumSpan = Math.max(
          minimumSpan,
          Math.hypot(
            Math.max(0, dx - rounding[i][0] - rounding[k][0]),
            Math.max(0, dy - rounding[i][1] - rounding[k][1]),
          ),
        );
      }
    }
    // Keep the existing 1 cm cap on any shortfall at the 3 m minimum.
    return (
      diameter >= 2.99 &&
      maximumSpan >= 3 &&
      area2 / 2 >= 0.1 * minimumSpan ** 2
    );
  });

/** Row-major proper rotation from display XYZ to NW-relative east, absolute
 * up, south. The open, strictly convex fit hull is CCW in [east, south]. */
export const gaussianPlacement = z
  .strictObject({
    format: z.literal("landform-gaussian-placement-1"),
    sha256: z
      .string()
      .length(64)
      .regex(/^[a-f0-9]{64}$/),
    frame,
    accuracy: z.number().positive().max(0.1),
    checks: z.int().min(2).max(27),
    maximum: z.tuple([error, error]),
    originEUSm: z.tuple([metres, metres, metres]),
    displayToEUS: rotation,
    metresPerUnit: z.number().min(1e-4).max(1e4),
    hullESm: hull,
  })
  .refine(({ checks, hullESm }) => checks + hullESm.length <= 32);
export type Placement = z.infer<typeof gaussianPlacement>;
