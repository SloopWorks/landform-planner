import { BaseClient, BaseResponse, fromCustomClient } from "geotiff";
import proj4 from "proj4";
import { sentinelCredit, validSentinelDay as validDay } from "./landscape/imagery-credit.ts";
import { workSlice } from "./landscape/cover-work.ts";
import { projectedCenters } from "./landscape/imagery-projection.ts";
import { mapPlane, sampleAxis } from "./landscape/imagery-sampling.ts";
import { borderIndex, cell, hasColor, knownNativeGap, nativeClass, nativeSupport, sameSupport, supportBytes, validColor } from "./landscape/imagery-support.ts";
import { imagerySupplier } from "./shared/evidence/imagery-cooldown.ts";
import { ProviderError, providerError, providerHeaders } from "./shared/evidence/transport.ts";
import { imageryNoData, validateImageryGrid } from "./shared/evidence/imagery-grid.ts";
import { isByteFill, sentinelFill } from "./shared/providers/sentinel-contract.ts";
import { maxSurveyCells } from "./landscape/survey-grid.ts";

const noData = -32768;
const sentinelBucket = "sentinel-cogs.s3.us-west-2.amazonaws.com";
const maxCropPixels = 1_100_000;
const maxTiles = 12;
const maxScenes = 12;
const maxPlaneBytes = 24 * 1024 * 1024;
// Keep two reviewed catalog + image pairs available within the same study.
// These are the response ceilings in landscape/imagery-read.ts.
const regionalReserve = { requests: 4, bytes: 2 * (256 * 1024 + 5 * 1024 * 1024), planes: 2 };
const clearClasses = new Set([4, 5, 6]);

function sourceError(message, code) {
  return Object.assign(new Error(message), { code });
}

// A failed range or incomplete body cannot disprove a held observation.
// Tag only confirmed registration failures for per-scene discovery handling.
function incompatibleGrid(message) {
  return Object.assign(sourceError(message, "raster-grid"), { incompatible: true });
}

function overviewLimit(resource) {
  const message = "Automatic " + resource + " limit reached. Room reserved for regional imagery. More scenes may exist.";
  return Object.assign(sourceError(message, "raster-limit"), { reserved: true });
}

// This voluntary stop affects only automatic work. Never clear a terminal
// error or refund a request or a stream byte in the shared study budget.
export function checkRegionalReserve(budget, maximum) {
  if (budget.stopped) throw budget.stopped;
  if (budget.requests <= regionalReserve.requests) throw overviewLimit("request");
  if (maximum > budget.remaining - regionalReserve.bytes) throw overviewLimit("transfer");
}

function fetchSignal(signal, duration) {
  const deadline = AbortSignal.timeout(duration);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

export function catalogBounds(bounds) {
  const bbox = bounds.map((v, i) => ((i < 2 ? Math.floor : Math.ceil)(v * 1e6) / 1e6).toFixed(6));
  return new URLSearchParams({ bbox: bbox.join(",") });
}

export function stopFallback(error) {
  return error.code === "raster-limit" || error.code === "raster-grid" || error.retryAt != null ||
    (error.reason && error.reason !== "unavailable");
}

function rasterLimit(budget) {
  if (budget?.requests != null && (!Number.isSafeInteger(budget.requests) || budget.requests < 1))
    return sourceError("The raster request limit was reached. Try a smaller area.", "raster-limit");
  if (budget && (!Number.isSafeInteger(budget.remaining) || budget.remaining < 1))
    return sourceError("The raster transfer limit was reached. Choose a smaller area.", "raster-limit");
}

// All fallback attempts for one study draw from the same budget. Count bytes
// while reading, including responses without a trustworthy Content-Length.
export async function rasterRequest(path, signal, budget, limit, headers, reserve) {
  signal?.throwIfAborted();
  if (budget?.stopped) throw budget.stopped;
  const cooldowns = budget?.cooldowns;
  const supplier = cooldowns && imagerySupplier(path);
  const retryAt = supplier && cooldowns.get(supplier);
  // A sibling's throttle costs no start and does not stop this budget.
  if (retryAt && retryAt > Date.now())
    throw new ProviderError("throttled", "Requests are temporarily limited. Try again later.", retryAt);
  function fail(error) {
    // Two responses can arrive in either order. A quota stop never hides
    // revoked access, and a session expiry requires the account check.
    if (budget && stopFallback(error) && (!budget.stopped || error.status === 401 ||
        ([403, 410].includes(error.status) && ![401, 403, 410].includes(budget.stopped.status)))) {
      budget.stopped = error;
    }
    throw budget?.stopped ?? error;
  }
  const tooLarge = () => sourceError("The raster transfer limit was reached. Choose a smaller area.", "raster-limit");
  const exhausted = rasterLimit(budget);
  if (exhausted) fail(exhausted);
  if (!Number.isSafeInteger(limit) || limit < 1) fail(tooLarge());
  if (reserve) {
    const range = /^bytes=(\d+)-(\d+)$/.exec(headers?.Range);
    if (range) limit = Math.min(limit, +range[2] - +range[1] + 1);
    checkRegionalReserve(budget, limit);
  }
  if (budget?.requests != null) budget.requests--;
  // Terrain is a separate lazy bundle. Use the profile bound by the
  // active planner, retaining any validated range headers.
  const bind = globalThis.LandformLandscape?.providerHeaders ?? providerHeaders;
  const response = await fetch(path, {
    headers: bind(path, headers), signal, redirect: "error", cache: "no-store", credentials: "same-origin", referrerPolicy: "no-referrer",
  });
  const cancel = () => { void response.body?.cancel().catch(() => {}); };
  const error = !response.ok || !response.body || (headers && response.status !== 206) ? providerError(response) : undefined;
  // Overlapping reads can return a later deadline even after the first
  // exhausted this budget. Only the originating budget stops permanently.
  if (supplier && error?.retryAt != null)
    cooldowns.set(supplier, Math.max(error.retryAt, cooldowns.get(supplier) ?? 0));
  if (signal?.aborted || (budget?.stopped && ![401, 403, 410].includes(response.status))) {
    cancel();
    signal?.throwIfAborted();
    throw budget.stopped;
  }
  const size = Number(response.headers.get("Content-Length"));
  // A refusal or expired session takes precedence over any error-body length.
  if (error) {
    cancel();
    if (response.status === 404 && !stopFallback(error)) return null;
    fail(Object.assign(error, { status: response.status }));
  }
  if (!Number.isSafeInteger(size) || size < 0 || size > limit || size > budget?.remaining) {
    cancel();
    fail(tooLarge());
  }
  let bytes = 0;
  const body = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      signal?.throwIfAborted();
      if (budget?.stopped) throw budget.stopped;
      bytes += chunk.byteLength;
      const exceeds = chunk.byteLength > budget?.remaining;
      if (budget) budget.remaining = Math.max(0, budget.remaining - chunk.byteLength);
      if (bytes > limit || exceeds || (reserve && budget.remaining < regionalReserve.bytes)) fail(tooLarge());
      controller.enqueue(chunk);
    },
  }), { signal });
  return new Response(body, { status: response.status, headers: response.headers });
}

class RasterResponse extends BaseResponse {
  constructor(response, data) {
    super();
    this.response = response;
    this.data = data;
  }

  get status() { return this.response.status; }

  getHeader(name) { return this.response.headers.get(name) ?? undefined; }

  async getData() { return this.data; }
}

class RasterClient extends BaseClient {
  constructor(url, budget, signal, reserve) {
    super(url);
    this.budget = budget;
    this.signal = signal;
    this.reserve = reserve;
  }

  request({ headers } = {}) {
    if (!this.reserve) return this.readRange(headers);
    // GeoTIFF may request disjoint blocks together. Finish accounting for
    // each automatic range and its status before admitting the next one.
    const read = (this.pending ?? Promise.resolve()).then(() => this.readRange(headers));
    this.pending = read.then(() => {}, () => {});
    return read;
  }

  // GeoTIFF may reissue failed block reads without their signal and replaces
  // status errors with an aggregate error. Preserve the first failure per tile.
  async readRange(headers) {
    if (this.failure) throw this.failure;
    try {
      const response = await rasterRequest(this.url, fetchSignal(this.signal, 20_000), this.budget, 24 * 1024 * 1024, headers, this.reserve);
      if (!response) throw sourceError("A public raster tile is missing.", "raster-missing");
      const bytes = Number(response.headers.get("Content-Length"));
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("Content-Range"));
      const requested = /^bytes=(\d+)-(\d+)$/.exec(headers.Range);
      if (!range || !requested || +range[1] !== +requested[1] || +range[2] !== Math.min(+requested[2], +range[3] - 1)
          || bytes <= 0 || bytes !== +range[2] - +range[1] + 1) {
        void response.body.cancel().catch(() => {});
        throw sourceError("The raster response has the wrong byte range.", "raster-grid");
      }
      const data = await response.arrayBuffer();
      if (data.byteLength !== bytes) throw sourceError("The raster range was incomplete.", "raster-grid");
      return new RasterResponse(response, data);
    } catch (error) {
      this.failure = this.budget?.stopped ?? this.failure ?? error;
      throw this.failure;
    }
  }
}

function wrapLongitude(lon) {
  return ((lon + 180) % 360 + 360) % 360 - 180;
}

function coordinateLabel(value, pos, neg, length) {
  return (value < 0 ? neg : pos) + String(Math.abs(value)).padStart(length, "0") + "_00";
}

function tileFor(lon, lat) {
  const west = Math.floor(wrapLongitude(lon));
  const south = Math.min(89, Math.floor(lat));
  return `${coordinateLabel(south, "N", "S", 2)}_${coordinateLabel(west, "E", "W", 3)}`;
}

function validateFrame(frame, maxCells = maxCropPixels) {
  const { west, south, east, north, columns, rows, lon, lat } = frame;
  if (![west, south, east, north, lon, lat].every(Number.isFinite)
      || east <= west || north <= south || Math.max(east - west, north - south) > 117_000
      || Math.abs(lat) > 90 || !Number.isSafeInteger(columns) || !Number.isSafeInteger(rows)
      || columns < 2 || rows < 2 || columns * rows > maxCells
      || typeof frame.toGeographic !== "function") {
    throw sourceError("The study area is outside the supported terrain footprint. Try a smaller area.", "frame-limit");
  }
}

function visitGrid(frame, columns, rows, visitor, signal, first = 0, end = rows) {
  const stepX = (frame.east - frame.west) / columns;
  const stepY = (frame.north - frame.south) / rows;
  for (let row = first; row < end; row++) {
    signal?.throwIfAborted();
    const y = frame.north - (row + .5) * stepY;
    for (let col = 0; col < columns; col++) {
      visitor(row * columns + col, frame.west + (col + .5) * stepX, y);
    }
  }
}

// TIFF codecs expand an entire strip/tile even for a one-cell crop.
export function boundedRasterWindow(image, window) {
  const tileWidth=image.getTileWidth(), tileHeight=image.getTileHeight(), bytes=image.getBytesPerPixel();
  if (![tileWidth,tileHeight,bytes].every(n=>Number.isSafeInteger(n) && n>0)) return false;
  const [left,top,right,bottom]=window;
  const nx=Math.ceil(right/tileWidth)-Math.floor(left/tileWidth);
  const ny=Math.ceil(bottom/tileHeight)-Math.floor(top/tileHeight);
  const blockBytes=tileWidth*tileHeight*bytes;
  return blockBytes<=16*1024*1024 && nx*ny*blockBytes<=64*1024*1024;
}

// GeoTIFF getOrigin reads the model coordinates directly. Reject tie points
// anchored to a different pixel and conflicting or rotated transforms.
export function northUpAnchor(image, allowMatrix = false) {
  const directory = image.fileDirectory;
  const tie = directory.getValue("ModelTiepoint");
  const matrix = directory.getValue("ModelTransformation");
  if (matrix) {
    return allowMatrix && !tie && !directory.hasTag("ModelPixelScale") && matrix.length === 16 &&
      matrix[0] > 0 && matrix[5] < 0 && matrix[1] === 0 && matrix[4] === 0 &&
      matrix[12] === 0 && matrix[13] === 0 && matrix[14] === 0 && matrix[15] === 1;
  }
  return tie?.length === 6 && tie[0] === 0 && tie[1] === 0 && tie[2] === 0;
}

// An internal mask may follow an otherwise usable small base crop.
// Check the finite directory chain without decoding any extra pixel blocks.
async function sentinelDirectories(tiff, signal) {
  const seen = new Set();
  const invalid = () => incompatibleGrid("Unsupported Sentinel-2 image mask or missing values.");
  for (let level = 0; level < 16; level++) {
    signal?.throwIfAborted();
    const image = await tiff.getImage(level);
    const tags = image.fileDirectory;
    const kind = tags.getValue("NewSubfileType") ?? 0;
    if (kind !== (level ? 1 : 0) || tags.hasTag("SubIFDs") || tags.getValue("ExtraSamples")?.length ||
        tags.getValue("PhotometricInterpretation") === 4) throw invalid();
    if (tags.hasTag("GDAL_METADATA")) {
      const xml = await tags.loadValue("GDAL_METADATA");
      if (typeof xml !== "string" || xml.length > 65536 || /nodata|mask|_fillvalue|<!|&#/i.test(xml)) throw invalid();
    }
    const fill = imageryNoData(image);
    if (fill !== null && !isByteFill(fill)) throw invalid();
    const next = tags.nextIFDByteOffset;
    if (next === 0) return level + 1;
    if (!Number.isSafeInteger(next) || next < 8 || seen.has(next)) throw invalid();
    seen.add(next);
  }
  throw invalid();
}

function rasterLayout(image) {
  const [tieX, tieY] = image.getOrigin();
  const [sx, sy] = image.getResolution();
  if (!(sx > 0 && sy < 0) || !Number.isFinite(tieX) || !Number.isFinite(tieY)
      || !northUpAnchor(image, true)) {
    throw incompatibleGrid("The source raster grid is not north-up.");
  }
  const centerShift = image.getGeoKeys()?.GTRasterTypeGeoKey === 2 ? 0 : .5;
  return {
    image, epsg: +image.getGeoKeys()?.ProjectedCSTypeGeoKey, geographic: +image.getGeoKeys()?.GeographicTypeGeoKey,
    cx: tieX + sx * centerShift, cy: tieY + sy * centerShift, sx, sy,
    cols: image.getWidth(), rows: image.getHeight(), missing: image.getGDALNoData(),
  };
}

function windowFor(grid, positions, indices) {
  let left = grid.cols;
  let top = grid.rows;
  let right = -1;
  let bottom = -1;
  for (const index of indices) {
    const col = (positions[index * 2] - grid.cx) / grid.sx;
    const row = (positions[index * 2 + 1] - grid.cy) / grid.sy;
    if (col < -1 || col > grid.cols || row < -1 || row > grid.rows || !Number.isFinite(col + row)) continue;
    left = Math.min(left, Math.floor(col));
    top = Math.min(top, Math.floor(row));
    right = Math.max(right, Math.ceil(col));
    bottom = Math.max(bottom, Math.ceil(row));
  }
  const window = [Math.max(0, left), Math.max(0, top), Math.min(grid.cols, right + 1), Math.min(grid.rows, bottom + 1)];
  const width = window[2] - window[0];
  const height = window[3] - window[1];
  if (width <= 0 || height <= 0) return null;
  return { window, width, height };
}

export async function openCrop(path, positions, indices, budget, signal, reserve) {
  const client = new RasterClient(path, budget, signal, reserve);
  try {
    const tiff = await fromCustomClient(client, { blockSize: 65536, cacheSize: 32 }, signal);
    const levels = path.startsWith(sentinelPrefix) ? await sentinelDirectories(tiff, signal) : undefined;
    const result = await cropFor(tiff, positions, indices, signal, levels);
    return result && { ...result, client };
  } catch (error) {
    signal?.throwIfAborted();
    throw client.failure ?? error;
  }
}

async function cropFor(tiff, positions, indices, signal, levels) {
  const base = rasterLayout(await tiff.getImage());
  const baseCrop = windowFor(base, positions, indices);
  if (!baseCrop) return null;
  if (baseCrop.width * baseCrop.height <= maxCropPixels) return { grid: base, crop: baseCrop, base, tiff };

  // TIFF pyramid levels may omit georeferencing tags. They share the base image's outer footprint.
  for (let level = 1, count = levels ?? await tiff.getImageCount(); level < count; level++) {
    signal?.throwIfAborted();
    const image = await tiff.getImage(level);
    if (Number(image.fileDirectory.getValue("NewSubfileType")) & 4) continue;
    const cols = image.getWidth();
    const rows = image.getHeight();
    if (cols >= base.cols || rows >= base.rows || Math.abs(cols / rows - base.cols / base.rows) > .02) continue;
    const sx = base.sx * base.cols / cols;
    const sy = base.sy * base.rows / rows;
    const grid = {
      ...base, image, cols, rows, sx, sy,
      cx: base.cx + (sx - base.sx) / 2, cy: base.cy + (sy - base.sy) / 2,
      missing: image.getGDALNoData() ?? base.missing,
    };
    const crop = windowFor(grid, positions, indices);
    if (crop && crop.width * crop.height <= maxCropPixels) return { grid, crop, base, tiff };
  }
  throw sourceError("This area's raster exceeded the free crop limit. Try a smaller area.", "raster-limit");
}

function pixelCoordinates(grid, positions, index, edgeTolerance) {
  const col = (positions[index * 2] - grid.cx) / grid.sx;
  const row = (positions[index * 2 + 1] - grid.cy) / grid.sy;
  if (!Number.isFinite(col + row) || col < -edgeTolerance || col > grid.cols - 1 + edgeTolerance
      || row < -edgeTolerance || row > grid.rows - 1 + edgeTolerance) return null;
  return [Math.min(grid.cols - 1, Math.max(0, col)), Math.min(grid.rows - 1, Math.max(0, row))];
}

function interpolateElevation(samples, grid, crop, positions, index) {
  // Copernicus cell centers are staggered by a sample across tile boundaries.
  // Clamp the selected source to its final known sample at that degree edge.
  const point = pixelCoordinates(grid, positions, index, 1.001);
  if (!point) return noData;
  const [col, row] = point;
  const col0 = Math.floor(col);
  const row0 = Math.floor(row);
  const x = col0 - crop.window[0];
  const y = row0 - crop.window[1];
  if (x < 0 || x >= crop.width || y < 0 || y >= crop.height) return noData;
  const position = y * crop.width + x;
  const east = x + 1 < crop.width ? 1 : 0;
  const south = y + 1 < crop.height ? crop.width : 0;
  const fx = col - col0;
  const fy = row - row0;
  const offsets = [0, east, south, east + south];
  const weights = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
  let elevation = 0;
  for (let i = 0; i < offsets.length; i++) {
    if (weights[i] < 1e-8) continue;
    const sample = samples[position + offsets[i]];
    if (!Number.isFinite(sample) || sample === grid.missing || sample === noData) return noData;
    elevation += sample * weights[i];
  }
  return elevation;
}

export async function readDemTile(path, positions, indices, elevations, budget, signal, expectedCrs) {
  const matched = await openCrop(path, positions, indices, budget, signal);
  if (!matched) return 0;
  const { grid, crop } = matched;
  if ((expectedCrs ? grid.epsg !== expectedCrs : grid.geographic !== 4326) || grid.image.getSamplesPerPixel() !== 1)
    throw sourceError("The elevation tile does not match its published grid.", "raster-grid");
  if (!boundedRasterWindow(grid.image,crop.window)) throw sourceError("The source exceeds the raster decoding limit.", "raster-limit");
  const data = await grid.image.readRasters({ window: crop.window, samples: [0], interleave: true, signal })
    .catch(error => { throw matched.client.failure ?? error; });
  let added = 0;
  for (const index of indices) {
    const value = interpolateElevation(data, grid, crop, positions, index);
    if (value !== noData) {
      elevations[index] = value;
      added++;
    }
  }
  return added;
}

/** Reproject bounded Copernicus surface slices onto the study frame. Heights are meters. */
export async function loadGlobalTerrain({ frame, signal, onProgress, tiles: sourceTiles, budget = { remaining: 40 * 1024 * 1024, requests: 48 } }) {
  validateFrame(frame);
  onProgress?.("Loading Copernicus elevation…");
  const positions = new Float64Array(frame.columns * frame.rows * 2);
  const tiles = new Map();
  visitGrid(frame, frame.columns, frame.rows, (index, x, y) => {
    const [lon, lat] = frame.toGeographic(x, y);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90) return;
    positions[index * 2] = wrapLongitude(lon);
    positions[index * 2 + 1] = lat;
    const tile = tileFor(lon, lat);
    if (!tiles.has(tile)) tiles.set(tile, []);
    tiles.get(tile).push(index);
  }, signal);
  if (tiles.size > maxTiles) throw sourceError("This area spans too many terrain tiles. Try a smaller outline.", "frame-limit");

  const elevations = new Float32Array(frame.columns * frame.rows).fill(noData);
  const products = new Set();
  const contributing = new Map();
  let coverage = 0;
  let difficult = null;
  for (const [tile, indices] of tiles) {
    let remaining = indices;
    for (const resolution of (sourceTiles ? sourceTiles.get(tile) ?? [] : [30, 90])) {
      signal?.throwIfAborted();
      try {
        const count = await readDemTile(`/api/global/copernicus/${resolution}/${tile}`, positions, remaining, elevations, budget, signal);
        if (count) {
          products.add(resolution);
          if (!contributing.has(tile)) contributing.set(tile, []);
          contributing.get(tile).push(resolution);
          coverage += count;
          remaining = remaining.filter(index => elevations[index] === noData);
        }
        if (!remaining.length) break;
      } catch (error) {
        signal?.throwIfAborted();
        if (stopFallback(error)) throw error;
        if (error.code !== "raster-missing") difficult = error;
      }
    }
  }

  if (!coverage) {
    if (difficult) throw sourceError("The public elevation service is temporarily unavailable. Try again later.", "raster-upstream");
    throw sourceError("No public Copernicus elevation tile covers this area. You can still import a DEM.", "raster-missing");
  }
  const nativeSpacing = Math.max(...products);
  const coveragePercent = 100 * coverage / elevations.length;
  const sizes = Array.from(products).sort((a, b) => a - b);
  const productName = sizes.map(size => `GLO-${size}`).join(" / ");
  return {
    elevations, nodata: noData, detail: { kind: "copernicus", tiles: contributing },
    source: {
      name: `Copernicus DEM ${productName}`, nativeSpacing,
      verticalDatum: "EGM2008", accuracy: null, class: "surface", coveragePercent,
      credit: `Produced using Copernicus ${sizes.map(size => `WorldDEM-${size}`).join(" and ")} © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.`,
    },
  };
}

function geographicBoxes(frame) {
  const lons = [];
  const lats = [];
  for (const x of [frame.west, (frame.west + frame.east) / 2, frame.east]) {
    for (const y of [frame.south, (frame.south + frame.north) / 2, frame.north]) {
      const [lon, lat] = frame.toGeographic(x, y);
      if (!Number.isFinite(lon + lat)) continue;
      lons.push(wrapLongitude(lon - frame.lon) + wrapLongitude(frame.lon));
      lats.push(lat);
    }
  }
  if (!lons.length || Math.min(...lats) > 84 || Math.max(...lats) < -56) return [];
  const west = Math.min(...lons);
  const east = Math.max(...lons);
  const south = Math.max(-56, Math.min(...lats));
  const north = Math.min(84, Math.max(...lats));
  if (east - west > 5 || west === east || south >= north) return [];
  if (east > 180) return [[west, south, 180, north], [-180, south, east - 360, north]];
  if (west < -180) return [[west + 360, south, 180, north], [-180, south, east, north]];
  return [[west, south, east, north]];
}

// A scene pin has exactly one verified local TCI/SCL pair. Never carry a
// catalog URL, path suffix, credential or alternate host into a raster read.
const sceneId = /^S2[A-D]_(0[1-9]|[1-5]\d|60)([C-HJ-NP-X])([A-HJ-NP-Z]{2})_(20\d\d)(\d\d)(\d\d)_\d{1,2}_L2A$/;
const sentinelPrefix = "/api/global/sentinel/";

function identity(id) {
  const match = typeof id === "string" && sceneId.exec(id);
  if (!match) return;
  const [, zone, band, square, year, month, day] = match;
  const date = [year, month, day].join("-");
  if (!validDay(date)) return;
  return { date, zone, band, square, year, month, epsg: (band < "N" ? 32700 : 32600) + Number(zone) };
}

function searchPeriod(start, end, date, acquisition) {
  const invalid = () => sourceError("Check the Sentinel-2 acquisition and UTC dates.", "raster-grid");
  if (start !== undefined || end !== undefined) {
    if (!validDay(start) || !validDay(end) || start > end || Date.parse(end) - Date.parse(start) >= 370 * 86400000)
      throw invalid();
  }
  if (acquisition !== undefined) {
    const pin = identity(acquisition);
    if (!pin || (date !== undefined && pin.date !== date)) throw invalid();
    date = pin.date;
  }
  if (date !== undefined) {
    if (!validDay(date) || (start && (date < start || date > end))) throw invalid();
    start = end = date;
  }
  return { start, end, acquisition };
}

function requested({ scene, id }, { start, end, acquisition }) {
  return (!start || (scene.date >= start && scene.date <= end)) && (!acquisition || id === acquisition);
}

function sentinelRoute(href) {
  if (typeof href !== "string" || href.length > 256) return;
  for (const host of ["https://" + sentinelBucket, "s3://sentinel-cogs"]) {
    const prefix = host + "/sentinel-s2-l2a-cogs/";
    if (href.startsWith(prefix)) return sentinelPrefix + href.slice(prefix.length);
  }
}

// Normalise offsets and trailing zeroes without losing a provider's
// submillisecond precision to the JavaScript Date representation.
function acquisitionInstant(value) {
  if (typeof value !== "string") return;
  const match = /^20\d\d-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d{1,9}))?(?:Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!match || !validDay(value.slice(0, 10))) return;
  const ms = Date.parse(value);
  if (!(ms <= Date.now())) return;
  return new Date(ms).toISOString().slice(0, 19) + "." + (match[1] ?? "").padEnd(9, "0") + "Z";
}

// Items can declare a time span as well as an instant. Accept a span
// only if the entire acquisition belongs to that UTC day. Compare canonical
// timestamps to keep the provider's precision at the interval boundaries.
function supportsInstant({ start_datetime, end_datetime }, instant, day) {
  if (start_datetime === undefined && end_datetime === undefined) return true;
  const start = acquisitionInstant(start_datetime), end = acquisitionInstant(end_datetime);
  return !!(start && end && start.slice(0, 10) === day && end.slice(0, 10) === day &&
    start <= instant && instant <= end);
}

function checkedPin({ rgb, mask, date, epsg, grid, instant, rgbNoData, maskNoData } = {}) {
  if (typeof rgb !== "string" || !rgb.startsWith(sentinelPrefix) || rgb.length > 160) return;
  const [zone, band, square, year, month, id, file, ...extra] = rgb.slice(sentinelPrefix.length).split("/");
  const pin = identity(id);
  if (!pin || extra.length || file !== "TCI.tif" || mask !== rgb.slice(0, -7) + "SCL.tif" ||
      (zone !== pin.zone && zone !== String(+pin.zone)) || band !== pin.band || square !== pin.square ||
      year !== pin.year || (month !== pin.month && month !== String(+pin.month)) ||
      date !== pin.date || epsg !== pin.epsg) return;
  const scene = { rgb, mask, date, epsg };
  for (const [key, value] of Object.entries({ rgbNoData, maskNoData })) {
    if (value === undefined) continue;
    if (!isByteFill(value)) return;
    scene[key] = value;
  }
  if (instant !== undefined) {
    const utc = acquisitionInstant(instant);
    if (!utc || utc.slice(0, 10) !== date) return;
    scene.instant = utc;
  }
  if (grid !== undefined) {
    if (!grid || ![grid.west, grid.north, grid.east, grid.south].every(Number.isFinite) ||
        !(grid.east > grid.west && grid.north > grid.south) ||
        (grid.epoch !== null && !Number.isFinite(grid.epoch))) return;
    const { west, north, east, south, epoch } = grid;
    scene.grid = { west, north, east, south, epoch };
  }
  return { id, scene };
}

function epsgNumber(value) {
  if (Number.isInteger(value)) return value;
  return typeof value === "string" && /^(?:EPSG:)?\d{5}$/i.test(value) ? Number(value.slice(-5)) : NaN;
}

function catalogPin(feature, period) {
  if ((period.start || feature?.collection !== undefined) && feature?.collection !== "sentinel-2-l2a") return;
  const fields = feature?.properties, instant = acquisitionInstant(fields?.datetime);
  const identityFields = identity(feature?.id);
  if (!instant || !identityFields) return;
  // Establish the scene identity independently of metadata that might
  // contradict it. Invalid paths and unrelated collections have no say.
  const { date, epsg } = identityFields;
  const pin = checkedPin({
    date, epsg,
    rgb: sentinelRoute(feature.assets?.visual?.href), mask: sentinelRoute(feature.assets?.scl?.href),
  });
  if (!pin || feature.id !== pin.id) return;
  pin.scene.instant = instant;
  const grids = {};
  const platform = "sentinel-2" + pin.id[2].toLowerCase();
  const differentPlatform = value => value !== undefined &&
    (typeof value !== "string" || value.toLowerCase() !== platform);
  // STAC permits null for an unavailable alternate CRS representation.
  // A populated definition can disagree with its own EPSG identifier.
  const differentGrid = value => value["proj:epoch"] !== undefined ||
    value["proj:wkt2"] != null || value["proj:projjson"] != null ||
    ["proj:epsg", "proj:code"].some(k => value[k] !== undefined && epsgNumber(value[k]) !== epsg);
  let conflict = instant.slice(0, 10) !== date || !supportsInstant(fields, instant, date) ||
    differentPlatform(fields.platform) || differentGrid(fields);
  for (const key of ["visual", "scl"]) {
    const asset = feature.assets[key];
    if (!supportsInstant(asset, instant, date) ||
        (asset.datetime !== undefined && acquisitionInstant(asset.datetime) !== instant) ||
        (asset.gsd !== undefined && asset.gsd !== (key === "scl" ? 20 : 10)) ||
        differentPlatform(asset.platform) || differentGrid(asset)) conflict = true;
    const fill = sentinelFill(fields, asset, key === "scl" ? 1 : 3);
    if (fill === null) conflict = true;
    else if (fill !== undefined) pin.scene[key === "scl" ? "maskNoData" : "rgbNoData"] = fill;
    const itemBounds = fields["proj:bbox"], assetBounds = asset["proj:bbox"];
    if (itemBounds !== undefined && assetBounds !== undefined && !sameProjectedBounds(itemBounds, assetBounds))
      conflict = true;
    grids[key] = {
      bounds: assetBounds ?? itemBounds,
      shape: asset["proj:shape"] ?? fields["proj:shape"],
      transform: asset["proj:transform"] ?? fields["proj:transform"],
    };
  }
  // Preserve conflicts for duplicate and held IDs even without an item code.
  if (!conflict && fields["proj:epsg"] === undefined && fields["proj:code"] === undefined) return;
  const cloud = fields["eo:cloud_cover"];
  return { ...pin, grids, conflict, cloud: Number.isFinite(cloud) && cloud >= 0 && cloud <= 100 ? cloud : 101 };
}

function frameToUtm(frame, epsg) {
  if (epsg === epsgNumber(frame.epsg)) return (x, y) => [x, y];
  const project = proj4("EPSG:4326", "EPSG:" + epsg);
  return (x, y) => project.forward(frame.toGeographic(x, y));
}

// Cloud fraction schedules reads. Only local masks, valid TCI, the UTC
// acquisition day and stable scene ID decide the winner at each centre.
function byDay(a, b) {
  return b.scene.date.localeCompare(a.scene.date) || a.id.localeCompare(b.id);
}

function pinnedScenes(scenes, period) {
  if (!Array.isArray(scenes) || scenes.length > maxScenes)
    throw sourceError("Invalid number of pinned Sentinel-2 scenes.", "raster-grid");
  const pins = new Map();
  for (const scene of scenes) {
    const pin = scene && checkedPin(scene);
    if (!pin) throw sourceError("The pinned acquisition does not match its assets.", "raster-grid");
    if (!requested(pin, period)) continue;
    // checkedPin rebuilds each scene in canonical order from verified fields.
    const previous = pins.get(pin.id);
    if (previous && JSON.stringify(previous.scene) !== JSON.stringify(pin.scene))
      throw sourceError("Two zoom pins disagree about the same scene.", "raster-grid");
    pins.set(pin.id, pin);
  }
  return { candidates: [...pins.values()].sort(byDay) };
}

// Deduplicate across the entire response before scheduling any raster. A
// scene with two different registrations must not win by order or cloud rank.
function sameClaim(a, b) {
  function vector(x, y) {
    if (x === y) return true;
    if (!Array.isArray(x) || !Array.isArray(y)) return false;
    if (x.length === 9 && y.length === 6) return vector(y, x);
    if (x.length !== y.length && !(x.length === 6 && y.length === 9 &&
        y[6] === 0 && y[7] === 0 && y[8] === 1)) return false;
    return x.every((n, i) => Number.isFinite(n) && n === y[i]);
  }
  return a.scene.instant === b.scene.instant && a.scene.mask === b.scene.mask && a.scene.rgb === b.scene.rgb &&
    a.scene.maskNoData === b.scene.maskNoData && a.scene.rgbNoData === b.scene.rgbNoData &&
    ["visual", "scl"].every(key => {
      const x = a.grids[key], y = b.grids[key];
      return vector(x.shape, y.shape) && vector(x.transform, y.transform) && vector(x.bounds, y.bounds);
    });
}

async function chooseScenes(frame, signal, budget, period, reserve) {
  const pins = new Map(), conflicts = new Set();
  const counts = { returned: 0, rejected: 0, filtered: 0, duplicates: 0 };
  // Match the Worker's whole-second lower bound. Legacy automatic responses
  // can contain older observations. Explicit UTC bounds remain strict.
  const since = Math.floor(Date.now() / 1000) * 1000 - 370 * 86400000;
  let limited = false, incomplete = false, earlier = false, failure;
  // At the date line check the two halves in sequence. A refused first
  // request must stop the second before it discloses any further location.
  for (const bbox of geographicBoxes(frame)) {
    const params = catalogBounds(bbox);
    if (period.start) {
      params.set("start", period.start);
      params.set("end", period.end);
    }
    try {
      const result = await rasterRequest("/api/remote/earth?" + params, fetchSignal(signal, 12_000), budget, 2 * 1024 * 1024, undefined, reserve);
      if (!result) continue;
      const catalog = await result.json();
      const features = catalog?.features;
      if (!Array.isArray(features) || features.length > maxScenes)
        throw sourceError("The Sentinel-2 catalog response is invalid.", "raster-grid");
      limited ||= features.length === maxScenes;
      incomplete ||= catalog.limited === true ||
        (Number.isSafeInteger(catalog.numberMatched) && catalog.numberMatched > features.length);
      counts.returned += features.length;
      for (const feature of features) {
        const pin = catalogPin(feature, period);
        if (!pin) { counts.rejected++; continue; }
        if (!requested(pin, period)) { counts.filtered++; continue; }
        earlier ||= !period.start && Date.parse(feature.properties.datetime) < since;
        const previous = pins.get(pin.id);
        if (pin.conflict || (previous && !sameClaim(previous, pin))) {
          pins.delete(pin.id);
          conflicts.add(pin.id);
          counts.rejected++;
          continue;
        }
        if (previous || conflicts.has(pin.id)) counts.duplicates++;
        if (!conflicts.has(pin.id) && (!previous || pin.cloud < previous.cloud)) pins.set(pin.id, pin);
      }
    } catch (error) {
      signal.throwIfAborted();
      if (stopFallback(error)) throw error;
      failure = error;
    }
  }
  if (!pins.size && !conflicts.size && failure) throw failure;
  const sorted = [...pins.values()].sort((a, b) => a.cloud - b.cloud || byDay(a, b));
  return { candidates: sorted.slice(0, maxScenes), records: sorted, available: pins.size, catalog: counts, conflicts,
    limited: limited || pins.size > maxScenes, incomplete, earlier, failure };
}

export function pixelIndex(grid, crop, positions, index) {
  const res = pixelCoordinates(grid, positions, index, .5);
  if (!res) return -1;
  const x = Math.round(res[0]) - crop.window[0];
  const y = Math.round(res[1]) - crop.window[1];
  return x >= 0 && y >= 0 && x < crop.width && y < crop.height ? y * crop.width + x : -1;
}

function sameFootprint(a, b) {
  return a.epoch === b.epoch && ["west", "north", "east", "south"].every(side => Math.abs(a[side] - b[side]) <= .001);
}

function sameProjectedBounds(a, b) {
  return [a, b].every(box => Array.isArray(box) && box.length === 4 && box.every(Number.isFinite)) &&
    a.every((v, i) => Math.abs(v - b[i]) <= .001);
}

// The SCL and TCI assets have the same outer edges but different cell
// sizes. Check new claims against a retained grid even without a new TIFF.
function matchesProjectedGrid(claim, frame, spacing) {
  if (!claim) return true;
  const { shape, transform, bounds } = claim;
  const { west, south, east, north } = frame;
  if (bounds !== undefined && !sameProjectedBounds(bounds, [west, south, east, north])) return false;
  if (shape !== undefined && (!Array.isArray(shape) || shape.length !== 2 ||
      !shape.every(Number.isSafeInteger) || Math.abs(shape[0] * spacing - (north - south)) > .001 ||
      Math.abs(shape[1] * spacing - (east - west)) > .001)) return false;
  if (transform === undefined) return true;
  const expected = [spacing, 0, west, 0, -spacing, north, 0, 0, 1];
  return Array.isArray(transform) && [6, 9].includes(transform.length) &&
    transform.every((n, i) => n === expected[i]);
}

function registeredCrop(match, pin, mask) {
  const { base, grid, crop } = match;
  const { scene, grids } = pin;
  const bands = mask ? 1 : 3;
  const malformed = () => incompatibleGrid("The image or quality mask does not match its declared grid.");
  const west = base.cx - base.sx / 2, north = base.cy - base.sy / 2;
  const spacing = mask ? 20 : 10;
  const frame = {
    epsg: scene.epsg, west, north, columns: base.cols, rows: base.rows,
    east: west + spacing * base.cols, south: north - spacing * base.rows,
  };
  const reference = validateImageryGrid(base.image, frame, { allowMatrix: true });
  if (!reference) throw malformed();
  // A STAC-only fill applies to all zooms. A TIFF-only fill is equally
  // binding on a subsequent read of the same asset, even if a tag vanishes.
  const key = mask ? "maskNoData" : "rgbNoData";
  const fills = new Set([scene[key], reference.noData, grid.missing].filter(n => n != null));
  if (fills.size > 1) throw malformed();
  if (fills.size) scene[key] = grid.missing = fills.values().next().value;
  if (!matchesProjectedGrid(mask ? grids?.scl : grids?.visual, frame, spacing)) throw malformed();
  const footprint = { west, north, east: frame.east, south: frame.south, epoch: reference.epoch };
  if (scene.grid && !sameFootprint(scene.grid, footprint)) throw malformed();
  for (const image of new Set([base.image, grid.image])) {
    if (image.getSamplesPerPixel() !== bands || image.fileDirectory.getValue("PhotometricInterpretation") !== (mask ? 1 : 2))
      throw malformed();
    for (let i = 0; i < bands; i++) {
      if (image.getBitsPerSample(i) !== 8 || image.getSampleFormat(i) !== 1) throw malformed();
    }
  }
  if (grid !== base) {
    // Unverified averaging or interpolation of class numbers could turn a
    // combination of cloud and shadow into a spurious "clear" pixel.
    if (mask) throw sourceError("The native scene mask exceeds the crop limit.", "raster-limit");
    const tags = grid.image.fileDirectory;
    if (tags.hasTag("Orientation") && tags.actualizedFields.get(274) !== 1) throw malformed();
    if (["ModelTiepoint", "ModelPixelScale", "ModelTransformation", "GeoKeyDirectory"].some(tag => tags.hasTag(tag))) {
      const overview = validateImageryGrid(grid.image, { ...frame, columns: grid.cols, rows: grid.rows }, { allowMatrix: true });
      if (!overview || overview.epoch !== reference.epoch) throw malformed();
    }
  }
  if (!boundedRasterWindow(grid.image, crop.window))
    throw sourceError("This scene exceeds the raster decoding limit.", "raster-limit");
  return footprint;
}

// Include the outer half-cell of a decimated observation when possible.
// Native samples at its edges still determine whether a cached display may
// cover them. If the extra strip cannot fit, those edges stay unsupported.
function includeOuterCells(match, spacing) {
  const { grid, crop } = match;
  const x = Math.max(0, Math.ceil((spacing / grid.sx - 1) / 2));
  const y = Math.max(0, Math.ceil((spacing / -grid.sy - 1) / 2));
  if (!(x || y)) return;
  const [left, top, right, bottom] = crop.window;
  const window = [Math.max(0,left-x), Math.max(0,top-y), Math.min(grid.cols,right+x), Math.min(grid.rows,bottom+y)];
  const width = window[2] - window[0], height = window[3] - window[1];
  if (width * height <= maxCropPixels && boundedRasterWindow(grid.image, window))
    match.crop = { window, width, height };
}

async function sceneGeometry(frame, epsg, columns, rows, signal) {
  const positions = await projectedCenters({ ...frame, epsg: epsgNumber(frame.epsg) }, epsg, columns, rows, signal);
  signal?.throwIfAborted();
  const indices = new Uint32Array(columns * rows);
  for (let i = 0; i < indices.length; i++) indices[i] = i;
  return { epsg, positions, indices, toGeographic:frame.toGeographic };
}

// A projected centre belongs to one half-open pixel footprint. Do not clamp
// outside centres to the last good sample or copy a mask by array index.
function sceneIndex({ grid, crop }, positions, i) {
  const x = Math.floor((positions[i * 2] - grid.cx) / grid.sx + .5) - crop.window[0];
  const y = Math.floor((positions[i * 2 + 1] - grid.cy) / grid.sy + .5) - crop.window[1];
  return x >= 0 && x < crop.width && y >= 0 && y < crop.height ? y * crop.width + x : -1;
}

function inaccessible(error) {
  return error.reason === "denied" || error.reason === "retired" || [401, 403, 410].includes(error.status);
}

function insideScene(grid, east, north) {
  return east >= grid.west && east < grid.east && north <= grid.north && north > grid.south;
}

// Map the observation only once. Its coarse RGB cell may cross a tile,
// cloud or colour gap. Recheck each display centre on the actual grids
// even if the next crop is unavailable or the zoom allowance has ended.
/** @param {Float64Array} [positions] Projected display centres from sceneGeometry. */
export async function mapSatellitePlane(item, scene, parent, frame, signal = new AbortController().signal, positions) {
  signal.throwIfAborted();
  if (positions !== undefined && (!(positions instanceof Float64Array) || positions.length !== frame.columns * frame.rows * 2))
    throw Error("Image position count mismatch.");
  const { support } = item;
  const dx = (parent.east-parent.west) / parent.columns;
  const dy = (parent.north-parent.south) / parent.rows;
  const grid = support?.color;
  const native = grid && dx <= grid.dx && dy <= grid.dy;
  const plane = mapPlane(item, parent.columns, parent.rows, frame, parent, { blank: native });
  const tile = scene.grid;
  if (!tile || support === null || support?.changed) {
    plane.rgba.fill(0);
    plane.classes.fill(255);
    return plane;
  }
  const epsg = epsgNumber(frame.epsg);
  const project = epsg === scene.epsg ? null : frameToUtm(frame, scene.epsg);
  if (!positions && project && frame.columns * frame.rows > 4096)
    positions = await projectedCenters({ ...frame, epsg }, scene.epsg, frame.columns, frame.rows, signal);
  const pixels = new Uint32Array(plane.rgba.buffer);
  const original = new Uint32Array(item.rgba.buffer, item.rgba.byteOffset, item.classes.length);
  const inverse = native && project ? proj4("EPSG:" + scene.epsg, "EPSG:" + epsg) : null;
  function sourceIndex(color) {
    let px = grid.west + (color % grid.columns + .5) * grid.dx;
    let py = grid.north - (Math.floor(color / grid.columns) + .5) * grid.dy;
    if (inverse) [px, py] = inverse.forward([px, py]);
    // Equidistant parent samples can lie on the west/north and east/south
    // edges. Only the first of those edges belongs to this source cell.
    const col = Math.min(parent.columns-1, Math.max(0, Math.ceil((px-parent.west)/dx)-1));
    const row = Math.min(parent.rows-1, Math.max(0, Math.ceil((parent.north-py)/dy)-1));
    const match = (c,r) => {
      let u = parent.west + (c+.5)*dx, v = parent.north - (r+.5)*dy;
      if (project) [u, v] = project(u, v);
      return cell(grid, u, v) === color;
    };
    if (match(col,row)) return row * parent.columns + col;
    // At a UTM zone boundary the nearest sample can be across a rotated
    // edge. No adjacent sample may lend its colour without the same check.
    for (let r = Math.max(0,row-1); r <= Math.min(parent.rows-1,row+1); r++) {
      for (let c = Math.max(0,col-1); c <= Math.min(parent.columns-1,col+1); c++)
        if (match(c,r)) return r * parent.columns + c;
    }
    return -1;
  }
  let previousColor = -1, previousIndex = -1;
  function copy(i, east, north) {
    if (positions) {
      east = positions[2*i];
      north = positions[2*i+1];
    } else if (project) [east, north] = project(east, north);
    if (!insideScene(tile, east, north)) {
      pixels[i] = 0;
      plane.classes[i] = 255;
      return;
    }
    if (!support) return;
    const code = nativeClass(support, east, north);
    const color = cell(grid, east, north);
    let prior = plane.classes[i];
    if (!clearClasses.has(code) || !hasColor(support, color) ||
        (support.nativeGaps && knownNativeGap(support, east, north))) {
      pixels[i] = 0;
    } else if (native) {
      // The nearest display sample can belong to the next TCI pixel. Find
      // the retained sample nearest this source pixel's own centre instead.
      if (color !== previousColor) {
        previousIndex = sourceIndex(color);
        previousColor = color;
      }
      const j = previousIndex;
      pixels[i] = j < 0 ? 0 : original[j];
      prior = item.classes[j];
      if (j < 0 && support.border) {
        const edge = borderIndex(grid, color);
        if (edge >= 0) {
          plane.rgba.set(support.border.subarray(3*edge, 3*edge+3), 4*i);
          plane.rgba[4*i+3] = 255;
          prior = code;
        }
      }
    }
    if (prior !== code) pixels[i] = 0;
    plane.classes[i] = code;
  }
  const pause = workSlice(signal);
  for (let row = 0; row < frame.rows; row += 8) {
    await pause();
    visitGrid(frame, frame.columns, frame.rows, copy, signal, row, Math.min(row + 8, frame.rows));
  }
  // Another active window can disprove this cached support during a yield.
  if (support?.changed) {
    plane.rgba.fill(0);
    plane.classes.fill(255);
  }
  return plane;
}

// Original-view detail keeps only the scene, quality class and validity of
// the displayed texel. Bits 0–7 are SCL, bit 8 marks valid colour, bit 9
// marks a clear fill after a rejected sample. The remaining bits index
// the ordered pins (one-based, at most twelve).
const colorBit = 256;
const fallbackBit = 512;
const sceneStride = 1024;

function textureSampler(provenance, columns, rows, pins, loaded) {
  const entries = pins.map(({id, scene}) => {
    const item = loaded.find(row => row.id === id);
    const pitch = item?.delivered;
    return { id, date: scene.date, pitch: pitch && Number(pitch.toPrecision(4)), overview: item?.overview };
  });
  return (x, y) => {
    if (!(x >= 0 && x < 1 && y >= 0 && y < 1)) return "";
    const code = provenance[Math.floor(y * rows) * columns + Math.floor(x * columns)];
    if (!code) return "No clear sample";
    const { id, date, pitch, overview } = entries[Math.floor(code / sceneStride) - 1];
    const valid = code & colorBit;
    return "Sentinel-2 L2A · " + date + " UTC · " + classificationLabel(code & 255) +
      (valid ? "" : " · No clear sample") + " · " + id + (valid && overview ? " · Overview fallback" : code & fallbackBit ? " · Fallback" : "") +
      (valid ? " · 10 m at source · " + pitch + " m delivered" : "");
  };
}

// A provider can deliver the native classification but fail on colour.
// A fresh veto wins. Only the same authorized pin can lend its reviewed
// overview colour, at its actual coarser pitch and inside the pinned tile.
async function recoverScene(pin, geometry, window, previous, texture, ordinal, signal) {
  const { scene, id } = pin;
  const { grid } = scene;
  const { positions } = geometry;
  const { cached, parent, verified } = previous;
  const observation = await mapSatellitePlane(cached, scene, parent, window, signal, positions);
  const { rgba, classes, delivered } = observation;
  const pixels = new Uint32Array(rgba.buffer, rgba.byteOffset, classes.length);
  const display = texture && new Uint32Array(texture.rgba.buffer);
  const slot = ordinal * sceneStride;
  let count = 0;
  for (let i = 0; i < classes.length; ++i) {
    const j = 4 * i;
    if (texture?.rgba[j+3]) continue;
    const x = positions[2*i], y = positions[2*i+1];
    const inside = insideScene(grid, x, y);
    const code = inside ? (verified?.[i] ?? classes[i]) : 255;
    // Do not borrow a neighbouring land pixel to represent water or vice versa.
    const valid = clearClasses.has(code) && code === classes[i] && rgba[j+3] === 255;
    classes[i] = code;
    if (!valid) pixels[i] = 0;
    else count++;
    if (texture) {
      if (valid) display[i] = pixels[i];
      if (valid || (!texture.provenance[i] && code !== 255))
        texture.provenance[i] = slot + (valid ? colorBit + fallbackBit : 0) + code;
    }
  }
  return { id, scene, count, delivered, overview: true, observation: !texture && { ...observation, overview: true } };
}

// Recheck the exact source cells represented by the retained RGB plane.
// A missing native mask leaves the same centers as our only quality proof.
// Compare bytes only on a matching decoded level and never across dates.
async function changedCenters({ cached, parent }, geometry, raster, values, color, signal) {
  const { columns, rows } = parent;
  if (!cached.classes || cached.classes.length !== columns * rows) return false;
  const { grid } = raster;
  if (color) {
    const level = cached.support?.color;
    const [dx, dy] = level ? [level.dx, level.dy] : cached.colorStep ?? [];
    if (dx !== grid.sx || dy !== -grid.sy) return false;
  }
  // A review grid can be one row shorter than the original after rounding.
  // Its nearest-neighbour copies still describe the initial source centers.
  const [width, height] = cached.colorGrid ?? [columns, rows];
  const u = width !== columns && sampleAxis(width, columns);
  const v = height !== rows && sampleAxis(height, rows);
  const epsg = epsgNumber(parent.epsg);
  const projected = epsg !== geometry.epsg && await projectedCenters(
    { ...parent, epsg, toGeographic:geometry.toGeographic }, geometry.epsg, width, height, signal);
  const dx = (parent.east - parent.west) / width, dy = (parent.north - parent.south) / height;
  const xy = [0,0];
  let changed = false;
  function check(i, x, y) {
    if (changed || cached.classes[i] === 255) return;
    const p = 4*i;
    if (color && !cached.rgba[p+3] && (cached.support || !clearClasses.has(cached.classes[i]))) return;
    let source = i;
    if (u || v) {
      const col = i % columns, row = Math.floor(i / columns);
      const a = u ? u[col] : col, b = v ? v[row] : row;
      source = b*width + a;
      x = parent.west + (a+.5)*dx;
      y = parent.north - (b+.5)*dy;
    }
    xy[0] = x;
    xy[1] = y;
    const index = projected ? sceneIndex(raster, projected, source) : sceneIndex(raster, xy, 0);
    if (index < 0) return;
    if (color) {
      const k = 3*index;
      changed = cached.rgba[p+3] === 255
        ? !validColor(values, k, grid.missing) || cached.rgba[p] !== values[k] ||
          cached.rgba[p+1] !== values[k+1] || cached.rgba[p+2] !== values[k+2]
        : validColor(values, k, grid.missing);
    } else changed = cached.classes[i] !== (values[index] === grid.missing ? 0 : values[index]);
  }
  const pause = workSlice(signal);
  for (let row = 0; row < rows && !changed; row += 8) {
    await pause();
    visitGrid(parent, columns, rows, check, signal, row, Math.min(row + 8, rows));
  }
  signal.throwIfAborted();
  return changed;
}

// A new working grid can skip a native mask cell that the previous overview
// used. Compare the common 20 m cells directly, including the outer strip.
function changedMask(prior, footprint, { grid, crop }, flags) {
  const { mask, classes, uniform } = prior;
  const left = Math.round((mask.west - footprint.west) / grid.sx);
  const top = Math.round((mask.north - footprint.north) / grid.sy);
  if (left < 0 || top < 0 || left + mask.columns > grid.cols || top + mask.rows > grid.rows ||
      Math.abs(footprint.west + left * grid.sx - mask.west) > .001 ||
      Math.abs(footprint.north + top * grid.sy - mask.north) > .001)
    throw incompatibleGrid("The scene mask no longer matches the previous grid.");
  const [x, y, right, bottom] = crop.window;
  for (let row = Math.max(top, y); row < Math.min(top + mask.rows, bottom); row++) {
    for (let col = Math.max(left, x); col < Math.min(left + mask.columns, right); col++) {
      const value = flags[(row - y) * crop.width + col - x];
      const before = classes?.[(row - top) * mask.columns + col - left] ?? uniform;
      if (before !== (value === grid.missing ? 0 : value)) return true;
    }
  }
  return false;
}

// A shift by half a pixel can skip the first row or column even at
// native pitch. Check the entire overlap at the same decoded level.
function changedColorSupport(prior, { grid, base, crop }, pixels) {
  const sameLevel = prior.color.dx === grid.sx && prior.color.dy === -grid.sy;
  // A transparent 10 m cell under a valid overview isn't a changed scene.
  // Keep its exact location so a later outage cannot paint across the gap.
  const gaps = grid === base && prior.nativeGaps;
  if (!sameLevel && !gaps) return false;
  if (!prior.gaps && !prior.border && !pixels.includes(0) && (!grid.missing || !pixels.includes(grid.missing))) return false;
  const [left, top] = crop.window;
  for (let i = 0; i < pixels.length; i += 3) {
    const valid = validColor(pixels, i, grid.missing);
    if (valid && (gaps || (!prior.gaps && !prior.border))) continue;
    const east = grid.cx + (left + i / 3 % crop.width) * grid.sx;
    const north = grid.cy + (top + Math.floor(i / 3 / crop.width)) * grid.sy;
    if (gaps) {
      const k = cell(gaps, east, north);
      if (k >= 0) gaps.bits[k >> 3] |= 1 << (k & 7);
      continue;
    }
    const k = cell(prior.color, east, north);
    if (k < 0 || !clearClasses.has(nativeClass(prior, east, north))) continue;
    if (valid !== hasColor(prior, k)) return true;
    if (valid && prior.border) {
      const j = 3 * borderIndex(prior.color, k);
      if (j >= 0 && (prior.border[j] !== pixels[i] || prior.border[j+1] !== pixels[i+1] ||
          prior.border[j+2] !== pixels[i+2])) return true;
    }
  }
  return false;
}

// A live observer invalidates the entire view. Standalone pinned reads can
// only prevent reuse of the disputed native support in a later fallback.
function changedSupport(previous) {
  if (previous.observed) throw sourceError("The pinned scene changed.", "raster-conflict");
  previous.cached.support.changed = true;
}

async function readScene(pin, geometry, sampleSpacing, budget, signal, texture, reserve, pinned, ordinal,
  { previous, held, withdraw }) {
  const { positions, indices } = geometry;
  const { scene, id } = pin;
  const classes = texture && !previous ? undefined : new Uint8Array(indices.length).fill(255);
  const slot = ordinal * sceneStride;
  // For a pin, a verified empty mask is a result. Discovery only retains
  // useful planes. A failed read must still take the separate outage path.
  function result(footprint, delivered, count = 0, rgba = texture?.rgba ?? new Uint8ClampedArray(indices.length * 4)) {
    const observation = !texture && {
      id, date: scene.date, label: "Sentinel-2 L2A", product: "satellite",
      credit: sentinelCredit([scene.date]), native: 10, delivered,
      registration: "grid", residualM: null, checkpoints: 0, rgba, classes,
    };
    return { id, scene: { ...scene, grid: footprint }, observation, count, delivered };
  }
  // The pinned native bounds are already known. Never magnify an
  // overview cell into a window beyond the edge of the original tile.
  const grid = scene.grid;
  if (grid && !indices.some(i => insideScene(grid, positions[2*i], positions[2*i+1])))
    return result(grid, Math.max(10, sampleSpacing));

  const masked = await openCrop(scene.mask, positions, indices, budget, signal, reserve);
  if (!masked) {
    if (grid || held) throw incompatibleGrid("The pinned mask no longer covers its declared grid.");
    return;
  }
  const support = registeredCrop(masked, pin, true);
  if (!pinned) includeOuterCells(masked, sampleSpacing);
  const mask = masked.grid;
  const flags = await mask.image.readRasters({ window: masked.crop.window, samples: [0], interleave: true, signal })
    .catch(error => { throw masked.client.failure ?? error; });
  signal.throwIfAborted();
  if (flags.length !== masked.crop.width * masked.crop.height)
    throw sourceError("The scene mask is incomplete.", "raster-grid");
  if (held?.scene?.grid && !sameFootprint(held.scene.grid, support)) {
    withdraw("The scene grid changed.");
    held = undefined;
  }
  const prior = previous?.cached.support;
  const reference = prior ?? held?.support;
  const samples = previous?.observed || prior ? previous : held?.samples;
  if ((reference && changedMask(reference, support, masked, flags)) ||
      (!reference && samples && await changedCenters(samples, geometry, masked, flags, false, signal))) {
    if (previous) changedSupport(previous);
    else withdraw("The scene classification changed.");
  }
  const clear = new Uint32Array(indices.length);
  let eligible = 0;
  for (let i = 0; i < indices.length; i++) {
    if (texture?.rgba[4 * i + 3]) continue;
    const k = sceneIndex(masked, positions, i);
    if (k < 0) continue;
    const value = flags[k] === mask.missing ? 0 : flags[k];
    if (classes) classes[i] = value;
    if (clearClasses.has(value)) clear[eligible++] = i;
    else if (texture && !texture.provenance[i]) texture.provenance[i] = slot + value;
  }
  // An empty coarser display alone cannot disprove a finer held sample.
  if (!eligible) {
    if (held && !flags.some(value => value !== mask.missing && clearClasses.has(value)))
      withdraw("The updated scene mask has no clear samples.");
    return pinned ? result(support, Math.max(10, sampleSpacing)) : undefined;
  }

  if (previous) previous.verified = classes;
  const photo = await openCrop(scene.rgb, positions, clear.subarray(0, eligible), budget, signal, reserve);
  if (!photo) throw incompatibleGrid("The scene does not cover its clear mask.");
  const footprint = registeredCrop(photo, pin, false);
  if (!sameFootprint(footprint, support))
    throw incompatibleGrid("The scene and quality mask footprints differ.");
  const rgb = photo.grid;
  if (!pinned) includeOuterCells(photo, sampleSpacing);
  const pixels = await rgb.image.readRGB({ window: photo.crop.window, interleave: true, signal })
    .catch(error => { throw photo.client.failure ?? error; });
  signal.throwIfAborted();
  if (pixels.length !== photo.crop.width * photo.crop.height * 3)
    throw sourceError("The true colour image is incomplete.", "raster-grid");
  if ((reference && changedColorSupport(reference, photo, pixels)) ||
      (samples && await changedCenters(samples, geometry, photo, pixels, true, signal))) {
    if (previous) changedSupport(previous);
    else withdraw("Colour samples have changed.");
  }
  const rgba = texture?.rgba ?? new Uint8ClampedArray(indices.length * 4);
  const coarser = rgb !== photo.base && prior;
  let count = 0;
  for (let j = 0; j < eligible; j++) {
    const i = clear[j], src = sceneIndex(photo, positions, i) * 3;
    const red = pixels[src], green = pixels[src + 1], blue = pixels[src + 2];
    const valid = validColor(pixels, src, rgb.missing) &&
      !(coarser && knownNativeGap(coarser, positions[i*2], positions[i*2+1]));
    if (texture && (valid || !texture.provenance[i])) {
      const fallback = texture.provenance[i] ? fallbackBit : 0;
      texture.provenance[i] = slot + fallback + (valid ? colorBit : 0) + flags[sceneIndex(masked, positions, i)];
    }
    if (!valid) continue;
    rgba[i * 4] = red;
    rgba[i * 4 + 1] = green;
    rgba[i * 4 + 2] = blue;
    rgba[i * 4 + 3] = 255;
    count++;
  }
  if (!count && !pinned) {
    if (held?.support?.color.dx === rgb.sx && held.support.color.dy === -rgb.sy &&
        !pixels.some((_, i) => i % 3 === 0 && validColor(pixels, i, rgb.missing)))
      withdraw("The updated scene has no valid colour samples.");
    return;
  }
  const loaded = result(footprint, Math.max(sampleSpacing, rgb.sx, -rgb.sy), count, rgba);
  if (loaded.observation && !pinned) {
    const border = sampleSpacing <= 10 && (
      sceneIndex(photo, positions, 0) !== 0 ||
      sceneIndex(photo, positions, indices.length-1) !== photo.crop.width * photo.crop.height - 1
    );
    loaded.observation.support = nativeSupport(masked, flags, photo, pixels, border, rgb !== photo.base);
  }
  return loaded;
}

const classifications = [
  "No data", "Saturated or defective", "Dark area or terrain shadow", "Cloud shadow",
  "Vegetation", "Non-vegetated", "Water", "Unclassified", "Possible cloud", "Cloud", "Cirrus", "Snow or ice"
];

export function classificationLabel(code) {
  return classifications[code] ?? "Unknown quality";
}

function canvasFor(rgba, columns, rows) {
  const canvas = document.createElement("canvas");
  canvas.width = columns;
  canvas.height = rows;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.putImageData(new ImageData(rgba, columns, rows), 0, 0);
  return canvas;
}

// Paint in acquisition order without altering the independent class and
// colour planes. A day can include several tiles. An ID is a single tile.
function fillGaps(image, plane) {
  let count = 0;
  for (let j = 0; j < image.length; j += 4) {
    if (image[j + 3] || !plane[j + 3]) continue;
    image[j] = plane[j];
    image[j + 1] = plane[j + 1];
    image[j + 2] = plane[j + 2];
    image[j + 3] = 255;
    count++;
  }
  return count;
}

function satelliteInspection(loaded, columns, rows, report) {
  const observations = loaded.map(item => item.observation);
  const scenes = loaded.map(item => item.scene);
  const dates = [...new Set(observations.map(o => o.date))];
  const eligible = (o, key) => key === undefined || key === "" || o.date === key || o.id === key;
  return {
    ...report, columns, rows, observations, scenes, dates,
    planeBytes: observations.length * columns * rows * 5,
    supportBytes: observations.reduce((sum, item) => sum + supportBytes(item.support), 0),
    sample(x, y, key) {
      if (!(x >= 0 && x < 1 && y >= 0 && y < 1)) return "Outside the overview";
      const i = Math.floor(y * rows) * columns + Math.floor(x * columns);
      const match = observations.find(o => eligible(o, key) && o.rgba[4 * i + 3]);
      const plane = match ?? observations.find(o => eligible(o, key) && o.classes[i] !== 255);
      if (!plane) return "No clear sample";
      const label = classificationLabel(plane.classes[i]);
      return plane.date + " · " + label + (match ? "" : " · No clear sample") + " · " + plane.id;
    },
    preview(key) {
      const selected = observations.filter(o => o.date === key || o.id === key);
      if (!selected.length) return null;
      const rgba = new Uint8ClampedArray(columns * rows * 4);
      let covered = 0;
      for (const plane of selected) covered += fillGaps(rgba, plane.rgba);
      const canvas = canvasFor(rgba, columns, rows);
      return canvas && { url: canvas.toDataURL("image/png"), coverage: covered / (columns * rows) };
    },
  };
}

function displayScene(loaded, columns, rows, report, texture) {
  const totalPixels = columns * rows;
  const rgba = texture?.rgba ?? new Uint8ClampedArray(totalPixels * 4);
  const scenes = [], contributions = [], originalContributors = [];
  let covered = 0, sampleSpacing = 0;
  const ranked = [...loaded].sort(byDay);
  for (const item of ranked) {
    const pixels = texture ? item.count : fillGaps(rgba, item.observation.rgba);
    if (!pixels) continue;
    scenes.push(item.scene);
    originalContributors.push(item.id);
    contributions.push({ date: item.scene.date, pixels });
    sampleSpacing = Math.max(sampleSpacing, item.delivered);
    covered += pixels;
  }
  const canvas = canvasFor(rgba, columns, rows);
  if (!canvas) return null;
  const dates = [...new Set(scenes.map(scene => scene.date))].sort();
  const date = dates.length > 1 ? dates[0] + " to " + dates.at(-1) : dates[0];
  return {
    ...(texture ? {
      image: canvas, sample: textureSampler(texture.provenance, columns, rows, texture.pins, ranked),
      contributors: ranked.filter(item => item.count).map(({id, scene}) => ({
        id, product: "satellite", date: scene.date, credit: sentinelCredit([scene.date]),
      })),
      degraded: report.checked < texture.pins.length && covered < totalPixels || report.unavailable,
    } : { url: canvas.toDataURL("image/png") }),
    credit: dates.length ? sentinelCredit(dates) : "", scenes,
    inspection: texture ? undefined : satelliteInspection(ranked, columns, rows, { ...report, originalContributors }),
    contributions, totalPixels, date, nativeSpacing: 10, sampleSpacing,
    coveragePercent: 100 * covered / totalPixels, coverage: covered / totalPixels, class: "satellite",
  };
}

export function satelliteReport(s) {
  const period = s.start && s.end ? s.start + " to " + s.end + " UTC · " : "Prior 370 days requested · ";
  const counts = s.catalog;
  const receipt = counts ? [
    counts.returned + (counts.returned === 1 ? " record returned" : " records returned"),
    counts.rejected + " rejected",
    counts.filtered + " outside the filter",
    counts.duplicates + (counts.duplicates === 1 ? " duplicate" : " duplicates"),
  ].join(" · ") + ". " : "";
  const checked = s.available ? "Checked " + s.checked + " of " + s.available +
    (s.available === 1 ? " eligible scene." : " eligible scenes.") : "No eligible scenes to check.";
  const earlier = s.earlier ? " The catalog included eligible scenes earlier than requested." : "";
  const result = ("Sentinel-2 · " + period + receipt + checked + earlier + " " + s.stop).trim();
  return result + " Earth Search can omit acquisitions, even on a short page.";
}

/** Create a texture for the exact study frame. Cloud and missing pixels are transparent.
 * The caller owns the study deadline and passes its existing budget on every search.
 * A preview is a local, revocable view and never changes the original dataset.
 * Discovery may recheck a held ID. Withdraw it once on contradictory evidence,
 * even if a later colour read fails. Pinned zoom has its own recovery path.
 * A live native zoom can observe a conflict and repaint before this read aborts.
 * @param {{frame: object, signal?: AbortSignal, onProgress?: (text:string) => void,
 *   onEmpty?: (notice:string) => void, onPreview?: (view:object) => void, scenes?: object[], pixels?: number, textureOnly?: boolean,
 *   recheck?: (id:string) => {scene?: import("./landscape/imagery-types.ts").SatelliteScene,
 *     samples?: {cached:import("./landscape/imagery-types.ts").ImageryObservation,parent:object},
 *     support?: import("./landscape/imagery-support.ts").SatelliteSupport|null, withdraw:(why:string)=>void}|undefined,
 *   onConflict?: (id:string) => void,
 *   nativeZoom?: boolean, allowRecovery?: boolean, finalGrid?: boolean, overview?: { grid: object, observations: object[] }, planeBytes?: number, reserveRegional?: boolean, start?: string, end?: string, date?: string, acquisition?: string,
 *   budget?: {remaining:number, requests?:number, stopped?:Error}}} options
 */
export async function loadGlobalImagery({ frame, signal, onProgress, onPreview, onEmpty, recheck, onConflict, scenes: sourceScenes, pixels = 768,
  textureOnly = false, nativeZoom = false, allowRecovery = true, finalGrid = false, overview, planeBytes = maxPlaneBytes, reserveRegional = false, start, end, date, acquisition,
  budget = { remaining: 40 * 1024 * 1024, requests: 32 } }) {
  // The incoming survey locates the window. Its row count is independent
  // of the output texture and the separate limits on decoded TIFF crops.
  validateFrame(frame, maxSurveyCells);
  signal?.throwIfAborted();
  const original = nativeZoom && sourceScenes !== undefined && overview;
  const observe = nativeZoom && sourceScenes !== undefined && onConflict;
  // A spent display allowance may still need an exact clip of previously
  // authorized samples. Access loss always invalidates that permission.
  if (budget?.stopped && (!original || !allowRecovery || inaccessible(budget.stopped))) throw budget.stopped;
  const period = searchPeriod(start, end, date, acquisition);
  if (!Number.isSafeInteger(pixels) || pixels < 2 || pixels > 1024)
    throw sourceError("The image window is too large.", "raster-limit");
  const width = frame.east - frame.west, height = frame.north - frame.south;
  const step = Math.max(10, Math.max(width, height) / pixels);
  // A detail texture owns the exact requested edges. Sample its final
  // centers once, without decimating a padded or rounded-up intermediate.
  const axis = length => Math.min(pixels, Math.max(2,
    nativeZoom ? Math.floor(length / step + 1e-8) : Math.ceil(length / step)));
  // A mixed aerial window can have sub-metre output pixels. Evaluate the
  // actual source cell at each output center once. Rounding to an intermediate
  // 10 m window and then resizing it can move the classification boundary.
  if (finalGrid && (!nativeZoom || textureOnly || sourceScenes?.length !== 1 ||
      frame.columns > pixels || frame.rows > pixels))
    throw sourceError("Invalid display grid for a pinned scene.", "raster-grid");
  const columns = finalGrid ? frame.columns : axis(width);
  const rows = finalGrid ? frame.rows : axis(height);
  const cells = columns * rows;
  const sampleSpacing = Math.max(10, width / columns, height / rows);
  const reserve = reserveRegional && !textureOnly && sourceScenes === undefined;
  const planeSize = 5 * cells;
  let space = Math.min(planeBytes, maxPlaneBytes) - (reserve ? planeSize * regionalReserve.planes : 0);
  if (!textureOnly && (!Number.isSafeInteger(planeBytes) || space < planeSize))
    throw sourceError("The retained image memory limit was reached.", "raster-limit");

  onProgress?.("Looking for clear Sentinel-2 imagery…");
  // Leave time to apply verified mask vetoes even if a colour read times
  // out inside the 29 s display deadline or the 35 s discovery deadline.
  const active = fetchSignal(signal, nativeZoom ? 27_000 : 34_000);
  const search = sourceScenes === undefined
    ? await chooseScenes(frame, active, budget, period, reserve)
    : pinnedScenes(sourceScenes, period);
  active.throwIfAborted();
  const { candidates, limited, conflicts } = search;
  for (const id of conflicts ?? []) {
    signal?.throwIfAborted();
    recheck?.(id)?.withdraw("Conflicting catalog records for this scene ID. Search again to verify it.");
  }
  // A confirmed change is evidence even if the budget runs out before
  // this scene's rasters. A missing declaration cannot relax a pinned fill.
  const retained = new Map();
  for (const { id, scene, grids } of search.records ?? []) {
    const held = recheck?.(id);
    if (!held) continue;
    retained.set(id, held);
    const old = held.scene;
    if (!old) continue;
    const changed = ["maskNoData", "rgbNoData"].some(key =>
      scene[key] !== undefined && scene[key] !== (old[key] ?? 0));
    const shifted = old.grid && (!matchesProjectedGrid(grids.scl, old.grid, 20) ||
      !matchesProjectedGrid(grids.visual, old.grid, 10));
    if (changed || shifted || (old.instant && old.instant !== scene.instant)) {
      retained.delete(id);
      held.withdraw("The acquisition, grid or missing values changed. Earlier samples were withdrawn.");
    } else {
      for (const key of ["maskNoData", "rgbNoData"])
        if (old[key] !== undefined) scene[key] ??= old[key];
    }
  }
  const texture = textureOnly && candidates.length ? {
    rgba: new Uint8ClampedArray(cells * 4), provenance: new Uint16Array(cells), pins: candidates.sort(byDay),
  } : undefined;
  const loaded = [];
  const report = { start: period.start, end: period.end, catalog: search.catalog, earlier: search.earlier,
    available: search.available ?? candidates.length, checked: 0, stop: "" };
  const outputGrid = { ...frame, columns, rows };
  let geometry, firstError = search.failure, painted = 0, completed = 0, excluded = 0, halted;
  for (const [ordinal, pin] of candidates.entries()) {
    signal?.throwIfAborted();
    if (!texture && space < planeSize) {
      report.stop = reserve ? overviewLimit("image memory").message : "Retained image memory limit reached. More scenes may exist.";
      break;
    }
    const cached = original && pin.scene.grid && original.observations.find(o => o.id === pin.id && o.date === pin.scene.date);
    const previous = cached?.classes && { cached, parent: original.grid, observed: !!observe };
    let item, held;
    function withdraw(why) {
      held?.withdraw(why);
      held = undefined;
    }
    try {
      if (halted) throw halted;
      active.throwIfAborted();
      if (budget?.stopped) throw budget.stopped;
      const exhausted = rasterLimit(budget);
      if (exhausted) throw exhausted;
      if (reserve) checkRegionalReserve(budget, 1);
      if (geometry?.epsg !== pin.scene.epsg)
        geometry = await sceneGeometry(frame, pin.scene.epsg, columns, rows, active);
      held = retained.get(pin.id);
      report.checked++;
      item = await readScene(pin, geometry, sampleSpacing, budget, active, texture, reserve,
        sourceScenes !== undefined, ordinal + 1, { previous, held, withdraw });
      active.throwIfAborted();
      completed++;
    } catch (error) {
      signal?.throwIfAborted();
      if (inaccessible(error)) throw error;
      const mismatch = error.code === "raster-grid" && error.incompatible;
      if (observe && (mismatch || error.code === "raster-conflict")) {
        active.throwIfAborted();
        observe(pin.id);
        throw new DOMException("The pinned scene changed.", "AbortError");
      }
      if (sourceScenes === undefined && mismatch) {
        withdraw("The updated scene has an incompatible grid.");
        excluded++;
        continue;
      }
      if (previous && allowRecovery) {
        // A quota or retry stop prevents further network reads. Remaining
        // pins can only use their local samples for this display window.
        if (stopFallback(error) || active.aborted) halted = error;
        firstError ??= error;
        if (geometry?.epsg !== pin.scene.epsg)
          geometry = await sceneGeometry(frame, pin.scene.epsg, columns, rows, signal);
        item = await recoverScene(pin, geometry, outputGrid, previous, texture, ordinal + 1, signal);
      } else {
        if (completed && (error.code === "raster-limit" || active.aborted)) {
          report.stop = active.aborted ? "Search time limit reached." : error.message;
          break;
        }
        if (stopFallback(error) || active.aborted) throw error;
        firstError ??= error;
        continue;
      }
    }
    if (!item) continue;
    if (!texture) {
      space -= planeSize;
      // A repeated lookup can fit its display plane but lack room for a
      // second copy of identical native support. Share only after checking
      // its full contents against a still-authorized scene.
      const prior = held?.support;
      const reuse = prior && recheck?.(pin.id)?.support === prior && sameSupport(prior, item.observation.support);
      if (reuse) item.observation.support = prior;
      const extra = reuse ? 0 : supportBytes(item.observation.support);
      if (extra > space) {
        const color = item.observation.support.color;
        item.observation.colorStep = [color.dx, color.dy];
        item.observation.support = null;
        report.stop = "Retained image memory limit reached. No finer cached mask for this scene.";
        space = 0;
      } else space -= extra;
    }
    loaded.push(item);
    if (texture) {
      painted += item.count;
      // A zoom has a pre-ranked set of pins and no date history to retain.
      if (painted === cells) break;
    } else if (onPreview && loaded.length === 1 && report.checked < candidates.length) {
      const preview = displayScene(loaded, columns, rows, { ...report, stop: "Checking more scenes…" });
      if (preview) onPreview(preview);
    }
  }
  signal?.throwIfAborted();
  if (!loaded.length && firstError && firstError.code !== "raster-missing" && !conflicts?.size) throw firstError;
  if (limited) report.stop += (report.stop ? " " : "") + "Catalog limit of 12 scenes reached. More may exist.";
  else if (search.incomplete) report.stop += (report.stop ? " " : "") + "Catalog page incomplete. More scenes may exist.";
  if (!report.stop && report.available && report.checked === report.available)
    report.stop = "Reached the end of the eligible catalog entries.";
  if (excluded) report.stop += excluded === 1 ? " 1 scene excluded for an incompatible grid." :
    " " + excluded + " scenes excluded for incompatible grids.";
  if (conflicts?.size) report.stop += conflicts.size === 1 ? " Conflicting records for one scene ID excluded." :
    " Conflicting records for " + conflicts.size + " scene IDs excluded.";
  report.unavailable = !!firstError || excluded > 0 || !!conflicts?.size;
  if (firstError) report.stop += " Some imagery was unavailable.";
  if (!loaded.length) {
    const notice = satelliteReport(report) + " No usable imagery in this search.";
    onEmpty?.(notice);
    if (excluded && !completed) throw sourceError(notice, "raster-grid");
    return null;
  }
  return displayScene(loaded, columns, rows, report, texture);
}
