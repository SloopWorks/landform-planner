import type { ImageryFrame } from "../shared/providers/imagery-contract.ts";
import type { ImageryObservation } from "./imagery-types.ts";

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

export function containsFrame(parent: ImageryFrame, grid: ImageryFrame) {
  return parent.epsg === grid.epsg && parent.west <= grid.west && parent.south <= grid.south
    && parent.east >= grid.east && parent.north >= grid.north
    && grid.west < grid.east && grid.south < grid.north;
}

// Which original sample supplies each output centre on one axis?
export function sampleAxis(size: number, count: number, offset = 0, span = size) {
  return Uint32Array.from({ length: count }, (_, i) =>
    Math.min(size - 1, Math.floor(offset + ((i + 0.5) * span) / count)));
}

// For registered, identical bounds or a contained crop of the parent. Keep the source
// sample and its classification together. Never average values across holes.
export function mapPlane(
  item: ImageryObservation,
  width: number,
  height: number,
  grid: ImageryFrame,
  parent?: ImageryFrame,
  blank = false,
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
  if (!blank && !parent && width === columns && height === rows) return { ...item, delivered };
  const count = columns * rows;
  const rgba = new Uint8ClampedArray(count * 4);
  const classes = item.classes && new Uint8Array(count);
  const days = item.days && {
    labels: item.days.labels,
    index: new Uint8Array(count),
  };
  // Native satellite remapping writes every pixel and class itself. Retain
  // the ordinary sampling path for observations with a separate day index.
  if (blank && !days) return { ...item, delivered, rgba, classes, days };
  const dx = parent ? width / (parent.east - parent.west) : 1;
  const dy = parent ? height / (parent.north - parent.south) : 1;
  const left = parent ? (grid.west - parent.west) * dx : 0;
  const top = parent ? (parent.north - grid.north) * dy : 0;
  const w = parent ? (grid.east - grid.west) * dx : width;
  const h = parent ? (grid.north - grid.south) * dy : height;
  const x = sampleAxis(width, columns, left, w);
  const y = sampleAxis(height, rows, top, h);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const j = row * columns + col,
        i = y[row] * width + x[col];
      for (let k = 0; k < 4; k++) rgba[4 * j + k] = item.rgba[4 * i + k];
      if (classes) classes[j] = item.classes![i];
      if (days) days.index[j] = item.days!.index[i];
    }
  }
  return { ...item, delivered, rgba, classes, days };
}
