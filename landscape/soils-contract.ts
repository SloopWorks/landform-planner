import type { FloodZone, Ring, Soil } from "./types.ts";

/** Wire geometries use longitude/latitude. Each polygon has an exterior and any holes. */
export type GeoFeature<T> = Omit<T, "rings"> & { polygons: Ring[][] };
export interface SurveyData {
  units: GeoFeature<Soil>[];
  surveys: string[];
  profilesUnavailable: boolean;
  detailsUnavailable?: boolean;
}
export type HazardData = GeoFeature<FloodZone>[];
export type Bounds = [west: number, south: number, east: number, north: number];

// The boxes only select which services to ask. Coverage comes from the returned geometry.
const regions: Bounds[] = [
  [-125.5, 24, -66, 50],
  [-180, 50, -129, 72],
  [170, 50, 180, 54],
  [-179, 18, -154, 29],
  [-68, 17, -64, 19],
  [-172, -15, -168, -10],
  [130, 1, 173, 21],
];

export function usSurveyArea([w, s, e, n]: Bounds): boolean {
  return regions.some(([west, south, east, north]) => e >= west && w <= east && n >= south && s <= north);
}

export function fieldScale([w, s, e, n]: Bounds): boolean {
  // Bound survey work independently of the atlas grid resolution.
  return (
    w >= -180 &&
    e <= 180 &&
    s >= -90 &&
    n <= 90 &&
    w < e &&
    s < n &&
    e - w <= 0.25 &&
    n - s <= 0.15 &&
    (e - w) * (n - s) <= 0.015
  );
}
