import { intersectsImagery, type Footprint } from "../shared/evidence/imagery-grid.ts";
import { readImageryCatalog, type ImageryFrame } from "../shared/providers/imagery-contract.ts";
import { imagerySource } from "../shared/sources/imagery.ts";
import { workSlice } from "./cover-work.ts";
import { decodeDisplay } from "./imagery-tiff.ts";
import type { AerialRead, ExposureDays, ImageryObservation } from "./imagery-types.ts";
import { containsFrame, sampling } from "./imagery-window.ts";
import { scanline } from "./terrain-model.ts";

const invalid = () => Error("Unsupported aerial image or registration.");

function validated(read: AerialRead) {
  const { delivery } = read;
  const source = imagerySource(delivery);
  if (source?.operation !== "display" || read.exposures.length > 64) throw invalid();
  // A zoom crop shares its parent catalog, including exposures of adjacent tiles.
  const local =
    source.region === "nc"
      ? read.exposures.filter(
          (e) => +e.date.slice(0, 4) === read.item.year && intersectsImagery(read.frame, e.rings),
        )
      : read.exposures;
  const {
    frame,
    items: [item],
    exposures,
  } = readImageryCatalog(
    { version: 1, delivery, frame: read.frame, items: [read.item], exposures: local, limited: false },
    delivery,
    read.frame,
  );
  // A crop may miss every polygon in a known flight map. An unknown
  // day there must not become a release interval for ranking or filtering.
  const hasExposures = read.exposures.some(e => +e.date.slice(0, 4) === item.year);
  return { source, frame, item, exposures, hasExposures };
}

// Merge crossings before pairing to retain disjoint parts, holes and islands
// regardless of winding. Compare projected centers directly at shared edges.
function scanGrid(grid: ImageryFrame) {
  const { west, east, north, south, columns, rows } = grid;
  const dx = (east - west) / columns,
    dy = (north - south) / rows;
  function column(x: number) {
    if (x <= west) return 0;
    if (x >= east) return columns;
    const i = Math.floor((x - west) / dx);
    return west + (i + 0.5) * dx < x ? i + 1 : i;
  }
  function spans(row: number, rings: Footprint, visit: (start: number, end: number) => void) {
    const y = north - (row + 0.5) * dy;
    const cuts =
      rings.length === 1
        ? scanline(rings[0], y)
        : rings.flatMap((ring) => scanline(ring, y)).sort((a, b) => a - b);
    if (cuts.length % 2) throw invalid();
    for (let i = 0; i < cuts.length; i += 2) {
      const start = column(cuts[i]),
        end = column(cuts[i + 1]);
      if (start < end) visit(row * columns + start, row * columns + end);
    }
  }

  function outside(row: number, rings: Footprint, clear: (start: number, end: number) => void) {
    let cursor = row * columns;
    spans(row, rings, (start, end) => {
      if (cursor < start) clear(cursor, start);
      cursor = end;
    });
    if (cursor < (row + 1) * columns) clear(cursor, (row + 1) * columns);
  }
  return { spans, outside };
}

// The initial PNG can have a different number of cells than the later TIFF
// request. Test both its original centers and the comparison grid's centers.
export function outsideFootprints(
  grid: ImageryFrame, footprints: Footprint[], clear: (start: number, end: number) => void,
) {
  const { outside, spans } = scanGrid(grid);
  if (footprints.length === 1) {
    for (let row = 0; row < grid.rows; row++) outside(row, footprints[0], clear);
    return;
  }
  // Rings within a tile use parity. Across tiles use a union, since two
  // overlapping flights still cover the overlap. Retain just one row.
  const covered = new Uint8Array(grid.columns);
  for (let row = 0; row < grid.rows; row++) {
    covered.fill(0);
    const offset = row * grid.columns;
    for (const rings of footprints)
      spans(row, rings, (start, end) => covered.fill(1, start - offset, end - offset));
    for (let x = 0; x < covered.length;) {
      if (covered[x]) { x++; continue; }
      const start = x;
      while (x < covered.length && !covered[x]) x++;
      clear(offset + start, offset + x);
    }
  }
}

function maskRows(
  grid: ImageryFrame,
  { item, exposures, hasExposures }: ReturnType<typeof validated>,
  rgba: Uint8ClampedArray,
  previous?: ExposureDays,
) {
  const { west, east, north, south, columns, rows } = grid;
  const { spans, outside } = scanGrid(grid);
  const clear = (start: number, end: number) => rgba.fill(0, start * 4, end * 4);
  const labels = [...new Set(exposures.map((e) => e.date))].sort();
  // Cached coordinates can lose a day but never acquire one. Keep the
  // unknown-day plane even if all exposure bounds miss this smaller crop.
  const lines = previous && !previous.labels.length ? [] : exposures
    .filter(({ rings }) => rings.some(ring =>
      ring.some(([x]) => x > west) && ring.some(([x]) => x < east) &&
      ring.some(([, y]) => y > south) && ring.some(([, y]) => y < north)))
    .map((e) => ({ rings: e.rings, code: labels.indexOf(e.date) + 1 }));
  const index = hasExposures || previous ? new Uint8Array(columns * rows) : undefined;
  const seen = new Uint8Array(256);
  // Record changes at span edges. Even 64 overlapping exposures take one
  // pass across the row. All counts, codes and their products fit in 32 bits.
  const counts = new Int32Array(columns + 1);
  const sums = new Int32Array(columns + 1);
  const squares = new Int32Array(columns + 1);
  function mask(row: number) {
    const offset = row * columns;
    outside(row, item.rings, clear);
    if (!index || !lines.length) return;
    counts.fill(0);
    sums.fill(0);
    squares.fill(0);
    for (const { rings, code } of lines) {
      spans(row, rings, (start, end) => {
        counts[start - offset]++;
        counts[end - offset]--;
        sums[start - offset] += code;
        sums[end - offset] -= code;
        squares[start - offset] += code * code;
        squares[end - offset] -= code * code;
      });
    }
    let count = 0, sum = 0, squareSum = 0;
    for (let col = 0; col < columns; col++) {
      const i = offset + col;
      count += counts[col];
      sum += sums[col];
      squareSum += squares[col];
      // Zero variance means every covering exposure has the same day.
      // A conflicting day stays unknown, even after a third match.
      if (!count || !rgba[i * 4 + 3] || count * squareSum !== sum * sum) continue;
      const code = sum / count;
      if (previous && previous.labels[previous.index[i] - 1] !== labels[code - 1]) continue;
      index[i] = code;
      seen[code] = 1;
    }
  }
  function days() {
    if (!index) return undefined;
    if (!lines.length) return { labels: [], index };
    const used = labels.filter((_, i) => seen[i + 1]);
    const remap = new Uint8Array(256);
    labels.forEach((date, i) => {
      remap[i + 1] = used.indexOf(date) + 1;
    });
    for (let i = 0; i < index.length; i++) index[i] = remap[index[i]];
    return { labels: used, index };
  }
  return { mask, days };
}

async function maskWindow(
  masks: ReturnType<typeof maskRows>,
  rows: number,
  pause: ReturnType<typeof workSlice>,
) {
  for (let row = 0; row < rows; row++) {
    if (!(row % 16)) await pause();
    masks.mask(row);
  }
}

// A NAIP quarter quad can contain several exposure days. The tile's
// catalog date groups related files but cannot date the ground at a point.
export function naipTiming(id: string | undefined, date: string | null) {
  return {
    date: null,
    recordDate: date ?? undefined,
    collection: id && date ? id + ":" + date : id,
  };
}

// Exposure polygons are independent of the primary tile revision. Each
// distinct reviewed map must confirm the same day at the actual centre.
// The previous-code check also vetoes a newly claimed day in an old gap.
async function confirmDays(
  read: AerialRead, grid: ImageryFrame, rgba: Uint8ClampedArray, days: ExposureDays | undefined,
  pause: ReturnType<typeof workSlice>,
) {
  for (const exposures of read.confirmations ?? []) {
    if (!days?.labels.length) break;
    const masks = maskRows(grid, validated({...read, exposures}), rgba, days);
    await maskWindow(masks, grid.rows, pause);
    days = masks.days();
  }
  return days;
}

export async function decodeAerial(
  data: ArrayBuffer,
  read: AerialRead,
  signal: AbortSignal,
): Promise<ImageryObservation> {
  signal.throwIfAborted();
  const pin = validated(read);
  const { source, frame, item } = pin;
  const { rgba, epoch } = await decodeDisplay(data, frame, item.native, signal, source.channelFill);
  signal.throwIfAborted();
  const masks = maskRows(frame, pin, rgba);
  const pause = workSlice(signal);
  await maskWindow(masks, frame.rows, pause);
  const days = await confirmDays(read, frame, rgba, masks.days(), pause);
  const annual = source.region === "nc" || source.region === "in";
  signal.throwIfAborted();
  return {
    id: source.id + ":" + item.id,
    ...(source.product === "usda-naip"
      ? naipTiming(source.id, item.date)
      : { collection: source.id, date: item.date }),
    label: source.label,
    credit: source.region === "ky"
      ? source.credit + " · accessed " + new Date().toISOString().slice(0, 10)
      : source.credit,
    product: "aerial",
    registration: "grid",
    epoch,
    native: item.native,
    delivered: sampling(frame),
    season: source.season,
    start: annual ? item.year + "-01-01" : (source.start ?? undefined),
    end: annual ? item.year + "-12-31" : (source.end ?? undefined),
    days,
    rgba,
  };
}

// Apply to the fresh output of mapPlane. A copied center can straddle a
// footprint or exposure boundary. It cannot create coverage or a new day.
function mappedMasks(
  item: ImageryObservation,
  read: AerialRead,
  grid: ImageryFrame,
  subset: boolean,
) {
  const { frame } = read;
  const count = grid.columns * grid.rows;
  if (
    item.product !== "aerial" ||
    item.id !== read.delivery + ":" + read.item.id ||
    !containsFrame(frame, grid) ||
    (!subset && (grid.west !== frame.west || grid.east !== frame.east ||
      grid.north !== frame.north || grid.south !== frame.south)) ||
    ![grid.columns, grid.rows].every((n) => Number.isInteger(n) && n > 0 && n <= 1024) ||
    item.rgba.length !== count * 4 ||
    (item.days && item.days.index.length !== count)
  )
    throw invalid();
  if (!subset && grid.columns === frame.columns && grid.rows === frame.rows) return;
  return maskRows(grid, validated(read), item.rgba, item.days);
}

export function clipAerial(
  item: ImageryObservation,
  read: AerialRead,
  grid: ImageryFrame,
  subset = false,
): ImageryObservation {
  const masks = mappedMasks(item, read, grid, subset);
  if (!masks) return item;
  for (let row = 0; row < grid.rows; row++) masks.mask(row);
  return { ...item, days: item.days && masks.days() };
}

export async function clipAerialWindow(
  item: ImageryObservation,
  read: AerialRead,
  grid: ImageryFrame,
  pause: ReturnType<typeof workSlice>,
  subset = false,
): Promise<ImageryObservation> {
  const masks = mappedMasks(item, read, grid, subset);
  if (!masks) return item;
  await maskWindow(masks, grid.rows, pause);
  const days = await confirmDays(read, grid, item.rgba, item.days && masks.days(), pause);
  return { ...item, days };
}
