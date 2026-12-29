import { workSlice } from "./cover-work.ts";
import type { Site } from "./model.ts";
import { propertyFrame } from "./property-frame.ts";
import { maxPixels, maxSide, readTile } from "./private-ortho-input.ts";

/** Transient, display-only imagery. No source metadata, path, URL or project reference. */
export interface PrivateOrtho {
  canvas: HTMLCanvasElement;
  crs: string;
  /** Native east/south pixel dimensions, even when the display is downsampled. */
  spacingM: [number, number];
  /** Fraction of the study rectangle with a nontransparent display sample. */
  coverage: number;
  missing: number;
}

function contextFor(canvas: HTMLCanvasElement, width: number, height: number) {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("A canvas is required to display the orthophoto.");
  ctx.imageSmoothingEnabled = false;
  return ctx;
}

// Sample at the centres of a grid whose outer edges are the exact study
// limits. A small tile must not induce a property-sized native-resolution
// allocation. Preserve the source spacing separately from the preview size.
function gridSize(w: number, h: number) {
  const cols = Math.max(1, Math.ceil(w - 1e-7)),
    rows = Math.max(1, Math.ceil(h - 1e-7));
  const k = Math.min(1, maxSide / cols, maxSide / rows, Math.sqrt(maxPixels / cols / rows));
  return [Math.max(1, Math.floor(cols * k)), Math.max(1, Math.floor(rows * k))];
}

export async function readOrtho(file: File, site: Site, signal: AbortSignal): Promise<PrivateOrtho> {
  signal.throwIfAborted();
  const d = site.dataset;
  const frame = propertyFrame(d);
  const box = d?.live ? d.referenceFrame : d?.extent;
  if (!frame || !box)
    throw Error("Choose a study with a known projected reference, units and vertical datum.");
  const [west, south, east, north] = box;
  const { crs, projectedMetres } = frame;
  const tile = await readTile(file, crs, projectedMetres, signal);
  const { sx, sy, width, height, bytes, bands, offsets, tw, th, across } = tile;
  const left = (west - tile.west) / sx,
    top = (tile.north - north) / sy;
  const w = (east - west) / sx,
    h = (north - south) / sy;
  if (
    ![left, top, w, h].every(Number.isFinite) ||
    w <= 0 ||
    h <= 0 ||
    left >= width ||
    top >= height ||
    left + w <= 0 ||
    top + h <= 0
  )
    throw Error("The orthophoto does not overlap this study.");
  const [cols, rows] = gridSize(w, h);
  const canvas = document.createElement("canvas");
  const ctx = contextFor(canvas, cols, rows);
  const image = ctx.createImageData(cols, rows);
  const pause = workSlice(signal);
  let present = 0;
  for (let row = 0; row < rows; row++) {
    const rest = pause();
    if (rest) await rest;
    const y = Math.floor(top + ((row + 0.5) * h) / rows);
    if (y < 0 || y >= height) continue;
    const start = Math.floor(y / th) * across;
    for (let col = 0; col < cols; col++) {
      const x = Math.floor(left + ((col + 0.5) * w) / cols);
      if (x < 0 || x >= width) continue;
      // Only uncompressed contiguous RGB(A) with checked block ranges.
      const i = offsets[start + Math.floor(x / tw)] + ((y % th) * tw + (x % tw)) * bands;
      const r = bytes[i],
        g = bytes[i + 1],
        b = bytes[i + 2],
        a = bands === 4 ? bytes[i + 3] : 255;
      if (!a || (r === tile.missing && g === tile.missing && b === tile.missing)) continue;
      const j = 4 * (row * cols + col);
      image.data[j] = r;
      image.data[j + 1] = g;
      image.data[j + 2] = b;
      image.data[j + 3] = a;
      present++;
    }
  }
  if (!present) throw Error("No visible pixels cover the study at this preview scale.");
  ctx.putImageData(image, 0, 0);
  return {
    canvas,
    crs,
    spacingM: [sx * projectedMetres, sy * projectedMetres],
    coverage: present / (cols * rows),
    missing: cols * rows - present,
  };
}

/** New pixels on the left. Never fill their holes with the older image. */
export function wipeOrtho(
  ortho: PrivateOrtho,
  previous: CanvasImageSource | undefined,
  fraction: number,
  reuse?: HTMLCanvasElement,
): HTMLCanvasElement {
  const { canvas } = ortho;
  const { width, height } = canvas;
  const split =
    previous && Number.isFinite(fraction) ? Math.round(width * Math.max(0, Math.min(1, fraction))) : width;
  const out = reuse && reuse !== canvas && reuse !== previous ? reuse : document.createElement("canvas");
  const ctx = contextFor(out, width, height);
  if (split) ctx.drawImage(canvas, 0, 0, split, height, 0, 0, split, height);
  if (previous && split < width) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(split, 0, width - split, height);
    ctx.clip();
    ctx.drawImage(previous, 0, 0, width, height);
    ctx.restore();
  }
  return out;
}
