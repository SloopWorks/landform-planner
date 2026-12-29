import { fromArrayBuffer, type GeoTIFFImage } from "geotiff";
import { boundedRasterWindow } from "../global-terrain.mjs";
import { validateImageryGrid } from "../shared/evidence/imagery-grid.ts";
import { validImageryFrame, type ImageryFrame } from "../shared/providers/imagery-contract.ts";
import { imagerySource } from "../shared/sources/imagery.ts";
import { workSlice } from "./cover-work.ts";
import { checkDirectory } from "./private-ortho-input.ts";

const invalid = () => Error("Unsupported aerial image or registration.");

// Do not let a Deflate stream choose the decoded allocation. Limit both
// compressed chunks and the total bytes copied out of each tile or strip.
export async function inflateTiff(bytes: Uint8Array<ArrayBuffer>, length: number, signal: AbortSignal) {
  const output = new Uint8Array(length);
  let position = 0,
    written = 0;
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (position === bytes.length) return controller.close();
      const chunk = bytes.subarray(position, position + 4096);
      position += chunk.length;
      controller.enqueue(chunk);
    },
  });
  await source.pipeThrough(new DecompressionStream("deflate")).pipeTo(
    new WritableStream<Uint8Array>({
      write(chunk) {
        if (written + chunk.length > length) throw invalid();
        output.set(chunk, written);
        written += chunk.length;
      },
    }),
    { signal },
  );
  if (written !== length) throw invalid();
  return output;
}

async function layout(
  image: GeoTIFFImage,
  data: ArrayBuffer,
  ranges: ReturnType<typeof checkDirectory>,
  rgbn: boolean,
) {
  const tags = image.fileDirectory;
  const bands = image.getSamplesPerPixel();
  const extra = tags.getValue("ExtraSamples");
  const bits = tags.getValue("BitsPerSample");
  const format = tags.getValue("SampleFormat");
  const compression = tags.getValue("Compression") ?? 1;
  const predictor = (await tags.loadValue("Predictor")) ?? 1;
  // RGBN is available only through the pinned, unrendered four-band
  // operation. An unspecified extra sample never authorizes alpha on display.
  const channels = rgbn
    ? bands === 4 && (!extra?.length || (extra.length === 1 && extra[0] === 0))
    : (bands === 3 && !extra?.length) ||
      (bands === 4 && extra?.length === 1 && (extra[0] === 1 || extra[0] === 2));
  if (
    !channels ||
    tags.getValue("PhotometricInterpretation") !== 2 ||
    (tags.getValue("PlanarConfiguration") ?? 1) !== 1 ||
    (tags.getValue("NewSubfileType") ?? 0) !== 0 ||
    (tags.getValue("SubfileType") ?? 1) !== 1 ||
    ((await tags.loadValue("FillOrder")) ?? 1) !== 1 ||
    ((await tags.loadValue("ColorSpace")) ?? 1) !== 1 ||
    tags.hasTag("GDAL_METADATA") || // May override sample support with a per-band NoData tuple.
    tags.hasTag("ColorMap") ||
    tags.hasTag("Indexed") ||
    tags.hasTag(34675) || // ICC Profile
    tags.hasTag("TransferFunction") ||
    tags.hasTag("PrimaryChromaticities") ||
    tags.hasTag("WhitePoint") ||
    ![1, 8, 32946].includes(compression) ||
    (predictor !== 1 && !(predictor === 2 && compression !== 1)) ||
    bits?.length !== bands ||
    !bits.every((n) => n === 8) ||
    (format && (format.length !== bands || !format.every((n) => n === 1)))
  )
    throw invalid();

  const width = image.getWidth(),
    height = image.getHeight();
  const tiled = tags.hasTag("TileOffsets");
  const rows = tags.getValue("RowsPerStrip");
  if (
    tiled !== tags.hasTag("TileWidth") ||
    tiled !== tags.hasTag("TileLength") ||
    tiled !== tags.hasTag("TileByteCounts") ||
    tiled === tags.hasTag("StripOffsets") ||
    tiled === tags.hasTag("StripByteCounts") ||
    (rows !== undefined && (tiled || !Number.isSafeInteger(rows) || rows < 1)) ||
    !boundedRasterWindow(image, [0, 0, width, height])
  )
    throw invalid();
  const tw = image.getTileWidth(),
    th = image.getTileHeight();
  const across = Math.ceil(width / tw),
    count = across * Math.ceil(height / th);
  const offsets = await tags.loadValue(tiled ? "TileOffsets" : "StripOffsets");
  const sizes = await tags.loadValue(tiled ? "TileByteCounts" : "StripByteCounts");
  if (count > 4096 || offsets?.length !== count || sizes?.length !== count) throw invalid();
  for (let i = 0; i < count; i++) {
    const start = offsets[i],
      end = start + sizes[i];
    if (start < 8 || !sizes[i] || end > data.byteLength) throw invalid();
    ranges.push([start, end]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) throw invalid();
  return { rgbn, width, height, bands, compression, predictor, offsets, sizes, tw, th, across, tiled };
}

async function pixels(
  data: ArrayBuffer,
  blocks: Awaited<ReturnType<typeof layout>>,
  noData: number | null,
  signal: AbortSignal,
  channelFill?: number,
) {
  const { rgbn, width, height, bands, compression, predictor, offsets, sizes, tw, th, across, tiled } =
    blocks;
  const values = new Uint8Array(width * height * 4);
  const pause = workSlice(signal);
  for (let i = 0; i < offsets.length; i++) {
    signal.throwIfAborted();
    const left = (i % across) * tw,
      top = Math.floor(i / across) * th;
    const columns = Math.min(width - left, tw),
      rows = Math.min(height - top, th);
    const length = tw * (tiled ? th : rows) * bands;
    const bytes = new Uint8Array(data, offsets[i], sizes[i]);
    const raw = compression === 1 ? bytes : await inflateTiff(bytes, length, signal);
    if (raw.length !== length) throw invalid();
    for (let row = 0; row < rows; row++) {
      if (!(row % 32)) await pause();
      let p = row * tw * bands,
        q = ((top + row) * width + left) * 4;
      // Horizontal differencing resets at the beginning of every block row.
      if (predictor === 2) for (let j = p + bands; j < p + columns * bands; j++) raw[j] += raw[j - bands];
      for (let col = 0; col < columns; col++, p += bands, q += 4) {
        const r = raw[p],
          g = raw[p + 1],
          b = raw[p + 2];
        const fourth = bands === 4 ? raw[p + 3] : 255;
        if (
          (channelFill !== undefined && (r === channelFill || g === channelFill || b === channelFill)) ||
          r === noData ||
          g === noData ||
          b === noData ||
          (rgbn ? fourth === noData : fourth !== 255 || !(r || g || b))
        )
          continue;
        values[q] = r;
        values[q + 1] = g;
        values[q + 2] = b;
        values[q + 3] = fourth;
      }
    }
  }
  return values;
}

async function samples(
  data: ArrayBuffer,
  frame: ImageryFrame,
  native: number,
  signal: AbortSignal,
  rgbn: boolean,
  channelFill?: number,
) {
  signal.throwIfAborted();
  if (
    data.byteLength < 16 ||
    data.byteLength > 5 * 1024 * 1024 ||
    !(native > 0) ||
    Math.max(frame.columns, frame.rows) > 1024
  )
    throw invalid();
  const ranges = checkDirectory(data);
  const image = await (await fromArrayBuffer(data, signal)).getImage();
  signal.throwIfAborted();
  const grid = validateImageryGrid(image, frame);
  if (
    !grid ||
    Math.min(grid.dx, -grid.dy) + 1e-6 < native ||
    (grid.noData !== null && (!Number.isInteger(grid.noData) || grid.noData < 0 || grid.noData > 255))
  )
    throw invalid();
  const blocks = await layout(image, data, ranges, rgbn);
  signal.throwIfAborted();
  const values = await pixels(data, blocks, grid.noData, signal, channelFill);
  signal.throwIfAborted();
  return { values, epoch: grid.epoch };
}

export async function decodeDisplay(
  data: ArrayBuffer,
  frame: ImageryFrame,
  native: number,
  signal: AbortSignal,
  channelFill?: number,
) {
  const { values, epoch } = await samples(data, frame, native, signal, false, channelFill);
  return { rgba: new Uint8ClampedArray(values.buffer), epoch };
}

export async function decodeRgbn(
  data: ArrayBuffer,
  frame: ImageryFrame,
  signal: AbortSignal,
): Promise<Uint8Array> {
  signal.throwIfAborted();
  const source = imagerySource("nc-rgbn");
  if (source?.operation !== "analysis" || !source.native || !validImageryFrame(source, frame))
    throw invalid();
  const { values } = await samples(data, frame, source.native, signal, true);
  return values;
}
