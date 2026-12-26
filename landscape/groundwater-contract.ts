import type { XY, Ring, Frame } from "./types.ts";

export interface GroundSource {
  id: string;
  title: string;
  url: string;
  retrieved: string; // YYYY-MM-DD
  description: string; // coverage/search extent, processing + limits
  status: "ok" | "empty" | "partial" | "unavailable" | "outside";
  note?: string; // especially for partial result, error, no coverage
}
export interface GroundReading {
  depthFt: number; // positive below ground. Negative only if documented above land surface
  date: string | null; // YYYY, YYYY-MM or ISO date; no fabricated dates
  method: string;
  quality: string;
}
export interface GroundWell {
  source: string; // GroundSource.id
  id: string; // stable display ID, distinct within source
  lon: number;
  lat: number;
  name?: string;
  url?: string;
  built: string | null; // year or ISO date, not a measurement date
  status?: string;
  type?: string;
  use?: string;
  depthFt: number | null;
  casingFt: number | null;
  yieldGpm: number | null;
  readings: GroundReading[]; // county static depth as one item, date null if unknown
  accuracy?: string; // horizontal location
  elevationFt?: number | null; // published ground only
  verticalDatum?: string;
  aquiferCode?: string;
  nationalCode?: string;
  note?: string;
}
export interface WellData {
  sources: GroundSource[];
  wells: GroundWell[];
}
export interface GroundAquifer {
  source: string; // GroundSource.id
  id: string; // stable source key
  name: string;
  code?: string; // national code if known
  viewerCode?: string; // original USGS_Natio value on the source map
  rock?: string;
  scale: string;
  url?: string;
  description: string;
  color: string; // #rrggbb
  polygons: Ring[][]; // WGS84 lon/lat, clipped to regional box, exterior then holes for each polygon
  links?: { title: string; url: string }[]; // reference links to associated data products
}
export interface AquiferData {
  sources: GroundSource[];
  aquifers: GroundAquifer[];
  box: [number, number, number, number]; // regional WGS84 west south east north
}
export type GroundLoader<T> = (frame: Frame, signal: AbortSignal) => Promise<T>;
export interface LocatedWell extends GroundWell {
  point: XY; // local feet on client
  inside: boolean;
  distanceFt: number;
}
