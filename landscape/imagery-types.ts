import type {
  ImageryFrame,
  ImageryItem,
  ImageryCatalog,
} from "../shared/providers/imagery-contract.ts";
import type { ImageryBudget } from "../shared/evidence/imagery-cooldown.ts";
import type { Dataset, Site } from "./model.ts";
import type { Frame } from "./inference-labels.ts";
import type { SatelliteSupport } from "./imagery-support.ts";
import type { XY } from "./types.ts";

// Live, revocable display state. Nothing in this module belongs to a project,
// offline study, observation, field scene, analytical survey or AI input.
export type ImageryPriority = "detail" | "recent" | "analysis";
export type ImageryPreference = {
  priority: ImageryPriority;
  date?: string; // exact UTC satellite day or publisher flight day
  acquisition?: string; // single observation ID
  withdrawnAcquisition?: string; // retained for display only, never eligible again
  collection?: string; // edition, including undated primary records
  period?: string; // Atlas group key for unknown-day samples with the same bounds or tile date
  season?: [string, string]; // inclusive YYYY-MM bounds
};
export type ExposureDays = { labels: string[]; index: Uint8Array }; // one-based, zero unknown

// Each plane is on one common working grid. Native support and actual
// delivered sampling are metres. A display pixel can be coarser than both.
export type ImageryObservation = {
  id: string;
  /** Shared by every grid derived from the same live satellite pin. */
  sceneSignal?: AbortSignal;
  collection?: string;
  label?: string;
  product: "aerial" | "satellite";
  credit: string;
  date: string | null; // one acquisition at every supported point, unless a day map takes precedence
  recordDate?: string; // nominal tile date only, never evidence of a local flight
  start?: string;
  end?: string;
  season?: string;
  days?: ExposureDays;
  /** Opaque delivered cells whose comparison copy lost color or day.
   * Sorted comparison indices, then RGB and one-based source day per cell. */
  clippedCenters?: { index: Uint32Array; rgbDay: Uint8Array; labels?: string[] };
  native: number | null;
  delivered: number;
  resolvedM?: number;
  uncertaintyM?: number;
  registration: "grid" | "checked" | "failed";
  epoch?: number | null; // coordinate epoch of the delivered aerial grid, independent of flight date
  residualM?: number | null;
  maximumM?: number | null;
  checkpoints?: number;
  rgba: Uint8ClampedArray;
  classes?: Uint8Array; // Sentinel-2 SCL on matching sample centres
  support?: SatelliteSupport | null; // null means no room for native masks
  colorStep?: [number, number]; // decoded level when only overview samples fit
  colorGrid?: [number, number]; // original center layout before nearest-neighbor review sampling
  overview?: boolean;
  issues?: string[];
  blocked?: string;
  bytes?: number;
  elapsedMs?: number;
};
export type ImageryChoice = {
  source: Uint8Array; // 255 for no observation
  fallback: Uint8Array; // one when a preferred plane lacks a sample
  total: number; // counts below use inside centres only
  covered: number;
  clear: number; // supported by classification, unknown on unmasked photography
  selected: number[]; // winners per observation, in input order
  valid: number[]; // eligible samples per observation
  reasons: string[]; // factual decision or exclusion per observation
  reason: string; // the deciding criterion, including abstention
};
export type AerialRead = {
  delivery: string;
  frame: ImageryFrame;
  item: ImageryItem;
  exposures: ImageryCatalog["exposures"];
  confirmations?: ImageryCatalog["exposures"][];
  /** No flight map was returned with the first, incomplete catalog. */
  awaitingExposures?: boolean;
};
export type { ImageryBudget };
export type SatelliteScene = {
  /** Withdraw only this version, including its pending detail reads. */
  reads?: AbortController;
  /** Exact catalog acquisition UTC, absent on historical in-memory pins. */
  instant?: string;
  /** Effective byte fills stay bound to this live TCI/SCL pair. */
  rgbNoData?: number;
  maskNoData?: number;
  date: string;
  rgb: string;
  mask: string;
  epsg: number;
  grid?: {
    west: number;
    south: number;
    east: number;
    north: number;
    epoch: number | null;
  };
};
export type SatelliteInspection = {
  columns: number;
  rows: number;
  observations: ImageryObservation[];
  /** Scene IDs that won at least one center in the original RGBA image. */
  originalContributors?: string[];
  start?: string;
  end?: string;
  planeBytes: number;
  supportBytes?: number;
  earlier?: boolean;
  scenes: SatelliteScene[];
  catalog?: { returned:number; rejected:number; filtered:number; duplicates:number };
  checked: number;
  available: number;
  stop: string;
  dates: string[];
  sample(x: number, y: number, day?: string): string;
  preview(day: string): { url: string; coverage: number } | null | undefined;
};
export type ImageryContext = {
  dataset: Dataset;
  site: Site;
  frame: ImageryFrame & {
    toGeographic: (x: number, y: number) => XY;
    lat: number;
    lon: number;
  };
  discovery: ImageryBudget;
  zoom: ImageryBudget;
  domestic: boolean;
  initialSignal?: AbortSignal;
  overviewService?: string;
  overviewAlpha?: boolean;
  overviewPins?: number[];
  overviewRecords?: ReadonlyMap<number, string>;
  satellite?: SatelliteInspection;
  satelliteNotice?: string;
  reads?: AbortController;
  denied?: number;
  onDenied?(status: number): void;
  onLimit?(error: unknown): void;
  onSceneConflict?(id: string): void;
  onOriginalConflict?(ids: readonly number[]): void;
  overviewNative?: number;
  overviewSampling?: number;
  signal: AbortSignal;
};
// One entry per contributing observation and actual exposure day. A tile
// record or edition date never substitutes for an unknown exposure.
export type ImageContributor = Pick<ImageryObservation, "id" | "date" | "product" | "credit" | "label"> & {
  tileYear?: string; // annual tile interval at an unknown exposure, for display only
  fallback?: boolean;
  delivered?: number; // metres per sample, omitted if the same pin contributed several spacings
};
export type ViewCrop = {
  bounds: number[];
  image?: HTMLCanvasElement | ImageBitmap;
  degraded?: boolean;
  credits?: string[]; // only the observations painted in this crop
  contributors?: ImageContributor[];
  replace?: boolean; // image includes every eligible fallback, including explicit gaps
  close?(): void;
  sample?(x: number, y: number): string;
};
export type ImageryView = {
  url: string | null; // null hides all other imagery
  frame?: Frame; // local feet at pixel edges, omitted for the full survey
  label: string;
  legend?: string;
  fallback?: boolean;
  contributors?: ImageContributor[];
  zoomLabel?: string; // a matching pin can lie entirely between preview centers
  credit: string;
  imagerySpacing: number | null; // feet
  overviewImagerySpacing: number | null; // feet
  cachedEdgeGrid?: { columns: number; rows: number; spacing: number }; // full delivered grid, spacing in feet
  request?: (
    bounds: number[],
    pixels: number,
    signal: AbortSignal,
    cached?: { columns: number; rows: number }, // exact local crop only, no provider reads
  ) => Promise<ViewCrop>;
};
