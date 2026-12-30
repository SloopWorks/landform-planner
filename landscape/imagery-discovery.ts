import { checkRegionalReserve, loadGlobalImagery, mapSatellitePlane, satelliteReport, stopFallback } from "../global-terrain.mjs";
import { clippedCenters, sampleAxis, validAerialSample } from "./imagery-sampling.ts";
import { projectedCenters } from "./imagery-projection.ts";
import { sameBytes, sameSupport, supportBytes } from "./imagery-support.ts";
import { shareImageryCooldowns } from "../shared/evidence/imagery-cooldown.ts";
import { coversImageryFrame, intersectsImagery, type Footprint } from "../shared/evidence/imagery-grid.ts";
import { imageryDeliveries, imagerySource } from "../shared/sources/imagery.ts";
import { minimumRequestSpacingM, validImageryFrame, type ImageryFrame } from "../shared/providers/imagery-contract.ts";
import { maxObservations } from "./imagery-choice.ts";
import { availableAerial, catalogByteLimit, imageByteLimit, readCatalog, readPinnedImage, type AerialCatalog } from "./imagery-read.ts";
import { clipAerial, decodeAerial, naipTiming, outsideFootprints } from "./imagery-raster.ts";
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

function exposureKey(records: AerialRead["exposures"]) {
  return records.map(record => JSON.stringify(record)).sort().join("\n");
}

function aerialPreview(
  original: ImageryObservation, read: AerialRead, grid: ImageryFrame, previous?: ImageryObservation,
) {
  const plane = mapPlane(original,read.frame.columns,read.frame.rows,grid);
  if (plane.days && previous?.days) {
    // A confirmation can remove a source day. It cannot undo an earlier
    // disagreement at a comparison center served by that source.
    for (let i=0; i<plane.days.index.length; i++)
      if (!previous.days.index[i]) plane.days.index[i] = 0;
  }
  const verified = clipAerial(plane,read,grid);
  verified.clippedCenters = clippedCenters(original,read.frame,verified,grid);
  return verified;
}

// A STAC ID identifies the acquisition. It is not a version of the
// classification, color or native support returned on a later read.
function sameSamples(a: ImageryObservation, b: ImageryObservation) {
  return a.date === b.date && a.delivered === b.delivered &&
    sameBytes(a.classes,b.classes) && sameBytes(a.rgba,b.rgba);
}

function sourceFrame(id: string, frame: ImageryFrame) {
  const d = imagerySource(id);
  if (!d || d.operation !== "display" || !availableAerial(id)) return;
  const grid = imageGrid(frame, workingWidth, minimumRequestSpacingM(d));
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
  evidenceChanges = 0;
  correction = "";
  originalMasked = false;
  onEvidenceChange?: () => void;
  // A zoom can contradict a result already in flight. Keep those IDs
  // out of the current search, even if its catalog or pixels arrive later.
  private readonly zoomConflicts = new Set<string>();
  // The original PNG can be a mosaic. A later tile correction can
  // contradict it even before any separate TIFF has been retained.
  private readonly originalPins = new Map<number, string | undefined>();
  private originalSupport?: {
    url: string; columns: number; rows: number; gaps?: Uint8Array; footprints?: Footprint[]; lostCenters?: boolean;
  };
  analysisBytes = 0;
  get remainingBytes() {
    const s = this.context.satellite;
    // A later quality check can replace a plane even at the same resolution.
    // Charge the starting image too. retainedBytes counts shared buffers once.
    const planes = s ? [...s.observations, ...this.items] : this.items;
    return planeLimit - this.analysisBytes - retainedBytes(planes) - (this.originalSupport?.gaps?.byteLength ?? 0);
  }

  constructor(context: ImageryContext) {
    shareImageryCooldowns(context.discovery, context.zoom);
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
    this.zoomConflicts.clear();
    this.originalPins.clear();
    this.originalSupport = undefined;
    this.originalMasked = false;
    this.correction = "";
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

  get clippedOriginal() {
    const mask = this.originalSupport;
    return mask?.lostCenters && mask.url === this.context.dataset.aerial
      ? {columns:mask.columns, rows:mask.rows} : undefined;
  }

  private correct(message: string) {
    this.correction = message;
    this.reports.push(message);
    this.evidenceChanges++;
    this.onEvidenceChange?.();
  }

  private remove(item: ImageryObservation) {
    const index = this.items.indexOf(item);
    if (index === -1) return;
    this.items.splice(index, 1);
    this.scenes.delete(item.id);
    if (this.pins.delete(item.id)) this.rebuildFlights();
  }

  private dropOriginal() {
    // A flattened color mosaic does not identify the source of each
    // pixel. Keep the independently verified tiles, including neighbors.
    const overview = this.items.find(o => o.overview);
    if (overview) this.remove(overview);
    this.originalPins.clear();
    this.originalSupport = undefined;
    this.originalMasked = true;
    this.markOriginalClipped();
  }

  private originalTile(read?: AerialRead) {
    return !!read && this.context.overviewService === read.delivery && this.originalPins.has(read.item.id);
  }

  // Remove confirmed conflicts from every consumer, even when no new
  // image can be loaded. A cancelled request or service outage is not proof.
  withdraw(item: ImageryObservation, why: string, source: "search" | "zoom" = "search") {
    if (!this.items.includes(item)) return;
    if (source === "zoom") this.zoomConflicts.add(item.id);
    const constituent = this.originalTile(this.pins.get(item.id));
    const satellite = this.context.satellite;
    const pin = this.scenes.get(item.id);
    const contributed = pin && satellite?.scenes.includes(pin) &&
      (satellite.originalContributors?.includes(item.id) ?? true);
    // The original and comparison can have different grids. Retire both
    // copies of this pin without altering the retained buffers.
    pin?.reads?.abort();
    this.remove(item);
    if (item.overview || constituent || contributed) this.dropOriginal();
    this.correct(item.id + " · " + why);
  }

  readonly onOriginalConflict = (ids: readonly number[]) => {
    if (this.context.denied || this.context.signal.aborted || this.context.dataset.aerialClipped) return;
    // A constituent of the mosaic may still be waiting for its first TIFF.
    for (const id of this.originalPins.keys())
      if (ids.includes(id)) this.zoomConflicts.add(this.context.overviewService + ":" + id);
    for (const item of [...this.items]) {
      const pin = this.pins.get(item.id);
      if (pin && this.originalTile(pin) && ids.includes(pin.item.id)) this.remove(item);
    }
    this.dropOriginal();
    this.correct("The original aerial records changed. Search again to check the affected tiles.");
  };

  readonly onSceneConflict = (id: string) => {
    if (this.context.denied || this.context.signal.aborted || !this.scenes.has(id)) return;
    const prior = this.items.find(item => item.id === id);
    if (prior) this.withdraw(prior, "The satellite evidence changed. Search again to check this scene.", "zoom");
  };

  private markOriginalClipped() {
    // A grade can close the session before the original survey is saved.
    // The raw image alone cannot reconstruct a catalog-only exclusion.
    Object.defineProperty(this.context.dataset, "aerialClipped", {value:true, configurable:true});
  }

  private rebuildFlights() {
    this.mappedDays.clear();
    for (const pin of this.pins.values()) this.noteFlights(pin);
  }

  // Keep a single bit per missing source sample. A revised footprint or
  // opaque padding can only remove support from the immutable overview.
  private applyOriginalGaps(rgba: Uint8ClampedArray, columns: number, rows: number) {
    const mask = this.originalSupport;
    if (!mask?.gaps) return;
    const x = sampleAxis(mask.columns, columns), y = sampleAxis(mask.rows, rows);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const cell = y[row] * mask.columns + x[col];
        if (mask.gaps[cell >> 3] & (1 << (cell & 7))) {
          const i = (row * columns + col) * 4;
          rgba.fill(0, i, i + 4);
        }
      }
    }
  }

  private checkOriginal(catalog: AerialCatalog) {
    if (this.context.overviewService !== catalog.delivery || !this.originalPins.size) return;
    const { overviewNative, dataset } = this.context;
    const footprints: Footprint[] = [];
    for (const [id, revision] of this.originalPins) {
      const tile = catalog.items.find(i => i.id === id);
      if (!tile && (catalog.limits?.tiles ?? catalog.limited)) continue;
      const record = this.context.overviewRecords?.get(id);
      if (!tile || (revision && revision !== tile.revision) ||
          (record && catalog.records && record !== catalog.records.get(id)) ||
          (overviewNative && overviewNative !== tile.native) ||
          (dataset.aerialDate && dataset.aerialDate !== tile.date)) {
        this.dropOriginal();
        this.correct("The catalog changed. The original is available for reference only.");
        return;
      }
      this.originalPins.set(id, tile.revision);
      footprints.push(tile.rings);
    }
    const item = this.items.find(o => o.overview);
    const original = this.originalSupport;
    if (footprints.length !== this.originalPins.size || original?.footprints ||
        coversImageryFrame(this.grid, footprints)) return;
    // A failed preview decode leaves no plane to clip. The catalog still
    // rules out saving the unmasked original if a later decode succeeds.
    if (!item || !original) {
      this.dropOriginal();
      this.correct("The tile footprint leaves gaps. The original is available for reference only.");
      return;
    }
    original.footprints = footprints;
    const { columns, rows } = original;
    // A new pin is bound only while there is room for another comparison
    // plane. Preserve that limit even for an unusually small display grid.
    const bytes = Math.ceil(columns * rows / 8);
    if (!original.gaps && bytes > this.remainingBytes) {
      this.originalSupport = undefined;
      item.rgba.fill(0);
    } else {
      outsideFootprints({ ...this.grid, columns, rows }, footprints, (first, end) => {
        const gaps = original.gaps ??= new Uint8Array(bytes);
        for (let i = first; i < end; i++) gaps[i >> 3] |= 1 << (i & 7);
      });
      this.applyOriginalGaps(item.rgba, this.grid.columns, this.grid.rows);
      outsideFootprints(this.grid, footprints, (first, end) => item.rgba.fill(0, first * 4, end * 4));
      if (columns <= this.grid.columns && rows <= this.grid.rows &&
          (columns < this.grid.columns || rows < this.grid.rows)) {
        const x = sampleAxis(this.grid.columns,columns), y = sampleAxis(this.grid.rows,rows);
        original.lostCenters = y.some((row,j) => x.some((col,i) => {
          const cell = j * columns + i;
          return !item.rgba[(row*this.grid.columns+col)*4+3] &&
            !(original.gaps && original.gaps[cell >> 3] & (1 << (cell & 7)));
        }));
      }
    }
    this.originalMasked = true;
    this.markOriginalClipped();
    this.correct("The tile footprint leaves gaps in the original image. Preview coverage was reduced.");
  }

  private async decodeOriginal(signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.context.denied || this.context.signal.aborted) return;
    const {dataset} = this.context;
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
    return {url:source.src, columns, rows, rgba};
  }

  // A registered overview and the comparison grid can differ in either
  // direction. Always sample a fallback from the original pixel grid.
  async originalWindow(item: ImageryObservation, grid: ImageryFrame, signal: AbortSignal) {
    const mask = this.originalSupport;
    if (!mask || this.context.dataset.aerial !== mask.url) return;
    const {columns,rows} = mask;
    const source = {...this.grid, columns, rows};
    const clip = (plane: ImageryObservation) => {
      if (mask.footprints) outsideFootprints(grid, mask.footprints,
        (first, end) => plane.rgba.fill(0, first * 4, end * 4));
      return plane;
    };
    // Clipping can erase even the nearest comparison copy of an opaque
    // source center. The unchanged local PNG still has its original color.
    if (!this.clippedOriginal && columns <= this.grid.columns && rows <= this.grid.rows)
      return clip(mapPlane(item, this.grid.columns, this.grid.rows, grid, this.grid, {source}));
    // Decode only the local, already authorized blob. No second full-resolution
    // plane lives beyond this crop or consumes a slot in a later lookup.
    const original = await this.decodeOriginal(signal);
    signal.throwIfAborted();
    if (!original || mask !== this.originalSupport || mask.url !== original.url ||
        columns !== original.columns || rows !== original.rows) return;
    this.applyOriginalGaps(original.rgba, columns, rows);
    const delivered = Math.max(sampling(source),this.context.overviewSampling || 0,item.native || 0);
    return clip(mapPlane({...item,rgba:original.rgba,delivered},columns,rows,grid,source));
  }

  // Only the already-authorized, decoded live image can be used as fallback.
  // Opaque pixels establish support, never clarity or a local flight day.
  async addOriginal(signal: AbortSignal) {
    const { dataset, satellite, overviewService, overviewPins, overviewNative, overviewSampling } = this.context;
    signal.throwIfAborted();
    if (this.context.denied || this.context.signal.aborted) return;
    if (satellite) return this.addSatellite(satellite, signal);
    if (!dataset.aerial) return;
    if (overviewService) for (const id of overviewPins ?? []) this.originalPins.set(id, undefined);
    if (this.context.overviewAlpha !== true) {
      this.reports.push("The original image has no verified coverage mask. View it separately with Original overview.");
      return;
    }
    const original = await this.decodeOriginal(signal);
    signal.throwIfAborted();
    if (!original || this.context.denied || dataset.aerialClipped || original.url !== dataset.aerial) return;
    const {columns,rows,rgba,url} = original;
    // Fully opaque images need no extra plane. Otherwise retain one bit per
    // delivered pixel, including holes too small for the comparison grid.
    let gaps: Uint8Array | undefined;
    for (let i = 0; i < columns * rows; i++) {
      const offset = 4 * i;
      if (validAerialSample(rgba, offset)) continue;
      // checkedOverview already removes any visible fill on the full
      // original. Keep its actual dimensions for display and point reads.
      rgba.fill(0, offset, offset + 4);
      gaps ??= new Uint8Array(Math.ceil(columns * rows / 8));
      gaps[i >> 3] |= 1 << (i & 7);
    }
    const required = 4 * this.grid.columns * this.grid.rows + (gaps?.byteLength ?? 0);
    if (required > this.remainingBytes || this.items.length >= maxObservations) {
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
      delivered: Math.max(sampling({...this.grid,columns,rows}), overviewSampling || 0, overviewNative || 0),
      rgba, registration:"grid",
    }, columns, rows, this.grid));
    this.originalSupport = {url,columns,rows,gaps};
  }

  private get room() {
    return Math.min(maxObservations - this.items.length, Math.floor(
      this.remainingBytes/(5*this.grid.columns*this.grid.rows),
    ));
  }

  // A comparison grid can skip original centers. When available, use
  // the actual pinned observations for repeat reads and corrections.
  satelliteSamples(item: ImageryObservation) {
    const initial = this.context.satellite;
    const pin = this.scenes.get(item.id);
    if (initial && pin) {
      const index = initial.scenes.indexOf(pin);
      if (index >= 0 && initial.observations[index].support === item.support) return {
        cached: initial.observations[index],
        parent: { ...this.grid, columns:initial.columns, rows:initial.rows },
      };
    }
    return { cached:item, parent:this.grid };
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
      if (item.sceneSignal?.aborted || this.zoomConflicts.has(item.id)) continue;
      const prior = this.scenes.has(item.id) ? this.items.find(o => o.id === item.id) : undefined;
      const shared = this.context.satellite === s;
      const extra = shared || prior?.support === item.support ? 0 : supportBytes(item.support);
      const required = extra + (shared && !enlarged ? 0 : 5 * columns * rows);
      if (!prior && (this.items.length >= maxObservations || required > this.remainingBytes)) {
        this.reports.push(memory);
        continue;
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
      const level = item.support?.color;
      if (enlarged && level && ((parent.east - parent.west) / s.columns > level.dx ||
          (parent.north - parent.south) / s.rows > level.dy))
        mapped.colorGrid = [s.columns, s.rows];
      signal.throwIfAborted();
      if (this.context.denied || this.context.signal.aborted) return;
      if (item.sceneSignal?.aborted || this.zoomConflicts.has(item.id)) continue;
      if (prior) {
        if (sameSamples(prior, mapped) &&
            JSON.stringify(this.scenes.get(item.id)?.grid) === JSON.stringify(s.scenes[i].grid)) {
          if (sameSupport(prior.support, mapped.support)) continue;
          // New storage for a previously omitted mask does not contradict
          // the old centers. Restore it on the reviewed layer only.
          const step = prior.colorStep;
          if (prior.support === null && step && mapped.support &&
              step[0] === mapped.support.color.dx && step[1] === mapped.support.color.dy) {
            if (extra <= this.remainingBytes) {
              prior.support = mapped.support;
              delete prior.colorStep;
              this.correct("Native satellite mask verified. Original samples are unchanged.");
            } else this.reports.push(memory);
            continue;
          }
        }
        this.withdraw(prior, "Updated satellite evidence. Earlier samples were withdrawn.");
        if (required > this.remainingBytes) {
          this.reports.push(memory);
          continue;
        }
      }
      if (item.sceneSignal) Object.defineProperty(mapped, "sceneSignal", { value: item.sceneSignal });
      this.items.push(mapped);
      this.scenes.set(item.id, s.scenes[i]);
    }
  }

  // A flight boundary can change independently of the primary tile. Never
  // undo a disagreement when a previous map is returned again. Retain at
  // most one catalog's worth of distinct flight records per pin.
  private confirmExposures(prior: ImageryObservation, pin: AerialRead, current: AerialRead) {
    if (!pin.exposures.length) return false;
    const maps = [pin.exposures, ...(pin.confirmations ?? [])];
    const next = current.exposures;
    const key = exposureKey(next);
    if (maps.some(map => exposureKey(map) === key)) return false;
    const source = () => mapPlane(prior,this.grid.columns,this.grid.rows,pin.frame,this.grid,{source:pin.frame});
    if (next.length && maps.reduce((sum, map) => sum + map.length, next.length) <= 64) {
      try {
        if (pin.frame.columns === this.grid.columns && pin.frame.rows === this.grid.rows) {
          prior.days = clipAerial(prior, current, this.grid, true).days;
        } else {
          // The two centers can be on opposite sides of a revised seam.
          // Confirm both, including the source day hidden by the old preview.
          const original = clipAerial(source(),current,pin.frame,true);
          const updated = aerialPreview(original,current,this.grid,prior);
          if (retainedBytes([updated]) > this.remainingBytes + retainedBytes([prior])) {
            // The footprint did not change. Its original colors still fit,
            // even if new day-only exceptions cannot be kept.
            updated.clippedCenters = clippedCenters({...original,days:undefined},pin.frame,updated,this.grid);
            this.reports.push("Retained image limit reached. Some flight days at clipped edges are unavailable.");
          }
          prior.days = updated.days;
          prior.clippedCenters = updated.clippedCenters;
        }
        (pin.confirmations ??= []).push(next);
        return true;
      } catch {
        // A retained footprint and a new map can exceed the vertex
        // limit together even when each catalog passed on its own.
      }
    }
    // Without a verifiable agreement, keep only the undated photograph.
    pin.exposures = [];
    pin.confirmations = undefined;
    prior.days = undefined;
    if (prior.clippedCenters) prior.clippedCenters = clippedCenters(source(),pin.frame,prior,this.grid);
    return true;
  }

  private noteFlights(read: AerialRead) {
    // A flight narrower than one overview cell can still be seen on zoom.
    for (const e of read.exposures) {
      if (!this.mappedDays.has(e.date) &&
          (read.confirmations ?? []).every(map => map.some(entry => entry.date === e.date)))
        this.mappedDays.add(e.date);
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
    if (this.room < 1 && !this.items.some(o => o.days && this.pins.get(o.id)?.delivery === id)) {
      this.reports.push(memory);
      return;
    }
    // The session serializes searches. A fresh lookup can verify the ID again.
    this.zoomConflicts.clear();
    if (id === sentinel.id) {
      let notice = "";
      const image = await loadGlobalImagery({
        ...period, frame, signal, budget, pixels:Math.max(workingWidth,this.grid.columns,this.grid.rows),
        planeBytes:this.remainingBytes, onEmpty:text => { notice=text; },
        recheck: (id: string) => {
          const prior = this.scenes.has(id) ? this.items.find(o => o.id === id) : undefined;
          if (!prior) return;
          const samples = this.satelliteSamples(prior);
          return {support:prior.support, samples, scene:this.scenes.get(id), withdraw:(why: string) => {
            checkAccess();
            this.withdraw(prior, why);
          }};
        },
      }).catch(error => {
        // Discovery can reject every grid. Show only the local counted
        // report, never provider text from the failed raster.
        if (notice && error?.code === "raster-grid") return null;
        throw error;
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
    if (catalog) {
      this.checkOriginal(catalog);
      // Read the entire returned set before admitting a replacement. A
      // truncated response cannot establish that an omitted tile was removed.
      if (catalog.conflicts?.size) {
        const count = catalog.conflicts.size;
        this.reports.push(d.label + " · Skipped " + count + (count === 1 ? " tile" : " tiles") +
          " because the reported pixel sizes disagree.");
      }
      const revisions = new Map(catalog.items.map(i => [i.id, i.revision]));
      for (const [key, pin] of this.pins) {
        if (pin.delivery !== id) continue;
        const revision = revisions.get(pin.item.id);
        const omitted = !revision && (catalog.limits?.tiles ?? catalog.limited);
        if (revision === pin.item.revision || (omitted && !catalog.conflicts?.has(pin.item.id))) continue;
        const prior = this.items.find(o => o.id === key);
        if (prior) this.withdraw(prior,"The catalog changed. Earlier coverage and dates were withdrawn.");
      }
    }
    if (!catalog?.items.length) {
      this.reports.push(d.label + " · No matching tiles returned.");
      return;
    }
    let checked = 0, failed = 0;
    // A comparison may shrink to reserve memory for regional imagery.
    // Request only samples that can each be represented on that grid.
    const side = Math.min(workingWidth, Math.max(this.grid.columns, this.grid.rows));
    const exposuresFor = (item: AerialRead["item"]) => catalog.exposures.filter(e =>
      Number(e.date.slice(0,4)) === item.year && intersectsImagery(this.grid,e.rings,item.rings));
    const reads = catalog.items.map(item => {
      const window = imageGrid(frame, side, item.native);
      window.columns = Math.min(window.columns, this.grid.columns);
      window.rows = Math.min(window.rows, this.grid.rows);
      return {
        delivery:id, item, frame:window,
        // New responses identify the unavailable flight years. Older
        // versions can only confirm a failure below the tile cap with
        // no returned exposure information at all.
        awaitingExposures:d.region === "nc" && item.year !== null && (catalog.limits
          ? catalog.limits.missing.has(item.year)
          : catalog.limited && catalog.items.length < 12 && !catalog.exposures.length),
        exposures:exposuresFor(item),
      };
    });
    const recover = new Set<AerialRead>();
    if (d.region === "nc") {
      // Each answered year covers the whole frame, including pins beyond
      // the tile cap. An older limited response cannot prove an empty year.
      const legacyLimit = catalog.limited && !catalog.limits;
      const checkedYears = new Set(legacyLimit ? catalog.exposures.map(e => Number(e.date.slice(0,4))) :
        reads.filter(read => !read.awaitingExposures).map(read => read.item.year));
      let changed = false;
      for (const [key,pin] of this.pins) {
        if (pin.delivery !== id || !checkedYears.has(pin.item.year)) continue;
        const prior = this.items.find(o => o.id === key);
        if (!prior) continue;
        const read = reads.find(r => r.item.id === pin.item.id);
        const current = read ?? {...pin, exposures:exposuresFor(pin.item)};
        // A failed first lookup supplied no date evidence. A complete
        // retry must return the same pin to verify the photograph too.
        if (pin.awaitingExposures) {
          if (legacyLimit) continue;
          if (!current.exposures.length) pin.awaitingExposures = false;
          else if (read) recover.add(read);
        } else if (this.confirmExposures(prior,pin,current)) changed = true;
      }
      if (changed) {
        this.rebuildFlights();
        this.correct(d.label + " · Flight maps changed. Only confirmed days are shown.");
      }
    }
    // The catalog is ordered by native sampling, year, date and stable ID.
    // Never break on full coverage. Each authorized pin has its own mask.
    for (const read of reads) {
      const {item} = read;
      checkAccess();
      const key = id + ":" + item.id;
      if (this.zoomConflicts.has(key)) continue;
      if (this.room < 1) {
        this.reports.push(memory);
        break;
      }
      const prior = this.items.find((o) => o.id === key);
      // A matching overview may appear after the last affordable image.
      // Bind its reviewed pin without fetching or retaining another plane.
      if (!prior && reserve) {
        limit ||= this.automaticLimit(imageByteLimit);
        if (limit) continue;
      }
      checked++;
      if (prior && !recover.has(read)) {
        if (this.pins.has(key) || !prior.overview) continue;
        if (prior.recordDate === item.date && prior.native === item.native) {
          this.pins.set(prior.id, read);
          continue;
        }
        this.withdraw(prior,"Catalog metadata changed. The original is available for reference only.");
      }
      if (!validImageryFrame(d,read.frame)) {
        failed++;
        continue;
      }
      try {
        const started = performance.now();
        const data = await readPinnedImage(id,read.frame,[item],signal,budget);
        checkAccess();
        if (this.zoomConflicts.has(key)) continue;
        if (!data) {
          failed++;
          continue;
        }
        const decoded = await decodeAerial(data,read,signal);
        checkAccess();
        if (this.zoomConflicts.has(key)) continue;
        decoded.elapsedMs = performance.now()-started;
        decoded.bytes = data.byteLength;
        const verified = aerialPreview(decoded,read,this.grid);
        const replaced = prior && recover.has(read) ? retainedBytes([prior]) : 0;
        if (retainedBytes([verified]) > this.remainingBytes + replaced) {
          this.reports.push(memory);
          continue;
        }
        if (prior && recover.has(read)) {
          const index = this.items.indexOf(prior);
          if (index < 0) continue;
          this.items[index] = verified;
        } else this.items.push(verified);
        this.pins.set(key,read);
        this.noteFlights(read);
        if (recover.has(read)) this.correct(d.label + " · Rechecked the photograph and its flight map.");
      } catch(error) {
        checkAccess();
        if (budget.stopped || stopFallback(error)) throw error;
        if ((error as {status?:number})?.status === 409) {
          if (prior && recover.has(read)) {
            this.withdraw(prior,"The tile changed. Earlier coverage and dates were withdrawn.");
          } else if (this.originalTile(read)) {
            this.dropOriginal();
            this.correct("The original tile changed. Search again to check its replacement.");
          }
        }
        failed++;
      }
    }
    this.reports.push(d.label + " · Checked " + checked + " of " + catalog.items.length +
      " returned tiles." + (failed ? " " + failed + " unavailable or rejected." : "") +
      (limit ? " " + limit : "") +
      (catalog.limited ? " Catalog or exposure information incomplete. More may exist." : ""));
  }
}
