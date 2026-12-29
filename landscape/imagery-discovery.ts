import { checkRegionalReserve, loadGlobalImagery, mapSatellitePlane, satelliteReport, stopFallback } from "../global-terrain.mjs";
import { projectedCenters } from "./imagery-projection.ts";
import { supportBytes } from "./imagery-support.ts";
import { intersectsImagery } from "../shared/evidence/imagery-grid.ts";
import { imageryDeliveries, imagerySource } from "../shared/sources/imagery.ts";
import { validImageryFrame, type ImageryFrame } from "../shared/providers/imagery-contract.ts";
import { catalogByteLimit, imageByteLimit, readCatalog, readPinnedImage } from "./imagery-read.ts";
import { clipAerial, decodeAerial, naipTiming } from "./imagery-raster.ts";
import { imageGrid, mapPlane, planeLimit, retainedBytes, sampling } from "./imagery-window.ts";
import type {
  AerialRead, ImageryContext, ImageryObservation, SatelliteInspection, SatelliteScene,
} from "./imagery-types.ts";

export type Lookup = {
  id: string;
  label: string;
  recipient: string;
  start: string | null;
  end: string | null;
};
export type Period = { start: string; end: string };
const sentinel = {
  id: "sentinel-2", label: "Sentinel-2 L2A",
  recipient: "Element 84 Earth Search and AWS Sentinel COGs", start: null, end: null
};
const memory = "Retained image limit reached. More observations may exist.";
const workingWidth = 640;

function sourceFrame(id: string, frame: ImageryFrame) {
  const d = imagerySource(id);
  if (!d || d.operation !== "display") return;
  const floor = d.native ?? (d.region === "in" ? 0.0762 : id === "fpac-naip" ? 0.3 : 0.15);
  const grid = imageGrid(frame, workingWidth, floor);
  return validImageryFrame(d, grid) ? grid : undefined;
}

export function hasRegionalImagery(frame: ImageryFrame) {
  return imageryDeliveries.some((d) => d.product !== "usda-naip" && !!sourceFrame(d.id, frame));
}

// The optical overview may be only a few dozen pixels wide. Preserve the
// original for inspection, and give regional photographs their own display
// grid. Allow two regional editions even after a full satellite search.
function comparisonGrid(context: ImageryContext, regional: boolean) {
  const { frame, satellite } = context;
  const full = imageGrid(frame, workingWidth, 0.05);
  if (!satellite) return full;
  const { columns, rows, observations } = satellite;
  const original = { ...full, columns, rows };
  if (!regional || columns >= full.columns || rows >= full.rows) return original;
  const cells = (planeLimit - retainedBytes(observations)) / (5 * (observations.length + 2));
  const ratio = Math.min(1, Math.sqrt(Math.max(0, cells) / (full.columns * full.rows)));
  const allowed = { ...full, columns: Math.floor(full.columns * ratio), rows: Math.floor(full.rows * ratio) };
  return allowed.columns > columns && allowed.rows > rows ? allowed : original;
}

export class StudyImages {
  readonly context: ImageryContext;
  readonly grid: ImageryFrame;
  readonly targets: Lookup[];
  readonly items: ImageryObservation[] = [];
  readonly pins = new Map<string, AerialRead>();
  readonly scenes = new Map<string, SatelliteScene>();
  readonly reports: string[] = [];
  readonly mappedDays = new Set<string>();
  private originalSupport?: { url: string; columns: number; rows: number; gaps?: Uint8Array };
  analysisBytes = 0;
  get remainingBytes() {
    const s = this.context.satellite;
    const copied = s && (s.columns !== this.grid.columns || s.rows !== this.grid.rows);
    const planes = copied ? [...s.observations, ...this.items] : this.items;
    return planeLimit - this.analysisBytes - retainedBytes(planes) - (this.originalSupport?.gaps?.byteLength ?? 0);
  }

  constructor(context: ImageryContext) {
    this.context = context;
    const { frame, satellite } = context;
    const local = context.denied ? [] : imageryDeliveries.filter((d) =>
      (context.domestic || d.product !== "usda-naip") && sourceFrame(d.id, frame),
    );
    this.targets = context.denied ? [] : [...local, sentinel];
    this.grid = comparisonGrid(context, local.length > 0);
    if (!satellite && !context.denied && context.satelliteNotice) this.reports.push(context.satelliteNotice);
  }

  clear() {
    this.originalSupport = undefined;
    this.items.length = this.targets.length = this.reports.length = 0;
    this.pins.clear();
    this.mappedDays.clear();
    this.scenes.clear();
  }

  // The restored blob has its own sample centers. A later catalog pin or
  // resampled comparison plane cannot establish support at this point.
  hasOriginalSample(u: number, v: number) {
    const mask = this.originalSupport;
    if (!mask || mask.url !== this.context.dataset.aerial || !(u >= 0 && u < 1 && v >= 0 && v < 1)) return false;
    const i = Math.floor(v * mask.rows) * mask.columns + Math.floor(u * mask.columns);
    return !mask.gaps || !(mask.gaps[i >> 3] & (1 << (i & 7)));
  }

  // Only the already-authorized, decoded live image can be used as fallback.
  // Opaque pixels establish support, never clarity or a local flight day.
  async addOriginal(signal: AbortSignal) {
    const { dataset, satellite, overviewService, overviewPins, overviewNative, overviewSampling } = this.context;
    signal.throwIfAborted();
    if (this.context.denied || this.context.signal.aborted) return;
    if (satellite) return this.addSatellite(satellite, signal);
    if (!dataset.aerial || !dataset.live || !dataset.aerial.startsWith("blob:")) return;
    const source = new Image();
    source.src = dataset.aerial;
    await source.decode();
    signal.throwIfAborted();
    if (this.context.denied || this.context.signal.aborted || source.src !== dataset.aerial) return;
    const { naturalWidth: columns, naturalHeight: rows } = source;
    if (!Number.isInteger(columns) || !Number.isInteger(rows) || columns < 1 || rows < 1 ||
        columns > this.context.frame.columns || rows > this.context.frame.rows) return;
    const canvas = document.createElement("canvas");
    canvas.width = columns;
    canvas.height = rows;
    let rgba;
    try {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(source, 0, 0);
      rgba = ctx.getImageData(0, 0, columns, rows).data;
    } finally {
      canvas.width = canvas.height = 0;
    }
    // Fully opaque images need no extra plane. Otherwise retain one bit per
    // delivered pixel, including holes too small for the comparison grid.
    let gaps: Uint8Array | undefined;
    for (let i = 0; i < columns * rows; i++) {
      if (rgba[4 * i + 3] === 255) continue;
      gaps ??= new Uint8Array(Math.ceil(columns * rows / 8));
      gaps[i >> 3] |= 1 << (i & 7);
    }
    const required = 4 * this.grid.columns * this.grid.rows + (gaps?.byteLength ?? 0);
    if (required > this.remainingBytes || this.items.length >= 32) {
      this.reports.push(memory);
      return;
    }
    const id = overviewService && overviewPins?.length === 1 ?
      overviewService + ":" + overviewPins[0] : "original";
    const date = dataset.aerialDate;
    this.items.push(mapPlane({
      id, overview:true, label:"Original aerial overview",
      product:"aerial", credit: dataset.aerialCredit || "Original imagery",
      ...naipTiming(overviewService, date && /^\d{4}-\d\d-\d\d$/.test(date) ? date : null),
      native: overviewNative ?? null,
      delivered: Math.max(sampling(this.grid), overviewSampling || 0, overviewNative || 0),
      rgba, registration:"grid",
    }, columns, rows, this.grid));
    this.originalSupport = {url: source.src, columns, rows, gaps};
  }

  private get room() {
    return Math.min(32 - this.items.length, Math.floor(
      this.remainingBytes/(5*this.grid.columns*this.grid.rows),
    ));
  }

  private async addSatellite(s: SatelliteInspection, signal: AbortSignal) {
    this.reports.push(satelliteReport(s));
    const { columns, rows } = this.grid;
    const enlarged = s.columns !== columns || s.rows !== rows;
    const parent = { ...this.grid, columns:s.columns, rows:s.rows };
    const frame = { ...this.context.frame, ...this.grid };
    let projected: { epsg:number; positions:Float64Array } | undefined;
    for (const [i, item] of s.observations.entries()) {
      signal.throwIfAborted();
      if (this.scenes.has(item.id)) continue;
      const shared = this.context.satellite === s && enlarged;
      const extra = shared ? 0 : supportBytes(item.support);
      if (this.room < 1 || this.remainingBytes < extra + 5 * this.grid.columns * this.grid.rows) {
        this.reports.push(memory);
        break;
      }
      const {epsg} = s.scenes[i];
      if (enlarged && epsg !== frame.epsg && projected?.epsg !== epsg) {
        // Adjacent acquisitions often share a UTM zone. Keep at most one
        // projected grid and release it with this batch.
        projected = {epsg, positions:await projectedCenters(frame,epsg,columns,rows,signal)};
      }
      const mapped = enlarged
        ? await mapSatellitePlane(item, s.scenes[i], parent, frame, signal, projected?.epsg === epsg ? projected.positions : undefined)
        : mapPlane(item, s.columns, s.rows, this.grid);
      signal.throwIfAborted();
      if (this.context.denied || this.context.signal.aborted) return;
      this.items.push(mapped);
      this.scenes.set(item.id, s.scenes[i]);
    }
  }

  private automaticLimit(bytes: number) {
    try {
      checkRegionalReserve(this.context.discovery, bytes);
    } catch (error) {
      if (error instanceof Error && "reserved" in error && error.reserved === true) return error.message;
      throw error;
    }
    return this.room <= 2 ? "Automatic image memory limit reached. Room reserved for regional imagery." : "";
  }

  async load(id: string, parent: AbortSignal, period?: Period, automatic = false) {
    const signal = AbortSignal.any([parent, this.context.signal]);
    const { discovery: budget, frame } = this.context;
    const checkAccess = () => {
      signal.throwIfAborted();
      if (this.context.denied || !this.targets.some((d) => d.id === id) ||
          (automatic && (id !== "usgs-naip" || this.context.overviewService !== id)))
        throw Error("This lookup is not eligible here.");
    };
    checkAccess();
    if (budget.stopped) throw budget.stopped;
    if (this.room < 1) {
      this.reports.push(memory);
      return;
    }
    if (id === sentinel.id) {
      let notice = "";
      const image = await loadGlobalImagery({
        ...period, frame, signal, budget, pixels:workingWidth,
        planeBytes:this.remainingBytes, onEmpty:text => { notice=text; },
      });
      checkAccess();
      if (image?.inspection) await this.addSatellite(image.inspection,signal);
      else if (notice) this.reports.push(notice);
      return;
    }
    const d = imagerySource(id), requested = sourceFrame(id, frame);
    if (!d || !requested || period) throw Error("This lookup is not eligible here.");
    const reserve = automatic && hasRegionalImagery(frame);
    let limit = reserve ? this.automaticLimit(catalogByteLimit) : "";
    if (limit) {
      this.reports.push(d.label + " · " + limit);
      return;
    }
    const catalog = await readCatalog(id,requested,signal,budget);
    checkAccess();
    if (!catalog?.items.length) {
      this.reports.push(d.label + " · No matching tiles returned.");
      return;
    }
    let checked = 0, failed = 0;
    // The catalog is ordered by native sampling, year, date and stable ID.
    // Never break on full coverage. Each authorized pin has its own mask.
    for (const item of catalog.items) {
      checkAccess();
      if (this.room < 1) {
        this.reports.push(memory);
        break;
      }
      const key = id + ":" + item.id;
      const read = {delivery:id, item, exposures:catalog.exposures,
        frame:imageGrid(frame,workingWidth,item.native)};
      const prior = this.items.find((o) => o.id === key);
      // A matching overview may appear after the last affordable image.
      // Bind its reviewed pin without fetching or retaining another plane.
      if (!prior && reserve) {
        limit ||= this.automaticLimit(imageByteLimit);
        if (limit) continue;
      }
      checked++;
      if (prior) {
        const revision = this.pins.get(key)?.item.revision;
        if (revision && revision !== item.revision) failed++;
        else if (!revision && prior.overview && prior.recordDate === item.date && prior.native === item.native) {
          this.pins.set(key,read);
        }
        continue;
      }
      if (!validImageryFrame(d,read.frame)) {
        failed++;
        continue;
      }
      try {
        const started = performance.now();
        const data = await readPinnedImage(id,read.frame,[item],signal,budget);
        checkAccess();
        if (!data) {
          failed++;
          continue;
        }
        const decoded = await decodeAerial(data,read,signal);
        checkAccess();
        decoded.elapsedMs = performance.now()-started;
        decoded.bytes = data.byteLength;
        const plane = mapPlane(decoded,read.frame.columns,read.frame.rows,this.grid);
        this.items.push(clipAerial(plane,read,this.grid));
        this.pins.set(key,read);
        // A flight can be narrower than one preview pixel. Offer only the
        // flight days that overlap this loaded tile within this study.
        for (const e of read.exposures) {
          if (Number(e.date.slice(0, 4)) === item.year && !this.mappedDays.has(e.date)
            && intersectsImagery(this.grid,e.rings,item.rings)) this.mappedDays.add(e.date);
        }
      } catch(error) {
        checkAccess();
        if (budget.stopped || stopFallback(error)) throw error;
        failed++;
      }
    }
    this.reports.push(d.label + " · Checked " + checked + " of " + catalog.items.length +
      " returned tiles." + (failed ? " " + failed + " unavailable or rejected." : "") +
      (limit ? " " + limit : "") +
      (catalog.limited ? " Catalog or exposure information incomplete. More may exist." : ""));
  }
}
