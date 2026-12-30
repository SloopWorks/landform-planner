import { boundedRasterWindow, openCrop, pixelIndex } from "../global-terrain.mjs";
import { workSlice } from "./cover-work.ts";
import { expireSiteSession, siteRetryAt } from "./site-request.ts";
import type { Frame, Grid, XY } from "./types.ts";

const soilURL = "/api/remote/hihydro";
const feetPerMetre = 1 / 0.3048;
const earthHalfWidth = Math.PI * 6378137;
const classCodes = new Set([10, 20, 30, 40, 50, 60, 70, 80, 90, 95, 100]);
const layers = {
  worldcover: { metres: 10, maxSide: 320, requests: 12 },
  canopy: { metres: 1, maxSide: 480, requests: 24 },
  soil: { metres: 250, maxSide: 63, requests: 10 },
};
type Layer = keyof typeof layers;
type Crop = NonNullable<Awaited<ReturnType<typeof openCrop>>>;

export function webMercatorUnit(lon: number, lat: number): XY {
  return [(lon + 180) / 360, (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2];
}

function worldTile(lon: number, lat: number) {
  const west = 3 * Math.floor(lon / 3),
    south = 3 * Math.floor(lat / 3);
  return (
    (south < 0 ? "S" : "N") +
    String(Math.abs(south)).padStart(2, "0") +
    (west < 0 ? "W" : "E") +
    String(Math.abs(west)).padStart(3, "0")
  );
}

// WRI publishes one 32,768 × 32,768 pixel COG per zoom-10 quadkey.
function quadkey(u: number, v: number) {
  const x = Math.floor(u * 1024),
    y = Math.floor(v * 1024);
  let key = "";
  for (let bit = 9; bit >= 0; bit--) key += ((x >> bit) & 1) + 2 * ((y >> bit) & 1);
  return key;
}

/** CHMv2 has internal 1-bit validity masks, including on its overview levels.
 * A zero-height prediction must be distinguished from a masked-out cell. */
async function readCanopyMask({ grid, tiff, crop }: Crop, signal: AbortSignal) {
  const count = await tiff.getImageCount();
  for (let level = 1; level < count; level++) {
    signal.throwIfAborted();
    const image = await tiff.getImage(level);
    if (
      !(Number(image.fileDirectory.getValue("NewSubfileType")) & 4) ||
      image.getWidth() !== grid.cols ||
      image.getHeight() !== grid.rows
    )
      continue;
    if (image.getBitsPerSample() !== 1 || image.getTileWidth() > 1024 || image.getTileHeight() > 1024)
      throw new Error("Unexpected canopy validity mask.");
    return image.readRasters({ window: crop.window, samples: [0], interleave: true, signal });
  }
  throw new Error("Canopy height tile is missing its validity mask.");
}

function outputGrid(frame: Frame, layer: Layer): Grid {
  const { left, top, width, height } = frame;
  const { metres, maxSide } = layers[layer];
  if (
    ![left, top, width, height].every(Number.isFinite) ||
    width <= 0 ||
    height <= 0 ||
    Math.max(width, height) > 400_000
  )
    throw new Error("Outside supported raster extent.");
  const pitch = Math.max(metres * feetPerMetre, width / maxSide, height / maxSide);
  const columns = Math.min(maxSide, Math.ceil(width / pitch)),
    rows = Math.min(maxSide, Math.ceil(height / pitch));
  const values =
    layer === "canopy" ? new Float32Array(columns * rows).fill(NaN) : new Uint8Array(columns * rows);
  return { left, top, width, height, columns, rows, values };
}

async function groupByTile(layer: Layer, frame: Frame, grid: Grid, signal: AbortSignal) {
  const positions = new Float64Array(grid.columns * grid.rows * 2);
  const tiles = new Map<string, number[]>();
  const check = workSlice(signal);
  for (let row = 0; row < grid.rows; row++) {
    const wait = check();
    if (wait) await wait;
    const y = grid.top + ((row + 0.5) * grid.height) / grid.rows;
    for (let col = 0; col < grid.columns; col++) {
      const index = row * grid.columns + col;
      const [longitude, lat] = frame.toGeo(grid.left + ((col + 0.5) * grid.width) / grid.columns, y);
      if (!Number.isFinite(longitude) || !Number.isFinite(lat) || Math.abs(lat) >= 90) continue;
      const lon = ((((longitude + 180) % 360) + 360) % 360) - 180;
      let path: string;
      if (layer === "canopy") {
        const [u, v] = webMercatorUnit(lon, lat);
        if (v < 0 || v >= 1) continue;
        path = "/api/cover/canopy/" + quadkey(u, v);
        positions[index * 2] = (u * 2 - 1) * earthHalfWidth;
        positions[index * 2 + 1] = (1 - v * 2) * earthHalfWidth;
      } else {
        path = layer === "worldcover" ? "/api/cover/worldcover/" + worldTile(lon, lat) : soilURL;
        positions[index * 2] = lon;
        positions[index * 2 + 1] = lat;
      }
      let cells = tiles.get(path);
      if (!cells) {
        if (tiles.size >= 12) throw new Error("Study requires too many cover tiles.");
        cells = [];
        tiles.set(path, cells);
      }
      cells.push(index);
    }
  }
  return { positions, tiles };
}

function validValue(layer: Layer, value: number) {
  if (layer === "worldcover") return classCodes.has(value);
  if (layer === "soil") return value >= 1 && value <= 4;
  return value >= 0 && value < 150;
}

// Keep each provider's stop across attempts, even if Retry interrupts
// the current read before it can commit a partially decoded layer.
export interface CoverAccess {
  refusal?: Error;
  retryAt?: number;
}

interface PartialRaster {
  frame: Frame;
  layer: Layer;
  grid: Grid;
  completed: Set<string>;
  good: number;
  retryAt?: number;
}

/** Project into the same local feet as the ground mesh. Nearest samples keep
 * categorical classes intact. The fraction is for the rectangular frame. */
export async function readCoverRaster(
  layer: Layer,
  frame: Frame,
  signal: AbortSignal,
  previous?: PartialRaster,
  access: CoverAccess = {},
): Promise<{ grid: Grid; coverage: number; retry?: PartialRaster }> {
  signal.throwIfAborted();
  if (access.refusal) throw access.refusal;
  if (previous && (previous.frame !== frame || previous.layer !== layer)) throw Error("Cover study changed.");
  // Write retries into a new grid. Existing views and derived coverage still
  // reference the previous array until the entire attempt is committed.
  const grid = previous
    ? { ...previous.grid, values: previous.grid.values.slice() }
    : outputGrid(frame, layer);
  const completed = new Set(previous?.completed);
  const { positions, tiles } = await groupByTile(layer, frame, grid, signal);
  const budget: {
    remaining: number;
    requests: number;
    stopped?: Error;
    access: CoverAccess;
    onSessionExpired: () => void;
  } = {
    access,
    remaining: 12 * 1024 * 1024,
    requests: layers[layer].requests,
    onSessionExpired: () => expireSiteSession(signal),
  };
  let good = previous?.good ?? 0;
  for (const [path, indices] of tiles) {
    if (completed.has(path)) continue;
    if (budget.requests <= 0 || budget.stopped || access.refusal || signal.aborted) break;
    try {
      const match = await openCrop(path, positions, indices, budget, signal);
      if (!match) {
        completed.add(path);
        continue;
      }
      const { grid: source, crop } = match;
      if (layer === "canopy" ? source.epsg !== 3857 : source.geographic !== 4326 || source.epsg > 0) continue;
      if (
        source.image.getSamplesPerPixel() !== 1 ||
        source.image.getBitsPerSample() !== 8 ||
        !boundedRasterWindow(source.image, crop.window)
      )
        continue;
      const mask = layer === "canopy" ? await readCanopyMask(match, signal) : null;
      const samples = await source.image.readRasters({
        window: crop.window,
        samples: [0],
        interleave: true,
        signal,
      });
      signal.throwIfAborted();
      for (const i of indices) {
        const k = pixelIndex(source, crop, positions, i);
        if (k < 0 || (mask && !mask[k])) continue;
        const value = samples[k];
        if (value === source.missing || !validValue(layer, value)) continue;
        grid.values[i] = layer === "canopy" ? value * feetPerMetre : value;
        good++;
      }
      completed.add(path);
    } catch (error) {
      // Coastal tiles absent from the catalog and masked pixels are genuine
      // coverage gaps. A failed transfer remains eligible for manual retry.
      if (error instanceof Error && "code" in error && error.code === "raster-missing") completed.add(path);
    }
  }
  if (signal.aborted && signal.reason?.name !== "TimeoutError") signal.throwIfAborted();
  if (!good && !previous && !completed.size && budget.stopped) throw budget.stopped;
  if (!good && layer === "soil") throw new Error("No valid soil samples.");
  const retryAt = siteRetryAt(budget.stopped);
  const retry =
    !access.refusal && completed.size < tiles.size ? { frame, layer, grid, completed, good, retryAt } : undefined;
  return { grid, coverage: good / grid.values.length, retry };
}
