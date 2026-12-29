import { fromArrayBuffer, type GeoTIFFImage } from "geotiff";
import proj4 from "proj4";
import { readHlsProof } from "../shared/evidence/hls-grid.ts";
import { validateImageryGrid } from "../shared/evidence/imagery-grid.ts";
import { checkDirectory } from "./private-ortho-input.ts";
import { inflateTiff } from "./imagery-tiff.ts";
import { channels, nativeIndices, noPixel } from "./atlas-hls.ts";
import type { Layout, Values } from "./atlas-crops-raster.ts";

const invalid = () => Error("Cannot verify native HLS bands and registration.");

// This route accepts one bounded interleaved signed-16 crop. Reject a rendered
// color image, alternate scale/no-data metadata, or an associated alpha band.
// The server's explicit band contract supplies the order even on untagged extras.
async function bands(
  image: GeoTIFFImage,
  data: ArrayBuffer,
  ranges: [number, number][],
  signal: AbortSignal,
) {
  const tags = image.fileDirectory;
  const bits = tags.getValue("BitsPerSample"),
    format = tags.getValue("SampleFormat");
  const extra = tags.getValue("ExtraSamples"),
    compression = tags.getValue("Compression") ?? 1;
  if (
    image.getSamplesPerPixel() !== channels ||
    bits?.length !== channels ||
    !bits.every((n) => n === 16) ||
    format?.length !== channels ||
    !format.every((n) => n === 2) ||
    tags.getValue("PhotometricInterpretation") !== 1 ||
    (extra?.length &&
      (extra.length !== channels - 1 ||
        !extra.every((v, i) => v === 0 || (i === channels - 2 && v === 2)))) ||
    tags.hasTag("GDAL_METADATA") ||
    tags.hasTag("ColorMap") ||
    (tags.getValue("PlanarConfiguration") ?? 1) !== 1 ||
    (tags.getValue("NewSubfileType") ?? 0) !== 0 ||
    (tags.getValue("SubfileType") ?? 1) !== 1 ||
    ((await tags.loadValue("FillOrder")) ?? 1) !== 1 ||
    ((await tags.loadValue("Predictor")) ?? 1) !== 1 ||
    ![1, 8, 32946].includes(compression) ||
    tags.hasTag("TileOffsets") ||
    tags.hasTag("TileByteCounts") ||
    tags.hasTag("TileWidth") ||
    tags.hasTag("TileLength")
  )
    throw invalid();

  const width = image.getWidth(),
    height = image.getHeight();
  const rows = tags.getValue("RowsPerStrip") ?? height;
  const offsets = await tags.loadValue("StripOffsets"),
    sizes = await tags.loadValue("StripByteCounts");
  const count = Math.ceil(height / rows);
  if (!Number.isSafeInteger(rows) || rows < 1 || offsets?.length !== count || sizes?.length !== count)
    throw invalid();
  for (let i = 0; i < count; i++) {
    const start = offsets[i],
      end = start + sizes[i];
    if (start < 8 || !sizes[i] || end > data.byteLength) throw invalid();
    ranges.push([start, end]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) throw invalid();

  const little = new DataView(data).getUint16(0) === 0x4949;
  const samples = new Int16Array(width * height * channels);
  let n = 0;
  for (let i = 0; i < count; i++) {
    signal.throwIfAborted();
    const length = width * Math.min(rows, height - rows * i) * channels * 2;
    const bytes = new Uint8Array(data, offsets[i], sizes[i]);
    const raw = compression === 1 ? bytes : await inflateTiff(bytes, length, signal);
    if (raw.byteLength !== length) throw invalid();
    const view = new DataView(raw.buffer, raw.byteOffset, length);
    for (let j = 0; j < length; j += 2) samples[n++] = view.getInt16(j, little);
  }
  return samples;
}

// Index a study center by the containing source cell. Identical requested
// windows on the same tile share this mapping across all loaded dates.
const mappings = new WeakMap<Layout, Map<string, Uint16Array>>();
function sourcePixels(
  plan: Layout,
  epsg: number,
  west: number,
  north: number,
  columns: number,
  rows: number,
) {
  const key = [epsg, west, north, columns, rows].join("/");
  const cache = mappings.get(plan) ?? new Map<string, Uint16Array>();
  const existing = cache.get(key);
  if (existing) return existing;
  const { positions, indices } = plan;
  const crs = proj4("EPSG:4326", "EPSG:" + epsg);
  const pixels = new Uint16Array(positions.length / 2).fill(noPixel);
  for (const i of indices) {
    const [x, y] = crs.forward([positions[i * 2], positions[i * 2 + 1]]);
    const col = Math.floor((x - west) / 30),
      row = Math.floor((north - y) / 30);
    if (col >= 0 && col < columns && row >= 0 && row < rows) pixels[i] = row * columns + col;
  }
  cache.set(key, pixels);
  mappings.set(plan, cache);
  return pixels;
}

export async function nativeRaster(response: Response, scene: string, plan: Layout, signal: AbortSignal) {
  signal.throwIfAborted();
  const proof = readHlsProof(response.headers, scene, plan.bbox);
  if (
    !proof ||
    response.status !== 200 ||
    response.redirected ||
    response.headers.has("Retry-After") ||
    !/^image\/tiff(?:;|$)/i.test(response.headers.get("Content-Type") ?? "")
  )
    throw invalid();
  const data = await response.arrayBuffer();
  if (data.byteLength < 16 || data.byteLength > 600000) throw invalid();
  const ranges = checkDirectory(data);
  const image = await (await fromArrayBuffer(data, signal)).getImage();
  const grid = validateImageryGrid(image, proof.frame);
  if (!grid || (grid.noData !== null && grid.noData !== -9999)) throw invalid();
  const samples = await bands(image, data, ranges, signal);
  signal.throwIfAborted();
  const { columns, rows, west, north, epsg } = proof.frame;
  const pixels = sourcePixels(plan, epsg, west, north, columns, rows);
  const values: Values = Array(pixels.length).fill(null);
  const moisture = values.slice(),
    water = values.slice();
  for (const i of plan.indices) {
    if (pixels[i] === noPixel) continue;
    [values[i], moisture[i], water[i]] = nativeIndices(samples, pixels[i]);
  }
  return {
    values,
    moisture,
    water,
    pixels,
    dimensions: columns + "x" + rows,
    observation: { proof, epoch: grid.epoch, samples },
  };
}
