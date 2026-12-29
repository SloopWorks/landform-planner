import type { XYZ } from "./ar-xr-fit.ts";

/** Local display only. The lab strips the site origin, survey and source frames.
 * Coordinates are centred east, up, south metres, never planner grid feet. */
export interface Capture {
  count: number;
  span: number;
  bytes: Uint8Array;
  stations: { eye: XYZ; forward: XYZ }[];
  demo: boolean;
  views: number;
  total: number;
  dense: number;
  checks: number;
  maximum: [number, number];
}

/** Also used by the study preview. No capture metadata is implied. */
export type PointView = Pick<Capture, "bytes" | "count" | "stations" | "span">;

const between = (x: unknown, min: number, max: number): x is number =>
  typeof x === "number" && x >= min && x <= max;
const integer = (x: unknown, min: number, max: number): x is number =>
  between(x, min, max) && Number.isInteger(x);
const vector = (p: unknown): p is XYZ =>
  Array.isArray(p) && p.length === 3 && [0, 1, 2].every((i) => Number.isFinite(p[i]));
const exact = (obj: unknown, keys: string[]): obj is Record<string, unknown> =>
  !!obj &&
  typeof obj === "object" &&
  !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length &&
  keys.every((key) => Object.hasOwn(obj, key));

/** Accept only the bounded private view from build_view or combine. A file can
 * report residuals but cannot establish that the checks actually took place. */
export function parseCapture(raw: unknown): Capture {
  const invalid = "Choose an intact private 3D view saved from Site capture.";
  if (
    !exact(raw, [
      "count",
      "span",
      "geometry",
      "stations",
      "demo",
      "views",
      "total",
      "dense",
      "checks",
      "maximum",
    ])
  )
    throw Error(invalid);
  const { count, span, geometry, stations, demo, views, total, dense, checks, maximum } = raw;
  if (
    !integer(count, 1, 240000) ||
    !between(span, 1e-6, 1e5) ||
    typeof demo !== "boolean" ||
    // The lab can combine four 48-frame visits, retaining up to 48 stations.
    !integer(total, 5, 4 * 48) ||
    !integer(views, Math.max(5, 0.8 * total), total) ||
    !Array.isArray(stations) ||
    !integer(stations.length, 1, Math.min(48, views)) ||
    // Stereo candidates are counted before the final point budget is applied.
    !integer(dense, 0, 12 * 820 * 820)
  )
    throw Error(invalid);
  if (
    !integer(checks, 2, 32) ||
    !Array.isArray(maximum) ||
    maximum.length !== 2 ||
    !between(maximum[0], 0, 0.3) ||
    !between(maximum[1], 0, 0.3)
  )
    throw Error("Recheck the independent marks in Site capture, then save a new view.");
  const cameras = Array.from(stations, (camera): Capture["stations"][number] => {
    if (
      !exact(camera, ["eye", "forward"]) ||
      !vector(camera.eye) ||
      Math.hypot(...camera.eye) >= 5 * span ||
      !vector(camera.forward) ||
      Math.abs(Math.hypot(...camera.forward) - 1) >= 0.001
    )
      throw Error(invalid);
    return { eye: [...camera.eye], forward: [...camera.forward] };
  });

  // 3 little-endian float32s per point, then the RGB8 block. A multiple of
  // three bytes never needs base64 padding or whitespace.
  if (typeof geometry !== "string" || geometry.length !== count * 20 || /[^A-Za-z0-9+/]/.test(geometry))
    throw Error(invalid);
  const encoded = atob(geometry);
  const bytes = new Uint8Array(count * 15);
  for (let i = 0; i < bytes.length; i++) bytes[i] = encoded.charCodeAt(i);
  const xyz = new DataView(bytes.buffer, 0, count * 12);
  for (let i = 0; i < xyz.byteLength; i += 4) {
    if (!(Math.abs(xyz.getFloat32(i, true)) <= span)) throw Error(invalid);
  }
  return {
    count,
    span,
    bytes,
    stations: cameras,
    demo,
    views,
    total,
    dense,
    checks,
    maximum: [maximum[0], maximum[1]],
  };
}
