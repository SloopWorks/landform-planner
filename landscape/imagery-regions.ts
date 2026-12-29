import { inRing, type Site, type Dataset } from "./model.ts";
import type { Ring, XY } from "./types.ts";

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

// The RGB bindings identify imagery already returned by a registered
// provider. A region match alone never starts a search at another host.
export const ncAnalysis = {
  id: "nc-onemap-ortho",
  enabled: true,
  bands: "RGBN",
  label: "NC OneMap",
  covers: (p: XY) => inRing(p, region),
} as const;
const sources = [
  ncAnalysis,
  { id: "usda-naip", enabled: true, bands: "RGB", label: "USDA NAIP", type: "Aerial imagery" },
  {
    id: "sentinel-2-l2a",
    enabled: true,
    bands: "RGB",
    label: "Copernicus Sentinel-2",
    type: "Satellite imagery",
  },
  // Research downloads have no authorized live adapter.
  { id: "massgis-ortho-2025", enabled: false, bands: "RGBN", label: "MassGIS" },
] as const;

export function imagerySources(site: Site) {
  const d = site.dataset as Dataset & { aerialType?: string; toGeographic?: (x: number, y: number) => XY };
  if (!d?.live || d.localImport) return {};
  const center: XY | undefined = site.center
    ? [site.center.lon, site.center.lat]
    : d.toGeographic?.(d.width / 2, d.height / 2);
  const display = sources.find((s) => s.enabled && s.bands === "RGB" && s.type === d.aerialType);
  const analysis = sources.find(
    (s) =>
      s.enabled &&
      s.bands === "RGBN" &&
      "covers" in s &&
      /^EPSG:3261[78]$/.test(d.crs ?? "") &&
      center &&
      s.covers(center),
  );
  return { display, analysis };
}
