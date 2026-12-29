import proj4 from "proj4";
import { sceneInfo } from "./hls.ts";
import type { ImageryFrame } from "./imagery-grid.ts";

export type HlsProof = {
  scene: string;
  date: string;
  tile: string;
  epsg: number;
  originX: number;
  originY: number;
  frame: ImageryFrame;
};

export const hlsBands = ["B04", "B8A", "B11", "B03", "Fmask"] as const;
export const hlsSide = 3660;
const pitch = 30;

// Cross-check an observed affine against the MGRS square. The upper left
// Sentinel-2 tile corner lies on the enclosing 60 m lattice. Never substitute
// this check for a missing STAC transform. Unsupported edge tiles stay gaps.
export function hlsOrigin(tile: string, epsg: number, x: number, y: number) {
  const zone = Number(tile.slice(1, 3));
  if (epsg !== (tile[3] >= "N" ? 32600 : 32700) + zone || x % 60 !== 0 || y % 60 !== 0) return false;
  try {
    const centre = proj4.mgrs.toPoint(tile.slice(1) + "5000050000");
    const [e, n] = proj4("EPSG:4326", "EPSG:" + epsg, centre);
    const west = Math.round((e - 50000) / 100000) * 100000;
    const north = Math.round((n + 50000) / 100000) * 100000;
    const latitude = "CDEFGHJKLMNPQRSTUVWX".indexOf(tile[3]) * 8 - 80;
    return (
      centre[1] >= latitude - 1 &&
      centre[1] <= (tile[3] === "X" ? 85 : latitude + 9) &&
      x === Math.floor(west / 60) * 60 &&
      y === Math.ceil(north / 60) * 60
    );
  } catch {
    return false;
  }
}

export function hlsProof(
  scene: string,
  bbox: string,
  epsg: number,
  originX: number,
  originY: number,
): HlsProof | undefined {
  const info = sceneInfo(scene);
  if (!info || !hlsOrigin(info.tile, epsg, originX, originY)) return;
  const parts = bbox.split(",");
  if (parts.length !== 4 || parts.some((p) => !/^-?\d{1,3}(?:\.\d{1,8})?$/.test(p))) return;
  const [w, s, e, n] = parts.map(Number);
  if (w < -180 || e > 180 || s < -80 || n > 84 || w >= e || s >= n || e - w > 0.5 || n - s > 0.35) return;
  const meridian = (epsg % 100) * 6 - 183;
  if (Math.max(Math.abs(w - meridian), Math.abs(e - meridian)) > 12) return;
  // With a single hemisphere the UTM northing can also reach an extremum
  // at the central meridian. Snap outward at pixel edges, never resize.
  const crs = proj4("EPSG:4326", "EPSG:" + epsg);
  const longitudes = w < meridian && meridian < e ? [w, meridian, e] : [w, e];
  const points = longitudes.flatMap((lon) => [s, n].map((lat) => crs.forward([lon, lat])));
  const cols = points.map(([x]) => (x - originX) / pitch);
  const lines = points.map(([, y]) => (originY - y) / pitch);
  const start = Math.floor(Math.min(...cols)),
    end = Math.ceil(Math.max(...cols));
  const top = Math.floor(Math.min(...lines)),
    bottom = Math.ceil(Math.max(...lines));
  const columns = end - start,
    rows = bottom - top;
  if (!(
    start >= 0 &&
    top >= 0 &&
    end <= hlsSide &&
    bottom <= hlsSide &&
    columns >= 1 &&
    rows >= 1 &&
    columns <= 192 &&
    rows <= 192
  ))
    return;
  const frame = {
    epsg,
    columns,
    rows,
    west: originX + start * pitch,
    east: originX + end * pitch,
    north: originY - top * pitch,
    south: originY - bottom * pitch,
  };
  if (frame.west < 0 || frame.east > 1000000 || frame.south < 0 || frame.north > 10000000) return;
  return { scene, ...info, epsg, originX, originY, frame };
}

const gridKey = "X-Landform-HLS-Grid";
export function hlsHeaders(proof: HlsProof): Record<string, string> {
  const { scene, date, epsg, originX, originY, frame } = proof;
  return {
    "X-Landform-HLS-Scene": scene,
    "X-Landform-HLS-Date": date,
    [gridKey]: [
      "v1",
      epsg,
      originX,
      originY,
      frame.west,
      frame.north,
      frame.columns,
      frame.rows,
      "nearest",
      ...hlsBands,
      "alpha",
    ].join("/"),
  };
}

export function readHlsProof(headers: Headers, scene: string, bbox: string): HlsProof | undefined {
  const grid = headers.get(gridKey);
  if (!grid || grid.length > 150) return;
  const [, epsg, x, y] = grid.split("/");
  const proof = hlsProof(scene, bbox, Number(epsg), Number(x), Number(y));
  return proof && Object.entries(hlsHeaders(proof)).every(([key, value]) => headers.get(key) === value)
    ? proof
    : undefined;
}

export function hlsVisualFallback(response: Response) {
  return (
    !response.redirected &&
    !response.headers.has("Retry-After") &&
    (response.status === 404 ||
      (response.status === 422 && response.headers.get("X-Landform-HLS-Reference") === "visual"))
  );
}
