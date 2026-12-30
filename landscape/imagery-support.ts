// Live observations keep the native classification window and the missing
// colour bits of the level actually read. Neither a resized display pixel nor
// a later failed range request can establish support in an adjacent cell.
type Raster = {
  grid: { cx: number; cy: number; sx: number; sy: number; missing: number | null };
  crop: { window: number[]; width: number; height: number };
};

function extent({ grid, crop }: Raster) {
  const { cx, cy, sx, sy } = grid;
  return {
    west: cx + (crop.window[0] - .5) * sx,
    north: cy + (crop.window[1] - .5) * sy,
    dx: sx, dy: -sy, columns: crop.width, rows: crop.height,
  };
}

type Extent = ReturnType<typeof extent>;
export type SatelliteSupport = {
  mask: Extent;
  color: Extent;
  uniform: number;
  classes?: Uint8Array;
  gaps?: Uint8Array;
  // Native TCI observations underneath a reduced colour plane.
  nativeColor?: Extent & { bits: Uint8Array; modelReaders?: AbortController };
  border?: Uint8Array;
  changed?: boolean;
};

export function validColor(rgb: Uint8Array, offset: number, missing: number | null) {
  const r = rgb[offset], g = rgb[offset + 1], b = rgb[offset + 2];
  return r > 0 && g > 0 && b > 0 && r !== missing && g !== missing && b !== missing;
}

// An offset half-cell at the study boundary can be present in the decoded
// source but have no representative in the overview. Index the four edges
// only. Reading the border still requires the same class and colour checks.
export function borderIndex(grid: Extent, i: number) {
  const {columns, rows} = grid;
  const x = i % columns, y = Math.floor(i / columns);
  if (y === 0) return x;
  if (y === rows - 1) return columns + x;
  if (x === 0) return columns * 2 + y;
  if (x === columns - 1) return columns * 2 + rows + y;
  return -1;
}

export function nativeSupport(mask: Raster, flags: Uint8Array, photo: Raster, rgb: Uint8Array,
  keepBorder: boolean, reduced: boolean): SatelliteSupport {
  const normalize = (v: number) => v === mask.grid.missing ? 0 : v;
  const support: SatelliteSupport = {
    mask: extent(mask), color: extent(photo), uniform: normalize(flags[0]),
  };
  // A homogeneous window needs no second pixel array. Copy only the cropped
  // codes, never a reference to a TIFF directory or a decompressed tile.
  if (flags.some(v => normalize(v) !== support.uniform))
    support.classes = Uint8Array.from(flags, normalize);
  // Four 10 m cells fit under a 20 m mask cell. Two bits per cell
  // distinguish unobserved, missing and valid, at a fixed cost per study.
  if (reduced) {
    const { west, north, dx, dy, columns, rows } = support.mask;
    support.nativeColor = {
      west, north, dx: dx / 2, dy: dy / 2, columns: columns * 2, rows: rows * 2,
      bits: new Uint8Array(columns * rows),
    };
  }
  if (keepBorder) support.border = new Uint8Array(6 * (support.color.columns + support.color.rows));
  for (let i = 0; i < rgb.length / 3; i++) {
    if (validColor(rgb, 3 * i, photo.grid.missing)) {
      if (support.border) {
        const edge = borderIndex(support.color, i);
        if (edge >= 0) support.border.set(rgb.subarray(3*i, 3*i+3), 3*edge);
      }
      continue;
    }
    support.gaps ??= new Uint8Array(Math.ceil(rgb.length / 24));
    support.gaps[i >> 3] |= 1 << (i & 7);
  }
  return support;
}

export function sameBytes(a?: Uint8Array | Uint8ClampedArray, b?: Uint8Array | Uint8ClampedArray) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// A recheck can reuse already charged masks only with identical native
// grids, quality, missing color cells and boundary samples. Reuse the
// older object's learned native gaps when the same overview returns.
export function sameSupport(a?: SatelliteSupport | null, b?: SatelliteSupport | null) {
  if (a?.changed || b?.changed) return false;
  if (a === b) return true;
  return !!a && !!b && a.uniform === b.uniform && !!a.nativeColor === !!b.nativeColor &&
    JSON.stringify([a.mask,a.color]) === JSON.stringify([b.mask,b.color]) &&
    sameBytes(a.classes,b.classes) && sameBytes(a.gaps,b.gaps) && sameBytes(a.border,b.border);
}

export function supportBytes(support?: SatelliteSupport | null) {
  return (support?.classes?.byteLength ?? 0) + (support?.gaps?.byteLength ?? 0) +
    (support?.nativeColor?.bits.byteLength ?? 0) + (support?.border?.byteLength ?? 0);
}

export function cell(grid: Extent, east: number, north: number) {
  const x = Math.floor((east - grid.west) / grid.dx);
  const y = Math.floor((grid.north - north) / grid.dy);
  return x >= 0 && x < grid.columns && y >= 0 && y < grid.rows ? y * grid.columns + x : -1;
}

export function nativeClass(support: SatelliteSupport, x: number, y: number) {
  const i = cell(support.mask, x, y);
  return i < 0 ? 255 : support.classes?.[i] ?? support.uniform;
}

// The first native read establishes validity even if a 20 m overview
// beneath it looks different. A second native read must agree.
export function nativeColorConflict(grid: NonNullable<SatelliteSupport["nativeColor"]>,
  x: number, y: number, valid: boolean) {
  const i = cell(grid, x, y);
  if (i < 0) return false;
  const shift = 2 * (i & 3);
  const seen = (grid.bits[i >> 2] >> shift) & 3;
  const state = valid ? 2 : 1;
  if (seen) return seen !== state;
  grid.bits[i >> 2] |= state << shift;
  // A newly excluded cell can invalidate a model without contradicting
  // the reduced picture. Readers of the updated mask get a fresh signal.
  if (!valid && grid.modelReaders) {
    const readers = grid.modelReaders;
    grid.modelReaders = undefined;
    readers.abort();
  }
  return false;
}

// A later overview or cached fallback cannot fill a known native hole.
// The original overview remains an observation at its own sampling.
export function knownNativeGap(support: SatelliteSupport, x: number, y: number) {
  const grid = support.nativeColor;
  if (grid) {
    const i = cell(grid, x, y);
    return i >= 0 && !!(grid.bits[i >> 2] & (1 << (2 * (i & 3))));
  }
  const i = cell(support.color, x, y);
  return i >= 0 && !hasColor(support, i);
}

export function hasColor(support: SatelliteSupport, i: number) {
  return i >= 0 && (!support.gaps || !(support.gaps[i >> 3] & (1 << (i & 7))));
}
