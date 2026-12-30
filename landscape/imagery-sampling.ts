import type { ImageryFrame } from "../shared/providers/imagery-contract.ts";
import type { ImageryObservation } from "./imagery-types.ts";

// A delivered NAIP sample must be opaque. All-zero RGB can be padding
// even where the service supplied an opaque alpha channel.
export function validAerialSample(rgba: Uint8ClampedArray, offset: number) {
  return rgba[offset + 3] === 255 && !!(rgba[offset] || rgba[offset + 1] || rgba[offset + 2]);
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

// Use identical center arithmetic when a winning observation and its
// original samples are looked up on different grids.
export function cropAxes(parent: ImageryFrame, grid: ImageryFrame) {
  const { west, east, south, north, columns, rows } = parent;
  const dx = east - west, dy = north - south;
  return {
    x: sampleAxis(columns, grid.columns, (grid.west - west) / dx * columns, (grid.east - grid.west) / dx * columns),
    y: sampleAxis(rows, grid.rows, (north - grid.north) / dy * rows, (grid.north - grid.south) / dy * rows),
  };
}

// Copy the exact center chosen for both color and support. A scaled
// drawImage can round a center on an edge to the preceding pixel.
export function sampleRgba(rgba: Uint8ClampedArray, width: number, x: Uint32Array, y: Uint32Array) {
  const data = new Uint8ClampedArray(x.length * y.length * 4);
  let out = 0;
  for (const row of y) {
    const start = row * width;
    for (const column of x) {
      const i = (start + column) * 4;
      data[out++] = rgba[i];
      data[out++] = rgba[i + 1];
      data[out++] = rgba[i + 2];
      data[out++] = rgba[i + 3];
    }
  }
  return data;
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
  const classes = item.classes && new Uint8Array(count);
  const days = item.days && {
    labels: item.days.labels,
    index: new Uint8Array(count),
  };
  // Native satellite remapping writes every pixel and class itself. Retain
  // the ordinary sampling path for observations with a separate day index.
  if (blank && !days) return { ...item, delivered, rgba: new Uint8ClampedArray(count * 4), classes, days };
  // If a delivered tile was enlarged for comparison, first locate the
  // actual delivered pixel at the target centre. Its own centre identifies
  // a retained copy. Sampling the two display grids in succession can move
  // an edge or turn a transparent column into an opaque one.
  const { x, y } = parent ? cropAxes(source ?? parent, grid) :
    { x: sampleAxis(width, columns), y: sampleAxis(height, rows) };
  function locate(cells: Uint32Array, stored: number, delivered: number) {
    if (stored === delivered) return;
    for (let i = 0; i < cells.length; i++)
      cells[i] = Math.floor((cells[i] + .5) * stored / delivered);
  }
  if (source) {
    locate(x, width, source.columns);
    locate(y, height, source.rows);
  }
  const rgba = sampleRgba(item.rgba, width, x, y);
  if (!classes && !days) return { ...item, delivered, rgba, classes, days };
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const j = row * columns + col,
        i = y[row] * width + x[col];
      if (classes) classes[j] = item.classes![i];
      if (days) days.index[j] = item.days!.index[i];
    }
  }
  return { ...item, delivered, rgba, classes, days };
}
