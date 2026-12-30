import type { ImageryFrame } from "../shared/providers/imagery-contract.ts";
import type { ImageryObservation } from "./imagery-types.ts";
import type { Site } from "./model.ts";
import { scanline } from "./terrain-model.ts";

export const planeLimit = 24 * 1024 * 1024;
export function retainedBytes(planes: readonly ImageryObservation[]) {
  const seen = new Set<ArrayBufferLike>();
  let bytes = 0;
  for (const item of planes) {
    for (const view of [item.rgba, item.classes, item.days?.index, item.clippedCenters?.index,
      item.clippedCenters?.rgbDay, item.support?.classes, item.support?.gaps,
      item.support?.nativeColor?.bits, item.support?.border]) {
      if (!view || seen.has(view.buffer)) continue;
      seen.add(view.buffer);
      bytes += view.buffer.byteLength;
    }
  }
  return bytes;
}

export function imageGrid(
  frame: ImageryFrame,
  limit: number,
  native: number,
): ImageryFrame {
  const { epsg, west, south, east, north } = frame;
  const step = Math.max(native, (east - west) / limit, (north - south) / limit);
  return {
    epsg,
    west,
    south,
    east,
    north,
    columns: Math.floor((east - west) / step + 1e-8),
    rows: Math.floor((north - south) / step + 1e-8),
  };
}

// All visible bounds are local feet at pixel edges. Never expand a reviewed
// window to align the last row. Ask for the same edges on separate axes.
export function cropFrame(
  frame: ImageryFrame,
  bounds: number[],
  pixels: number,
  native: number,
  cached?: Pick<ImageryFrame, "columns" | "rows">,
) {
  if (
    bounds.length !== 4 ||
    !bounds.every(Number.isFinite) ||
    !Number.isInteger(pixels) ||
    pixels < 2 ||
    pixels > 1024 ||
    !(native > 0)
  )
    return;
  const [left, top, right, bottom] = bounds.map((v) => v * 0.3048);
  if (
    left < 0 ||
    top < 0 ||
    left >= right ||
    top >= bottom ||
    right > frame.east - frame.west + 1e-6 ||
    bottom > frame.north - frame.south + 1e-6
  )
    return;
  const window = {
    ...frame,
    west: frame.west + left,
    east: Math.min(frame.east, frame.west + right),
    north: frame.north - top,
    south: Math.max(frame.south, frame.north - bottom),
  };
  if (cached !== undefined) {
    // The viewport was snapped to the delivered cell edges on both
    // axes. Recomputing either count from a shared pitch can shift them.
    if (!cached || !(window.west < window.east && window.south < window.north) ||
        !Number.isInteger(cached.columns) || !Number.isInteger(cached.rows) ||
        cached.columns < 2 || cached.columns > Math.min(frame.columns,1024) ||
        cached.rows < 2 || cached.rows > Math.min(frame.rows,1024)) return;
    return {...window,columns:cached.columns,rows:cached.rows};
  }
  const grid = imageGrid(window,pixels,native);
  return Math.min(grid.rows, grid.columns) >= 2 ? grid : undefined;
}

export function fieldMask(site: Site, grid: ImageryFrame, box?: number[], bounds?: number[]) {
  const { columns, rows } = grid;
  const { width, height } = site.dataset!;
  const [left, top, right, bottom] = bounds ?? [0, 0, width, height];
  const inside = new Uint8Array(columns * rows);
  for (let row = 0; row < rows; row++) {
    const y = top + ((row + 0.5) * (bottom - top)) / rows;
    if (box && (y < box[1] || y >= box[3])) continue;
    const cuts = scanline(site.boundary, y);
    let j = 0;
    for (let col = 0; col < columns; col++) {
      const x = left + ((col + 0.5) * (right - left)) / columns;
      while (j < cuts.length && cuts[j] <= x) j++;
      if ((cuts.length - j) % 2 && (!box || (x >= box[0] && x < box[2])))
        inside[row * columns + col] = 1;
    }
  }
  return inside;
}

export { containsFrame, mapPlane, sampling } from "./imagery-sampling.ts";
