import { axes, clamp } from "./ar-math.ts";

// Local display XYZ relative to the selected camera. Never modify the station.
export type ExploreOffset = [number, number, number];

export function stepExplore(
  offset: ExploreOffset,
  heading: number,
  pitch: number,
  input: { forward: number; right: number; up: number },
  seconds: number,
  depth: number,
): ExploreOffset {
  if (!(seconds > 0 && depth > 0) || !Number.isFinite(seconds) || !Number.isFinite(depth)) return offset;
  // Follow the gaze, strafe horizontally and rise along scene Y. Match
  // capture-view's swap of the planner's second and third components.
  const { forward, right } = axes({ heading, pitch, roll: 0 });
  const dx = input.forward * forward[0] + input.right * right[0];
  const dy = input.forward * forward[2] + input.up;
  const dz = input.forward * forward[1] + input.right * right[1];
  const length = Math.hypot(dx, dy, dz);
  if (!length || !Number.isFinite(length)) return offset;

  // LFGAUSS1 starts at depth 3.2 with a display span of 8. Other stops can
  // have extreme illustrative depths. Bound both speed and travel locally.
  const scale = clamp(depth, 0.8, 8);
  const step = (0.4 * scale * Math.min(seconds, 0.05)) / Math.max(1, length);
  const x = offset[0] + step * dx;
  const y = offset[1] + step * dy;
  const z = offset[2] + step * dz;
  const limit = Math.min(1, (1.5 * scale) / Math.hypot(x, y, z));
  return [x * limit, y * limit, z * limit];
}
