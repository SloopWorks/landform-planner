import { type Claim, validSentinelGrid } from "./sentinel-claim.ts";
import { isByteFill } from "./sentinel-contract.ts";
import { sentinelIdentity, sentinelInstant, sentinelPair, sentinelPrefix } from "./sentinel-scene.ts";

const maxBytes = 8192, maxRows = 12;

// v1 carries comparison evidence only. The validated strings are ASCII,
// and null in an optional field means the catalog made no declaration.
export function sentinelRecheck(claims: Claim[]) {
  if (!claims.length || claims.length > maxRows) return;
  const rows = claims.map(({ id, scene, grids: { visual, scl } }) => {
    // Padding is part of the object key even when the scene ID agrees.
    const [zone, , , , month] = scene.rgb.slice(sentinelPrefix.length).split("/");
    return [id, scene.instant, zone, month, scene.rgbNoData, scene.maskNoData,
      visual.bounds, visual.shape, visual.transform, scl.bounds, scl.shape, scl.transform];
  });
  const header = JSON.stringify([1, ...rows]);
  return header.length <= maxBytes ? header : undefined;
}

// Never schedule raster reads from a rejected page. These local paths
// exist solely for comparing an already known acquisition.
export function readSentinelRecheck(header: string | null): Claim[] {
  if (!header || header.length > maxBytes || /[^ -~]/.test(header)) return [];
  let data: unknown;
  try {
    data = JSON.parse(header);
  } catch {
    return [];
  }
  if (!Array.isArray(data) || data[0] !== 1 || data.length > maxRows + 1) return [];
  const claims: Claim[] = [];
  for (const row of data.slice(1)) {
    if (!Array.isArray(row) || row.length !== 12) return [];
    const [id, instant, zone, month, rgbNoData, maskNoData] = row;
    const pin = sentinelIdentity(id);
    if (!pin || claims.some(c => c.id === id) || sentinelInstant(instant) !== instant ||
        instant.slice(0, 10) !== pin.date || typeof zone !== "string" || typeof month !== "string" ||
        (rgbNoData !== null && !isByteFill(rgbNoData)) || (maskNoData !== null && !isByteFill(maskNoData))) return [];
    const path = sentinelPrefix + [zone, pin.band, pin.square, pin.year, month, id, ""].join("/");
    const rgb = path + "TCI.tif", mask = path + "SCL.tif";
    if (!sentinelPair(rgb, mask)) return [];
    const grid = (i: number) => ({
      bounds: row[i] ?? undefined, shape: row[i + 1] ?? undefined, transform: row[i + 2] ?? undefined,
    });
    const grids = { visual: grid(6), scl: grid(9) };
    if (!validSentinelGrid(grids.visual) || !validSentinelGrid(grids.scl)) return [];
    const scene: Claim["scene"] = { rgb, mask, date: pin.date, epsg: pin.epsg, instant };
    if (rgbNoData !== null) scene.rgbNoData = rgbNoData;
    if (maskNoData !== null) scene.maskNoData = maskNoData;
    claims.push({ id, scene, grids, conflict: false, cloud: 101 });
  }
  return claims;
}
