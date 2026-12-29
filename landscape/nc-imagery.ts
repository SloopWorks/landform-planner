import { coversImageryFrame } from "../shared/evidence/imagery-grid.ts";
import { imagePins, validImageryFrame } from "../shared/providers/imagery-contract.ts";
import { readCatalog, readPinnedImage } from "./imagery-read.ts";
import { imagerySources, maxSide, windowArea } from "./imagery-regions.ts";
import { decodeRgbn } from "./imagery-tiff.ts";
import type { ImageryContext } from "./imagery-types.ts";
import { cropFrame } from "./imagery-window.ts";
import { stopImageryReads } from "./imagery-zoom.ts";
import { stamp, type Frame } from "./inference-labels.ts";
import { inRing } from "./model.ts";
import { relativeGreenness, vegetationLegend } from "./spectral.ts";
import type { XY } from "./types.ts";

// Session-only view. Never attach these samples to the survey, the imagery
// timeline, a saved study, an export or an online review.
export type NcAnalysis = {
  frame: Frame;
  pins: string;
  source: string;
  credit: string;
  year: number;
  covered: number;
  total: number;
  bytes: number;
  sample(x: number, y: number): string;
  paint(): Uint8ClampedArray;
  dispose(): void;
};

function ncWindow(context: ImageryContext, focus?: XY) {
  const { site, dataset, frame } = context;
  if (
    context.denied ||
    context.signal.aborted ||
    globalThis.location?.protocol === "file:" ||
    site.dataset !== dataset ||
    dataset.crs !== "EPSG:" + frame.epsg ||
    dataset.referenceFrame?.length !== 4 ||
    ![frame.west, frame.south, frame.east, frame.north].every((v, i) => v === dataset.referenceFrame![i]) ||
    ![dataset.width, dataset.height].every(Number.isFinite) ||
    Math.abs(frame.east - frame.west - dataset.width * 0.3048) > 0.001 ||
    Math.abs(frame.north - frame.south - dataset.height * 0.3048) > 0.001
  )
    return;
  const { analysis } = imagerySources(site);
  if (!analysis?.native || analysis.id !== "nc-rgbn") return;
  let area;
  try {
    area = windowArea(site, focus, analysis.native / 0.3048);
  } catch {
    return;
  }
  const { left, top, width, height } = area;
  if (Math.max(width, height) > 12_000) return;
  const grid = cropFrame(frame, [left, top, left + width, top + height], maxSide, analysis.native);
  if (!grid || Math.min(grid.rows, grid.columns) < 8 || !validImageryFrame(analysis, grid)) return;
  return { grid, analysis, frame: { ...area, rows: grid.rows, columns: grid.columns } };
}

// Local eligibility for the named review. Opening it never starts a lookup.
export function ncAnalysisWindow(context: ImageryContext, focus?: XY): Frame | undefined {
  return ncWindow(context, focus)?.frame;
}

const palette = vegetationLegend.map(([limit, color]) => ({
  limit,
  rgba: [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)).concat(255),
}));

function localView(
  context: ImageryContext,
  frame: Frame,
  rgbn: Uint8Array,
  pins: string,
  source: string,
  year: number,
  credit: string,
  covered: number,
  total: number,
): NcAnalysis {
  const { site, dataset, signal } = context;
  const boundary = site.boundary;
  const active = () =>
    rgbn.length > 0 && !signal.aborted && !context.denied && site.dataset === dataset && site.boundary === boundary;
  const { left, top, width, height, rows, columns } = frame;
  return {
    frame,
    pins,
    source,
    year,
    credit,
    covered,
    total,
    bytes: rgbn.byteLength,
    dispose() {
      rgbn = new Uint8Array(0);
    },
    sample(x, y) {
      if (!active()) return "Analysis unavailable.";
      if (x < left || x >= left + width || y < top || y >= top + height || !inRing([x, y], boundary))
        return "Outside the analysis area.";
      const col = Math.floor(((x - left) / width) * columns);
      const row = Math.floor(((y - top) / height) * rows);
      const p = 4 * (row * columns + col);
      const red = rgbn[p],
        nir = rgbn[p + 3];
      const value = relativeGreenness(red, nir);
      return Number.isFinite(value)
        ? "Relative greenness " + value.toFixed(2) + " · uncalibrated · red " + red + " · NIR " + nir
        : "No valid four-band sample.";
    },
    paint() {
      const rgba = new Uint8ClampedArray(rgbn.length);
      if (!active()) return rgba;
      for (let p = 0; p < rgbn.length; p += 4) {
        const value = relativeGreenness(rgbn[p], rgbn[p + 3]);
        for (const color of palette) {
          if (value < color.limit) {
            rgba.set(color.rgba, p);
            break;
          }
        }
      }
      return rgba;
    },
  };
}

// Call only after review of this recipient, area and purpose. The Worker
// checks the tile group again against the pinned revisions before export.
export async function readNcAnalysis(
  context: ImageryContext,
  signal: AbortSignal,
  focus?: XY,
  onPins?: (pins: string) => void,
): Promise<NcAnalysis | null> {
  const active = AbortSignal.any([context.signal, signal, AbortSignal.timeout(15_000)]);
  active.throwIfAborted();
  const window = ncWindow(context, focus);
  if (!window) return null;
  const { frame, grid, analysis } = window;
  const { site, dataset, discovery } = context;
  if (discovery.stopped) throw discovery.stopped;
  const boundary = site.boundary;
  const check = () => {
    active.throwIfAborted();
    const current = ncWindow(context, focus)?.grid;
    if (
      !current ||
      site.dataset !== dataset ||
      site.boundary !== boundary ||
      grid.epsg !== current.epsg ||
      grid.west !== current.west ||
      grid.east !== current.east ||
      grid.south !== current.south ||
      grid.north !== current.north
    )
      throw new DOMException("Study changed.", "AbortError");
  };
  try {
    const catalog = await readCatalog(analysis.id, grid, active, discovery);
    check();
    if (!catalog?.items.length || catalog.limited) return null;
    const { items } = catalog;
    const year = items[0].year;
    if (
      !year ||
      items.some((i) => i.year !== year || i.date !== null) ||
      !coversImageryFrame(
        grid,
        items.map((i) => i.rings),
      )
    )
      return null;
    const pins = imagePins(items);
    onPins?.(pins);
    const data = await readPinnedImage(analysis.id, grid, items, active, discovery);
    check();
    if (!data) return null;
    const rgbn = await decodeRgbn(data, grid, active);
    check();
    const mask = new Uint8Array(frame.rows * frame.columns);
    stamp(frame, mask, [boundary], 1);
    let covered = 0,
      total = 0;
    for (let i = 0; i < mask.length; i++) {
      total += mask[i];
      // The service reports 1–255 in each band. Do not infer an index
      // across a masked, unsupported or clipped red/NIR sample.
      const p = 4 * i;
      if (
        !mask[i] ||
        !rgbn[p] ||
        !rgbn[p + 1] ||
        !rgbn[p + 2] ||
        !rgbn[p + 3] ||
        rgbn[p] === 255 ||
        rgbn[p + 3] === 255
      )
        rgbn.fill(0, p, p + 4);
      else covered++;
    }
    if (!covered) return null;
    const source =
      "NC OneMap · " + year + " · flight day unknown · four-band · " + items.map((i) => i.id).join(", ");
    return localView(context, frame, rgbn, pins, source, year, analysis.credit, covered, total);
  } catch (error) {
    if (discovery.stopped) stopImageryReads(context, error);
    throw error;
  }
}
