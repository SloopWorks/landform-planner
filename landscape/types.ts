/** All scene coordinates are local feet, east and south from the dataset's NW corner. */
export type XY = [number, number];
export type Ring = XY[];
export interface Frame {
  left: number;
  top: number;
  width: number;
  height: number;
  boundary: Ring;
  toGeo(x: number, y: number): XY;
  toLocal(lon: number, lat: number): XY;
}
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
export type SoilRange = [number | null, number | null];
export type SoilProperty =
  | "topCm"
  | "bottomCm"
  | "ksat"
  | "sandPct"
  | "siltPct"
  | "clayPct"
  | "fragmentsPct"
  | "omPct"
  | "ph"
  | "bulkDensity"
  | "fieldCapacityPct"
  | "wiltingPointPct"
  | "saturationPct"
  | "awc";
export interface Horizon {
  topCm: number;
  bottomCm: number;
  texture: string;
  ksat: number | null; // µm/s
  name?: string | null;
  sandPct?: number | null;
  siltPct?: number | null;
  clayPct?: number | null;
  fragmentsPct?: number | null; // volume percent
  omPct?: number | null;
  ph?: number | null;
  bulkDensity?: number | null; // g/cm³
  awc?: number | null; // available water capacity, cm/cm
  fieldCapacityPct?: number | null; // volumetric water at 1/3 bar
  wiltingPointPct?: number | null; // volumetric water at 15 bar
  saturationPct?: number | null; // volumetric water at near-zero tension
  // SSURGO low/high or SoilGrids 5th/95th quantiles, never imputed.
  rangeKind?: "survey-low-high" | "quantiles-05-95";
  ranges?: Partial<Record<SoilProperty, SoilRange>>;
}
export interface SoilRestriction {
  kind: string;
  depthCm: number | null;
  lowCm: number | null;
  highCm: number | null;
}
export interface SoilComponent {
  key: string;
  name: string;
  share: number | null;
  hsg: string | null;
  drainage: string | null;
  horizons: Horizon[];
  restrictions: SoilRestriction[];
  waterTableCm: number | null;
  waterRangeCm?: SoilRange;
}
export interface Soil {
  rings: Ring[];
  symbol: string;
  name: string;
  hsg: string | null;
  drainage: string | null;
  flooding: string | null;
  waterTableCm: number | null;
  component: string | null;
  share: number | null;
  horizons: Horizon[];
  restrictionCm?: number | null;
  key?: string;
  components?: SoilComponent[];
}
export interface FloodZone {
  rings: Ring[];
  zone: string;
  detail?: string;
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
