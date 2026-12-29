import { clamp, delta, type Sample } from "./ar-math.ts";
import type { StudyFrame } from "./study-table.ts";
import type { Orbit } from "./capture-view.ts";
import type { LiveView } from "../shared/live.ts";
import type { Point } from "../shared/project.ts";
import type { XY } from "./types.ts";

type View = Omit<LiveView, "hidden">;

// The browser camera already looks clockwise from study north. The fit
// distance depends on the local renderer. Tilt never leaves this device.
export function readStudyView(orbit: Orbit, frame: StudyFrame, fit: number): View {
  const [x, y] = orbit.focus ?? [frame.cx, frame.cy];
  return {
    x,
    y,
    yaw: delta(orbit.heading),
    zoom: clamp(fit / orbit.distance, 0.25, 8),
    relief: orbit.relief ?? 1,
  };
}
export function setStudyView(orbit: Orbit, v: View, fit: number) {
  orbit.focus = [v.x, v.y];
  orbit.heading = v.yaw;
  orbit.distance = fit / v.zoom;
  orbit.relief = v.relief;
}
export function lerpView(a: View, b: View, t: number): View {
  const mix = (lo: number, hi: number) => lo + (hi - lo) * t;
  return {
    x: mix(a.x, b.x),
    y: mix(a.y, b.y),
    yaw: delta(a.yaw + delta(b.yaw - a.yaw) * t),
    zoom: mix(a.zoom, b.zoom),
    relief: mix(a.relief, b.relief),
  };
}

// Apply relief to the display plane only, before translating the terrain
// under the orbit pivot. An unsupported focus keeps the original framing
// height. It never becomes a sampled elevation or a camera observation.
export function applyStudyFocus(
  clip: Float32Array,
  { cx, cy, cz, k }: StudyFrame,
  orbit: Orbit,
  sample: Sample,
) {
  const [x, y] = orbit.focus ?? [cx, cy];
  const z = sample(x, y)?.[2] ?? cz;
  for (let i = 0; i < 4; i++) {
    clip[i + 4] *= orbit.relief ?? 1;
    clip[i + 12] -= k * (clip[i] * (x - cx) + clip[i + 4] * (z - cz) + clip[i + 8] * (y - cy));
  }
}
export function projectStudy(
  m: Float32Array,
  { cx, cy, cz, k }: StudyFrame,
  [x, y, z]: Point,
  w: number,
  h: number,
): XY | undefined {
  const row = (i: number) => k * (m[i] * (x - cx) + m[i + 4] * (z - cz) + m[i + 8] * (y - cy)) + m[i + 12];
  const d = row(3),
    east = row(0),
    up = row(1);
  if (!(d > 0) || Math.max(Math.abs(east), Math.abs(up), Math.abs(row(2))) > d) return;
  return [(w * (1 + east / d)) / 2, (h * (1 - up / d)) / 2];
}

// Pick the covered samples actually uploaded, skipping the gaps between
// them. This runs on a deliberate tap or throttled pointer, never per eye.
export function hitStudy(
  m: Float32Array,
  frame: StudyFrame,
  xyz: Float32Array,
  x: number,
  y: number,
  w: number,
  h: number,
): XY | undefined {
  let hit = -1,
    best = 9 * 9,
    depth = 1;
  for (let i = 0; i < xyz.length; i += 3) {
    const a = xyz[i],
      b = xyz[i + 1],
      c = xyz[i + 2];
    const d = m[3] * a + m[7] * b + m[11] * c + m[15];
    if (d <= 0) continue;
    const dx = (w * (1 + (m[0] * a + m[4] * b + m[8] * c + m[12]) / d)) / 2 - x;
    if (dx * dx > best) continue;
    const dy = (h * (1 - (m[1] * a + m[5] * b + m[9] * c + m[13]) / d)) / 2 - y;
    const r = dx * dx + dy * dy;
    if (r > best) continue;
    const z = (m[2] * a + m[6] * b + m[10] * c + m[14]) / d;
    if (Math.abs(z) > 1 || (r === best && z >= depth)) continue;
    best = r;
    depth = z;
    hit = i;
  }
  if (hit >= 0) return [xyz[hit] / frame.k + frame.cx, xyz[hit + 2] / frame.k + frame.cy];
  return undefined;
}
