import clipping from "polygon-clipping";
import type { Site, Dataset } from "./model.ts";
import { imagerySources } from "./imagery-regions.ts";
import type { Frame } from "./inference-labels.ts";
import type { Ring, XY } from "./types.ts";

export const analysisServer =
  "https://services.nconemap.gov/secure/rest/services/Imagery/Orthoimagery_20242027_analysis/ImageServer";

type Tile = {
  geometry?: { rings?: Ring[]; spatialReference?: { wkid?: number } };
  attributes: { objectid: number; name: string; category: number; date: number; lowps: number };
};

async function catalog(query: URLSearchParams, signal: AbortSignal) {
  const response = await fetch(analysisServer + "/query?" + query, {
    signal,
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    redirect: "error",
  });
  const limit = 32768;
  if (
    !response.ok ||
    !response.body ||
    !response.headers.get("content-type")?.startsWith("application/json") ||
    Number(response.headers.get("content-length")) > limit
  ) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader(),
    bytes = new Uint8Array(limit);
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > limit) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, size);
    size += value.length;
  }
  signal.throwIfAborted();
  const data = JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)));
  if (
    !data ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length ||
    !data.features.every((tile: Tile) => tile?.attributes) ||
    data.features.length > 12
  )
    return null;
  return { tiles: data.features as Tile[], sr: data.spatialReference?.wkid };
}

// This detects footprint gaps and mismatched delivery frames. It cannot
// establish ground accuracy or detect movement inside a photograph.
function coversWindow(tiles: Tile[], sr: number, box: number[]) {
  const [west, south, east, north] = box;
  const crop: Ring[] = [
    [
      [west, south],
      [west, north],
      [east, north],
      [east, south],
      [west, south],
    ],
  ];
  const footprints: Ring[][] = [];
  for (const { geometry } of tiles) {
    if (geometry?.spatialReference && geometry.spatialReference.wkid !== sr) return false;
    const rings = geometry?.rings;
    if (!Array.isArray(rings) || rings.length !== 1) return false;
    const [ring] = rings;
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.length > 128 ||
      !ring.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)) ||
      !ring[0].every((v, i) => v === ring[ring.length - 1][i])
    )
      return false;
    if (!clipping.intersection(crop, rings).length) return false;
    footprints.push(rings);
  }
  return !clipping.difference(crop, ...footprints).length;
}

export async function ncWindow(site: Site, frame: Frame, signal: AbortSignal) {
  const d = site.dataset as Dataset & { toGeographic?: (x: number, y: number) => XY };
  const source = imagerySources(site).analysis;
  if (!d?.referenceFrame || source?.id !== "nc-onemap-ortho") return null;
  const { left, top, width, height, columns, rows } = frame;
  if (
    ![left, top, width, height, d.width, d.height].every(Number.isFinite) ||
    !Number.isInteger(columns) ||
    !Number.isInteger(rows) ||
    left < 0 ||
    top < 0 ||
    left + width > d.width ||
    top + height > d.height ||
    Math.min(columns, rows) < 8 ||
    Math.max(columns, rows) > 1024 ||
    Math.min(width / columns, height / rows) < 0.5 ||
    Math.max(width, height) > 12000
  )
    return null;
  const [west, south, east, north] = d.referenceFrame;
  if (
    ![west, south, east, north].every(Number.isFinite) ||
    Math.abs(east - west - d.width * 0.3048) > 0.001 ||
    Math.abs(north - south - d.height * 0.3048) > 0.001
  )
    return null;
  if (d.toGeographic) {
    for (const x of [left, left + width])
      for (const y of [top, top + height]) if (!source.covers(d.toGeographic(x, y))) return null;
  }
  const sr = Number(d.crs!.slice(5));
  const xmin = west + left * 0.3048,
    ymax = north - top * 0.3048;
  const xmax = xmin + width * 0.3048,
    ymin = ymax - height * 0.3048;
  const query = new URLSearchParams({
    f: "json",
    where: "category=1",
    geometryType: "esriGeometryEnvelope",
    geometry: JSON.stringify({ xmin, ymin, xmax, ymax, spatialReference: { wkid: sr } }),
    inSR: String(sr),
    spatialRel: "esriSpatialRelIntersects",
    returnGeometry: "true",
    outSR: String(sr),
    outFields: "objectid,name,category,date,lowps",
    resultRecordCount: "12",
  });
  const response = await catalog(query, signal);
  if (!response) return null;
  const { tiles } = response;
  const box = [xmin, ymin, xmax, ymax];
  if (tiles.length > 1 || tiles[0]?.geometry) {
    if (response.sr !== sr || !coversWindow(tiles, sr, box)) return null;
  }
  const ids: number[] = [];
  let acquisition;
  for (const { attributes: a } of tiles) {
    if (
      !a ||
      typeof a.name !== "string" ||
      !Number.isSafeInteger(a.objectid) ||
      a.objectid < 1 ||
      ids.includes(a.objectid) ||
      a.category !== 1 ||
      a.lowps !== 0.5 ||
      !Number.isSafeInteger(a.date)
    )
      return null;
    // The catalog date can report just the cycle year. Actual source dates
    // are embedded in the primary raster identifiers.
    const fields = /^OF6i0_37_000_\d+_(202[4-7])(\d\d)(\d\d)_[a-z0-9]+$/i.exec(a.name);
    if (!fields || new Date(a.date).getUTCFullYear() !== Number(fields[1])) return null;
    const date = fields.slice(1, 4).join("-");
    if (!Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) return null;
    if (acquisition && acquisition !== date) return null;
    acquisition = date;
    ids.push(a.objectid);
  }
  ids.sort((a, b) => a - b);
  return {
    sr,
    box,
    ids,
    source: source.label + " · " + acquisition + " · four-band · NCCGIA / NC 911 Board · " + ids.join(", "),
  };
}
