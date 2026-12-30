import { fromArrayBuffer } from "geotiff";
import { boundedRasterWindow, openCrop, pixelIndex } from "../global-terrain.mjs";
import { controlledFetch, providerError } from "../shared/evidence/transport.ts";
import { sceneDate } from "../shared/evidence/hls.ts";
import { hlsVisualFallback } from "../shared/evidence/hls-grid.ts";
import { validateGeographicGrid } from "../shared/evidence/imagery-grid.ts";
import { readAnnualProof } from "../shared/evidence/annual.ts";
import { hlsIndices } from "./atlas-hls.ts";
import { nativeRaster } from "./atlas-hls-raster.ts";
import { checkDirectory } from "./private-ortho-input.ts";
import { inRing } from "./model.ts";
import { scanline } from "./terrain-model.ts";
import type { Frame, XY } from "./types.ts";
import type { AtlasGrid } from "../shared/providers/atlas-contract.ts";

export const cropRoot = "/api/atlas/crops/";
export function envelope(frame: Frame) {
  const corners = [0, 1].flatMap((dx) =>
    [0, 1].map((dy) => frame.toGeo(frame.left + dx * frame.width, frame.top + dy * frame.height)),
  );
  const x = corners.map((c) => c[0]),
    y = corners.map((c) => c[1]);
  const box = [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)];
  if (!box.every(Number.isFinite) || box[2] - box[0] > 0.5 || box[3] - box[1] > 0.35)
    throw Error("Choose a smaller study for this map.");
  return box.map((n) => n.toFixed(8)).join(",");
}

export function layout(frame: Frame, metres: number) {
  const { left, top, width, height, boundary } = frame;
  if (
    ![left, top, width, height].every(Number.isFinite) ||
    width <= 0 ||
    height <= 0 ||
    !Number.isFinite(metres) ||
    metres <= 0 ||
    boundary.length < 3 ||
    boundary.length > 4096 ||
    boundary.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))
  )
    throw Error("Unexpected study bounds.");
  const pitch = Math.max(metres / 0.3048, width / 160, height / 160);
  const columns = Math.max(1, Math.round(width / pitch)),
    rows = Math.max(1, Math.round(height / pitch));
  const positions = new Float64Array(columns * rows * 2).fill(NaN);
  const indices: number[] = [];
  for (let row = 0; row < rows; row++) {
    const y = top + ((row + 0.5) * height) / rows;
    const cuts = scanline(boundary, y);
    let cursor = 0;
    for (let col = 0; col < columns; col++) {
      const x = left + ((col + 0.5) * width) / columns;
      // Match inRing exactly, counting only intersections strictly east of the center.
      while (cursor < cuts.length && cuts[cursor] <= x) cursor++;
      if (!((cuts.length - cursor) % 2)) continue;
      const p = frame.toGeo(x, y);
      if (!p.every(Number.isFinite)) throw Error("Invalid map projection.");
      const i = row * columns + col;
      positions.set(p, i * 2);
      indices.push(i);
    }
  }
  if (!indices.length) throw Error("No cell centres inside this outline.");
  // A tap can fall in a different native pixel than its display cell center.
  // Keep the original outline and projection local to the sampling layout.
  const outline = boundary.map(([x, y]): XY => [x, y]);
  const project = frame.toGeo.bind(frame);
  function probeGeo(point: XY) {
    const [x, y] = point;
    if (!(x >= left && x < left + width && y >= top && y < top + height) || !inRing(point, outline)) return;
    return project(x, y);
  }
  return {
    positions,
    indices,
    probeGeo,
    bbox: envelope(frame),
    grid: { left, top, width, height, columns, rows },
  };
}
export type Layout = ReturnType<typeof layout>;

export async function request(path: string, bbox: string, signal: AbortSignal, deadline?: number) {
  const timeout = deadline === undefined ? 24000 : Math.min(24000, deadline - Date.now());
  if (timeout <= 0) throw Error("Request budget expired.");
  const response = await controlledFetch(cropRoot + path + "?bbox=" + bbox, { signal }, timeout, {
    priority: deadline !== undefined ? "background" : "visible",
  });
  if (!response.ok) throw providerError(response);
  return response;
}

// Fmask v2.0. Reject cloud, adjacent cloud, shadow, snow, water, fill,
// and high aerosol. Both S30 indices use narrow NIR (B8A).
export function indicesFor(
  red: number,
  nir: number,
  swir: number,
  mask: number,
  alpha: number,
  missing: number | null = null,
) {
  if (alpha === missing || mask === missing) return [null, null];
  const sample = (dn: number) => (dn === missing ? -9999 : dn);
  return hlsIndices(sample(red), sample(nir), sample(swir), -9999, mask, alpha)
    .slice(0, 2)
    .map((n) => (n === null ? null : Math.round(n * 1000) / 1000));
}

// A legacy route or a specifically unsupported projection can still supply
// a visual reference. A refused, malformed or unverifiable image cannot.
export async function hlsRaster(scene: string, plan: Layout, signal: AbortSignal) {
  const response = await controlledFetch(cropRoot + "hls-native/" + scene + "?bbox=" + plan.bbox, { signal });
  signal.throwIfAborted();
  if (hlsVisualFallback(response)) {
    const legacy = await raster("hls/" + scene, plan, signal);
    return { ...legacy, observation: undefined, water: undefined };
  }
  if (!response.ok) throw providerError(response);
  return nativeRaster(response, scene, plan, signal);
}

// GIBS is an RGB preview. Only exact RGB palette matches carry a class.
// Transparent/background, HAND, radar shadow and any blended colors stay null.
export function radarClass(r: number, g: number, b: number, missing: number | null = null) {
  // A shared TIFF fill denotes the entire RGB tuple. Blue and green each
  // contain a 255 channel, even when all-white is reserved for NoData.
  if (r === missing && g === missing && b === missing) return null;
  if (r === 255 && g === 255 && b === 255) return 0;
  if (r === 0 && g === 0 && b === 255) return 1;
  if (r === 0 && g === 255 && b === 0) return 3;
  return null;
}

// Subtracting two longitudes can round an exact cell boundary down to
// 0.99999999999 pixels. Compare to the nearest edge in model coordinates
// so a boundary belongs to its east/south neighbor, with no fuzzy padding.
function containingPixel(value: number, origin: number, step: number) {
  const nearest = Math.round((value - origin) / step);
  const edge = origin + nearest * step;
  return (step > 0 ? value >= edge : value <= edge) ? nearest : nearest - 1;
}

export type Values = AtlasGrid["values"];
export async function raster(path: string, plan: Layout, signal: AbortSignal, deadline?: number) {
  const { indices, positions, bbox } = plan;
  const response = await request(path, bbox, signal, deadline);
  const annual = /^nlcd\/(\d{4})$/.exec(path);
  const hls = path.startsWith("hls/");
  // Older Workers returned the calibrated image without identity headers.
  // Keep it viewable, but never treat a partial or conflicting pair as legacy.
  const scene = response.headers.get("X-Landform-HLS-Scene");
  const day = response.headers.get("X-Landform-HLS-Date");
  if (hls && (scene !== null || day !== null) && (scene !== path.slice(4) || sceneDate(scene) !== day))
    throw Error("Unexpected HLS scene.");
  if (
    response.status !== 200 ||
    ((annual || hls) && !/^image\/tiff(?:;|$)/i.test(response.headers.get("Content-Type") ?? ""))
  )
    throw Error("Unexpected land cover response.");
  const proof = annual ? readAnnualProof(response.headers, +annual[1]) : undefined;
  const data = await response.arrayBuffer();
  if (data.byteLength > 600000) throw Error("Raster too large.");
  // Reject duplicate tags and extra image directories before the TIFF reader
  // can silently choose one registration, orientation or mask.
  try {
    checkDirectory(data);
  } catch {
    throw Error("Unexpected satellite grid.");
  }
  const image = await (await fromArrayBuffer(data, signal)).getImage();
  const columns = image.getWidth(),
    rows = image.getHeight();
  const opera = path.startsWith("opera/"),
    cereal = path === "worldcereal";
  const grid = validateGeographicGrid(image, bbox.split(",").map(Number));
  if (
    !grid ||
    columns > 194 ||
    rows > 194 ||
    image.getSamplesPerPixel() !== (hls ? 5 : opera ? 3 : cereal ? 4 : 1) ||
    image.getBitsPerSample() !== (hls ? 16 : 8) ||
    !boundedRasterWindow(image, [0, 0, columns, rows])
  )
    throw Error("Unexpected satellite grid.");
  const { west, north, dx, dy, noData: missing, epoch } = grid;
  const photometric = image.fileDirectory.getValue("PhotometricInterpretation");
  if (
    hls &&
    (photometric !== 1 ||
      [0, 1, 2, 3, 4].some(
        (i) => image.getBitsPerSample(i) !== 16 || ![1, 2].includes(image.getSampleFormat(i)),
      ))
  )
    throw Error("Unexpected HLS bands.");
  if (
    (annual && image.getSampleFormat() !== 1) ||
    (opera &&
      (photometric !== 2 ||
        [0, 1, 2].some((i) => image.getBitsPerSample(i) !== 8 || image.getSampleFormat(i) !== 1))) ||
    (missing !== null && !Number.isSafeInteger(missing))
  )
    throw Error("Unexpected satellite raster encoding.");
  const samples = await image.readRasters({ signal, interleave: false });
  signal.throwIfAborted();
  const values: Values = Array(positions.length / 2).fill(null),
    moisture: Values = values.slice();
  // At most 194 × 194 delivered pixels. Only read indices for non-null samples.
  const pixels = new Uint16Array(values.length);
  for (const i of indices) {
    const x = containingPixel(positions[2 * i], west, dx),
      y = containingPixel(positions[2 * i + 1], north, dy);
    if (x < 0 || x >= columns || y < 0 || y >= rows) continue;
    const k = y * columns + x,
      a = samples[0][k];
    pixels[i] = k;
    if (hls)
      [values[i], moisture[i]] = indicesFor(
        a,
        samples[1][k],
        samples[2][k],
        samples[3][k],
        samples[4][k],
        missing,
      );
    else if (opera) values[i] = radarClass(a, samples[1][k], samples[2][k], missing);
    else if (cereal)
      values[i] =
        a === 228 && samples[1][k] === 124 && samples[2][k] === 5 && samples[3][k] === 255 ? 100 : null;
    else values[i] = a !== missing && a > 0 && a < 255 ? a : null;
  }
  return { values, moisture, proof, pixels, epoch, dimensions: columns + "x" + rows };
}

export async function occurrence(plan: Layout, signal: AbortSignal) {
  const { indices, positions } = plan;
  const groups = new Map<string, number[]>();
  for (const i of indices) {
    const x = 10 * Math.floor(positions[2 * i] / 10),
      y = 10 * Math.ceil(positions[2 * i + 1] / 10);
    const key = Math.abs(x) + (x < 0 ? "W" : "E") + "_" + Math.abs(y) + (y < 0 ? "S" : "N");
    const part = groups.get(key) ?? [];
    part.push(i);
    groups.set(key, part);
  }
  const values: Values = Array(positions.length / 2).fill(null);
  const budget = { remaining: 4 * 1024 * 1024, requests: 24 };
  for (const [key, part] of groups) {
    const match = await openCrop(cropRoot + "jrc/" + key, positions, part, budget, signal);
    if (!match) continue;
    const { grid, crop } = match;
    if (
      grid.geographic !== 4326 ||
      grid.epsg > 0 ||
      grid.image.getSamplesPerPixel() !== 1 ||
      grid.image.getBitsPerSample() !== 8 ||
      !boundedRasterWindow(grid.image, crop.window)
    )
      throw Error("Unexpected water grid.");
    const samples = await grid.image.readRasters({
      window: crop.window,
      samples: [0],
      interleave: true,
      signal,
    }).catch((error: unknown) => {
      // GeoTIFF can wrap an expired or refused range in a generic error.
      throw match.client.failure ?? error;
    });
    for (const i of part) {
      const k = pixelIndex(grid, crop, positions, i);
      if (k >= 0 && samples[k] <= 100 && samples[k] !== grid.missing) values[i] = samples[k];
    }
  }
  return values;
}
