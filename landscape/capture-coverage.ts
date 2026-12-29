import type { Capture } from "./capture-model.ts";

// This is a description of the exported viewpoints, not a claim of image
// overlap or visibility. Combined visits may store only a subset of cameras.
export function coverageAdvice({ stations, views, total, dense }: Capture) {
  const bins = Array<number>(8).fill(0);
  for (const {
    eye: [x, , z],
  } of stations) {
    if (Math.hypot(x, z) < 1e-6) continue;
    const azimuth = Math.atan2(x, -z);
    bins[(8 + Math.round((azimuth * 4) / Math.PI)) % 8]++;
  }
  const occupied = bins.filter(Boolean).length;
  const issues: string[] = [];
  if (views < total)
    issues.push(
      `${total - views} of ${total} views did not register. Check blur and overlap with the next frame.`,
    );
  if (!dense)
    issues.push("No stereo estimates were reported. Try closer views from slightly different positions.");
  if (occupied > 0 && occupied <= 4)
    issues.push("Compare the far side from another angle if access permits.");
  return { bins, occupied, issues };
}
