import { inRing, type Site, type Dataset } from "./model.ts";
import type { Frame } from "./inference-labels.ts";
import type { Ring, XY } from "./types.ts";

export const analysisServer =
  "https://services.nconemap.gov/secure/rest/services/Imagery/Orthoimagery_20242027_analysis/ImageServer";

// Conservative service region. Border studies can keep their existing provider.
// Only projected windows reach OneMap, never the address or geographic pin.
const region: Ring = [
  [-84.25, 35.02],
  [-84.25, 35.21],
  [-83.6, 35.52],
  [-82.86, 35.72],
  [-82.42, 35.98],
  [-81.94, 36.14],
  [-81.66, 36.53],
  [-75.8, 36.53],
  [-75.51, 35.74],
  [-75.51, 35.2],
  [-77.14, 34.62],
  [-77.96, 33.86],
  [-78.56, 33.9],
  [-79.7, 34.84],
  [-80.8, 34.84],
  [-80.91, 35.16],
  [-81.36, 35.18],
  [-82.3, 35.2],
  [-83.15, 35.02],
];

type Tile = {
  attributes: { objectid: number; name: string; category: number; date: number; lowps: number };
};

async function catalog(query: URLSearchParams, signal: AbortSignal) {
  const response = await fetch(analysisServer + "/query?" + query, {
    signal,
    credentials: "omit",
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
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length ||
    data.features.length > 12
  )
    return null;
  return data.features as Tile[];
}

export async function ncWindow(site: Site, frame: Frame, signal: AbortSignal) {
  const d = site.dataset as Dataset & { toGeographic?: (x: number, y: number) => XY };
  if (!d?.live || !d.referenceFrame || !/^EPSG:3261[78]$/.test(d.crs ?? "")) return null;
  const center: XY | undefined = site.center
    ? [site.center.lon, site.center.lat]
    : d.toGeographic?.(d.width / 2, d.height / 2);
  if (!center || !inRing(center, region)) return null;
  const { left, top, width, height, columns, rows } = frame;
  if (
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
  if (d.toGeographic && !inRing(d.toGeographic(left + width / 2, top + height / 2), region)) return null;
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
    returnGeometry: "false",
    outFields: "objectid,name,category,date,lowps",
    resultRecordCount: "12",
  });
  const tiles = await catalog(query, signal);
  if (!tiles) return null;
  const ids: number[] = [],
    dates = new Set<string>();
  for (const { attributes: a } of tiles) {
    if (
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
    if (!Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)
      return null;
    dates.add(date);
    ids.push(a.objectid);
  }
  ids.sort((a, b) => a - b);
  return {
    sr,
    box: [xmin, ymin, xmax, ymax],
    ids,
    source:
      "NC OneMap · " +
      Array.from(dates).sort().join(", ") +
      " · four-band · NCCGIA / NC 911 Board · " +
      ids.join(", "),
  };
}
