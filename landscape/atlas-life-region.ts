import type { Bounds } from "./soils-contract.ts";
import type { XY } from "./types.ts";

// Fixed public reporting cells. A moving study boundary cannot request successively
// finer wildlife statistics. The 0.12° × 0.09° grid preserves the Transou study box.
export function lifeRegion(id: string, [lon, lat]: XY): Bounds {
  const [w, h, originX, originY] =
    id === "bees" ? [2, 2, 1, 1] : id === "phenology" ? [0.5, 0.5, 0, 0] : [0.12, 0.09, -0.02, 0.03];
  const x = Math.floor((Math.min(lon, 179.999999) - originX) / w + 1e-9) * w + originX;
  const y = Math.floor((Math.min(lat, 89.999999) - originY) / h + 1e-9) * h + originY;
  const round = (v: number) => Math.round(v * 100) / 100;
  return [
    round(Math.max(-180, x)),
    round(Math.max(-90, y)),
    round(Math.min(180, x + w)),
    round(Math.min(90, y + h)),
  ];
}
