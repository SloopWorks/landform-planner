import type { ARLayer, ARPath, ARPoint } from "../shared/ar-contract.ts";
import type { XY } from "./types.ts";
import type { Dataset, Transform } from "./model.ts";
import { fineSurvey } from "../shared/survey.ts";
import type { ARExtras } from "./ar-layers.ts";
import type { ViewState } from "./view.ts";

export const mPerFt = 0.3048,
  rad = Math.PI / 180;
export const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));
export const wrap = (a: number) => ((a % 360) + 360) % 360;
export const delta = (a: number) => wrap(a + 180) - 180;
export const distance = (a: ARPoint, b: ARPoint) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// WebXR can stop partway through a path at its stroke limit. Count the
// same valid pairs as the renderer, in survey feet, without bridging gaps.
export function lineMeasurements(points: readonly ARPoint[], limit = Infinity) {
  let length = 0,
    low = Infinity,
    high = -Infinity,
    segments = 0;
  for (let i = 1; i < points.length && segments < limit; ++i) {
    const a = points[i - 1],
      b = points[i];
    if (!a.every(Number.isFinite) || !b.every(Number.isFinite)) continue;
    length += distance(a, b);
    low = Math.min(low, a[2], b[2]);
    high = Math.max(high, a[2], b[2]);
    segments++;
  }
  return segments ? { length, low, high, relief: high - low } : undefined;
}

export const bearing = (a: ARPoint, b: ARPoint) => wrap(Math.atan2(b[0] - a[0], a[1] - b[1]) / rad);
export const raise = (p: ARPoint, ft: number): ARPoint => [p[0], p[1], p[2] + ft];
export const look = (p: ARPoint, t: ARPoint) => ({
  heading: bearing(p, t),
  pitch: Math.atan2(t[2] - p[2], distance(p, t)) / rad,
  roll: 0,
});
export type Pose = { heading: number; pitch: number; roll: number };
export type Camera = Pose & { eye: ARPoint; focal: number; width: number; height: number; range: number };
export type Sample = (x: number, y: number) => ARPoint | undefined;
export const dot = (a: ARPoint, b: ARPoint) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export function mix(a: ARPoint, b: ARPoint, f: number): ARPoint {
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}
/** Lens setting refers to the long side of the uncropped source. Match object-fit:cover. */
export function lens(
  w: number,
  h: number,
  angle: number,
  video?: { videoWidth: number; videoHeight: number },
) {
  const sw = video?.videoWidth || w,
    sh = video?.videoHeight || h;
  return (Math.max(sw, sh) * Math.max(w / sw, h / sh)) / (2 * Math.tan((rad * angle) / 2));
}
export function axes(p: Pose) {
  const h = p.heading * rad,
    pitch = p.pitch * rad,
    r = p.roll * rad;
  const x = Math.sin(h),
    n = Math.cos(h),
    s = Math.sin(pitch),
    c = Math.cos(pitch),
    sn = Math.sin(r),
    cs = Math.cos(r);
  const forward: ARPoint = [x * c, -n * c, s];
  const right: ARPoint = [cs * n + sn * x * s, cs * x - sn * n * s, -sn * c];
  const up: ARPoint = [sn * n - cs * x * s, sn * x + cs * n * s, cs * c];
  return { forward, right, up };
}
export function projector(cam: Camera) {
  const { forward, right, up } = axes(cam);
  return (p: ARPoint) => {
    const d: ARPoint = [p[0] - cam.eye[0], p[1] - cam.eye[1], p[2] - cam.eye[2]];
    const depth = dot(d, forward);
    if (depth < 0.65 || depth > cam.range) return;
    const k = cam.focal / depth;
    return { x: cam.width * 0.5 + k * dot(d, right), y: cam.height * 0.5 - k * dot(d, up), depth };
  };
}
export function nearestOnPath(p: ARPoint, path: ARPath) {
  let best = Infinity,
    station = 0,
    length = 0,
    foot = path.points[0];
  for (let i = 1; i < path.points.length; i++) {
    const a = path.points[i - 1],
      b = path.points[i],
      dx = b[0] - a[0],
      dy = b[1] - a[1],
      len = Math.hypot(dx, dy);
    if (!len) continue;
    const f = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (len * len), 0, 1);
    const q = mix(a, b, f),
      d = distance(p, q);
    if (d < best) {
      best = d;
      foot = q;
      station = length + f * len;
    }
    length += len;
  }
  return { distance: best, point: foot, station, length };
}
export function along(path: ARPath, f: number) {
  const p = path.points;
  const lengths = p.slice(1).map((b, i) => distance(b, p[i]));
  let wanted = lengths.reduce((x, y) => x + y, 0) * clamp(f, 0, 1);
  for (let i = 0; i < lengths.length; i++) {
    if (wanted <= lengths[i] && lengths[i] > 0) return mix(p[i], p[i + 1], wanted / lengths[i]);
    wanted -= lengths[i];
  }
  return p[p.length - 1];
}
// Two distinct flags give an azimuth independent of magnetic bearing or the phone's relative yaw.
// The target is the base of B. Re-sight after moving the camera from A.
export function sight(a: ARPoint, b: ARPoint, heightFt: number, sensor?: Pose) {
  if (![...a, ...b, heightFt].every(Number.isFinite) || heightFt <= 0 || distance(a, b) * mPerFt < 3)
    throw Error("Separate flags A and B by at least 3 m on valid ground.");
  const expected = look(raise(a, heightFt), b);
  if (Math.abs(expected.pitch) > 70) throw Error("Choose a more level sight line to B.");
  if (sensor && (Math.abs(delta(sensor.roll)) > 25 || Math.abs(expected.pitch - sensor.pitch) > 18))
    throw Error("Hold the phone upright and center the base of B. Check the flags and lens height.");
  return {
    heading: delta(expected.heading - (sensor?.heading ?? 0)),
    pitch: expected.pitch - (sensor?.pitch ?? 0),
    roll: 0,
  };
}
export function corrected(raw: Pose | undefined, offset: Pose): Pose {
  return {
    heading: wrap((raw?.heading ?? 0) + offset.heading),
    pitch: clamp((raw?.pitch ?? 0) + offset.pitch, -88, 88),
    roll: raw?.roll ?? 0,
  };
}
export function gridCorrection(t: Transform, p: XY) {
  const [lon, lat] = t.toGeo(...p);
  const [a, b] = t.toLocal(lon, lat + 0.0001);
  return Math.atan2(a - p[0], p[1] - b) / rad;
}
export function locate(
  t: Transform | null,
  sample: Sample,
  fix?: { lon: number; lat: number; accuracyM: number; timestamp: number },
  now = Date.now(),
) {
  if (!t) return { reason: "This study has no geographic reference." };
  if (
    !fix ||
    ![fix.lon, fix.lat, fix.accuracyM, fix.timestamp].every(Number.isFinite) ||
    fix.accuracyM <= 0 ||
    Math.abs(now - fix.timestamp) > 15000
  )
    return { reason: "Waiting for a current position." };
  if (fix.accuracyM > 25)
    return { reason: "GPS uncertainty exceeds 25 m. Try flags or move under open sky." };
  try {
    const p = t.toLocal(fix.lon, fix.lat);
    const ground = p.every(Number.isFinite) ? sample(...p) : undefined;
    if (ground) return { ground, correction: gridCorrection(t, p) };
  } catch {
    /* The fix may lie outside the projection. */
  }
  return { reason: "GPS falls outside mapped terrain or in a gap. Open the study at your location." };
}
/** Find an observation spot across the selected line, favoring a downhill view. */
export function viewpoint(line: ARPath, sample: Sample, span: number) {
  const t = along(line, 0.5),
    h = bearing(along(line, 0.38), along(line, 0.62));
  const len = nearestOnPath(t, line).length;
  const dist = clamp(len * 0.65, span * 0.17, span * 0.32);
  const choices: ARPoint[] = [];
  for (const f of [1, 0.65, 0.3])
    for (const turn of [72, -108, -72, 108, 0, 180]) {
      const a = (h + turn) * rad;
      const q = sample(t[0] + dist * f * Math.sin(a), t[1] - dist * f * Math.cos(a));
      if (q) choices.push(q);
    }
  choices.sort((a, b) => b[2] - a[2] + (distance(t, b) - distance(t, a)) * 0.18);
  const origin = choices[0] ?? t;
  const lift = Math.max(5.25, distance(origin, t) * 0.44);
  return { origin, lift, ...look(raise(origin, lift), t) };
}

/** Spatial placement is advisory and only available on fine terrain grids. */
export function fieldSurvey(d: Dataset | undefined) {
  return (
    !!d &&
    !d.proposedGrade &&
    ((!d.live && !d.localImport && d.crs === "EPSG:6543" && d.planningAllowed !== false) || fineSurvey(d))
  );
}

// Field AR and saved scenes must nominate the same physical locations.
export function surveyFrame(view: ViewState, extras: ARExtras) {
  const { dataset } = view.site;
  const width = dataset?.width ?? 1200,
    height = dataset?.height ?? 720;
  const sample: Sample = (x, y) => {
    if (!(x >= 0 && y >= 0 && x <= width && y <= height) || (!dataset && extras.inGap?.(x, y))) return;
    const z = view.ground(x, y, dataset);
    return Number.isFinite(z) ? [x, y, z] : undefined;
  };
  return { width, height, sample };
}
export const routes = [
  "keylines",
  "manual",
  "graded",
  "guides",
  "transects",
  "design",
  "boundary",
  "flow",
  "shared-marks",
];
export const defaultLayers = ["keylines", "guides", "boundary", "manual"];
export function routePaths(layers: ARLayer[]) {
  return routes.flatMap((id) => layers.find((l) => l.id === id)?.paths ?? []);
}
export function initialView(
  layers: ARLayer[],
  selected: string | null | undefined,
  sample: Sample,
  span: number,
) {
  const paths = routePaths(layers);
  // Team markup is inspectable, but must never seed the suggested field flags.
  const fixed = layers.filter((l) => l.id !== "shared-marks");
  const candidates = routePaths(fixed);
  const first =
    candidates.find((p) => p.id === selected) ?? candidates[0] ?? fixed.find((l) => l.paths.length)?.paths[0];
  if (!first) return;
  const preview = viewpoint(first, sample, span);
  const aim = along(first, 0.5);
  // Suggest a short baseline in the same direction as the overview.
  const d = distance(preview.origin, aim);
  const [ax, ay] = mix(aim, preview.origin, d > 50 ? 50 / d : 1);
  const a = sample(ax, ay) ?? preview.origin;
  const b = sample(aim[0], aim[1]) ?? first.points[0];
  return { paths, first, preview, a, b };
}
