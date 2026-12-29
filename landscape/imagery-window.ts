import type { ImageryFrame } from "../shared/providers/imagery-contract.ts";
import type { ImageryObservation } from "./imagery-types.ts";
import type { Site } from "./model.ts";
import { scanline } from "./terrain-model.ts";

export const planeLimit = 24 * 1024 * 1024;
export function retainedBytes(planes: readonly ImageryObservation[]) {
  const seen = new Set<ArrayBufferLike>();
  let bytes = 0;
  for (const item of planes) {
    for (const view of [item.rgba, item.classes, item.days?.index]) {
      if (!view || seen.has(view.buffer)) continue;
      seen.add(view.buffer);
      bytes += view.buffer.byteLength;
    }
  }
  return bytes;
}

export function sampling({
  west,
  south,
  east,
  north,
  columns,
  rows,
}: ImageryFrame) {
  return Math.max((east - west) / columns, (north - south) / rows);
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
  const grid = imageGrid(
    {
      ...frame,
      west: frame.west + left,
      east: Math.min(frame.east, frame.west + right),
      north: frame.north - top,
      south: Math.max(frame.south, frame.north - bottom),
    },
    pixels,
    native,
  );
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

export function containsFrame(parent: ImageryFrame, grid: ImageryFrame) {
  return parent.epsg === grid.epsg && parent.west <= grid.west && parent.south <= grid.south
    && parent.east >= grid.east && parent.north >= grid.north
    && grid.west < grid.east && grid.south < grid.north;
}

// For registered, identical bounds or a contained crop of the parent. Keep the source
// sample and its classification together. Never average values across holes.
export function mapPlane(
  item: ImageryObservation,
  width: number,
  height: number,
  grid: ImageryFrame,
  parent?: ImageryFrame,
): ImageryObservation {
  const { columns, rows } = grid;
  const size = width * height;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    (parent && (parent.columns !== width || parent.rows !== height || !containsFrame(parent, grid))) ||
    size * 4 !== item.rgba.length ||
    (item.classes && item.classes.length !== size) ||
    (item.days && item.days.index.length !== size)
  )
    throw Error("Image plane size mismatch.");
  const delivered = Math.max(item.delivered, sampling(grid));
  if (!parent && width === columns && height === rows) return { ...item, delivered };
  const dx = parent ? width / (parent.east - parent.west) : 1;
  const dy = parent ? height / (parent.north - parent.south) : 1;
  const left = parent ? (grid.west - parent.west) * dx : 0;
  const top = parent ? (parent.north - grid.north) * dy : 0;
  const w = parent ? (grid.east - grid.west) * dx : width;
  const h = parent ? (grid.north - grid.south) * dy : height;
  const x = Uint32Array.from({ length: columns }, (_, col) =>
    Math.min(width - 1, Math.floor(left + ((col + 0.5) * w) / columns)));
  const count = columns * rows;
  const rgba = new Uint8ClampedArray(count * 4);
  const classes = item.classes && new Uint8Array(count);
  const days = item.days && {
    labels: item.days.labels,
    index: new Uint8Array(count),
  };
  for (let row = 0; row < rows; row++) {
    const y = Math.min(height - 1, Math.floor(top + ((row + 0.5) * h) / rows)) * width;
    for (let col = 0; col < columns; col++) {
      const j = row * columns + col,
        i = y + x[col];
      for (let k = 0; k < 4; k++) rgba[4 * j + k] = item.rgba[4 * i + k];
      if (classes) classes[j] = item.classes![i];
      if (days) days.index[j] = item.days!.index[i];
    }
  }
  return { ...item, delivered, rgba, classes, days };
}
