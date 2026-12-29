import type { XY, Ring, Soil, FloodZone, Horizon } from "../shared/providers/types.ts";
export type * from "../shared/providers/types.ts";

/** Cells span the frame edge-to-edge, NW first. Missing = NaN (or 0 for ESA class codes). */
export interface Grid {
  left: number;
  top: number;
  width: number;
  height: number;
  columns: number;
  rows: number;
  values: Float32Array | Uint8Array;
}
export interface Source {
  label: string;
  url: string;
  credit: string;
  date?: string;
  detail?: string;
}
export interface Building {
  rings: Ring[];
  heightFt: number | null;
  name?: string;
  estimated?: boolean;
}
export interface Road {
  points: Ring;
  name?: string;
  surface?: string;
}
export interface Cover {
  classes?: Grid; // ESA WorldCover integer codes
  canopy?: Grid; // heights in feet
  buildings: Building[];
  roads: Road[];
  water?: Ring[][];
  parking?: Ring[][];
  sources: Source[];
  notes: string[];
}
export interface Soils {
  units: Soil[];
  zones: FloodZone[];
  sources: Source[];
  notes: string[];
  context?: string;
  centerProfile?: Horizon[];
  centerPoint?: XY;
}
export interface ProposedTree {
  point: XY;
  heightFt: number;
  radiusFt: number;
}
export interface WellMarker {
  id: string;
  label: string;
  point: XY;
  depthFt: number | null;
  casingFt: number | null;
  /** Reported depth below land surface, negative for water above ground. */
  waterFt: number | null;
}
export interface GroundwaterScene {
  wells: WellMarker[];
  selected?: string;
  /** Multiplier on recorded depths only, independent of terrain relief. */
  depthScale: number;
  xray: boolean;
  onPick: (id: string) => void;
  metric?: boolean;
}
/** Optional 3D layers. Surface colors go through the existing relief overlay. */
export interface Scene {
  subsurface?: import("./subsurface-3d.ts").SubsurfaceScene;
  groundwater?: GroundwaterScene;
  canopy?: Grid; // supported height in feet
  proposal?: ProposedTree[]; // illustrative crowns, independent of observed canopy
  buildings?: Building[];
  points?: Float32Array; // [x, y, absolute elevation in feet, lidar classification] ...
  reviewPins?: XY[];
  review?: { grid: Grid; pixels: Uint8Array };
  onPick?: (x: number, y: number) => void;
}
