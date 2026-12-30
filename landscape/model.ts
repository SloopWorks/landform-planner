import type { Frame, Cover, Grid, Ring, Soils, XY } from "./types.ts";
import clipping from "polygon-clipping";

export interface Dataset {
  columns?: number;
  rows?: number;
  elevations?: Int16Array | Float32Array | Float64Array;
  elevationOffset?: number;
  elevationScale?: number;
  noData?: number;
  detailSource?: {
    elevationSpacing?: number;
    uses3DEP?: boolean;
    imagerySpacing?: number | null;
    overviewImagerySpacing?: number | null;
  };
  proposedGrade?: boolean;
  width: number;
  height: number;
  spacing: number;
  crs?: string;
  units?: string;
  verticalDatum?: string | null;
  imageryCoverage?: string | number | null;
  imageryContributions?: { date: string; percent: number }[];
  aerialDate?: string | null;
  aerialType?: string | null;
  aerialCredit?: string | null;
  aerialNativeSpacing?: number | null;
  aerialPartial?: boolean;
  /** Live only, non-enumerable. The verified footprint excludes part of the original. */
  aerialClipped?: boolean;
  /** Live only, non-enumerable. The original NAIP response has no verified alpha channel. */
  aerialMaskUnknown?: boolean;
  live?: boolean;
  planningAllowed?: boolean;
  aerial?: string;
  source?: {
    date?: string | null;
    verticalDatum?: string | null;
    name?: string;
    class?: string;
    nativeSpacing?: number | null;
    effectiveSpacing?: number | null;
  };
  referenceFrame?: number[];
  extent?: number[];
  address?: XY;
  studyArea?: Ring;
  localImport?: boolean;
}
// Keep a contradicted or unverified original in memory for visual reference.
// A new copy would lose these temporary limits on its use.
export function visualOnlyAerial(dataset?: Dataset): boolean {
  return !!(dataset?.aerialClipped || dataset?.aerialMaskUnknown);
}

export function copySurvey(d: Dataset): Dataset {
  const copy = { ...d };
  if (visualOnlyAerial(d)) {
    for (const key of ["aerial", "aerialCredit", "aerialType", "aerialDate", "aerialNativeSpacing",
      "aerialPartial", "aerialClipped", "aerialMaskUnknown", "imageryCoverage", "imageryContributions"] as const)
      delete copy[key];
  }
  return copy;
}

export interface Site {
  savedEvidence?: import("../shared/evidence/receipt.ts").SavedEvidence;
  privateProject?: boolean;
  projectEdits?: Edits;
  name: string;
  boundary: Ring;
  dataset?: Dataset;
  center?: { lon: number; lat: number };
}
export interface PathPoint {
  x: number;
  y: number;
  z: number;
}
export interface Route {
  startIndex?: number;
  id: string;
  segments: PathPoint[][];
  points: PathPoint[];
  kind: string;
}
export interface Plan {
  keylines: Route[];
  guides: Route[];
  transects: Route[];
  graded: Route[];
  settings: { guideSpacing: number; guideCount: number; bearing: number; spacing: number; grade: number };
}
export const labels = {
  crop: "Cultivated rows",
  grass: "Grass / pasture",
  trees: "Trees",
  parking: "Parking",
  paved: "Hard surface",
  road: "Road",
  building: "Building",
  water: "Water",
  avoid: "Exclusion",
  unknown: "Unverified",
} as const;
export type Kind = keyof typeof labels;
export interface Patch {
  kind: Kind;
  ring: Ring;
  name: string;
}
export interface Mark {
  point: XY;
  label: string;
  date: string;
}
export interface Edits {
  field?: Ring;
  patches: Patch[];
  marks: Mark[];
  controls: { exclude: boolean; width: number; turn: number; headland: number };
}
export function emptyEdits(): Edits {
  return { patches: [], marks: [], controls: { exclude: false, width: 0, turn: 0, headland: 0 } };
}
export interface Evidence {
  terrain?: import("./terrain-model.ts").TerrainModel;
  terrainError?: string;
  geology?: import("./geology.ts").Geology;
  online?: import("./vision.ts").OnlineResult;
  inference?: import("./inference.ts").Inference;
  photo?: import("./spectral.ts").Multispectral;
  cover: Cover;
  soils: Soils;
  examples: Patch[];
  lidar?: Grid;
  returns?: Grid;
  points?: Float32Array;
  reference?: Ring;
}
export function emptyEvidence(): Evidence {
  return {
    cover: { buildings: [], roads: [], sources: [], notes: [] },
    soils: { units: [], zones: [], sources: [], notes: [] },
    examples: [],
  };
}
export const coverNames: Record<number, string> = {
  10: "Tree cover",
  20: "Shrubland",
  30: "Grassland",
  40: "Cropland",
  50: "Built-up",
  60: "Bare ground",
  70: "Snow / ice",
  80: "Permanent water",
  90: "Herbaceous wetland",
  95: "Mangroves",
  100: "Moss / lichen",
};
// A single photograph cannot establish permanence.
export const imageNames: Record<number, string> = { ...coverNames, 80: "Open water" };
export const coverColors: Record<number, string> = {
  10: "#335e43",
  20: "#879c58",
  30: "#b4d382",
  40: "#efbd60",
  50: "#ac8880",
  60: "#d7bb9f",
  70: "#eefbff",
  80: "#398bc9",
  90: "#67aba7",
  95: "#53776a",
  100: "#b6bc95",
};
export const groups: Record<string, string> = {
  A: "#e3c476",
  B: "#97b885",
  C: "#c48763",
  D: "#927398",
  "A/D": "#789fd4",
  "B/D": "#789fd4",
  "C/D": "#789fd4",
};
export const patchColors: Record<Kind, string> = {
  water: "#207ec5",
  parking: "#795998",
  paved: "#895f61",
  road: "#626078",
  building: "#9d6544",
  crop: "#deaa3a",
  grass: "#99bb58",
  trees: "#398365",
  avoid: "#cb3932",
  unknown: "#868684",
};
export const isBlocking = (kind: Kind) => !["grass", "crop", "unknown"].includes(kind);
export const groundValue = (grid: Grid | undefined, x: number, y: number): number | null => {
  if (!grid) return null;
  const i = Math.floor(((x - grid.left) / grid.width) * grid.columns),
    j = Math.floor(((y - grid.top) / grid.height) * grid.rows);
  if (i < 0 || j < 0 || i >= grid.columns || j >= grid.rows) return null;
  const value = grid.values[j * grid.columns + i];
  return Number.isFinite(value) ? value : null;
};
export function inRing([x, y]: XY, r: Ring) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [a, b] = r[i],
      [c, d] = r[j];
    if (b > y !== d > y && x < a + ((c - a) * (y - b)) / (d - b)) inside = !inside;
  }
  return inside;
}
export function contains(p: XY, rings: Ring[]) {
  return !!rings.length && inRing(p, rings[0]) && !rings.slice(1).some((r) => inRing(p, r));
}
export function area(r: Ring) {
  let sum = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) sum += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return Math.abs(sum) / 2;
}
export function bounds(r: Ring) {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const [x, y] of r) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return { left, top, width: right - left, height: bottom - top };
}
export function center(r: Ring): XY {
  const b = bounds(r);
  const c: XY = [b.left + b.width / 2, b.top + b.height / 2];
  if (inRing(c, r)) return c;
  // Find a guaranteed interior span even for a narrow concave polygon.
  const ys = [...new Set(r.map((p) => p[1]))].sort((a, b) => a - b);
  for (let k = 1; k < ys.length; k++) {
    const y = (ys[k - 1] + ys[k]) / 2,
      xs: number[] = [];
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [a, b] = r[i],
        [c, d] = r[j];
      if (b > y !== d > y) xs.push(a + ((c - a) * (y - b)) / (d - b));
    }
    xs.sort((a, b) => a - b);
    if (xs.length >= 2 && xs[0] < xs[1]) return [(xs[0] + xs[1]) / 2, y];
  }
  return r[0];
}
export function validPolygon(r: Ring, boundary: Ring) {
  if (
    r.length < 3 ||
    r.length > 150 ||
    r.some((p) => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) ||
    area(r) < 4
  )
    return false;
  try {
    const clipped = clipping.intersection([boundary], [r]);
    return clipped.length === 1 && clipped[0].length === 1 && Math.abs(area(clipped[0][0]) - area(r)) < 0.01;
  } catch {
    return false;
  }
}
export function workRings(boundary: Ring, edits: Edits): Ring[] {
  const field = edits.field || boundary;
  const masks = edits.patches.filter(
    (p) => p.kind === "avoid" || (edits.controls.exclude && isBlocking(p.kind)),
  );
  if (!masks.length) return [field];
  return clipping.difference([field], ...masks.map((p) => [p.ring])).flat();
}
export function markedAreas(boundary: Ring, patch: Ring) {
  return clipping
    .intersection([boundary], [patch])
    .reduce((n, r) => n + area(r[0]) - r.slice(1).reduce((s, h) => s + area(h), 0), 0);
}
export type Transform = Pick<Frame, "toLocal" | "toGeo">;
export function locationKey(site: Site, conv: Transform | null) {
  const d = site.dataset;
  const source = [
    site.name,
    d?.crs,
    d?.spacing,
    d?.referenceFrame || d?.extent,
    conv?.toGeo(...site.boundary[0]),
    site.boundary,
  ];
  return "landform-review-v1:" + JSON.stringify(source);
}
export function readEdits(key: string, boundary: Ring): Edits {
  const blank = emptyEdits();
  try {
    const raw = localStorage.getItem(key);
    if (!raw || raw.length > 400000) return blank;
    const e: Edits = JSON.parse(raw);
    if (!Array.isArray(e.patches) || e.patches.length > 60 || !Array.isArray(e.marks) || e.marks.length > 150)
      return blank;
    if (e.field && !validPolygon(e.field, boundary)) return blank;
    if (
      e.patches.some(
        (p) =>
          !Object.hasOwn(labels, p.kind) || typeof p.name !== "string" || !validPolygon(p.ring, boundary),
      )
    )
      return blank;
    if (
      e.marks.some(
        (m) =>
          !inRing(m.point, boundary) ||
          !m.point.every(Number.isFinite) ||
          typeof m.label !== "string" ||
          typeof m.date !== "string",
      )
    )
      return blank;
    const { width, turn, headland, exclude } = e.controls;
    if (
      typeof exclude !== "boolean" ||
      [width, turn, headland].some((n) => !Number.isFinite(n) || n < 0 || n > 1000)
    )
      return blank;
    return workRings(boundary, e).length ? e : blank;
  } catch {
    return blank;
  }
}
