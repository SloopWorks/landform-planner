import type { GaussianView } from "../shared/gaussian.ts";
import {
  landmarks,
  maxLandmarkBytes,
  pixel,
  type Landmark,
  type Landmarks,
  type Pixel,
} from "../shared/landmarks.ts";

type XY = [number, number];
type XYZ = [number, number, number];
type EUS = [number, number | null, number];
type Rotation = [number, number, number, number, number, number, number, number, number];
type Cameras = Pick<GaussianView, "stations">;

export interface LandmarkRow {
  id: string;
  role: Landmark["role"];
  display: XYZ;
  horizontalM: number;
  verticalM?: number;
  outlier: boolean;
  outsideFit?: boolean;
  /** Interior distance from a check's map position to the convex fit boundary. */
  marginM?: number;
  angleDeg?: number;
  pixelError?: number;
}
export interface LandmarkSummary {
  count: number;
  rmsM?: number;
  maxM?: number;
  verticalCount: number;
  verticalRmsM?: number;
  verticalMaxM?: number;
}
/** Relative alignment for local visual review only. Never a survey placement. */
export interface LandmarkFit {
  originEUSm: EUS;
  displayToEUS: Rotation;
  metresPerUnit: number;
  /** Both groups supply heights. This says nothing about their agreement. */
  vertical: boolean;
  rows: LandmarkRow[];
  fit: LandmarkSummary;
  check: LandmarkSummary;
  hullESm: XY[];
  warnings: string[];
}

/** Parse a bounded JSON file or validate a draft, then match both exact
 * references. The caller computes the digest over the original .lfgauss. */
export function validateLandmarks(input: unknown, sha256: string, frame: string): Landmarks {
  if (typeof input === "string") {
    if (input.length > maxLandmarkBytes || new TextEncoder().encode(input).length > maxLandmarkBytes)
      throw Error("Open a landmark file up to 64 KiB.");
    try {
      input = JSON.parse(input);
    } catch {
      throw Error("Choose a readable .lflandmarks file.");
    }
  }
  const result = landmarks.safeParse(input);
  if (!result.success) throw Error("Check the landmark format, observations, roles and dates.");
  if (result.data.sha256 !== sha256) throw Error("The landmarks belong to a different Gaussian file.");
  if (result.data.frame !== frame) throw Error("The landmarks belong to a different study reference.");
  return result.data;
}

const dot = (a: XYZ, b: XYZ) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (a: XYZ) => Math.hypot(...a);
const sub = (a: XYZ, b: XYZ): XYZ => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: XYZ, b: XYZ): XYZ => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: XYZ, k: number): XYZ => [a[0] * k, a[1] * k, a[2] * k];
const unit = (a: XYZ) => scale(a, 1 / length(a));
const cross = (a: XYZ, b: XYZ): XYZ => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const zero = (): XYZ => [0, 0, 0];
const matrix = (n: number) => Array.from({ length: n }, () => Array<number>(n).fill(0));

// Raw, undistorted station pixels, before crop, rotation or scaling for display.
// Preserve recovered roll and off-axis principal point. Never infer model up.
export function camera(model: Cameras, index: number) {
  const c = model.stations[index];
  if (!c || !Number.isInteger(index)) throw Error("Choose an available camera stop.");
  const [fx, fy, cx, cy, width, height] = c.lens;
  if (
    !(fx > 0 && fy > 0 && width > 0 && height > 0) ||
    ![...c.lens, ...c.eye, ...c.forward, ...c.right].every(Number.isFinite) ||
    Math.abs(length(c.forward) - 1) > 0.001 ||
    Math.abs(length(c.right) - 1) > 0.001 ||
    Math.abs(dot(c.forward, c.right)) > 0.001
  )
    throw Error("Invalid recovered camera.");
  const forward = unit(c.forward),
    up = unit(cross(c.right, forward)),
    right = cross(forward, up);
  return { eye: c.eye, forward, right, up, fx, fy, cx, cy, width, height };
}
type Camera = ReturnType<typeof camera>;

function project(c: Camera, point: XYZ) {
  const q = sub(point, c.eye),
    depth = dot(c.forward, q);
  if (!(depth > 1e-9)) return;
  const u = dot(q, c.right) / depth,
    v = dot(q, c.up) / depth;
  return { x: c.cx + c.fx * u, y: c.cy - c.fy * v, depth, u, v };
}

export function projectPixel(
  model: Cameras,
  station: number,
  display: XYZ,
): { x: number; y: number } | undefined {
  if (!model.stations[station]) return;
  const c = camera(model, station),
    p = project(c, display);
  if (p && p.x >= 0 && p.y >= 0 && p.x < c.width && p.y < c.height) return { x: p.x, y: p.y };
  return undefined;
}

// Small pivoted solve. Matrices are local to one iteration.
function solve(a: number[][], b: XYZ) {
  const limit = Math.max(...a.flat().map(Math.abs)) * 1e-12;
  for (let i = 0; i < 3; i++) {
    let pivot = i;
    for (let j = i + 1; j < 3; j++) if (Math.abs(a[j][i]) > Math.abs(a[pivot][i])) pivot = j;
    if (!(Math.abs(a[pivot][i]) > limit)) throw Error("Choose more widely separated camera stops.");
    [a[i], a[pivot]] = [a[pivot], a[i]];
    [b[i], b[pivot]] = [b[pivot], b[i]];
    const d = a[i][i];
    for (let k = i; k < 3; k++) a[i][k] /= d;
    b[i] /= d;
    for (let j = 0; j < 3; j++)
      if (i !== j) {
        const q = a[j][i];
        for (let k = i; k < 3; k++) a[j][k] -= q * a[i][k];
        b[j] -= q * b[i];
      }
  }
  return b;
}

/** Closest point to the measured rays, refined by pixel reprojection. Every
 * observation must agree. A bad click never disappears from the evidence. */
export function triangulate(model: Cameras, pixels: Pixel[]) {
  if (pixels.length < 2 || pixels.length > 12 || new Set(pixels.map((p) => p.station)).size !== pixels.length)
    throw Error("Choose 2–12 distinct camera stops for this landmark.");
  const observations = pixels.map((p) => {
    if (!pixel.safeParse(p).success) throw Error("Invalid camera pixel.");
    const c = camera(model, p.station);
    if (p.x >= c.width || p.y >= c.height) throw Error("Choose a pixel inside the recovered image.");
    const ray = unit(
      add(c.forward, add(scale(c.right, (p.x - c.cx) / c.fx), scale(c.up, (c.cy - p.y) / c.fy))),
    );
    return { p, c, ray };
  });
  const origin = observations[0].c.eye;
  let angleDeg = 0;
  const normal = matrix(3),
    rhs = zero();
  for (let i = 0; i < observations.length; i++) {
    const { c, ray } = observations[i];
    for (let j = 0; j < i; j++) {
      const other = observations[j];
      if (length(sub(c.eye, other.c.eye)) < 1e-8) throw Error("Choose distinct camera positions.");
      angleDeg = Math.max(
        angleDeg,
        (Math.atan2(length(cross(ray, other.ray)), Math.abs(dot(ray, other.ray))) * 180) / Math.PI,
      );
    }
    const e = sub(c.eye, origin);
    for (let r = 0; r < 3; r++)
      for (let s = 0; s < 3; s++) {
        const v = Number(r === s) - ray[r] * ray[s];
        normal[r][s] += v;
        rhs[r] += v * e[s];
      }
  }
  if (angleDeg < 1)
    throw Error("Too little parallax. Choose views farther apart looking toward the same landmark.");
  let display = add(origin, solve(normal, rhs)),
    best = Infinity,
    pixelError = Infinity,
    worst = Infinity;
  for (let step = 0; step < 8; step++) {
    const a = matrix(3),
      b = zero();
    let cost = 0,
      max = 0,
      ratio = 0;
    for (const { p, c } of observations) {
      const q = project(c, display);
      if (!q) throw Error("The point falls behind a camera. Check each observation.");
      const dx = p.x - q.x,
        dy = p.y - q.y,
        err = Math.hypot(dx, dy);
      cost += err * err;
      max = Math.max(max, err);
      ratio = Math.max(ratio, err / Math.min(24, Math.max(6, 0.0075 * Math.hypot(c.width, c.height))));
      const x = scale(sub(c.right, scale(c.forward, q.u)), c.fx / q.depth);
      const y = scale(sub(c.up, scale(c.forward, q.v)), -c.fy / q.depth);
      for (let i = 0; i < 3; i++) {
        b[i] += x[i] * dx + y[i] * dy;
        for (let j = 0; j < 3; j++) a[i][j] += x[i] * x[j] + y[i] * y[j];
      }
    }
    if (!Number.isFinite(cost) || cost > best + 1e-8)
      throw Error("Camera observations disagree. Check each pixel.");
    best = cost;
    pixelError = max;
    worst = ratio;
    if (step === 7 || cost < 1e-15) break;
    const delta = solve(a, b);
    if (length(delta) < 1e-10) break;
    display = add(display, delta);
  }
  if (worst > 1 || !display.every((n) => Math.abs(n) <= 1e6))
    throw Error("Pixels disagree across cameras. Recheck the same physical point in each view.");
  return { display, angleDeg, pixelError };
}

type Pair = Landmark & { display: XYZ; angleDeg?: number; pixelError?: number };
const centroid = (pairs: Pair[]) =>
  scale(
    pairs.reduce((c, p) => add(c, p.display), zero()),
    1 / pairs.length,
  );
const mean = (a: number[]) => a.reduce((sum, x) => sum + x, 0) / a.length;
function median(a: number[]) {
  a.sort((a, b) => a - b);
  return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2;
}

// Bounded Jacobi sweeps for a fit plane (3 x 3) or rotation (4 x 4).
// Unlike power iteration this handles a planar constellation with
// equal-and-opposite extreme eigenvalues.
function diagonalize(a: number[][]) {
  const n = a.length,
    v = matrix(n);
  for (let i = 0; i < n; i++) v[i][i] = 1;
  const tiny = 1e-14 * Math.max(...a.flat().map(Math.abs));
  for (let pass = 0; pass < 16; pass++) {
    let changed = false;
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) {
        if (Math.abs(a[i][j]) <= tiny) continue;
        const theta = 0.5 * Math.atan2(2 * a[i][j], a[j][j] - a[i][i]);
        const s = Math.sin(theta),
          c = Math.cos(theta);
        for (let k = 0; k < n; k++) {
          const p = a[k][i],
            q = a[k][j],
            x = v[k][i],
            y = v[k][j];
          a[k][i] = c * p - s * q;
          a[k][j] = s * p + c * q;
          v[k][i] = c * x - s * y;
          v[k][j] = s * x + c * y;
        }
        for (let k = 0; k < n; k++) {
          const p = a[i][k],
            q = a[j][k];
          a[i][k] = c * p - s * q;
          a[j][k] = s * p + c * q;
        }
        a[i][j] = a[j][i] = 0;
        changed = true;
      }
    if (!changed) break;
  }
  return v;
}
function quaternion(a: number[][]) {
  const v = diagonalize(a);
  let best = 0;
  for (let i = 1; i < 4; i++) if (a[i][i] > a[best][best]) best = i;
  if (a.some((row, i) => i !== best && a[best][best] - row[i] <= 1e-6 * Math.abs(a[best][best]))) return;
  return v.map((row) => row[best]);
}

// Horn's absolute orientation on height-bearing fit pairs only. Retain its
// up row. The planar step below incorporates any remaining horizontal pairs.
function recoveredUp(pairs: Pair[]) {
  if (pairs.length < 3) return;
  const m = matrix(3),
    center = centroid(pairs);
  const target: XYZ = [
    mean(pairs.map((p) => p.es[0])),
    mean(pairs.map((p) => p.up!)),
    mean(pairs.map((p) => p.es[1])),
  ];
  for (const p of pairs) {
    const x = sub(p.display, center),
      y = sub([p.es[0], p.up!, p.es[1]], target);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) m[i][j] += x[i] * y[j];
  }
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  const q = quaternion([
    [a + e + i, f - h, g - c, b - d],
    [f - h, a - e - i, b + d, g + c],
    [g - c, b + d, e - a - i, f + h],
    [b - d, g + c, f + h, i - a - e],
  ]);
  if (!q) return;
  const [w, x, y, z] = q;
  return unit([2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)]);
}

interface Solution {
  center: XYZ;
  reference: XY;
  east: XYZ;
  up: XYZ;
  south: XYZ;
  k: number;
  height?: number;
  radius: number;
}
function solveFit(pairs: Pair[], level: Landmarks["level"]): Solution | undefined {
  if (pairs.length < 3) return;
  const center = centroid(pairs);
  const reference: XY = [mean(pairs.map((p) => p.es[0])), mean(pairs.map((p) => p.es[1]))];
  let ce = zero(),
    cs = zero(),
    xx = 0,
    yy = 0,
    xy = 0;
  for (const p of pairs) {
    const q = sub(p.display, center),
      x = p.es[0] - reference[0],
      y = p.es[1] - reference[1];
    ce = add(ce, scale(q, x));
    cs = add(cs, scale(q, y));
    xx += x * x;
    yy += y * y;
    xy += x * y;
  }
  const radius = Math.sqrt((xx + yy) / pairs.length);
  // Reject narrow or coincident controls in both footprints. A long line
  // alone cannot distinguish handedness or support a useful control area.
  if (radius < 0.05 || xx * yy - xy * xy < 1e-4 * (xx + yy) ** 2) return;
  const heights = pairs.filter((p) => p.up !== undefined);
  // Under the explicit horizontal-plane assumption the two covariance
  // vectors span its tangent plane. ES winding disambiguates the normal.
  const up =
    level.kind === "up"
      ? unit(level.direction)
      : level.kind === "heights"
        ? recoveredUp(heights)
        : unit(cross(cs, ce));
  if (!up || !up.every(Number.isFinite)) return;
  // S=E × U, so maximizing horizontal agreement over rotations around U
  // reduces to aligning E with the tangent part of Ce + U × Cs.
  const east = unit(add(sub(ce, scale(up, dot(ce, up))), cross(up, cs)));
  const south = cross(east, up);
  if (!east.every(Number.isFinite) || dot(cross(cs, ce), up) <= 0) return;
  xx = yy = xy = 0;
  for (const p of pairs) {
    const q = sub(p.display, center),
      x = dot(east, q),
      y = dot(south, q);
    xx += x * x;
    yy += y * y;
    xy += x * y;
  }
  if (xx + yy < 1e-16 || xx * yy - xy * xy < 1e-4 * (xx + yy) ** 2) return;
  let numerator = dot(ce, east) + dot(cs, south),
    denominator = xx + yy;
  if (level.kind === "heights") {
    const hc = centroid(heights),
      hm = mean(heights.map((p) => p.up!));
    for (const p of heights) {
      const z = dot(sub(p.display, hc), up);
      numerator += z * (p.up! - hm);
      denominator += z * z;
    }
  }
  const k = numerator / denominator;
  if (!(k >= 1e-4 && k <= 1e4)) return;
  const result: Solution = { center, reference, east, up, south, k, radius };
  if (heights.length) result.height = heightOffset(result, heights, level.kind);
  return result;
}
function heightOffset(solution: Solution, heights: Pair[], kind: Landmarks["level"]["kind"]) {
  const offsets = heights.map((p) => p.up! - solution.k * dot(p.display, solution.up));
  return kind === "heights" ? mean(offsets) : median(offsets);
}
function residual(s: Solution, p: Pair) {
  const q = sub(p.display, s.center);
  const horizontalM = Math.hypot(
    s.reference[0] - p.es[0] + s.k * dot(q, s.east),
    s.reference[1] - p.es[1] + s.k * dot(q, s.south),
  );
  const verticalM =
    p.up === undefined || s.height === undefined
      ? undefined
      : Math.abs(s.height + s.k * dot(p.display, s.up) - p.up);
  return { horizontalM, verticalM };
}
function deviation(s: Solution, p: Pair, level: Landmarks["level"]) {
  const r = residual(s, p);
  const plane = level.kind === "horizontal" ? s.k * dot(sub(p.display, s.center), s.up) : 0;
  return Math.hypot(r.horizontalM, plane, level.kind === "heights" ? (r.verticalM ?? 0) : 0);
}

function robustFit(pairs: Pair[], level: Landmarks["level"]) {
  if (pairs.length < 3) throw Error("Add at least three fit landmarks spread across the map.");
  if (level.kind === "heights" && pairs.filter((p) => p.up !== undefined).length < 3)
    throw Error("Add absolute heights to three separated fit landmarks, or supply a known up direction.");
  const minimum = Math.max(3, Math.floor(pairs.length / 2) + 1);
  const problem = "Use well-spaced, non-collinear fit points. Check heights, orientation and map units.";
  // Deterministic least-trimmed squares. Test every independent triple and
  // the full solution. At most 4,960 triples for 32 inputs, with no holdouts.
  let best = Infinity,
    errors: number[] | undefined;
  function consider(sample: Pair[]) {
    const s = solveFit(sample, level);
    if (!s) return;
    const distances = pairs.map((p) => deviation(s, p, level));
    const sorted = distances.slice().sort((a, b) => a - b);
    let score = 0;
    for (let i = 0; i < minimum; i++) score += sorted[i] * sorted[i];
    if (score < best) {
      best = score;
      errors = distances;
    }
  }
  consider(pairs);
  for (let a = 0; a < pairs.length - 2; a++)
    for (let b = a + 1; b < pairs.length - 1; b++)
      for (let c = b + 1; c < pairs.length; c++) consider([pairs[a], pairs[b], pairs[c]]);
  if (!errors) throw Error(problem);
  const center = median(errors.slice());
  // Robust noise estimate with a small floor to keep rounding from labelling
  // millimetre differences as evidence of a bad correspondence.
  const cutoff = Math.max(0.05, center + 3.5 * 1.4826 * median(errors.map((e) => Math.abs(e - center))));
  const inliers = pairs.filter((_, i) => errors![i] <= cutoff);
  const solution = solveFit(inliers, level);
  if (!solution || inliers.length < minimum) throw Error(problem);
  const rms = Math.sqrt(mean(inliers.map((p) => deviation(solution, p, level) ** 2)));
  if (rms > solution.radius * 0.35)
    throw Error("The fit landmarks disagree. Check camera clicks, level and matching physical points.");
  return { solution, inliers };
}

function footprint(pairs: Pair[]) {
  const points = pairs.map((p) => p.es).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  function half(sorted: XY[]) {
    const hull: XY[] = [];
    for (const p of sorted) {
      while (hull.length >= 2) {
        const a = hull[hull.length - 2],
          b = hull[hull.length - 1];
        if ((b[0] - a[0]) * (p[1] - a[1]) > (b[1] - a[1]) * (p[0] - a[0])) break;
        hull.pop();
      }
      hull.push(p);
    }
    hull.pop();
    return hull;
  }
  return [...half(points), ...half(points.slice().reverse())];
}
function summarize(rows: LandmarkRow[]): LandmarkSummary {
  const h = rows.map((p) => p.horizontalM),
    v = rows.flatMap((p) => (p.verticalM === undefined ? [] : [p.verticalM]));
  const rms = (values: number[]) => Math.sqrt(mean(values.map((x) => x * x)));
  return {
    count: h.length,
    verticalCount: v.length,
    ...(h.length ? { rmsM: rms(h), maxM: Math.max(...h) } : {}),
    ...(v.length ? { verticalRmsM: rms(v), verticalMaxM: Math.max(...v) } : {}),
  };
}

// A large fit RMS must never relax the warning limit for independent checks.
// Allow only roundoff at the boundary, not the displayed millimetre rounding.
export const exceedsLandmarkLimit = (metres?: number) => metres !== undefined && metres > 0.3 + 1e-9;

function horizontalSpan(points: Pair[]) {
  let span = 0;
  for (const a of points)
    for (const b of points) span = Math.max(span, Math.hypot(a.es[0] - b.es[0], a.es[1] - b.es[1]));
  return span;
}

// Smallest principal axis of the height-bearing fit points only. Coordinates
// are in metres. A slope can have large elevation range yet no depth at all.
function fitPlane(fits: Pair[], position: (p: Pair) => XYZ) {
  const center = scale(
    fits.reduce((sum, p) => add(sum, position(p)), zero()),
    1 / fits.length,
  );
  const a = matrix(3);
  for (const p of fits) {
    const q = sub(position(p), center);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) a[i][j] += q[i] * q[j];
  }
  const axes = diagonalize(a);
  let min = 0;
  for (let i = 1; i < 3; i++) if (a[i][i] < a[min][min]) min = i;
  const normal: XYZ = [axes[0][min], axes[1][min], axes[2][min]];
  const distance = (p: Pair) => Math.abs(dot(sub(position(p), center), normal));
  return { rms: Math.sqrt(mean(fits.map((p) => distance(p) ** 2))), distance };
}

function geometryWarnings(fits: Pair[], checks: Pair[], k: number, level: Landmarks["level"]) {
  const warnings: string[] = [];
  const points = [...fits, ...checks];
  const near = points.some((p, i) =>
    points.slice(0, i).some((q) => {
      const dz = p.up === undefined || q.up === undefined ? 0 : p.up - q.up;
      return (
        k * length(sub(p.display, q.display)) <= 0.3 ||
        Math.hypot(p.es[0] - q.es[0], p.es[1] - q.es[1], dz) <= 0.3
      );
    }),
  );
  if (near)
    warnings.push(
      "Two marks appear within 0.30 m in the available coordinates. Choose distinct, separated targets.",
    );
  if (checks.length >= 2 && horizontalSpan(checks) < 0.3 * horizontalSpan(fits))
    warnings.push("Checks cover less than 30% of the fit span. Spread them across the fit area.");
  if (level.kind === "heights") {
    const measured = fits.filter((p) => p.up !== undefined);
    const scene = fitPlane(measured, (p) => scale(p.display, k));
    const reference = fitPlane(measured, (p) => [p.es[0], p.up!, p.es[1]]);
    // The lab's minimum thickness. Drafts have no survey uncertainty, so
    // this is a warning only, never evidence that a survey would pass.
    const minimum = 0.04;
    if (Math.min(scene.rms, reference.rms) <= minimum)
      warnings.push(
        "Fit points lie nearly on one plane. A flipped height axis can look correct. Add a fit point and a separate check well above or below that plane.",
      );
    else if (
      !checks.some(
        (p) => p.up !== undefined && scene.distance(p) > minimum && reference.distance(p) > minimum,
      )
    )
      warnings.push("Add a check away from the fit plane in both the scene and the height references.");
  }
  return warnings;
}

/** Fit observations only. Check marks cannot choose the level, scale, offset,
 * accepted fit set or footprint. Every valid check appears in the report. */
export function fitLandmarks(input: Landmarks, model?: Cameras): LandmarkFit {
  const data = validateLandmarks(input, input.sha256, input.frame);
  if (data.level.kind === "horizontal" && !data.level.confirmed)
    throw Error("Confirm the fit landmarks lie on a horizontal surface or choose another levelling method.");
  const points: Pair[] = data.marks.map((m) => {
    if (m.display) return { ...m, display: m.display };
    if (!model) throw Error("Open the matching Gaussian file to locate camera observations.");
    try {
      return { ...m, ...triangulate(model, m.pixels!) };
    } catch (e) {
      throw Error(m.label + " · " + (e instanceof Error ? e.message : "Check camera observations."));
    }
  });
  for (let i = 0; i < points.length; i++)
    for (let j = 0; j < i; j++) {
      const a = points[i],
        b = points[j];
      const separateHeight = a.up !== undefined && b.up !== undefined && Math.abs(a.up - b.up) > 0.001;
      if (
        length(sub(a.display, b.display)) < 1e-8 ||
        (!separateHeight && Math.hypot(a.es[0] - b.es[0], a.es[1] - b.es[1]) < 0.001)
      )
        throw Error("Use distinct physical points for every landmark. Check marks must be independent.");
    }
  const fits = points.filter((p) => p.role === "fit").sort((a, b) => (a.id < b.id ? -1 : 1));
  const { solution: s, inliers } = robustFit(fits, data.level);
  const warnings: string[] = [];
  if (data.level.kind === "horizontal")
    warnings.push("Level is inferred from the assumed horizontal fit surface.");
  if (inliers.length === 3)
    warnings.push("Only three fit points. Add more across the property to detect mismatches.");
  if (inliers.length < fits.length)
    warnings.push(
      "Excluded " + (fits.length - inliers.length) + " inconsistent fit point(s). Review their residuals.",
    );
  if (points.some((p) => p.pixels?.length === 2))
    warnings.push("Two-view points are preliminary. Add a third camera stop.");
  if (points.some((p) => (p.angleDeg ?? 90) < 3))
    warnings.push("Small camera baseline. Add a view farther to one side.");
  if (points.some((p) => (p.pixelError ?? 0) > 3))
    warnings.push("Reprojection exceeds 3 pixels. Review the camera clicks.");
  if (data.distance) {
    const distance = data.distance;
    const a = inliers.find((p) => p.id === distance.a),
      b = inliers.find((p) => p.id === distance.b);
    if (!a || !b) throw Error("Both distance endpoints must be accepted fit landmarks.");
    const vector = sub(a.display, b.display);
    const span = Math.hypot(dot(vector, s.east), dot(vector, s.south));
    if (!(span * s.k >= 0.05) || Math.hypot(a.es[0] - b.es[0], a.es[1] - b.es[1]) < 0.05)
      throw Error("Choose a longer horizontal distance between two separated fit points.");
    const adjusted = distance.metres / span;
    if (!(adjusted >= 1e-4 && adjusted <= 1e4)) throw Error("Check the measured distance and metre units.");
    if (Math.abs(adjusted / s.k - 1) > 0.05)
      warnings.push("Measured scale differs by more than 5% from the map fit.");
    s.k = adjusted;
    if (s.height !== undefined)
      s.height = heightOffset(
        s,
        inliers.filter((p) => p.up !== undefined),
        data.level.kind,
      );
    if (Math.sqrt(mean(inliers.map((p) => deviation(s, p, data.level) ** 2))) > s.radius * 0.35)
      throw Error("The measured span disagrees with the fit. Check the endpoints and distance in metres.");
  }
  const hullESm = footprint(inliers);
  // Report the reference location of a check, never use its residual to
  // change the fit area. A point on an edge is covered. Test in metres
  // perpendicular to the edge to keep the roundoff allowance scale-free.
  function checkArea([x, y]: XY) {
    if (hullESm.length < 3) return { outsideFit: true };
    // For a point inside a convex polygon the smallest supporting-line
    // clearance is its distance to the boundary. This fails outside near
    // vertices, so report no margin for an extrapolated check.
    let margin = Infinity;
    for (const [i, [a, b]] of hullESm.entries()) {
      const [c, d] = hullESm[(i + 1) % hullESm.length];
      const length = Math.hypot(c - a, d - b);
      if (!length) return { outsideFit: true };
      margin = Math.min(margin, ((c - a) * (y - b) - (d - b) * (x - a)) / length);
    }
    return margin < -1e-8 ? { outsideFit: true } : { outsideFit: false, marginM: Math.max(0, margin) };
  }
  const rows: LandmarkRow[] = points.map((p) => ({
    id: p.id,
    role: p.role,
    display: p.display,
    ...residual(s, p),
    outlier: p.role === "fit" && !inliers.includes(p),
    ...(p.role === "check" ? checkArea(p.es) : {}),
    ...(p.angleDeg === undefined ? {} : { angleDeg: p.angleDeg, pixelError: p.pixelError }),
  }));
  const fit = summarize(rows.filter((p) => p.role === "fit" && !p.outlier));
  const check = summarize(rows.filter((p) => p.role === "check"));
  const beyond = rows.filter((p) => p.outsideFit).length;
  if (beyond)
    warnings.push(
      check.count -
        beyond +
        " of " +
        check.count +
        " check locations inside the fit area. The others test extrapolation.",
    );
  if (rows.some((row) => row.marginM !== undefined && row.marginM <= 0.1 + 1e-9))
    warnings.push(
      "A check is within 0.10 m of the fit boundary. Compare its margin with the reference uncertainty. Consider a wider layout.",
    );
  const vertical = fit.verticalCount > 0 && check.verticalCount > 0;
  if (check.count < 2) warnings.push("Add at least two independent check points away from the fit points.");
  if (!vertical)
    warnings.push(
      "Absolute height needs fit and independent check elevations. Showing horizontal positions only.",
    );
  for (const [role, summary] of [
    ["fit", fit],
    ["check", check],
  ] as const) {
    if (exceedsLandmarkLimit(summary.maxM))
      warnings.push(`Horizontal ${role} error exceeds 0.30 m. Review locations and scale.`);
    if (exceedsLandmarkLimit(summary.verticalMaxM))
      warnings.push(`Height ${role} error exceeds 0.30 m. Review the physical points and height datum.`);
  }
  warnings.push(
    ...geometryWarnings(
      inliers,
      points.filter((p) => p.role === "check"),
      s.k,
      data.level,
    ),
  );
  return {
    metresPerUnit: s.k,
    displayToEUS: [...s.east, ...s.up, ...s.south],
    originEUSm: [
      s.reference[0] - s.k * dot(s.center, s.east),
      vertical ? s.height! : null,
      s.reference[1] - s.k * dot(s.center, s.south),
    ],
    vertical,
    fit,
    check,
    hullESm,
    rows,
    warnings,
  };
}

/** Map display XYZ to east, optional absolute up and south in metres. */
export function landmarkSurvey(fit: LandmarkFit, display: XYZ): EUS {
  const [a, b, c, d, e, f, g, h, i] = fit.displayToEUS,
    [x, y, z] = display;
  const [east, up, south] = fit.originEUSm,
    k = fit.metresPerUnit;
  return [
    east + k * (a * x + b * y + c * z),
    up === null ? null : up + k * (d * x + e * y + f * z),
    south + k * (g * x + h * y + i * z),
  ];
}
export function landmarkDisplay(fit: LandmarkFit, [east, up, south]: EUS): XYZ {
  const [x, y, z] = fit.originEUSm;
  if (!fit.vertical || y === null || up === null)
    throw Error("Display placement requires independent fit and check heights.");
  const [a, b, c, d, e, f, g, h, i] = fit.displayToEUS,
    k = fit.metresPerUnit;
  const u = (east - x) / k,
    v = (up - y) / k,
    w = (south - z) / k;
  return [a * u + d * v + g * w, b * u + e * v + h * w, c * u + f * v + i * w];
}
