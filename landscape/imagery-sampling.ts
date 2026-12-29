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
  options: { blank?: boolean; source?: ImageryFrame } = {},
): ImageryObservation {
  const { columns, rows } = grid;
  const { blank, source } = options;
  const size = width * height;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    (parent && (parent.columns !== width || parent.rows !== height || !containsFrame(parent, grid))) ||
    (source && (!parent || !containsFrame(source, parent) || !containsFrame(parent, source) ||
      !Number.isInteger(source.columns) || !Number.isInteger(source.rows) ||
      source.columns > width || source.rows > height || source.columns < 1 || source.rows < 1)) ||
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
  // If a delivered tile was enlarged for comparison, first locate the
  // actual delivered pixel at the target centre. Its own centre identifies
  // a retained copy. Sampling the two display grids in succession can move
  // an edge or turn a transparent column into an opaque one.
  function axis(stored: number, count: number, delivered: number, offset: number, span: number) {
    const cells = sampleAxis(delivered, count, offset * delivered, span * delivered);
    if (stored !== delivered) {
      for (let i = 0; i < cells.length; i++)
        cells[i] = Math.floor((cells[i] + .5) * stored / delivered);
    }
    return cells;
  }
  const dx = parent ? parent.east - parent.west : 1;
  const dy = parent ? parent.north - parent.south : 1;
  const x = axis(width, columns, source?.columns ?? width,
    parent ? (grid.west - parent.west) / dx : 0, parent ? (grid.east - grid.west) / dx : 1);
  const y = axis(height, rows, source?.rows ?? height,
    parent ? (parent.north - grid.north) / dy : 0, parent ? (grid.north - grid.south) / dy : 1);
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
