import { workSlice } from "./cover-work.ts";
import { validAerialSample } from "./imagery-sampling.ts";
import { seededRandom, type Samples } from "./inference-forest.ts";
import type { Evidence, Edits, Kind } from "./model.ts";
import type { Grid, Ring } from "./types.ts";

const codes = [10, 30, 40, 50, 80];
const patchLabels: Record<Kind, number> = {
  trees: 10,
  grass: 30,
  crop: 40,
  paved: 50,
  parking: 50,
  building: 50,
  road: 50,
  water: 80,
  avoid: 0,
  unknown: 0,
};

export type Frame = Omit<Grid, "values">;

// Scan-convert cell centers with the even-odd rule (including islands).
// A road axis does not establish a width or a material, so only polygons
// supply labels. Drawing precedence is the same as on the map.
export function stamp(grid: Frame, mask: Uint8Array, rings: Ring[], code: number) {
  const { columns, rows, left, top, width, height } = grid;
  const cuts: number[][] = Array.from({ length: rows }, () => []);
  const row = (y: number) => Math.max(0, Math.min(rows, Math.ceil(((y - top) * rows) / height - 0.5)));
  const col = (x: number) =>
    Math.max(0, Math.min(columns, Math.ceil(((x - left) * columns) / width - 0.5)));
  for (const ring of rings) {
    for (let k = 0, last = ring.length - 1; k < ring.length; last = k++) {
      const [x, y] = ring[last],
        [xx, yy] = ring[k];
      const end = row(Math.max(y, yy));
      for (let j = row(Math.min(y, yy)); j < end; j++) {
        const t = (top + ((j + 0.5) * height) / rows - y) / (yy - y);
        cuts[j].push(x + t * (xx - x));
      }
    }
  }
  cuts.forEach((line, j) => {
    line.sort((a, b) => a - b);
    for (let i = 1; i < line.length; i += 2) {
      mask.fill(code, j * columns + col(line[i - 1]), j * columns + col(line[i]));
    }
  });
}

function interior(frame: Frame, raster: Grid["values"], i: number) {
  const { columns } = frame;
  return (
    i % columns > 0 &&
    i % columns < columns - 1 &&
    raster[i] === raster[i - 1] &&
    raster[i] === raster[i + 1] &&
    raster[i] === raster[i - columns] &&
    raster[i] === raster[i + columns]
  );
}

interface Pool {
  code: number;
  drawn: number[];
  mapped: number[];
  coarse: number[];
}

export async function labelMask(frame: Frame, data: Evidence, edits: Edits, signal: AbortSignal) {
  const check = workSlice(signal);
  const mask = new Uint8Array(frame.columns * frame.rows);
  const { cover } = data;
  for (const [code, polygons] of [
    [50, cover.parking ?? []],
    [80, cover.water ?? []],
    [50, cover.buildings.map((b) => b.rings)],
  ] as const) {
    for (const rings of polygons) {
      const wait = check();
      if (wait) await wait;
      stamp(frame, mask, rings, code);
    }
  }
  for (const patch of data.examples) stamp(frame, mask, [patch.ring], patchLabels[patch.kind]);
  // The 100 offset identifies user labels. Marking a patch unknown
  // suppresses older labels, while a planning exclusion changes none.
  for (const patch of edits.patches) {
    const wait = check();
    if (wait) await wait;
    if (patch.kind !== "avoid") stamp(frame, mask, [patch.ring], 100 + patchLabels[patch.kind]);
  }
  return mask;
}

async function labelPools(
  frame: Frame,
  valid: Uint8Array,
  data: Evidence,
  edits: Edits,
  signal: AbortSignal,
) {
  const { columns, rows, left, top, width, height } = frame;
  const check = workSlice(signal);
  const mask = await labelMask(frame, data, edits, signal);
  const { cover } = data;
  const pools = new Map<number, Pool>(
    codes.map((code) => [code, { code, drawn: [], mapped: [], coarse: [] }]),
  );
  for (let i = 0; i < valid.length; i++) {
    if (!valid[i] || !mask[i] || !interior(frame, mask, i)) continue;
    pools.get(mask[i] % 100)?.[mask[i] >= 100 ? "drawn" : "mapped"].push(i);
  }

  // Take at most one sample per 10 m WorldCover cell. Adjacent cells must
  // agree, and the center must fall inside the site and outside finer maps.
  const coarse = cover.classes;
  if (coarse) {
    for (let j = 0; j < coarse.rows; j++) {
      const wait = check();
      if (wait) await wait;
      const y = coarse.top + ((j + 0.5) * coarse.height) / coarse.rows;
      const r = Math.floor(((y - top) * rows) / height);
      if (r < 0 || r >= rows) continue;
      for (let k = 0; k < coarse.columns; k++) {
        const index = j * coarse.columns + k;
        const pool = pools.get(coarse.values[index]);
        if (!pool || !interior(coarse, coarse.values, index)) continue;
        const x = coarse.left + ((k + 0.5) * coarse.width) / coarse.columns;
        const col = Math.floor(((x - left) * columns) / width);
        const i = r * columns + col;
        if (col < 0 || col >= columns || !valid[i] || mask[i]) continue;
        pool.coarse.push(i);
        mask[i] = pool.code;
      }
    }
  }
  return [...pools.values()];
}

const minimum = 12;
const limit = 320;

function partition(pools: Pool[], frame: Frame, gap: number, reserve: boolean) {
  const random = seededRandom();
  const train: Samples[] = [],
    test: Samples[] = [];
  // Fine traces contain many more pixels per unit area than WorldCover.
  // Score at most one label per neighborhood, whatever supplied it.
  const compared = new Set<number>();
  const block = Math.max(3 * gap, Math.ceil(Math.max(frame.columns, frame.rows) / 7));
  for (const { code, drawn, mapped, coarse } of pools) {
    const pixels: number[] = [],
      held: number[] = [];
    const candidates: number[][] = [];
    // Reserve scattered blocks, scoring just their cores to keep the texture
    // windows of training and comparison pixels spatially separated.
    for (const source of [drawn, mapped, coarse]) {
      const order = [...source],
        fitting: number[] = [];
      while (order.length) {
        const k = Math.floor(random() * order.length);
        const i = order[k];
        order[k] = order[order.length - 1];
        order.pop();
        const x = i % frame.columns,
          y = Math.floor(i / frame.columns);
        if (reserve && (Math.floor(x / block) + 2 * Math.floor(y / block)) % 5 === 0) {
          const key = Math.floor(x / gap) + frame.columns * Math.floor(y / gap);
          if (
            !compared.has(key) &&
            Math.min(x % block, y % block) >= gap &&
            Math.max(x % block, y % block) < block - gap
          ) {
            held.push(i);
            compared.add(key);
          }
        } else if (fitting.length < limit) fitting.push(i);
      }
      candidates.push(fitting);
    }
    // Share the per-class budget between local edits, mapped polygons and
    // distant representative cells. A large patch cannot crowd out a source.
    for (let j = 0; pixels.length < limit; j++) {
      const before = pixels.length;
      for (const source of candidates) {
        if (j < source.length && pixels.length < limit) pixels.push(source[j]);
      }
      if (pixels.length === before) break;
    }
    if (pixels.length >= minimum) {
      train.push({ code, pixels });
      if (held.length) test.push({ code, pixels: held });
    }
  }
  return { train, test };
}

// Use one support mask for numbered centers, nearby texture and both
// training paths. Keep the decoded bytes and the full outline area intact.
export function modelMask(frame: Frame, boundary: Ring, rgba: Uint8ClampedArray, naip: boolean) {
  const valid = new Uint8Array(frame.columns * frame.rows);
  stamp(frame, valid, [boundary], 1);
  let total = 0;
  for (let i = 0; i < valid.length; i++) {
    total += valid[i];
    if (naip ? !validAerialSample(rgba, 4 * i) : rgba[4 * i + 3] !== 255) valid[i] = 0;
  }
  return { valid, total };
}

export async function samples(
  frame: Frame,
  boundary: Ring,
  rgba: Uint8ClampedArray,
  data: Evidence,
  edits: Edits,
  signal: AbortSignal,
  naip = false,
) {
  const { valid, total } = modelMask(frame, boundary, rgba, naip);
  const pools = await labelPools(frame, valid, data, edits, signal);
  const available = pools.filter((p) => p.drawn.length + p.mapped.length + p.coarse.length >= minimum);
  if (available.length < 2)
    throw new Error(
      "Draw larger examples of at least two cover types over visible imagery, then try again.",
    );
  const { classes } = data.cover;
  const gap = classes
    ? Math.max(
        6,
        Math.ceil(((classes.width / classes.columns) * frame.columns) / frame.width),
        Math.ceil(((classes.height / classes.rows) * frame.rows) / frame.height),
      )
    : 6;
  let split = partition(available, frame, gap, true);
  if (
    split.train.length !== available.length ||
    split.test.length < 2 ||
    split.test.reduce((n, g) => n + g.pixels.length, 0) < 24
  ) {
    split = partition(available, frame, gap, false);
  }
  return { valid, total, ...split };
}
