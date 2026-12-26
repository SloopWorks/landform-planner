import { BaseClient, BaseResponse, fromCustomClient } from "geotiff";
import proj4 from "proj4";

const noData = -32768;
const earthSearch = "https://earth-search.aws.element84.com/v1/search";
const sentinelBucket = "sentinel-cogs.s3.us-west-2.amazonaws.com";
const maxCropPixels = 1_100_000;
const maxTiles = 12;
const clearClasses = new Set([2, 4, 5, 6, 11]);

function sourceError(message, code) {
  return Object.assign(new Error(message), { code });
}

function fetchSignal(signal, duration) {
  const deadline = AbortSignal.timeout(duration);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

class RasterResponse extends BaseResponse {
  constructor(response) {
    super();
    this.response = response;
  }

  get status() { return this.response.status; }

  getHeader(name) { return this.response.headers.get(name) ?? undefined; }

  getData() { return this.response.arrayBuffer(); }
}

class RasterClient extends BaseClient {
  constructor(url, budget) {
    super(url);
    this.budget = budget;
  }

  async request({ headers, signal } = {}) {
    if (this.budget.requests != null && this.budget.requests-- <= 0) {
      throw sourceError("This area requires too many raster requests. Try a smaller area.", "raster-limit");
    }
    const response = await fetch(this.url, { headers, signal: fetchSignal(signal, 20_000) });
    if (response.status !== 206) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 404) throw sourceError("A public raster tile is missing.", "raster-missing");
      throw sourceError("The public raster service did not provide a partial response.", "raster-upstream");
    }
    const bytes = Number(response.headers.get("Content-Length"));
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || this.budget.remaining < bytes) {
      await response.body?.cancel().catch(() => {});
      throw sourceError("This area's raster exceeded the free transfer limit. Try a smaller area.", "raster-limit");
    }
    this.budget.remaining -= bytes;
    return new RasterResponse(response);
  }
}

function openRaster(path, budget, signal) {
  // Fetch coherent ranges and keep only a small block cache between TIFF header and crop reads.
  return fromCustomClient(new RasterClient(path, budget), { blockSize: 65536, cacheSize: 32 }, signal);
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

function validateFrame(frame) {
  const { west, south, east, north, columns, rows, lon, lat } = frame;
  if (![west, south, east, north, lon, lat].every(Number.isFinite)
      || east <= west || north <= south || Math.max(east - west, north - south) > 117_000
      || Math.abs(lat) > 90 || !Number.isSafeInteger(columns) || !Number.isSafeInteger(rows)
      || columns < 2 || rows < 2 || columns * rows > maxCropPixels
      || typeof frame.toGeographic !== "function") {
    throw sourceError("The study area is outside the supported terrain footprint. Try a smaller area.", "frame-limit");
  }
}

function visitGrid(frame, columns, rows, visitor, signal) {
  const stepX = (frame.east - frame.west) / columns;
  const stepY = (frame.north - frame.south) / rows;
  for (let row = 0; row < rows; row++) {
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

function rasterLayout(image) {
  const [tieX, tieY] = image.getOrigin();
  const [sx, sy] = image.getResolution();
  const transform = image.fileDirectory?.getValue("ModelTransformation");
  if (!(sx > 0 && sy < 0) || !Number.isFinite(tieX) || !Number.isFinite(tieY)
      || transform && (transform[1] || transform[4])) {
    throw sourceError("The source raster grid is not north-up.", "raster-grid");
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

export async function openCrop(path, positions, indices, budget, signal) {
  const tiff = await openRaster(path, budget, signal);
  const base = rasterLayout(await tiff.getImage());
  const baseCrop = windowFor(base, positions, indices);
  if (!baseCrop) return null;
  if (baseCrop.width * baseCrop.height <= maxCropPixels) return { grid: base, crop: baseCrop, tiff };

  // TIFF pyramid levels may omit georeferencing tags. They share the base image's outer footprint.
  for (let level = 1, count = await tiff.getImageCount(); level < count; level++) {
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
    if (crop && crop.width * crop.height <= maxCropPixels) return { grid, crop, tiff };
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
  if (expectedCrs && (grid.epsg !== expectedCrs || grid.image.getSamplesPerPixel() !== 1)) return 0;
  if (!boundedRasterWindow(grid.image,crop.window)) throw sourceError("The source exceeds the raster decoding limit.", "raster-limit");
  const data = await grid.image.readRasters({ window: crop.window, samples: [0], interleave: true, signal });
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
export async function loadGlobalTerrain({ frame, signal, onProgress, tiles: sourceTiles }) {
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
  const budget = { remaining: 40 * 1024 * 1024 };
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
        if (error.code === "raster-limit") throw error;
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

function sentinelRoute(href, kind) {
  if (typeof href !== "string") return null;
  let url;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const direct = url.protocol === "https:" && url.hostname === sentinelBucket;
  const s3 = url.protocol === "s3:" && url.hostname === "sentinel-cogs";
  const path = /^\/sentinel-s2-l2a-cogs\/([\w/-]+\/(TCI|SCL)\.tif)$/.exec(url.pathname);
  if ((!direct && !s3) || !path || path[2] !== kind) return null;
  return `/api/global/sentinel/${path[1]}`;
}

function epsgNumber(value) {
  return Number(String(value ?? "").replace(/^EPSG:/i, ""));
}

function frameToUtm(frame, epsg) {
  if (epsg === epsgNumber(frame.epsg)) return (x, y) => [x, y];
  const hemisphere = Math.floor(epsg / 100);
  const zone = epsg % 100;
  if (![326, 327].includes(hemisphere) || zone < 1 || zone > 60) return null;
  const project = proj4("EPSG:4326", `+proj=utm +zone=${zone}${hemisphere === 327 ? " +south" : ""} +datum=WGS84 +units=m +no_defs`);
  return (x, y) => project.forward(frame.toGeographic(x, y));
}

async function chooseScenes(frame, signal) {
  const start = new Date(Date.now() - 370 * 86400 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const requests = geographicBoxes(frame).map(async bbox => {
    const url = new URL(earthSearch);
    url.search = new URLSearchParams({
      bbox: bbox.join(","), collections: "sentinel-2-l2a", datetime: `${start}/..`, limit: "12",
    });
    const result = await fetch(url, { signal: fetchSignal(signal, 12_000) });
    if (!result.ok) throw sourceError("The Sentinel-2 catalog is temporarily unavailable.", "aerial-upstream");
    return (await result.json()).features ?? [];
  });
  const result = await Promise.allSettled(requests);
  signal?.throwIfAborted();
  if (result.length && result.every(entry => entry.status === "rejected")) throw result[0].reason;
  const scenes = new Map();
  for (const entry of result) {
    if (entry.status !== "fulfilled") continue;
    for (const feature of entry.value) {
      const date = feature.properties?.datetime?.slice(0, 10);
      const rgb = sentinelRoute(feature.assets?.visual?.href, "TCI");
      const mask = sentinelRoute(feature.assets?.scl?.href, "SCL");
      const epsg = epsgNumber(feature.properties?.["proj:epsg"] ?? feature.properties?.["proj:code"]);
      if (!date || !rgb || !mask || !Number.isFinite(epsg)) continue;
      const cloud = feature.properties["eo:cloud_cover"];
      const age = (Date.now() - Date.parse(date)) / 86400 / 1000;
      const score = (Number.isFinite(cloud) ? cloud : 55) + .045 * age;
      scenes.set(feature.id, { date, rgb, mask, epsg, score });
    }
  }
  return Array.from(scenes.values()).sort((a, b) => a.score - b.score).slice(0, 4);
}

export function pixelIndex(grid, crop, positions, index) {
  const res = pixelCoordinates(grid, positions, index, .5);
  if (!res) return -1;
  const x = Math.round(res[0]) - crop.window[0];
  const y = Math.round(res[1]) - crop.window[1];
  return x >= 0 && y >= 0 && x < crop.width && y < crop.height ? y * crop.width + x : -1;
}

async function fillScene(scene, frame, columns, rows, rgba, budget, signal) {
  const project = frameToUtm(frame, scene.epsg);
  if (!project) return 0;
  const indices = [];
  const positions = new Float64Array(columns * rows * 2);
  visitGrid(frame, columns, rows, (index, x, y) => {
    if (rgba[index * 4 + 3]) return;
    const [east, north] = project(x, y);
    positions[index * 2] = east;
    positions[index * 2 + 1] = north;
    indices.push(index);
  }, signal);
  const masked = await openCrop(scene.mask, positions, indices, budget, signal);
  if (!masked) return 0;
  const { grid: mask, crop: maskCrop } = masked;
  const maskSamples = await mask.image.readRasters({ window: maskCrop.window, samples: [0], interleave: true, signal });
  const clear = indices.filter(index => clearClasses.has(maskSamples[pixelIndex(mask, maskCrop, positions, index)]));
  if (!clear.length) return 0;

  const photographed = await openCrop(scene.rgb, positions, clear, budget, signal);
  if (!photographed) return 0;
  const { grid: rgb, crop: rgbCrop } = photographed;
  const pixels = await rgb.image.readRGB({ window: rgbCrop.window, interleave: true, signal });
  if (pixels.length !== rgbCrop.width * rgbCrop.height * 3) return 0;
  let count = 0;
  for (const index of clear) {
    const source = pixelIndex(rgb, rgbCrop, positions, index) * 3;
    if (source < 0) continue;
    const dest = index * 4;
    rgba[dest] = pixels[source];
    rgba[dest + 1] = pixels[source + 1];
    rgba[dest + 2] = pixels[source + 2];
    rgba[dest + 3] = 255;
    count++;
  }
  return count;
}

/** Create a texture for the exact study frame. Cloud and missing pixels are transparent. */
export async function loadGlobalImagery({ frame, signal, onProgress, scenes: sourceScenes, pixels = 768, textureOnly = false }) {
  validateFrame(frame);
  onProgress?.("Looking for clear Sentinel-2 imagery…");
  const scenes = sourceScenes ?? await chooseScenes(frame, signal);
  if (!scenes.length) return null;
  const width = frame.east - frame.west;
  const height = frame.north - frame.south;
  const step = Math.max(10, Math.max(width, height) / pixels);
  const columns = Math.max(2, Math.ceil(width / step));
  const rows = Math.max(2, Math.ceil(height / step));
  const rgba = new Uint8ClampedArray(columns * rows * 4);
  const dates = new Set();
  const contributing = [];
  const contributions = [];
  const budget = { remaining: 40 * 1024 * 1024 };
  let covered = 0;
  let firstError;
  for (const scene of scenes) {
    signal?.throwIfAborted();
    try {
      const count = await fillScene(scene, frame, columns, rows, rgba, budget, signal);
      if (count) {
        covered += count;
        dates.add(scene.date);
        contributing.push(scene);
        contributions.push({ date: scene.date, pixels: count });
      }
      if (covered >= columns * rows) break;
    } catch (error) {
      signal?.throwIfAborted();
      if (error.code === "raster-limit" && covered) break;
      if (error.code !== "raster-missing" && !firstError) firstError = error;
    }
  }
  if (!covered) {
    if (firstError) throw firstError;
    return null;
  }

  const canvas = document.createElement("canvas");
  canvas.width = columns;
  canvas.height = rows;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.putImageData(new ImageData(rgba, columns, rows), 0, 0);
  const ordered = Array.from(dates).sort();
  const date = ordered.length > 1 ? `${ordered[0]} to ${ordered.at(-1)}` : ordered[0];
  const years = [...new Set(ordered.map(day => day.slice(0, 4)))].join(", ");
  const coveragePercent = 100 * covered / (columns * rows);
  return {
    ...(textureOnly ? { image: canvas } : { url: canvas.toDataURL("image/png") }),
    credit: `Contains modified Copernicus Sentinel data ${years}`, scenes: contributing,
    contributions, totalPixels: columns * rows,
    date, nativeSpacing: 10, sampleSpacing: Math.max(width / columns, height / rows),
    coveragePercent, coverage: `${Math.round(coveragePercent)}%`, class: "satellite",
  };
}
