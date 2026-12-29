import type { Frame, Ring } from "./types.ts";

// Coordinates in local feet, y south. Dates and provenance travel with each data product.
export interface AtlasFeature {
  kind: "line" | "polygon" | "point";
  paths: Ring[]; // line pieces, polygon outer + holes, or [[point]]
  label: string;
  color: string; // #rrggbb
  dashed?: boolean;
  detail?: string;
  properties?: Record<string, string | number | null>;
}
export interface AtlasGrid {
  left: number;
  top: number;
  width: number;
  height: number;
  columns: number;
  rows: number;
  values: (number | null)[]; // NW first. null means unknown. classes keyed by exact value, or ramp thresholds ascending.
  legend: { value: number; label: string; color: string }[];
  ramp?: boolean;
  unit?: string;
}
export interface AtlasFrame {
  date: string; // ISO date or year when known. An unverified preview has no observation date.
  annual?: {
    requestedYear: number;
    verifiedYear: number | null;
    retrieved: string;
    asset?: string;
    release?: string;
    valid: number;
    total: number;
  };
  grid?: AtlasGrid;
  features?: AtlasFeature[];
  summary?: string;
}
export interface AtlasLayer {
  weather?: import("../shared/evidence/climate.ts").GridMet;
  basin?: import("../shared/evidence/basin.ts").BasinResult;
  id: string; // source slug in docs/atlas-ids.txt
  date: string; // release, data period or retrieval, explicit
  credit: string;
  scope: "study" | "nearby" | "regional";
  evidence: "observed" | "mapped" | "modeled" | "reference" | "proposed";
  summary: string;
  note?: string;
  metrics?: [string, string][];
  features?: AtlasFeature[];
  frames?: AtlasFrame[];
  series?: { label: string; unit: string; dates: string[]; values: (number | null)[] }[];
  legend?: { label: string; color: string; dashed?: boolean }[];
  empty?: boolean; // a successful empty query only
}
export type AtlasProvider = (id: string, frame: Frame, signal: AbortSignal) => Promise<AtlasLayer>;
