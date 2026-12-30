import proj4 from "proj4";
import { sceneInfo } from "./hls.ts";
import type { ImageryFrame } from "./imagery-grid.ts";

// The product is always S30 v2.0. These optional declarations describe
// processing of that product, independently of its collection version.
export type HlsProcessing = {
  level?: string;
  version?: string;
  software?: string;
  partial?: true;
};

export type HlsProof = {
  scene: string;
  date: string;
  tile: string;
  processing?: HlsProcessing;
  epsg: number;
  originX: number;
  originY: number;
  frame: ImageryFrame;
};

export const hlsBands = ["B04", "B8A", "B11", "B03", "Fmask"] as const;
export const hlsSide = 3660;
const pitch = 30;

// Only accept short level labels compatible with a processed surface
// reflectance grid. Never infer a missing declaration from the product ID.
export const hlsLevels = ["L2", "L2A", "L2G", "L3"] as const;
export const hlsToken = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/;
// S30 names and software versions both contain spaces. Keep them verbatim
// inside each 1–32 byte field and reserve /, + and = for the v2 grid.
export const hlsSoftwareField = /^[A-Za-z0-9](?:[A-Za-z0-9_. -]{0,30}[A-Za-z0-9_.-])?$/;
export const hlsSoftwareLimit = 8;

export function compatibleHlsProcessing(a: HlsProof, b: HlsProof) {
  const x = a.processing, y = b.processing;
  return !x?.partial && !y?.partial &&
    x?.level === y?.level && x?.version === y?.version && x?.software === y?.software;
}

function readProcessing(fields: string[]): HlsProcessing | undefined {
  const [level, version, software, scope] = fields;
  if (!(level || version || software) || (scope !== "all" && scope !== "partial")) return;
  if (level && !hlsLevels.some(v => v === level)) return;
  if (version && !hlsToken.test(version)) return;
  if (software) {
    const pairs = software.split("+");
    if (pairs.length > hlsSoftwareLimit) return;
    let previous = "";
    for (const pair of pairs) {
      const [name, value, ...extra] = pair.split("=");
      if (!value || extra.length || name <= previous) return;
      if (!hlsSoftwareField.test(name) || !hlsSoftwareField.test(value)) return;
      previous = name;
    }
  }
  return {
    ...(level && { level }),
    ...(version && { version }),
    ...(software && { software }),
    ...(scope === "partial" && { partial: true }),
  };
}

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
  const { scene, date, epsg, originX, originY, frame, processing } = proof;
  // Keep v1 byte-for-byte for products with no declarations. A v2 grid
  // requires its processing suffix, so losing it cannot erase a mismatch.
  const suffix = processing
    ? [processing.level, processing.version, processing.software, processing.partial ? "partial" : "all"]
    : [];
  return {
    "X-Landform-HLS-Scene": scene,
    "X-Landform-HLS-Date": date,
    [gridKey]: [
      processing ? "v2" : "v1",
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
      ...suffix,
    ].join("/"),
  };
}

export function readHlsProof(headers: Headers, scene: string, bbox: string): HlsProof | undefined {
  const grid = headers.get(gridKey);
  if (!grid || grid.length > 768) return;
  const fields = grid.split("/");
  const [format, epsg, x, y] = fields;
  const proof = hlsProof(scene, bbox, Number(epsg), Number(x), Number(y));
  if (!proof) return;
  if (format === "v2") {
    const processing = readProcessing(fields.slice(-4));
    if (!processing) return;
    proof.processing = processing;
  }
  return Object.entries(hlsHeaders(proof)).every(([key, value]) => headers.get(key) === value)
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
