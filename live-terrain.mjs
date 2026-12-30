import proj4 from "proj4";
import { fromArrayBuffer } from "geotiff";
import { tileDate } from "./landscape/imagery-date.ts";
import { maxSurveyCells } from "./landscape/survey-grid.ts";
import { sampleAxis, sampleRgba, validAerialSample } from "./landscape/imagery-sampling.ts";
import { refusalPriority } from "./shared/evidence/transport.ts";
import { shareImageryCooldowns } from "./shared/evidence/imagery-cooldown.ts";
import { coversImageryRegion } from "./shared/evidence/imagery-grid.ts";
import { imagerySource } from "./shared/sources/imagery.ts";
import { readNaipRecords } from "./shared/providers/naip-record.ts";
import { boundedRasterWindow, checkRegionalReserve, northUpAnchor, loadGlobalTerrain, loadGlobalImagery, rasterRequest, stopFallback } from "./global-terrain.mjs";

import { canadianSurveyProjects, sourcesForArea, loadRegionalTerrain, loadRegionalDetail, loadGemTerrain } from "./regional-terrain.mjs";

const feetPerMeter = 1 / .3048;
const noData = -32768;
const maxSpan = 100_000;
const maxDetailPixels = 1024;
const usElevationRequestFloor = .75;
const usImageryRequestFloor = .15;
const detailProviders = new WeakMap();
const originalImageryBudget = () => ({ remaining: 40 * 1024 * 1024, requests: 32 });

function longitude(value) {
  return ((value + 180) % 360 + 360) % 360 - 180;
}

function projectedSystem(lat, lon) {
  if (lat > 84 || lat < -80) {
    const north = lat > 0;
    return {
      epsg: north ? 32661 : 32761,
      definition: "+proj=stere +lat_0=" + (north ? 90 : -90)
        + " +lon_0=0 +k=0.994 +x_0=2000000 +y_0=2000000 +datum=WGS84 +units=m +no_defs"
    };
  }
  const zone = Math.max(1, Math.min(60, Math.floor((longitude(lon) + 180) / 6) + 1));
  return {
    epsg: (lat >= 0 ? 32600 : 32700) + zone,
    definition: "+proj=utm +zone=" + zone + (lat < 0 ? " +south" : "") + " +datum=WGS84 +units=m +no_defs"
  };
}

function samePoint(a, b) {
  return a[0] === b[0] && a[1] === b[1];
}

function properOutline(points) {
  let area = 0;
  const side = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  const on = (a, b, c) => c.every((value, axis) => value >= Math.min(a[axis], b[axis]) && value <= Math.max(a[axis], b[axis]));
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < .15) return false;
    area += (b[0] - a[0]) * ((a[1] + b[1]) / 2 - points[0][1]);
    for (let j = i + 2; j < points.length; j++) {
      if (i === 0 && j === points.length - 1) continue;
      const c = points[j];
      const d = points[(j + 1) % points.length];
      const ac = side(a, b, c), ad = side(a, b, d), ca = side(c, d, a), cb = side(c, d, b);
      if ((ac * ad < 0 && ca * cb < 0) || (!ac && on(a, b, c)) || (!ad && on(a, b, d))
          || (!ca && on(c, d, a)) || (!cb && on(c, d, b))) return false;
    }
  }
  return Math.abs(area) >= 122;
}

function makeArea({ lat, lon, boundary }) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    throw new Error("Choose valid latitude and longitude coordinates.");
  }
  const projection = projectedSystem(lat, lon);
  const converter = proj4("EPSG:4326", projection.definition);
  const toProjected = (lng, latitude) => converter.forward([longitude(lng), latitude]);
  const toGeographic = (x, y) => {
    const [lng, latitude] = converter.inverse([x, y]);
    return [longitude(lng), latitude];
  };
  const [x, y] = toProjected(lon, lat);
  let outline = [[x - 400, y - 400], [x + 400, y - 400], [x + 400, y + 400], [x - 400, y + 400]];
  if (boundary) {
    if (!Array.isArray(boundary)) throw new Error("Use one property outline with 3 to 1200 corners.");
    const ring = boundary[0];
    if (boundary.length !== 1 || !Array.isArray(ring) || ring.length < 3 || ring.length > 1201 ||
        !ring.every(point => Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]) &&
          Math.abs(point[0]) <= 180 && Math.abs(point[1]) <= 90)) {
      throw new Error("Use one property outline with 3 to 1200 corners.");
    }
    const points = samePoint(ring[0], ring.at(-1)) ? ring.slice(0, -1) : ring;
    outline = points.map(([lng, latitude]) => toProjected(lng, latitude));
    if (outline.some(point => !point.every(Number.isFinite)) || !properOutline(outline)) {
      throw new Error("Choose a property outline of at least 0.03 acres with edges that do not cross.");
    }
  }
  const xs = outline.map(point => point[0]);
  const ys = outline.map(point => point[1]);
  const lowX = Math.min(...xs);
  const highX = Math.max(...xs);
  const lowY = Math.min(...ys);
  const highY = Math.max(...ys);
  const span = Math.max(highX - lowX, highY - lowY);
  if (span > maxSpan || !Number.isFinite(span)) throw new Error("Choose a study area less than 100 km across for this explorer.");
  const pad = Math.max(60, span * .08);
  return { lat, lon, epsg: projection.epsg, toProjected, toGeographic, outline,
    x1: lowX - pad, x2: highX + pad, y1: lowY - pad, y2: highY + pad };
}

function makeFrame(area, minimumSpacing) {
  const width = area.x2 - area.x1;
  const height = area.y2 - area.y1;
  const count = minimumSpacing >= 30 ? 640 : 1120;
  const spacing = Math.max(minimumSpacing, Math.ceil(Math.max(width, height) / (count - 2)));
  const west = Math.floor(area.x1 / spacing) * spacing;
  const east = Math.ceil(area.x2 / spacing) * spacing;
  const south = Math.floor(area.y1 / spacing) * spacing;
  const north = Math.ceil(area.y2 / spacing) * spacing;
  return { ...area, west, east, south, north, spacing, columns: (east - west) / spacing, rows: (north - south) / spacing };
}

function supportsUS({ lat, lon, epsg }) {
  if (epsg < 32601 || epsg > 32660) return false;
  return (lat >= 24 && lat <= 50 && lon >= -125 && lon <= -66)
    || (lat >= 51 && lat <= 72 && (lon <= -129 || lon >= 172))
    || (lat >= 18 && lat <= 23 && lon >= -161 && lon <= -154)
    || (lat >= 17 && lat <= 19 && lon >= -68 && lon <= -64)
    || (lat >= 13 && lat <= 21 && lon >= 144 && lon <= 146);
}

function endpoint(path, frame) {
  const fields = ["epsg", "west", "south", "east", "north", "columns", "rows", "lat", "lon"];
  const params = new URLSearchParams(fields.map(key => [key, ["lat", "lon"].includes(key) ? frame[key].toFixed(6) : String(frame[key])]));
  if (frame.sourceIds) params.set("sourceIds", frame.sourceIds.join(","));
  return path + "?" + params;
}

function headerMeters(headers, name) {
  const value = Number(headers.get(name));
  return Number.isFinite(value) && value > 0 ? value : null;
}

function sourceIds(headers) {
  const text = headers.get("X-Raster-Source-Ids");
  if (!text || !/^[1-9]\d{0,9}(,[1-9]\d{0,9}){0,7}$/.test(text)) return undefined;
  return text.split(",").map(Number);
}

function responseSignal(signal, duration) {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(duration)]) : AbortSignal.timeout(duration);
}

function invalidGrid(message) {
  return Object.assign(new Error(message), { code: "raster-grid" });
}

async function loadUSElevation(frame, signal, budget) {
  const response = await rasterRequest(endpoint("/api/us/elevation", frame), responseSignal(signal, 27_000), budget, 8 * 1024 * 1024);
  if (!response) return null;
  if (!response.headers.get("Content-Type")?.startsWith("image/tiff")) {
    await response.body.cancel();
    throw invalidGrid("USGS returned an unexpected elevation format.");
  }
  // Legacy Worker responses omitted this header. An explicit contradiction
  // must never enter the metres-to-feet path, including on a pinned crop.
  if (response.headers.has("X-Terrain-Units") && response.headers.get("X-Terrain-Units") !== "m") {
    await response.body.cancel();
    throw invalidGrid("USGS returned incompatible elevation units.");
  }
  const file = await fromArrayBuffer(await response.arrayBuffer());
  const image = await file.getImage();
  if (image.getWidth() !== frame.columns || image.getHeight() !== frame.rows ||
      image.getSamplesPerPixel() !== 1 || Number(image.getGeoKeys()?.ProjectedCSTypeGeoKey) !== frame.epsg ||
      !boundedRasterWindow(image, [0, 0, frame.columns, frame.rows])) {
    throw invalidGrid("USGS returned an unexpected elevation grid.");
  }
  // A raw tie point is only a corner for area pixels anchored at (0, 0).
  // Do not reduce a rotated transform to scale magnitudes or accumulate
  // a per-cell tolerance across a large grid.
  const registration = image.getGeoKeys()?.GTRasterTypeGeoKey;
  if ((registration != null && registration !== 1) || !northUpAnchor(image)) {
    throw invalidGrid("USGS returned unsupported elevation registration.");
  }
  const [left, top] = image.getOrigin();
  const [dx, dy] = image.getResolution();
  const tolerance = .01;
  if (![left, top, dx, dy].every(Number.isFinite) || Math.abs(left - frame.west) > tolerance || Math.abs(top - frame.north) > tolerance ||
      Math.abs(dx - frame.spacing) > tolerance || Math.abs(dy + frame.spacing) > tolerance ||
      Math.abs(left + frame.columns * dx - frame.east) > tolerance ||
      Math.abs(top + frame.rows * dy - frame.south) > tolerance) {
    throw invalidGrid("USGS returned elevation outside the requested grid.");
  }
  const elevations = await image.readRasters({ samples: [0], interleave: true, signal });
  const headers = response.headers;
  return { elevations, nodata: image.getGDALNoData(), areaPixels: registration === 1,
    candidates: headers.get("X-Terrain-Candidates"), units: headers.get("X-Terrain-Units"),
    detail: { kind: "us", sourceIds: sourceIds(headers), survey: headers.get("X-Terrain-Survey") }, source: {
    name: headers.get("X-Terrain-Source") || "USGS 3D Elevation Program",
    nativeSpacing: headerMeters(headers, "X-Terrain-Native-Meters"),
    verticalDatum: headers.get("X-Terrain-Vertical-Datum"),
    class: headers.get("X-Terrain-Quality") === "bare-earth" ? "bare-earth" : "reconnaissance",
    date: headers.get("X-Acquisition-Date"),
    link: "https://www.usgs.gov/3d-elevation-program"
  } };
}

// The public exports are PNG or JPEG. Read only the header to report and verify
// the delivered overview dimensions without decoding the full image twice.
async function imageryDimensions(blob) {
  const bytes = new DataView(await blob.slice(0, 128 * 1024).arrayBuffer());
  if (bytes.byteLength < 24) return null;
  if (bytes.getUint32(0) === 0x89504e47 && bytes.getUint32(4) === 0x0d0a1a0a && bytes.getUint32(12) === 0x49484452) {
    const alpha = bytes.byteLength >= 26 && bytes.getUint32(8) === 13 &&
      bytes.getUint8(24) === 8 && bytes.getUint8(25) === 6;
    return { width:bytes.getUint32(16), height:bytes.getUint32(20), alpha };
  }
  if (bytes.getUint16(0) !== 0xffd8) return null;
  for (let offset = 2; offset + 8 < bytes.byteLength;) {
    if (bytes.getUint8(offset++) !== 255) return null;
    while (offset < bytes.byteLength && bytes.getUint8(offset) === 255) offset++;
    if (offset + 8 >= bytes.byteLength) break;
    const marker = bytes.getUint8(offset++);
    const length = bytes.getUint16(offset);
    if (length < 2 || offset + length > bytes.byteLength) break;
    if ([0xc0, 0xc1, 0xc2, 0xc3].includes(marker) && length >= 8) {
      return { width:bytes.getUint16(offset + 5), height:bytes.getUint16(offset + 3), alpha:false };
    }
    offset += length;
  }
  return null;
}

// Normalize NAIP support before any viewer can mount the original blob.
// Keep the supplied dimensions and all supported pixels. Only re-encode
// when nonzero alpha would paint a missing sample onto the ground.
async function checkedOverview(blob, dimensions, signal) {
  let bitmap, canvas, url;
  try {
    if (typeof createImageBitmap === "function") {
      bitmap = await createImageBitmap(blob);
    } else if (typeof document !== "undefined") {
      bitmap = new Image();
      bitmap.src = url = URL.createObjectURL(blob);
      await bitmap.decode();
    }
    signal.throwIfAborted();
    if (bitmap && (bitmap.width !== dimensions.width || bitmap.height !== dimensions.height))
      throw invalidGrid("Aerial decoder changed the requested grid.");
    if (!dimensions.alpha || typeof document === "undefined") return blob;
    canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw invalidGrid("Cannot check aerial coverage.");
    ctx.drawImage(bitmap, 0, 0);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const { data } = pixels;
    let changed = false;
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i+3] || validAerialSample(data, i)) continue;
      data.fill(0, i, i + 4);
      changed = true;
    }
    if (!changed) return blob;
    ctx.putImageData(pixels, 0, 0);
    const cleaned = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    signal.throwIfAborted();
    if (!cleaned || cleaned.size > 8 * 1024 * 1024) throw invalidGrid("Cannot preserve aerial coverage.");
    return cleaned;
  } finally {
    bitmap?.close?.();
    if (url) URL.revokeObjectURL(url);
    if (canvas) canvas.width = canvas.height = 0;
  }
}

function eligibleUSImagery(frame) {
  const delivery = imagerySource(frame.sourceIds?.[0] > 2 ** 31 ? "fpac-naip" : "usgs-naip");
  return delivery && coversImageryRegion(delivery.region, frame);
}

async function loadUSImagery(frame, signal, refine = false, budget) {
  if (!eligibleUSImagery(frame)) return null;
  const imageFrame = { ...frame };
  const divisor = !refine && frame.columns % 2 === 0 && frame.rows % 2 === 0 && Math.max(frame.columns, frame.rows) > 820 ? 2 : 1;
  imageFrame.columns /= divisor;
  imageFrame.rows /= divisor;
  // Older Workers can ignore this flag and still supply a visual original.
  const response = await rasterRequest(endpoint("/api/us/imagery", imageFrame) + "&mask=1",
    responseSignal(signal, refine ? 27_000 : 10_000), budget, 8 * 1024 * 1024);
  if (!response) return null;
  if (!/^image\/(?:jpeg|png)\b/.test(response.headers.get("Content-Type") || "")) {
    await response.body.cancel();
    throw invalidGrid("Unexpected aerial image format.");
  }
  const bytes = await response.blob();
  const dimensions = await imageryDimensions(bytes);
  if (!dimensions || dimensions.width !== imageFrame.columns || dimensions.height !== imageFrame.rows)
    throw invalidGrid("The aerial image does not match the requested frame.");
  const sampleSpacing = Math.max((frame.east - frame.west) / dimensions.width, (frame.north - frame.south) / dimensions.height);
  let alternative;
  try {
    const other = JSON.parse(response.headers.get("X-Imagery-Alternative") ?? "null");
    if (other?.version === 1 && typeof other.date === "string" && /^\d{4}-\d\d-\d\d$/.test(other.date) &&
        new Date(other.date).toISOString().slice(0, 10) === other.date && Number.isFinite(other.native) &&
        other.native > 0 && other.native <= 10) alternative = {date: other.date, spacing: other.native};
  } catch { /* An unreadable optional comparison cannot replace the credited overview. */ }
  const pins = sourceIds(response.headers);
  const records = readNaipRecords(response.headers.get("X-Imagery-Records"), pins);
  // A new Worker can offer intersections from this same USGS delivery. An old
  // response, a pinned crop or a different service grants no further scope.
  const delivery = !refine && pins?.length && pins.every(id => id < 2 ** 31) &&
    response.headers.get("X-Imagery-Delivery") === "usgs-naip" ? "usgs-naip" : undefined;
  return { alternative, delivery, records, dimensions, alpha:dimensions.alpha, blob: bytes, type: "Aerial imagery", sourceIds: pins, sampleSpacing, credit: response.headers.get("X-Imagery-Credit") || "USDA NAIP · USGS The National Map",
    date: response.headers.get("X-Acquisition-Date"), nativeSpacing: headerMeters(response.headers, "X-Imagery-Native-Meters"),
    coverage: response.headers.get("X-Imagery-Coverage") };
}

function normalizeElevation(data, frame) {
  if (!data?.elevations || data.elevations.length !== frame.columns * frame.rows || data.elevations.length > maxSurveyCells) return null;
  const feet = new Float32Array(data.elevations.length);
  let valid = 0;
  let low = Infinity;
  let high = -Infinity;
  for (let i = 0; i < feet.length; i++) {
    const sample = data.elevations[i];
    if (!Number.isFinite(sample) || sample === data.nodata || sample < -800 || sample > 9500) {
      feet[i] = noData;
      continue;
    }
    const z = sample * feetPerMeter;
    feet[i] = z;
    low = Math.min(low, z);
    high = Math.max(high, z);
    valid++;
  }
  if (valid < 4) return null;
  if (frame.outline) {
    let inside = 0, supported = 0;
    visitField(frame, i => {
      inside++;
      if (feet[i] !== noData) supported++;
    });
    if (!inside || supported < Math.min(4, inside)) return null;
  }
  return { feet, coverage: valid / feet.length, range: high - low };
}

async function findImagery(frame, useUS, signal, budget, onPreview, reserveRegional, onEmpty) {
  // An empty, slow or failed US overview is not authority to disclose the
  // study to Earth Search. The user can review that provider separately.
  if (useUS) return loadUSImagery(frame, signal, false, budget);
  const image = await loadGlobalImagery({ frame, signal, budget, onPreview, reserveRegional, onEmpty });
  return image ? { ...image, type: "Satellite imagery" } : null;
}

function validElevation(terrain, sample) {
  return Number.isFinite(sample) && sample !== terrain.nodata && sample >= -800 && sample <= 9500;
}

function surveyQuality(terrain) {
  const { source } = terrain;
  return Number(source.class === "bare-earth" && source.nativeSpacing > 0 && source.nativeSpacing <= 3
    && (source.effectiveSpacing ?? source.nativeSpacing) <= 3.01);
}

// Count data at cell centers inside the property. Its padded bounding box can include
// neighboring surveys that never actually touch the field.
function fieldSampleCounts(terrains, frame) {
  const counts = terrains.map(() => 0);
  if (!frame) {
    return terrains.map(t => t.elevations.reduce((sum, z) => sum + Number(validElevation(t, z)), 0));
  }
  visitField(frame, i => {
    terrains.forEach((t, n) => { if (validElevation(t, t.elevations[i])) counts[n]++; });
  });
  return counts;
}

function visitField(frame, visit) {
  const { outline, columns, rows, west, north, spacing } = frame;
  for (let row = 0; row < rows; row++) {
    const y = north - (row + .5) * spacing;
    const xs = [];
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
      const [ax, ay] = outline[j], [bx, by] = outline[i];
      if ((ay > y) !== (by > y)) xs.push(ax + (y - ay) * (bx - ax) / (by - ay));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const left = Math.max(0, Math.ceil((xs[k] - west) / spacing - .5));
      const right = Math.min(columns, Math.ceil((xs[k + 1] - west) / spacing - .5));
      for (let col = left; col < right; col++) {
        visit(row * columns + col);
      }
    }
  }
}

// The optional header is a shortlist, never authority to upgrade a survey.
// Re-read each pin separately so no averaging or opaque service mosaic can
// hide missing ground or a discontinuity between adjacent project DEMs.
function projectGroup(base) {
  if (!base?.areaPixels || !base.candidates || base.candidates.length > 512 || base.units !== "m" ||
      base.detail.sourceIds?.length !== 1 || base.source.class === "bare-earth" ||
      !["NAVD88", "NGVD29"].includes(base.source.verticalDatum)) return null;
  let group;
  try { group = JSON.parse(base.candidates); } catch { return null; }
  if (group?.version !== 1 || !Array.isArray(group.ids) || group.ids.length < 2 || group.ids.length > 4 ||
      new Set(group.ids).size !== group.ids.length ||
      group.ids.some(id => !Number.isInteger(id) || id < 1 || id >= 2 ** 31 || base.detail.sourceIds.includes(id)) ||
      typeof group.survey !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(group.survey) ||
      typeof group.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(group.date) ||
      !Number.isFinite(Date.parse(group.date)) || new Date(group.date).toISOString().slice(0, 10) !== group.date) return null;
  return group;
}

async function compareProjects(base, frame, signal, budget) {
  const group = projectGroup(base);
  if (!group || frame.spacing > 3) {
    if (!base?.candidates) {
      if (!base || base.source.class === "bare-earth") return base;
      return { ...base, source: { ...base.source,
        seamNote: "No adjacent project group reported. Search completeness unknown. Other surveys may exist." } };
    }
    const reason = frame.spacing > 3 ? "Working grid exceeds 3 m." :
      "Could not verify candidate IDs, dates, units, reference or grid.";
    return { ...base, source: { ...base.source,
      seamNote: "Search incomplete. Kept the original DEM. " + reason } };
  }
  const { ids, date, survey } = group;
  const check = base.detail.sourceIds[0];
  const keep = reason => ({ ...base, source: { ...base.source,
    seamNote: "Kept covering DEM " + check + ". " + reason } });
  const size = frame.columns * frame.rows;
  const heights = new Float32Array(size).fill(noData);
  const owners = new Uint8Array(size);
  const counts = ids.map(() => 0);
  const references = ids.map(() => 0);
  const neighbors = ids.map(() => new Uint32Array(ids.length));
  const deadline = responseSignal(signal, 12000);
  let overlap = 0;
  for (const [k, id] of ids.entries()) {
    let tile;
    try {
      tile = await loadUSElevation({ ...frame, sourceIds: [id] }, deadline, budget);
      deadline.throwIfAborted();
    } catch (error) {
      signal.throwIfAborted();
      if (error.reason === "denied" || error.retryAt != null || error.reason === "retired") throw error;
      return keep("Search incomplete. A fine tile was unavailable or failed grid or unit checks.");
    }
    if (!tile?.areaPixels || tile.detail.sourceIds?.length !== 1 || tile.detail.sourceIds[0] !== id || tile.units !== "m" ||
        tile.source.nativeSpacing !== 1 || tile.detail.survey !== survey || tile.source.date !== date ||
        tile.source.verticalDatum !== base.source.verticalDatum) {
      return keep("Fine tile identity, acquisition, units or vertical reference could not be confirmed.");
    }
    for (let i = 0; i < size; i++) {
      const z = tile.elevations[i];
      if (!validElevation(tile, z)) continue;
      if (owners[i]) {
        overlap++;
        if (Math.abs(heights[i] - z) > .5) return keep("Fine tiles disagree by more than 0.5 m in overlap.");
      } else {
        heights[i] = z;
        owners[i] = k + 1;
      }
    }
  }
  // Test residual steps, not raw slopes. A continuous hillside can have a
  // large height step even where two surveys agree. Require a comparison
  // on both sides of every join, including the surrounding context.
  let edges = 0, maxStep = 0, maxDelta = 0, compared = 0, total = 0;
  const residual = i => validElevation(base, base.elevations[i]) ? heights[i] - base.elevations[i] : NaN;
  function seam(i, j) {
    if (!owners[j] || owners[i] === owners[j]) return;
    neighbors[owners[i] - 1][owners[j] - 1]++;
    neighbors[owners[j] - 1][owners[i] - 1]++;
    edges++;
    maxStep = Math.max(maxStep, Math.abs(residual(i) - residual(j)));
  }
  for (let i = 0; i < size; i++) {
    if (!owners[i]) continue;
    if (i % frame.columns) seam(i, i - 1);
    if (i >= frame.columns) {
      seam(i, i - frame.columns);
      if (i % frame.columns) seam(i, i - frame.columns - 1);
      if ((i + 1) % frame.columns) seam(i, i - frame.columns + 1);
    }
  }
  if (!Number.isFinite(maxStep) || maxStep > .5)
    return keep("A tile edge lacks comparison data or exceeds a 0.5 m residual step.");
  visitField(frame, i => {
    total++;
    if (!owners[i]) return;
    counts[owners[i] - 1]++;
    const delta = residual(i);
    if (Number.isFinite(delta)) {
      references[owners[i] - 1]++;
      compared++;
      maxDelta = Math.max(maxDelta, Math.abs(delta));
    }
  });
  const covered = counts.reduce((a, b) => a + b, 0);
  // Every contributor needs its own reference observations and a path
  // to the first tile through joins with at least four measured pairs.
  const linked = new Set([0]);
  for (const k of linked) neighbors[k].forEach((pairs, j) => {
    if (pairs >= 4) linked.add(j);
  });
  if (covered !== total) return keep(covered + " of " + total + " outline cells have fine terrain.");
  const unsupported = references.findIndex(n => n < 4);
  if (unsupported >= 0)
    return keep("Tile " + ids[unsupported] + " has fewer than four comparable cells within the outline.");
  if (linked.size !== ids.length) return keep("Too few shared edge samples to connect all fine tiles.");
  if (maxDelta > 3) return keep("Fine elevations differ from the covering DEM by up to " + maxDelta.toFixed(2) + " m.");
  const shares = ids.map((id, k) => id + " (" + counts[k] + ")").join(", ");
  return { elevations: heights, nodata: noData, detail: {kind:"us", sourceIds:ids, survey},
    source: { ...base.source, class: "bare-earth", nativeSpacing: 1, date,
      name: "USGS 3DEP 1 m project DEM · " + survey,
      seamNote: "Within original outline · " + total + " cells from tiles " + shares + ". Compared " + compared +
        " cells with DEM " + check + " (maximum difference " + maxDelta.toFixed(2) + " m). " + edges +
        " edge pairs, maximum residual step " + maxStep.toFixed(2) + " m. " + overlap +
        " overlapping grid samples. This checks consistency only. Verify crossings and outlets on site." } };
}

// Both rasters use metres on the exact same requested projected grid. A geographic
// overlap alone does not establish that their vertical references agree.
export function borderElevation(us, ca, frame) {
  const terrains = [us, ca].filter(t => t?.elevations && (!frame || t.elevations.length === frame.columns * frame.rows));
  const counts = fieldSampleCounts(terrains, frame);
  const ranked = terrains.map((terrain, i) => ({ terrain, count: counts[i] }))
    .filter(entry => entry.count >= 4)
    .sort((a, b) => surveyQuality(b.terrain) - surveyQuality(a.terrain) || b.count - a.count);
  if (!ranked.length) return null;
  const base = ranked[0].terrain, other = ranked[1]?.terrain;
  const note = seamNote => ({ ...base, source: { ...base.source, seamNote } });
  if (!other || other.elevations.length !== base.elevations.length) {
    return note("Only " + base.source.name + " supplied usable coverage on this border field.");
  }
  const datum = base.source.verticalDatum;
  if (!["NAVD88", "CGVD2013", "CGVD28", "EGM2008"].includes(datum) || other.source.verticalDatum !== datum
      || surveyQuality(base) !== surveyQuality(other) || base.source.class !== other.source.class) {
    return note("Using " + base.source.name + ". Source quality or vertical datums differ or are unconfirmed. Uncovered cells remain empty.");
  }
  let matches = 0, maxDifference = 0, added = 0;
  const heights = base.elevations.slice();
  for (let i = 0; i < heights.length; i++) {
    const z = other.elevations[i];
    if (!validElevation(other, z)) continue;
    if (validElevation(base, heights[i])) {
      matches++;
      maxDifference = Math.max(maxDifference, Math.abs(heights[i] - z));
    } else {
      heights[i] = z;
      added++;
    }
  }
  if (matches < 4 || maxDifference > .5) return note("Using " + base.source.name + ". The overlap could not establish continuity within 0.5 m.");
  if (!added) return note(base.source.name + " covers the available samples. No gap filling was needed.");
  return {
    elevations: heights, nodata: base.nodata, source: {
      ...base.source, name: base.source.name + " + " + other.source.name,
      nativeSpacing: Math.max(base.source.nativeSpacing, other.source.nativeSpacing),
      effectiveSpacing: Math.max(base.source.effectiveSpacing || base.source.nativeSpacing, other.source.effectiveSpacing || other.source.nativeSpacing),
      date: [base.source.date, other.source.date].filter(Boolean).join(" / "),
      credit: [base.source.credit, other.source.credit].filter(Boolean).join(" · "),
      seamNote: added + " gap cells filled from " + other.source.name + " in " + datum + " using " + matches
        + " common samples (maximum difference " + maxDifference.toFixed(2) + " m)."
    }
  };
}

export async function surveyAtPoint({ lat, lon, signal }) {
  const area = makeArea({ lat, lon });
  const [x, y] = area.toProjected(lon, lat);
  Object.assign(area, { x1: x - 8, x2: x + 8, y1: y - 8, y2: y + 8, outline: [[x, y]] });
  const frame = makeFrame(area, 2);
  const candidates = await sourcesForArea(area);
  const ca = candidates.find(source => source.id === "ca");
  const useUS = supportsUS(area) && (!ca || ca.crossesBorder);
  const probes = new AbortController();
  const active = signal ? AbortSignal.any([signal, probes.signal]) : probes.signal;
  async function read(request) {
    try {
      return { surface: await request };
    } catch (error) {
      active.throwIfAborted();
      // Session expiry cannot wait for a stalled border survey. Other
      // failures still need both outcomes to distinguish refusal from gaps.
      if (error.status === 401) {
        probes.abort(error);
        throw error;
      }
      return { error };
    }
  }
  const results = await Promise.all([
    read(useUS ? loadUSElevation(frame, active) : null),
    read(candidates.length ? loadRegionalTerrain(frame, active, undefined, candidates, { deferSurveys: true }) : null)
  ]);
  active.throwIfAborted();
  const failures = results.map(result => result.error).filter(Boolean)
    .sort((a, b) => refusalPriority(b) - refusalPriority(a));
  const stop = failures.find(stopFallback);
  if (stop) throw stop;
  const surfaces = results.map(result => result.surface);
  const i = Math.floor((frame.north - y) / frame.spacing) * frame.columns + Math.floor((x - frame.west) / frame.spacing);
  // Each result is a point measurement in its own published datum, with no averaging.
  const surface = surfaces.filter(t => t && validElevation(t, t.elevations[i])).sort((a, b) => surveyQuality(b) - surveyQuality(a))[0];
  if (!surface && failures.length) throw failures[0];
  return surface ? { meters: surface.elevations[i], source: surface.source } : null;
}

// Await both stages for existing callers. Interactive callers publish the
// validated survey first and provide a generation check for the optional stage.
export async function loadLiveProperty(input) {
  const { site, loadImagery } = await loadLiveTerrain(input);
  input.onProgress?.("Aligning overhead imagery to the terrain…");
  await loadImagery();
  return site;
}

export async function loadLiveTerrain({ lat, lon, name, boundary, signal: parent, onProgress = () => {} }) {
  const signal = responseSignal(parent, 65_000);
  signal.throwIfAborted();
  const budget = { remaining: 48 * 1024 * 1024, requests: 48 };
  const area = makeArea({ lat, lon, boundary });
  const regional = await sourcesForArea(area);
  signal.throwIfAborted();
  const canada = regional.find(source => source.id === "ca");
  const border = Boolean(canada?.crossesBorder && supportsUS(area));
  const useUS = supportsUS(area) && (!canada || border);
  let frame = makeFrame(area, useUS || regional.length ? 2 : 15);
  let terrain, values, outage = false;
  async function candidate(read) {
    signal.throwIfAborted();
    try {
      return await read();
    } catch (error) {
      signal.throwIfAborted();
      if (stopFallback(error)) throw error;
      outage = true;
      return null;
    }
  }
  if (useUS) {
    onProgress("Checking USGS elevation coverage…");
    terrain = await candidate(() => loadUSElevation(frame, signal, budget));
    if (!border) {
      terrain = await compareProjects(terrain, frame, signal, budget);
      values = normalizeElevation(terrain, frame);
    }
  }
  if (!values && regional.length) {
    if (border) onProgress("Checking both U.S. and Canadian terrain at the border…");
    const local = await candidate(() => loadRegionalTerrain(frame, signal, onProgress,
      border ? [canada] : regional, { budget, deferSurveys: true }));
    terrain = border ? borderElevation(terrain, local, frame) : local;
    values = normalizeElevation(terrain, frame);
  }
  if (!values) {
    onProgress("Checking Google GEM-15 terrain coverage…");
    frame = makeFrame(area, 15);
    terrain = await candidate(() => loadGemTerrain(frame, responseSignal(signal, 32_000), budget));
    values = normalizeElevation(terrain, frame);
  }
  if (!values) {
    signal.throwIfAborted();
    frame = makeFrame(area, 30);
    try {
      terrain = await loadGlobalTerrain({ frame, signal: responseSignal(signal, 42_000), onProgress, budget });
    } catch (error) {
      signal.throwIfAborted();
      if (!outage || error.code !== "raster-missing") throw error;
      terrain = null;
    }
    values = normalizeElevation(terrain, frame);
  }
  signal.throwIfAborted();
  if (!values && outage) throw new Error("An elevation service is temporarily unavailable. Try again later.");
  if (!values) throw new Error("No usable elevation covers this area. Move the pin inland or import a local elevation grid.");
  if (outage) {
    terrain.source.fallbackNote = "An elevation service was unavailable. Coverage from that source is unknown.";
  } else if (border && !terrain.source.seamNote) {
    terrain.source.seamNote = "Local U.S. and Canadian surveys did not cover this field. Showing the regional elevation model.";
  }
  const width = (frame.east - frame.west) * feetPerMeter;
  const height = (frame.north - frame.south) * feetPerMeter;
  const outline = frame.outline.map(([x, y]) => [(x - frame.west) * feetPerMeter, (frame.north - y) * feetPerMeter]);
  const source = terrain.source ?? {};
  const planningAllowed = source.class === "bare-earth" && source.nativeSpacing > 0 && source.nativeSpacing <= 3
    && (source.effectiveSpacing ?? source.nativeSpacing) <= 3.01 && frame.spacing <= 3;
  const minimumInterval = Math.max(5, values.range / 140, planningAllowed ? 5 : frame.spacing >= 60 ? 80 : frame.spacing >= 30 ? 40 : 20);
  const coverage = [[0, 0], [width, 0], [width, height], [0, height]];
  const dataset = {
    live: true, planningAllowed, source, referenceFrame: [frame.west, frame.south, frame.east, frame.north],
    toGeographic: (xFt, yFt) => frame.toGeographic(frame.west + xFt / feetPerMeter, frame.north - yFt / feetPerMeter),
    toLocal: (lon, lat) => {
      const [x, y] = frame.toProjected(lon, lat);
      return [(x - frame.west) * feetPerMeter, (frame.north - y) * feetPerMeter];
    },
    columns: frame.columns, rows: frame.rows, spacing: frame.spacing * feetPerMeter,
    width, height, coverage, elevations: values.feet, elevationOffset: 0, elevationScale: 1, noData,
    dataPercent: values.coverage * 100, minimumInterval, crs: "EPSG:" + frame.epsg,
    aerialPartial: true
  };
  const site = {
    name: name || "Selected property",
    location: lat.toFixed(5) + "°, " + lon.toFixed(5) + "°",
    center: { lat, lon, name }, boundary: outline, dataset
  };
  // This capability is returned to the live caller only. Never add it to
  // the site or dataset copied by projects, saved studies and other clients.
  const optional = originalImageryBudget();
  const imageryContext = { dataset, site, frame, discovery: optional, domestic: useUS,
    zoom: { remaining: 64 * 1024 * 1024, requests: 32 },
    reads: new AbortController(), signal: parent ?? new AbortController().signal };
  const access = shareImageryCooldowns(optional, imageryContext.zoom);
  access.onRefusal = error => denyStudy(imageryContext, error);
  // Drop pinned provider handles, but keep the cancellation reason for
  // callers already holding the study. A closed study cannot start a read.
  imageryContext.signal.addEventListener("abort", () => {
    if (detailProviders.has(dataset)) {
      detailProviders.set(dataset, { closed: imageryContext.signal });
      // Grade and undo can retain the original survey. Retire its
      // sharper-image option when present. Cancelling a pending first
      // photo leaves the elevation-only survey descriptor unchanged.
      if (dataset.detailSource?.imagerySpacing) delete dataset.detailSource;
    }
  }, { once:true });
  registerDetail(dataset, frame, terrain, undefined, imageryContext);
  async function loadImagery(isCurrent = () => true, preview) {
    const matches = () => isCurrent() && !site.privateProject && site.dataset === dataset && !dataset.aerial &&
      dataset.crs === "EPSG:" + frame.epsg && dataset.columns === frame.columns && dataset.rows === frame.rows &&
      [frame.west, frame.south, frame.east, frame.north].every((v, i) => dataset.referenceFrame[i] === v);
    try {
      // The first preview and any automatic same-recipient refinements
      // share a single deadline. A reviewed lookup has its own timer.
      const active = imageryContext.initialSignal ??= responseSignal(studySignal(imageryContext), 35_000);
      active.throwIfAborted();
      if (!matches()) return;
      const reserveRegional = !useUS && globalThis.LandformLandscape?.hasRegionalImagery?.(frame);
      if (source.id === "ca") {
        if (reserveRegional) checkRegionalReserve(optional, 512 * 1024);
        const surveys = await canadianSurveyProjects(frame, active, optional).catch(error => {
          if (stopFallback(error)) throw error;
          return [];
        });
        active.throwIfAborted();
        if (!matches()) return;
        source.surveys = surveys;
      }
      const imagery = await findImagery(frame, useUS, active, optional,
        preview && (image => { if (matches() && !active.aborted) preview(image); }), reserveRegional,
        notice => { if (matches() && !active.aborted) imageryContext.satelliteNotice = notice; });
      active.throwIfAborted();
      if (!matches()) return;
      if (!imagery) {
        if (useUS && !eligibleUSImagery(frame)) return "Outside eligible USGS imagery coverage. Review another source.";
        return imageryContext.satelliteNotice ?? "No usable overhead imagery was available.";
      }
      if (imagery.blob) {
        imagery.blob = await checkedOverview(imagery.blob, imagery.dimensions, active);
        active.throwIfAborted();
        if (!matches()) return;
      }
      Object.assign(dataset, {
        aerial: imagery.blob ? URL.createObjectURL(imagery.blob) : imagery.url,
        aerialCredit: imagery.credit, aerialDate: imagery.date, aerialNativeSpacing: imagery.nativeSpacing,
        aerialType: imagery.type, imageryCoverage: imagery.coverage,
        imageryContributions: imagery.contributions?.map(({ date, pixels }) => ({
          date, percent: 100 * pixels / imagery.totalPixels
        }))
      });
      // Non-enumerable session state stays out of snapshots and offline files.
      if (imagery.type === "Aerial imagery" && !imagery.alpha)
        Object.defineProperty(dataset, "aerialMaskUnknown", {value:true, configurable:true});
      if (imagery.inspection) Object.defineProperty(dataset, "satelliteOverview", {value: imagery.inspection, configurable:true});
      if (imagery.alternative) Object.defineProperty(dataset, "aerialAlternative", {value: imagery.alternative, configurable:true});
      imageryContext.overviewService = imagery.delivery;
      imageryContext.overviewAlpha = imagery.alpha;
      imageryContext.overviewPins = imagery.sourceIds;
      imageryContext.overviewRecords = imagery.records;
      imageryContext.overviewNative = imagery.nativeSpacing;
      imageryContext.overviewSampling = imagery.sampleSpacing;
      imageryContext.satellite = imagery.inspection;
      registerDetail(dataset, frame, terrain, imagery, imageryContext);
    } catch (error) {
      parent?.throwIfAborted();
      error = optional.access?.refusal ?? error;
      if (error.reason === "denied" || error.reason === "retired") {
        denyStudy(imageryContext, error);
        if (error.reason === "denied") throw error;
        return "This imagery source is no longer available.";
      }
      if (error.retryAt) return "Imagery requests are limited. Retry after " + new Date(error.retryAt).toLocaleTimeString() + ".";
      if (error.reserved) return error.message;
      if (error.code === "raster-grid") return "Imagery did not match the requested grid.";
      return "Imagery is temporarily unavailable.";
    }
  }
  return { site, loadImagery, imageryContext };
}

export { makeArea, makeFrame, normalizeElevation };

function registerDetail(dataset, frame, terrain, imagery, context) {
  const nativeElevation = terrain.source?.nativeSpacing;
  const overviewElevation = Math.max(frame.spacing, terrain.source?.effectiveSpacing ?? 0);
  const nativeImagery = imagery?.nativeSpacing;
  const overviewImagery = imagery?.sampleSpacing;
  const elevation = terrain.detail;
  const access = context.zoom.access;
  const elevationBudget = () => ({ remaining: 40 * 1024 * 1024, requests: 48, access });
  const elevationLimit = elevation?.kind === "us" ? Math.max(usElevationRequestFloor, nativeElevation ?? 0) : nativeElevation;
  let readElevation;
  if (Number.isFinite(nativeElevation) && nativeElevation > 0 && elevationLimit < overviewElevation * .99) {
    if (elevation?.kind === "us" && elevation.sourceIds) {
      readElevation = async (crop, signal) => {
        // Both reference contour intervals use this same 3DEP service.
        // Their refusal leaves the existing elevation survey usable.
        const service = globalThis.LandformLandscape?.studyServices?.(dataset).elevation;
        if (service?.refusal || service?.retryAt > Date.now()) return null;
        const result = await loadUSElevation({ ...crop, sourceIds: elevation.sourceIds }, signal,
          { ...elevationBudget(), service });
        if (service?.refusal) return null;
        return result && compatibleIds(elevation.sourceIds, result.detail.sourceIds)
          && (!terrain.areaPixels || result.areaPixels)
          && (!terrain.units || result.units === terrain.units)
          && (!elevation.survey || (result.areaPixels && elevation.survey === result.detail.survey && result.units === "m"))
          && result.source.verticalDatum === terrain.source.verticalDatum
          && result.source.nativeSpacing === nativeElevation
          && (!terrain.source.date || result.source.date === terrain.source.date) ? result : null;
      };
    } else if (elevation?.kind === "regional") {
      readElevation = (crop, signal) => loadRegionalDetail(crop, signal, elevation, access);
    } else if (elevation?.kind === "copernicus") {
      readElevation = (crop, signal) => loadGlobalTerrain({ frame: crop, signal, tiles: elevation.tiles, budget:elevationBudget() });
    } else if (elevation?.kind === "gem") {
      readElevation = (crop, signal) => loadGemTerrain(crop, signal, elevationBudget());
    }
  }
  const imageryLimit = imagery?.sourceIds ? Math.max(usImageryRequestFloor, nativeImagery ?? 0) : nativeImagery;
  let readImagery;
  if (Number.isFinite(nativeImagery) && nativeImagery > 0 && imageryLimit < overviewImagery * .99) {
    // Mixed source records have no common date against which to recheck a crop.
    if (imagery.alpha && imagery.sourceIds && /^\d{4}-\d{2}-\d{2}$/.test(imagery.date)) {
      readImagery = async (crop, signal, pixels, budget) => {
        let result;
        try {
          result = await loadUSImagery({ ...crop, sourceIds: imagery.sourceIds }, signal, true, budget);
        } catch (error) {
          signal.throwIfAborted();
          if (error.status === 409 || (error.status === 404 && error.naipPinsEmpty && contains(crop, frame)))
            context.onOriginalConflict?.(imagery.sourceIds);
          throw error;
        }
        signal.throwIfAborted();
        if (!result?.sourceIds) return null;
        const changed = changedAerialPins(imagery, result, frame, crop);
        if (changed.length) {
          context.onOriginalConflict?.(changed);
          return null;
        }
        return result.alpha && result.nativeSpacing === nativeImagery && result.date === imagery.date &&
          (!imagery.records || result.records) ? result : null;
      };
    } else if (imagery.scenes?.length) {
      const scenes = imagery.scenes;
      readImagery = (crop, signal, pixels, budget, allowRecovery) => {
        // Every re-read can contradict a retained source. Only display
        // requests may paint from cached samples.
        const initial = context.satellite;
        const overview = initial && {
          grid: { ...frame, columns: initial.columns, rows: initial.rows },
          observations: initial.observations,
        };
        return loadGlobalImagery({
          frame: { ...crop, east: crop.west + crop.width, south: crop.north - crop.height },
          signal, scenes, pixels, nativeZoom: true, textureOnly: true, budget, overview,
          onConflict: initial && context.onSceneConflict, allowRecovery,
        });
      };
    }
  }
  const elevationSpacing = readElevation ? elevationLimit * feetPerMeter : null;
  const imagerySpacing = readImagery ? imageryLimit * feetPerMeter : null;
  dataset.detailSource = Object.freeze({
    elevationSpacing,
    // Only US detail shares a supplier with the two reference contours.
    uses3DEP: Boolean(readElevation && elevation?.kind === "us"),
    overviewElevationSpacing: overviewElevation * feetPerMeter,
    imagerySpacing,
    overviewImagerySpacing: Number.isFinite(overviewImagery) ? overviewImagery * feetPerMeter : null,
  });
  if (readElevation || readImagery) {
    detailProviders.set(dataset, { frame, readElevation, readImagery, context });
  }
}

function contains(a, b) {
  return a.west <= b.west + 1e-6 && a.north >= b.north - 1e-6 &&
    a.east >= b.east - 1e-6 && a.south <= b.south + 1e-6;
}

// A subwindow can legitimately intersect fewer pins. A full-frame read
// cannot lose one. A square-pixel request may pad the bottom or right edge,
// so a partial footprint only contradicts a covering one inside its bounds.
function changedAerialPins(original, result, frame, crop) {
  const expected = original.sourceIds, actual = result.sourceIds;
  if (!compatibleIds(expected, actual)) return expected;
  if (result.nativeSpacing && result.nativeSpacing !== original.nativeSpacing ||
      /^\d{4}-\d\d-\d\d$/.test(result.date) && result.date !== original.date) return actual;
  if (original.coverage === "footprint" && result.coverage === "partial" && contains(frame, crop)) return actual;
  const full = contains(crop, frame);
  return expected.filter(id => actual.includes(id)
    ? original.records && result.records && original.records.get(id) !== result.records.get(id)
    : full);
}

function compatibleIds(overview, subset) {
  if (!subset?.length) return false;
  let previous = -1;
  return subset.every(id => {
    const index = overview.indexOf(id);
    if (index <= previous) return false;
    previous = index;
    return true;
  });
}

function detailBounds(dataset, bounds) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite)) return null;
  const [left, top, right, bottom] = bounds;
  const result = [Math.max(0, left), Math.max(0, top), Math.min(dataset.width, right), Math.min(dataset.height, bottom)];
  return result[2] > result[0] && result[3] > result[1] ? result : null;
}

export function projectDetailFrame(frame, bounds, pixels, nativeFeet, overviewFeet) {
  if (!(nativeFeet > 0 && overviewFeet > 0)) return null;
  const [left, top, right, bottom] = bounds.map(value => value / feetPerMeter);
  const width = right - left, height = bottom - top;
  const spacing = Math.max(nativeFeet / feetPerMeter, Math.max(width, height) / pixels);
  const outputColumns = Math.min(pixels, Math.floor(width / spacing + 1e-8));
  const outputRows = Math.min(pixels, Math.floor(height / spacing + 1e-8));
  if (outputColumns < 2 || outputRows < 2 || Math.max(width / outputColumns, height / outputRows) * feetPerMeter >= overviewFeet * .99) {
    return null;
  }
  const columns = Math.min(pixels, Math.ceil(width / spacing - 1e-8));
  const rows = Math.min(pixels, Math.ceil(height / spacing - 1e-8));
  const west = frame.west + left, north = frame.north - top;
  const east = west + columns * spacing, south = north - rows * spacing;
  const [lon, lat] = frame.toGeographic((west + east) / 2, (south + north) / 2);
  return { ...frame, west, north, east, south, spacing, columns, rows, lat, lon, outputColumns, outputRows, width, height };
}

export function registeredDetailElevation(data, crop) {
  if (!data?.elevations || data.elevations.length !== crop.columns * crop.rows) return null;
  const { elevations, nodata } = data;
  const { outputColumns: columns, outputRows: rows } = crop;
  const values = new Float32Array(columns * rows).fill(NaN);
  const xScale = crop.width / (columns * crop.spacing), yScale = crop.height / (rows * crop.spacing);
  let observed = false;
  const valid = z => Number.isFinite(z) && z !== nodata && z >= -800 && z <= 9500;
  for (let row = 0; row < rows; row++) {
    const y = Math.max(0, Math.min(crop.rows - 1, (row + .5) * yScale - .5));
    const top = Math.floor(y), bottom = Math.min(crop.rows - 1, top + 1);
    const v = y - top;
    for (let col = 0; col < columns; col++) {
      const x = Math.max(0, Math.min(crop.columns - 1, (col + .5) * xScale - .5));
      const left = Math.floor(x), right = Math.min(crop.columns - 1, left + 1);
      const u = x - left;
      const a = elevations[top * crop.columns + left];
      const b = elevations[top * crop.columns + right];
      const c = elevations[bottom * crop.columns + left];
      const d = elevations[bottom * crop.columns + right];
      if (!valid(a) || (u > 1e-8 && !valid(b)) || (v > 1e-8 && !valid(c)) || (u > 1e-8 && v > 1e-8 && !valid(d))) continue;
      const upper = u > 1e-8 ? a * (1 - u) + b * u : a;
      const lower = u > 1e-8 ? c * (1 - u) + d * u : c;
      values[row * columns + col] = (v > 1e-8 ? upper * (1 - v) + lower * v : upper) * feetPerMeter;
      observed = true;
    }
  }
  return observed ? { columns, rows, values } : null;
}

function releaseImage(image) {
  if (image?.close) image.close();
  else if (image?.getContext) image.width = image.height = 0;
}

function satelliteDetail({ sample, coverage, credit, degraded, contributors }, [left, top, right, bottom]) {
  return {
    replace: true, degraded, contributors, credits: coverage > 0 ? [credit] : [],
    sample: (x, y) => sample((x - left) / (right - left), (y - top) / (bottom - top)),
  };
}

// An original NAIP crop is painted over the overview. Keep its registered
// support after the renderer releases the tile. Transparent cells defer to
// the overview probe at the original point, including a possible terrain gap.
function aerialDetail({ credit, date, nativeSpacing, sourceIds }, [left, top, right, bottom], ctx, pixels, lifetime) {
  const { width, height } = ctx.canvas;
  let gaps, changed = false, valid = 0;
  const { data } = pixels;
  for (let i = 0; i < width * height; i++) {
    const j = 4 * i;
    // Opaque black can be NAIP fill. A gap must reveal the same permitted
    // overview in the texture and at the probe.
    const color = data[j] || data[j+1] || data[j+2];
    if (validAerialSample(data, j)) { valid++; continue; }
    gaps ??= new Uint8Array(Math.ceil(width * height / 8));
    gaps[i >> 3] |= 1 << (i & 7);
    if (data[j+3] || color) {
      data.fill(0, j, j + 4);
      changed = true;
    }
  }
  if (changed) ctx.putImageData(pixels, 0, 0);
  const pitch = Math.max((right - left) / width, (bottom - top) / height) / feetPerMeter;
  const label = ["Detail pixel", tileDate(date), credit,
    sourceIds.length === 1 ? "Tile " + sourceIds[0] : "Mosaic", "Clarity unknown",
    nativeSpacing + " m at source", Number(pitch.toPrecision(4)) + " m delivered"].join(" · ");
  return {
    degraded: !!gaps, credits: valid ? [credit] : [],
    contributors: valid ? [{ id: sourceIds.length === 1 ? "original:" + sourceIds[0] : "original",
      product: "aerial", date: null, credit, delivered: pitch }] : [],
    sample(x, y) {
      if (lifetime.aborted || !(x >= left && x < right && y >= top && y < bottom)) return "";
      const col = Math.floor((x - left) * width / (right - left));
      const row = Math.floor((y - top) * height / (bottom - top));
      const i = row * width + col;
      return gaps && (gaps[i >> 3] & (1 << (i & 7))) ? "" : label;
    },
  };
}

async function registeredDetailImage(data, crop, signal, inspect, onIncomplete) {
  if (!data) return null;
  const input = data.image ?? (data.blob ? await createImageBitmap(data.blob) : null);
  if (!input) return null;
  let output, canvas;
  try {
    signal?.throwIfAborted();
    // Satellite crops are read at the final pixel centers. A provider
    // raster with square posted pixels still needs the padded-edge crop.
    if (data.sample) {
      if (input.width !== crop.outputColumns || input.height !== crop.outputRows) return null;
      output = input;
      return output;
    }
    const { width, height } = input;
    if (width !== crop.columns || height !== crop.rows) return null;
    const padded = width !== crop.outputColumns || height !== crop.outputRows;
    if (!inspect && !padded) {
      output = input;
      return output;
    }
    canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(input, 0, 0);
    let pixels = context.getImageData(0, 0, width, height);
    if (padded) {
      // Check the full source before a crop can skip a narrow gap. The
      // model can still work with its own mask. A JPEG needs complete data.
      if (onIncomplete) {
        for (let i = 0; i < pixels.data.length; i += 4) {
          if (!validAerialSample(pixels.data, i)) {
            onIncomplete();
            break;
          }
        }
      }
      const x = sampleAxis(width, crop.outputColumns, 0, crop.width / crop.spacing);
      const y = sampleAxis(height, crop.outputRows, 0, crop.height / crop.spacing);
      canvas.width = crop.outputColumns;
      canvas.height = crop.outputRows;
      pixels = new ImageData(sampleRgba(pixels.data, width, x, y), canvas.width, canvas.height);
      context.putImageData(pixels, 0, 0);
    }
    inspect?.(context, pixels);
    output = canvas;
    return output;
  } finally {
    if (output !== input) releaseImage(input);
    if (canvas && output !== canvas) releaseImage(canvas);
  }
}

// The live study starts before its first photo. Every original image and
// elevation crop shares its cancellation and refusal, even in separate
// renderer calls. Do not wait for a stalled sibling to clear the display.
function denyStudy(context, error) {
  // Parallel reads may have already received a stronger refusal at headers.
  error = context.zoom.access?.refusal ?? error;
  if (context.signal.aborted || context.denied ||
      (error?.reason !== "denied" && error?.reason !== "retired")) return;
  context.denied = error.status ?? 403;
  // A denied grant also retires the elevation capability. The loaded grid
  // remains usable independently of the temporary display window.
  delete context.dataset.detailSource;
  context.reads.abort(error);
  context.onDenied?.(context.denied);
}

function studySignal(context, signal) {
  context.reads.signal.throwIfAborted();
  context.signal.throwIfAborted();
  if (context.denied) throw Object.assign(new Error("Live access ended."), {
    status: context.denied, reason: context.denied === 410 ? "retired" : "denied",
  });
  const active = [context.signal, context.reads.signal];
  if (signal) active.push(signal);
  return AbortSignal.any(active);
}

/** Return display-only detail registered to the clipped study bounds. */
export async function requestPropertyDetail(dataset, request, signal) {
  signal?.throwIfAborted();
  const bounds = detailBounds(dataset, request.bounds);
  if (!bounds || !Number.isSafeInteger(request.pixels) || request.pixels < 1 || request.pixels > maxDetailPixels) return null;
  if (request.pixels === 1) return { bounds };
  const provider = detailProviders.get(dataset);
  if (!provider) return { bounds };
  provider.closed?.throwIfAborted();
  const { frame, readElevation, readImagery, context } = provider;
  const current = studySignal(context, signal);
  const { elevationSpacing, overviewElevationSpacing, imagerySpacing, overviewImagerySpacing } = dataset.detailSource;
  const demFrame = request.elevation && readElevation
    ? projectDetailFrame(frame, bounds, request.pixels, elevationSpacing, overviewElevationSpacing) : null;
  const photoFrame = request.imagery && readImagery && !dataset.aerialClipped
    ? projectDetailFrame(frame, bounds, request.pixels, imagerySpacing, overviewImagerySpacing) : null;
  async function read(kind, start) {
    try {
      current.throwIfAborted();
      return await start(responseSignal(current, 29_000));
    } catch (error) {
      if (current.aborted) return null;
      denyStudy(context, error);
      // A failed display crop can leave a valid overview in view. Keep a
      // confirmed change to the original records ahead of this warning.
      const displayPhoto = kind === "imagery" && request.display && !dataset.aerialClipped;
      if (!context.denied && (displayPhoto || error?.code === "raster-limit" || error?.retryAt))
        context.onLimit?.(error);
      return null;
    }
  }
  let provenance;
  const [elevation, image] = await Promise.all([
    demFrame && read("elevation", async active => {
      const data = await readElevation(demFrame, active);
      active.throwIfAborted();
      if (data?.source?.effectiveSpacing * feetPerMeter >= overviewElevationSpacing * .99) return null;
      return registeredDetailElevation(data, demFrame);
    }),
    photoFrame && read("imagery", async active => {
      // A separately authorized project or analysis read retains its own
      // per-operation allowance and observes the same supplier deadlines.
      const budget = request.display ? context.zoom :
        { ...originalImageryBudget(), cooldowns: context.discovery.cooldowns, access: context.zoom.access };
      const data = await readImagery(photoFrame, active, request.pixels, budget, !!request.display);
      if (dataset.aerialClipped || (!request.display && data?.degraded)) {
        releaseImage(data?.image);
        return null;
      }
      // Numbered reviews may use just a subset of the original years.
      // Keep scene IDs and sampling closures out of non-display results.
      if (!request.display && data?.sample)
        provenance = {
          contributingDates: data.contributions?.filter(c => c.pixels > 0).map(c => c.date),
          deliveredSpacingFt: data.sampleSpacing * feetPerMeter,
        };
      if (request.display && data?.sample) {
        provenance = satelliteDetail(data, bounds);
        if (data.degraded) context.onLimit?.(context.zoom.stopped ?? Error("Detail unavailable here."));
      }
      if (request.display && data?.sourceIds) {
        return registeredDetailImage(data, photoFrame, active, (ctx, pixels) => {
          provenance = aerialDetail(data, bounds, ctx, pixels, studySignal(context));
        });
      }
      return registeredDetailImage(data, photoFrame, active, undefined, () => { provenance = { degraded:true }; });
    }),
  ]);
  if (current.aborted || context.denied) {
    releaseImage(image);
    current.throwIfAborted();
    studySignal(context);
  }
  return { bounds, ...(elevation && { elevation }), ...(image && { ...provenance, image, close: () => releaseImage(image) }) };
}
