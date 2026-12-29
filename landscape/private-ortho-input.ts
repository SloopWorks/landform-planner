import { fromArrayBuffer, type GeoTIFFImage } from "geotiff";
import { boundedRasterWindow } from "../global-terrain.mjs";

export const maxSide = 4096,
  maxPixels = 6_000_000;
const maxFile = 24 * 1024 * 1024;
type Range = [start: number, end: number];
const invalid = () => Error("Use one complete, classic GeoTIFF without overviews or a separate mask.");

// Bound metadata *before* the library allocates arrays from tag counts. Retain
// ranges to ensure the pixel blocks cannot alias each other or the directory.
export function checkDirectory(buffer: ArrayBuffer): Range[] {
  const view = new DataView(buffer);
  const order = view.getUint16(0);
  const le = order === 0x4949;
  if ((!le && order !== 0x4d4d) || view.getUint16(2, le) !== 42) throw invalid();
  const start = view.getUint32(4, le);
  if (start < 8 || start + 2 > buffer.byteLength) throw invalid();
  const entries = view.getUint16(start, le);
  const end = start + 2 + 12 * entries;
  if (!entries || entries > 128 || end + 4 > buffer.byteLength || view.getUint32(end, le)) throw invalid();
  const ranges: Range[] = [
    [0, 8],
    [start, end + 4],
  ];
  const tags = new Set<number>();
  const sizes = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
  let metadata = 0;
  for (let p = start + 2; p < end; p += 12) {
    const tag = view.getUint16(p, le);
    const type = view.getUint16(p + 2, le);
    const size = sizes[type];
    const count = view.getUint32(p + 4, le);
    const length = size * count;
    metadata += length;
    // SubIFDs could contain additional masks. Empty ExtraSamples is RGB.
    if (!size || (!count && tag !== 338) || tag === 330 || tags.has(tag) || metadata > 256 * 1024)
      throw invalid();
    // Strip/tile offsets and byte counts can point to large deferred arrays.
    if ([273, 279, 324, 325].includes(tag) && (count > 4096 || (type !== 3 && type !== 4))) throw invalid();
    if (tag === 42113 && type !== 2) throw invalid(); // GDAL_NODATA is ASCII.
    tags.add(tag);
    if (length > 4) {
      const offset = view.getUint32(p + 8, le);
      if (offset + length > buffer.byteLength) throw invalid();
      ranges.push([offset, offset + length]);
    }
  }
  return ranges;
}

function registration(image: GeoTIFFImage, crs: string, unit: number) {
  const tags = image.fileDirectory;
  const keys = tags.getValue("GeoKeyDirectory");
  if (
    !(keys instanceof Uint16Array) ||
    keys[0] !== 1 ||
    keys[1] !== 1 ||
    keys[2] > 1 ||
    keys[3] > 128 ||
    keys.length !== 4 + 4 * keys[3]
  )
    throw invalid();
  // Projection, units and raster interpretation must be unambiguous SHORTs.
  const codes = new Map<number, number>();
  for (let i = 4; i < keys.length; i += 4) {
    const key = keys[i];
    if (![1024, 1025, 3072, 3076].includes(key)) continue;
    if (keys[i + 1] || keys[i + 2] !== 1 || codes.has(key)) throw invalid();
    codes.set(key, keys[i + 3]);
  }
  const epsg = codes.get(3072);
  const expectedUnit = unit === 1 ? 9001 : unit === 1200 / 3937 ? 9003 : 9002;
  if (
    codes.get(1024) !== 1 ||
    !epsg ||
    epsg >= 32767 ||
    "EPSG:" + epsg !== crs ||
    (codes.has(3076) && codes.get(3076) !== expectedUnit)
  )
    throw Error(`Choose an orthophoto in the study projection and units (${crs}).`);
  const tie = tags.getValue("ModelTiepoint"),
    scale = tags.getValue("ModelPixelScale");
  if (
    codes.get(1025) !== 1 ||
    tags.hasTag("ModelTransformation") ||
    !(tie instanceof Float64Array) ||
    tie.length !== 6 ||
    !tie.every(Number.isFinite) ||
    tie[2] ||
    tie[5] ||
    !(scale instanceof Float64Array) ||
    scale.length !== 3 ||
    !scale.every(Number.isFinite) ||
    scale[0] <= 0 ||
    scale[1] <= 0
  )
    throw Error("Use a north-up PixelIsArea GeoTIFF with a single tie point and pixel scale.");
  const [sx, sy] = scale;
  return { sx, sy, west: tie[3] - tie[0] * sx, north: tie[4] + tie[1] * sy };
}

async function layout(image: GeoTIFFImage, ranges: Range[], bytes: Uint8Array) {
  const tags = image.fileDirectory;
  const width = image.getWidth(),
    height = image.getHeight();
  if (
    ![width, height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= maxSide) ||
    width * height > maxPixels
  )
    throw Error("Use an orthophoto up to 4096 pixels per side and 6 million pixels total.");
  const bands = image.getSamplesPerPixel();
  const extra = tags.getValue("ExtraSamples"),
    format = tags.getValue("SampleFormat"),
    bits = tags.getValue("BitsPerSample");
  if (
    tags.getValue("PhotometricInterpretation") !== 2 ||
    (tags.getValue("Compression") ?? 1) !== 1 ||
    (tags.getValue("PlanarConfiguration") ?? 1) !== 1 ||
    ((await tags.loadValue("Orientation")) ?? 1) !== 1 ||
    ((await tags.loadValue("FillOrder")) ?? 1) !== 1 ||
    ((await tags.loadValue("Predictor")) ?? 1) !== 1 ||
    ((await tags.loadValue("NewSubfileType")) ?? 0) !== 0 ||
    ((await tags.loadValue("SubfileType")) ?? 1) !== 1 ||
    !((bands === 3 && !extra?.length) || (bands === 4 && extra?.length === 1 && extra[0] === 2)) ||
    bits?.length !== bands ||
    !bits.every((n) => n === 8) ||
    (format && (format.length !== bands || !format.every((n) => n === 1)))
  )
    throw Error("Use uncompressed, interleaved 8-bit RGB with optional unassociated alpha.");
  const nodata = tags.getValue("GDAL_NODATA")?.replace(/\0$/, "").trim();
  if (nodata !== undefined && (!/^\d{1,3}(?:\.0+)?$/.test(nodata) || Number(nodata) > 255))
    throw Error("Use an 8-bit no-data value or an alpha channel.");
  const tiled = tags.hasTag("TileOffsets"),
    rows = tags.getValue("RowsPerStrip");
  if (
    tiled === tags.hasTag("StripOffsets") ||
    tiled !== tags.hasTag("TileByteCounts") ||
    tiled === tags.hasTag("StripByteCounts") ||
    (rows !== undefined && (tiled || !Number.isSafeInteger(rows) || rows <= 0)) ||
    (!tiled && (tags.hasTag("TileWidth") || tags.hasTag("TileLength"))) ||
    !boundedRasterWindow(image, [0, 0, width, height])
  )
    throw invalid();
  const tw = image.getTileWidth(),
    th = image.getTileHeight();
  const across = Math.ceil(width / tw),
    count = across * Math.ceil(height / th);
  if (count > 4096) throw Error("Use at most 4096 strips or tiles.");
  const offsets = await tags.loadValue(tiled ? "TileOffsets" : "StripOffsets");
  const sizes = await tags.loadValue(tiled ? "TileByteCounts" : "StripByteCounts");
  if (offsets?.length !== count || sizes?.length !== count) throw invalid();
  for (let i = 0; i < count; i++) {
    const offset = offsets[i];
    const length = tw * (tiled ? th : Math.min(th, height - i * th)) * bands;
    if (!Number.isSafeInteger(offset) || offset < 8 || sizes[i] !== length || offset + length > bytes.length)
      throw invalid();
    ranges.push([offset, offset + length]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) throw invalid();
  return {
    bytes,
    width,
    height,
    bands,
    offsets,
    tw,
    th,
    across,
    missing: nodata === undefined ? undefined : Number(nodata),
  };
}

export async function readTile(file: File, crs: string, unit: number, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(file.size) || file.size < 16 || file.size > maxFile)
    throw Error("Choose a local GeoTIFF up to 24 MiB.");
  const buffer = await file.arrayBuffer();
  signal.throwIfAborted();
  if (buffer.byteLength !== file.size) throw invalid();
  const ranges = checkDirectory(buffer);
  const image = await fromArrayBuffer(buffer, signal)
    .then((tif) => tif.getImage())
    .catch(() => {
      signal.throwIfAborted();
      throw invalid();
    });
  const position = registration(image, crs, unit);
  const pixels = await layout(image, ranges, new Uint8Array(buffer));
  signal.throwIfAborted();
  return { ...position, ...pixels };
}
