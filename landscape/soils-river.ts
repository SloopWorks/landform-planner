import type { Bounds } from "./soils-contract.ts";

// Copernicus Emergency Management Service, Baugh et al. (2024), JRC v2.1.2.
// Compressed tile_extents.geojson index, by nominal west then north edge, in ID order.
// https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/
// © European Union, 1995–2026. Model raster ODbL 1.0 per the dataset README.
const northernEdges: Record<string, number[]> = {
  W180: [70],
  W170: [80, 70, 60],
  W160: [80, 70, 60],
  W150: [80, 70, 60],
  W140: [80, 70, 60],
  W130: [80, 70, 60, 50, 40],
  W120: [80, 70, 60, 50, 40, 30],
  W110: [80, 70, 60, 50, 40, 30, 20],
  W100: [90, 80, 70, 60, 50, 40, 30, 20],
  W90: [90, 80, 70, 60, 50, 40, 30, 20, 10, 0],
  W80: [90, 80, 70, 60, 50, 40, 30, 20, 10, 0, -10, -20, -30, -40, -50],
  W70: [90, 80, 70, 60, 50, 20, 10, 0, -10, -20, -30, -40, -50],
  W60: [80, 70, 60, 50, 10, 0, -10, -20, -30],
  W50: [80, 70, 60, 10, 0, -10, -20],
  W40: [80, 70, 0, -10],
  W30: [80, 70],
  W20: [80, 70, 60, 30, 20, 10],
  W10: [60, 50, 40, 30, 20, 10],
  W0: [70, 60, 50, 40, 30, 20, 10, 0],
  E10: [70, 60, 50, 40, 30, 20, 10, 0, -10, -20, -30],
  E20: [80, 70, 60, 50, 40, 30, 20, 10, 0, -10, -20, -30],
  E30: [80, 70, 60, 50, 40, 30, 20, 10, 0, -10, -20, -30],
  E40: [70, 60, 50, 40, 30, 20, 10, 0, -10, -20],
  E50: [70, 60, 50, 40, 30, 20, 10, -10],
  E60: [80, 70, 60, 50, 40, 30],
  E70: [80, 70, 60, 50, 40, 30, 20, 10],
  E80: [80, 70, 60, 50, 40, 30, 20, 10],
  E90: [80, 70, 60, 50, 40, 30, 20, 10, 0],
  E100: [80, 70, 60, 50, 40, 30, 20, 10, 0],
  E110: [80, 70, 60, 50, 40, 30, 20, 10, 0, -10, -20, -30],
  E120: [80, 70, 60, 50, 40, 30, 20, 10, 0, -10, -20, -30],
  E130: [80, 70, 60, 50, 40, 0, -10, -20, -30],
  E140: [80, 70, 60, 50, 40, 0, -10, -20, -30, -40],
  E150: [80, 70, 60, 0, -10, -20, -30],
  E160: [80, 70, 60, -40],
  E170: [80, 70, 60, -30, -40],
};

// Native files are 11,999 cells wide. Rounded tile names drift by up to ~3 km
// from the edges. Use the actual grid from tile_extents, then each TIFF transform.
const spanX = 9.999166694442,
  spanY = 9.999166666667;
const tiles = Object.entries(northernEdges).flatMap(([lon, norths], col) => {
  const west = -180.0004159 + spanX * col;
  return norths.map((lat) => {
    const north = 90.0004 - spanY * (9 - lat / 10);
    const name = (lat >= 0 ? "N" : "S") + Math.abs(lat) + "_" + lon;
    return { name, west, north };
  });
});

export function riverWindows([w, s, e, n]: Bounds) {
  return tiles.flatMap(({ west, north }, index) => {
    const left = Math.max(w, west),
      right = Math.min(e, west + spanX);
    const top = Math.min(n, north),
      bottom = Math.max(s, north - spanY);
    return left < right && bottom < top ? [{ id: index + 1, positions: [left, top, right, bottom] }] : [];
  });
}
export function riverSource(id: number): string | null {
  const tile = tiles[id - 1];
  if (!tile) return null;
  return (
    "https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/RP100/ID" +
    id +
    "_" +
    tile.name +
    "_RP100_depth_reclass.tif"
  );
}
