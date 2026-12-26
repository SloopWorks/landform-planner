import type { Scene, SceneCover } from "../shared/project.ts";
import { inRing } from "./model.ts";
import { canopy } from "./paint.ts";
import { crowns, footprints } from "./scene.ts";
import type { XY } from "./types.ts";
import type { ViewState } from "./view.ts";

const round = (n: number) => Math.round(n * 1000) / 1000;

/** Export the same clipped roofs and stable canopy strata as the browser.
 * Keep heights separate from terrain so changing relief never stretches trees.
 * No local review predictions, planting proposals or private atlas imports. */
export function buildCover(view: ViewState, scene: Scene): SceneCover | undefined {
  const grid = canopy(view.data, view.maps);
  const buildings = view.data.cover.buildings;
  if (!grid && !buildings.length) return;
  const { width, height, cols, rows, elevations, boundary } = scene;
  const col = (x: number) => Math.min(cols - 2, Math.floor((x / width) * (cols - 1)));
  const row = (y: number) => Math.min(rows - 2, Math.floor((y / height) * (rows - 1)));
  const gaps = elevations.includes(null);
  // A conservative footprint test. Skip an entire roof if its bounding box
  // touches a missing display cell rather than bridging a narrow DEM hole.
  function supported(x: number, y: number, right = x, bottom = y) {
    if (!(x >= 0 && y >= 0 && right <= width + 0.001 && bottom <= height + 0.001)) return false;
    if (!gaps) return true;
    for (let j = row(y); j <= row(bottom) + 1; j++) {
      for (let i = col(x); i <= col(right) + 1; i++) {
        if (elevations[j * cols + i] === null) return false;
      }
    }
    return true;
  }
  const cover: SceneCover = { source: "none", crowns: [], buildings: [] };
  if (grid) {
    // Identity horizontal frame. The OpenXR client drapes each instance on
    // its own actual mesh triangles, avoiding a second interpolated base.
    const mesh = {
      low: 0,
      span: 1,
      bounds: [0, 0, width, height],
      drape: (x: number, y: number) => [x, 0, y],
    };
    const samples = crowns(mesh, grid, (x, y) => inRing([x, y], boundary), 4096);
    for (let i = 0; i < samples.length; i += 8) {
      const [x, , y, h, r, , angle, aspect] = Array.from(samples.subarray(i, i + 8), round);
      if (h > 0 && h <= 500 && supported(x, y)) {
        cover.crowns.push([x, y, h, r, angle, aspect]);
      }
    }
    if (cover.crowns.length) cover.source = grid === view.data.lidar ? "lidar" : "mapped";
  }
  let budget = 4096;
  for (const part of footprints(buildings, boundary)) {
    const { vertices, holes, faces, height, estimated } = part;
    const n = vertices.length / 2;
    if (budget < 3 || cover.buildings.length >= 512) break;
    if (n > Math.min(budget, 1024) || holes.length >= 256 || round(height) <= 0 || height > 4000) continue;
    const points: XY[] = [];
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (let i = 0; i < vertices.length; i += 2) {
      const x = round(vertices[i]),
        y = round(vertices[i + 1]);
      points.push([x, y]);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    if (!supported(left, top, right, bottom)) continue;
    cover.buildings.push({ points, ends: [...holes, n], faces, height: round(height), estimated });
    budget -= n;
  }
  return cover.crowns.length || cover.buildings.length ? cover : undefined;
}
