import type { VisitScene } from "./visit-index.ts";
import type { XY } from "./types.ts";
import { inRing, type Site } from "./model.ts";

// A plan-view cursor requests a recorded viewpoint. Nothing here supplies
// a field alignment, edits a camera, or determines a height or ground class.
export function nearestCamera(scene: Pick<VisitScene, "cameras">, target: XY, site: Site) {
  let distance = Infinity,
    index = -1;
  for (let i = 0; i < scene.cameras.length; i++) {
    const xy = scene.cameras[i].xy;
    if (!xy) continue;
    const d = Math.hypot(xy[0] - target[0], xy[1] - target[1]);
    if (d < distance && inRing(xy, site.boundary)) {
      distance = d;
      index = i;
    }
  }
  if (index < 0) return;
  return { index, distance };
}
