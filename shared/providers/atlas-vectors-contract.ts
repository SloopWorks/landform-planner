import { fieldScale, usSurveyArea, type Bounds } from "./soils-contract.ts";
import type { Ring, XY } from "./types.ts";

export const vectorIds = [
  "usgs3dhp",
  "nwi",
  "ncstreams",
  "crossings",
  "parcels",
  "ecoregions",
  "padus",
  "barriers",
  "nccpt",
  "hydrobasins",
];
export type Attributes = Record<string, string | number | null>;
/** A single service record may contain several polygons or separate lines. */
export interface VectorRecord {
  fields: Attributes;
  polygons?: Ring[][];
  lines?: Ring[];
  point?: XY;
}
export interface VectorResult {
  retrieved: string;
  records: VectorRecord[];
  subwatersheds?: Attributes[];
}

export function vectorCoverage(id: string, box: Bounds) {
  if (!fieldScale(box)) return "Choose a smaller study within one longitude range.";
  const [w, s, e, n] = box;
  if (["parcels", "ncstreams", "nccpt"].includes(id)) {
    if (e < -84.4 || w > -75.25 || n < 33.7 || s > 36.6) return "This layer covers North Carolina.";
  } else if (id !== "hydrobasins" && !usSurveyArea(box)) return "This layer covers the United States.";
  if (id === "ecoregions" && (e < -125 || w > -66 || n < 24 || s > 50))
    return "Level IV coverage here is limited to the contiguous United States.";
  return null;
}

export class GeometryLimit extends Error {}
/** A decoder owns a vertex budget for the entire collection, including multipart features. */
export function geometryReader(maxVertices: number) {
  let vertices = 0;
  function coordinate(value: unknown): XY {
    if (++vertices > maxVertices) throw new GeometryLimit("Too many vertices in this layer.");
    if (
      !Array.isArray(value) ||
      !Number.isFinite(value[0]) ||
      !Number.isFinite(value[1]) ||
      Math.abs(value[0]) > 180 ||
      Math.abs(value[1]) > 90
    )
      return invalid();
    return [value[0], value[1]];
  }
  function parts(value: unknown): unknown[] {
    return Array.isArray(value) && value.length ? value : invalid();
  }
  function line(value: unknown): Ring {
    const points = parts(value);
    if (points.length < 2) return invalid();
    return points.map(coordinate);
  }
  function polygon(value: unknown): Ring[] {
    return parts(value).map((ring) => {
      const points = line(ring),
        last = points[points.length - 1];
      if (points.length < 4 || points[0][0] !== last[0] || points[0][1] !== last[1]) return invalid();
      return points;
    });
  }
  function invalid(): never {
    throw new Error("Invalid WGS84 geometry.");
  }
  return (geometry: unknown, fields: Attributes, kind?: "line" | "point" | "polygon"): VectorRecord => {
    const out: VectorRecord = { fields };
    if (!geometry || typeof geometry !== "object") return invalid();
    const { type, coordinates } = geometry as { type: unknown; coordinates: unknown };
    if ((!kind || kind === "point") && type === "Point") out.point = coordinate(coordinates);
    else if ((!kind || kind === "line") && type === "LineString") out.lines = [line(coordinates)];
    else if ((!kind || kind === "line") && type === "MultiLineString")
      out.lines = parts(coordinates).map(line);
    else if ((!kind || kind === "polygon") && type === "Polygon") out.polygons = [polygon(coordinates)];
    else if ((!kind || kind === "polygon") && type === "MultiPolygon")
      out.polygons = parts(coordinates).map(polygon);
    else return invalid();
    return out;
  };
}
