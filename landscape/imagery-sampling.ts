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
  // Subtracting large projected coordinates can put a center on the
  // preceding side of an exact edge. Allow one rounding unit of the
  // original coordinates, expressed in source cells.
  function axis(size: number, count: number, start: number, end: number, a: number, b: number) {
    const extent = end - start;
    const tolerance = Number.EPSILON * Math.max(Math.abs(start), Math.abs(end)) * size / Math.abs(extent);
    return sampleAxis(size, count, (a - start) / extent * size + tolerance, (b - a) / extent * size);
  }
  return {
    x: axis(columns, grid.columns, west, east, grid.west, grid.east),
    y: axis(rows, grid.rows, north, south, grid.north, grid.south),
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

// Each delivered center has a nearest copy on the enlarged comparison
// plane. A footprint or flight boundary can erase that copy. Keep just
// those exceptions, never a second plane or an oversized backing buffer.
export function clippedCenters(
  original: ImageryObservation, frame: ImageryFrame, preview: ImageryObservation, grid: ImageryFrame,
): ImageryObservation["clippedCenters"] {
  if (frame.columns === grid.columns && frame.rows === grid.rows) return;
  const x = sampleAxis(grid.columns, frame.columns), y = sampleAxis(grid.rows, frame.rows);
  function scan(save?: (i: number, cell: number, copy: number) => void) {
    let count = 0, cell = 0;
    for (const row of y) for (const col of x) {
      const copy = row * grid.columns + col;
      if (original.rgba[cell*4+3] === 255 &&
          (!preview.rgba[copy*4+3] || original.days?.index[cell] && !preview.days?.index[copy])) {
        save?.(count,cell,copy);
        count++;
      }
      cell++;
    }
    return count;
  }
  const count = scan();
  if (!count) return;
  const index = new Uint32Array(count), rgbDay = new Uint8Array(count*4);
  scan((i,cell,copy) => {
    index[i] = copy;
    for (let c=0; c<3; c++) rgbDay[i*4+c] = original.rgba[cell*4+c];
    rgbDay[i*4+3] = original.days?.index[cell] ?? 0;
  });
  return {index, rgbDay, labels:original.days?.labels};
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
  const { clippedCenters, ...metadata } = item;
  const lost = source && clippedCenters;
  const count = columns * rows;
  const classes = item.classes && new Uint8Array(count);
  const days = item.days && {
    labels: lost?.labels ?? item.days.labels,
    index: new Uint8Array(count),
  };
  // Native satellite remapping writes every pixel and class itself. Retain
  // the ordinary sampling path for observations with a separate day index.
  if (blank && !days) return { ...metadata, delivered, rgba: new Uint8ClampedArray(count * 4), classes, days };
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
  if (!classes && !days && !lost) return { ...metadata, delivered, rgba, classes, days };
  // Clipping compacts the list of dates. A day missing from every
  // comparison center can still belong to one of the original samples.
  const remap = lost && days && item.days &&
    Uint8Array.from([0, ...item.days.labels.map(day => days.labels.indexOf(day) + 1)]);
  let start = 0;
  for (let row = 0; row < rows; row++) {
    const offset = y[row] * width;
    // Several output rows may use the same delivered row.
    if (lost) while (start < lost.index.length && lost.index[start] < offset) start++;
    let k = start;
    for (let col = 0; col < columns; col++) {
      const j = row * columns + col,
        i = offset + x[col];
      if (classes) classes[j] = item.classes![i];
      if (days) {
        const code = item.days!.index[i];
        days.index[j] = remap ? remap[code] : code;
      }
      if (!lost) continue;
      while (k < lost.index.length && lost.index[k] < i) k++;
      if (lost.index[k] !== i) continue;
      for (let c=0; c<3; c++) rgba[j*4+c] = lost.rgbDay[k*4+c];
      rgba[j*4+3] = 255;
      if (days) days.index[j] = lost.rgbDay[k*4+3];
    }
  }
  return { ...metadata, delivered, rgba, classes, days };
}
