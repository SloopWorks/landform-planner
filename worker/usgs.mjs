// @ts-check
/**
 * @typedef {{epsg: number, west: number, south: number, east: number, north: number, columns: number,
 *   rows: number, sourceIds?: number[]}} Frame
 * @typedef {{signal?: AbortSignal, deadline?: AbortSignal, fetch?: typeof fetch}} Options
 * @typedef {Options & {mask?: boolean}} ImageryOptions
 * @typedef {typeof elevationCatalog} Catalog
 * @typedef {Record<string, unknown> & {OBJECTID: number}} Attributes
 * @typedef {{id: number, native: number | null, acquired: string | null, type?: string, datum?: string | null, survey?: string}} Raster
 * @typedef {Record<string, string | number>} Parameters
 */
import { readText } from "../shared/providers/response.ts";
import { imagerySource as registeredDelivery } from "../shared/sources/imagery.ts";
import { coversImageryRegion } from "../shared/evidence/imagery-grid.ts";
import { checkAerialStatus, checkAerialError } from "./providers/imagery-http.ts";
import { naipRecords } from "./providers/naip-record.ts";
import { UpstreamStatus } from "./providers/atlas-response.ts";
// USGS and USDA image services accept an explicit projected bbox and pixel grid. Query the
// catalog and lock the selected rasters so reported provenance describes the export.
const elevationService = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer";
const imageryService = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer";
const catalogSizeLimit = 256 * 1024;
const rasterSizeLimit = 8 * 1024 * 1024;
const upstreamTimeout = 20_000;
const sourceLimit = 8;
// ArcGIS OBJECTIDs are positive signed 32-bit integers. Reserve the high
// bit of the public pin for FPAC so every existing USGS pin stays valid.
const fpacOffset = 2 ** 31;

const elevationCatalog = {
  service: elevationService,
  where: "Category=1 AND ProductName='USGS_3DEP'",
  fields: "OBJECTID,title,VerticalDatum,AcquisitionDate"
};

export const imageryCatalog = {
  service: imageryService,
  where: "Category=1 AND download_url LIKE '%/naip/%'",
  fields: "OBJECTID,download_url,resolution_value,resolution_units,acquisition_date"
};

export const fpacCatalog = {
  service: "https://apps.geo.fpac.usda.gov/geo-imagery/rest/services/naip/conus_naip/ImageServer",
  where: "Category=1 AND QQDATE IS NOT NULL",
  fields: "OBJECTID,Name,QQNAME,QQDATE"
};

// One binding per NAIP service for both legacy crops and catalog previews.
const naipBindings = new Map([
  ["usgs-naip", imageryCatalog],
  ["fpac-naip", fpacCatalog],
]);

/** @param {string} id */
export function naipBinding(id) {
  return naipBindings.get(id);
}

/** @param {unknown} text */
export function parseRasterSourceIds(text) {
  if (typeof text !== "string" || !/^[1-9]\d{0,9}(,[1-9]\d{0,9}){0,7}$/.test(text)) return null;
  const ids = text.split(",").map(Number);
  const offset = ids[0] > fpacOffset ? fpacOffset : 0;
  return ids.every(id => id > offset && id < offset + fpacOffset) && new Set(ids).size === ids.length ? ids : null;
}

/** @param {number[] | undefined} ids */
export function naipRegistration(ids) {
  const id = ids && ids[0] > fpacOffset ? "fpac-naip" : "usgs-naip";
  const delivery = registeredDelivery(id);
  const catalog = naipBinding(id);
  return delivery && catalog ? { delivery, catalog } : errorResponse(410, "Imagery delivery unavailable.");
}

/** @param {unknown} ids */
function validSourceIds(ids) {
  return ids === undefined || (Array.isArray(ids) && ids.every(Number.isSafeInteger) && parseRasterSourceIds(ids.join(",")) !== null);
}

/** @param {Frame} frame */
function validFrame(frame) {
  if (!frame) return false;
  const { epsg, west, south, east, north, columns, rows } = frame;
  const width = east - west;
  const height = north - south;
  return Number.isInteger(epsg) && /^32[67](0[1-9]|[1-5]\d|60)$/.test(String(epsg))
    && [west, south, east, north].every(Number.isFinite)
    && west >= 0 && east <= 1_000_000 && south >= 0 && north <= 10_000_000
    && width > 0 && height > 0 && width <= 100_000 && height <= 100_000
    && [columns, rows].every(size => Number.isInteger(size) && size >= 2 && size <= 1400)
    && columns * rows <= 1_300_000;
}

/** @param {Frame} frame */
function bounds(frame) {
  return [frame.west, frame.south, frame.east, frame.north].join(",");
}

/** @param {Frame} frame */
function sampleSpacing(frame) {
  return Math.max((frame.east - frame.west) / frame.columns, (frame.north - frame.south) / frame.rows);
}

/** @param {number} status @param {string} message */
function errorResponse(status, message) {
  return Response.json({ message }, { status, headers: { "Cache-Control": "no-store" } });
}

class ProviderFailure extends Error {
  /** @param {number} status */
  constructor(status) {
    super("Raster provider request failed.");
    this.status = status;
  }
}

/** @param {string} service @param {string} operation @param {Parameters} parameters @param {Options} options */
async function fetchService(service, operation, parameters, { signal, deadline, fetch: fetcher = (url, init) => globalThis.fetch(url, init) }) {
  const url = new URL(service + "/" + operation);
  url.search = new URLSearchParams(Object.entries(parameters).map(([key, value]) => [key, String(value)])).toString();
  const timeLimit = deadline ?? AbortSignal.timeout(upstreamTimeout);
  const requestSignal = signal ? AbortSignal.any([signal, timeLimit]) : timeLimit;
  signal?.throwIfAborted();
  if (timeLimit.aborted) throw new ProviderFailure(503);
  let response;
  try {
    response = await fetcher(url, { signal: requestSignal, cache: "no-store", redirect: "manual" });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ProviderFailure(503);
  }
  await checkAerialStatus(response, requestSignal, catalogSizeLimit, service === elevationService ? "access" : "strict");
  if (!response.ok) {
    const error = new UpstreamStatus(response);
    if ([410, 429, 503].includes(error.status) || error.retryAt !== undefined) throw error;
    throw new ProviderFailure(502);
  }
  if (!response.body) throw new ProviderFailure(502);
  return response;
}

/** @param {Response} response @param {number} limit */
function boundedBody(response, limit) {
  const advertisedSize = Number(response.headers.get("Content-Length"));
  if (!response.body || (Number.isFinite(advertisedSize) && advertisedSize > limit)) {
    return null;
  }
  let size = 0;
  const sizeCheck = new TransformStream({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > limit) controller.error(new Error("Raster response exceeded its size limit."));
      else if (chunk.byteLength) controller.enqueue(chunk);
    }
  });
  return response.body.pipeThrough(sizeCheck);
}

/** @param {Catalog} catalog @param {Frame} frame @param {string} relation @param {Options} options */
async function queryCatalog(catalog, frame, relation, options) {
  const response = await fetchService(catalog.service, "query", {
    f: "json",
    where: frame.sourceIds ? catalog.where + " AND OBJECTID IN (" + frame.sourceIds.join(",") + ")" : catalog.where,
    geometry: bounds(frame),
    geometryType: "esriGeometryEnvelope",
    inSR: frame.epsg,
    spatialRel: relation,
    outFields: catalog.fields,
    returnGeometry: "false",
    resultRecordCount: 64
  }, options);
  const body = boundedBody(response, catalogSizeLimit);
  if (!body) {
    await response.body?.cancel();
    throw new ProviderFailure(502);
  }
  /** @type {unknown} */
  let result;
  try {
    result = await new Response(body).json();
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ProviderFailure(502);
  }
  checkAerialError(result, response);
  if (!result || typeof result !== "object" || !("features" in result) || !Array.isArray(result.features)
      || result.features.length > 64 || ("exceededTransferLimit" in result && result.exceededTransferLimit !== false))
    throw new ProviderFailure(502);
  /** @type {Map<number, Attributes>} */
  const rows = new Map();
  for (const feature of result.features) {
    const row = feature?.attributes;
    if (Number.isSafeInteger(row?.OBJECTID) && row.OBJECTID > 0 && row.OBJECTID < fpacOffset
        && (!frame.sourceIds || frame.sourceIds.includes(row.OBJECTID))) {
      const prior = rows.get(row.OBJECTID);
      if (prior) {
        // Ineligible NAIP rows never contribute a pin. Preserve the
        // empty-catalog response when neither occurrence qualifies.
        const eligible = catalog === fpacCatalog ? fpacSource : imagerySource;
        if (catalog === elevationCatalog || eligible(prior) || eligible(row)) throw new ProviderFailure(502);
        continue;
      }
      rows.set(row.OBJECTID, row);
    }
  }
  // Filtering malformed, unrelated or ineligible rows is not proof of absence.
  return { rows: [...rows.values()], empty: result.features.length === 0 };
}

/** @param {unknown} milliseconds */
function dateString(milliseconds) {
  if (typeof milliseconds !== "number" || !Number.isFinite(milliseconds) || milliseconds <= 0 || milliseconds > Date.now()) return null;
  const date = new Date(milliseconds);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

/** @param {Raster[]} sources */
function commonDate(sources) {
  const dates = Array.from(new Set(sources.map(row => row.acquired)));
  return dates.length === 1 ? dates[0] : null;
}

/** @param {unknown} value */
function sourceDatum(value) {
  if (typeof value !== "string") return null;
  if (/^(?:NAVD\s*88|North American Vertical Datum of 1988(?:\s*\(NAVD\s*88\))?)$/i.test(value.trim())) return "NAVD88";
  if (/^(?:NGVD\s*29|National Geodetic Vertical Datum of 1929(?:\s*\(NGVD\s*29\))?)$/i.test(value.trim())) return "NGVD29";
  return null;
}

/** @param {Attributes} row */
function elevationSource(row) {
  const title = typeof row.title === "string" ? row.title : "";
  let native;
  let type;
  if (/\b1[\s-]+met(?:er|re)\b/i.test(title) && /\bx\d+y\d+\b.+\S/i.test(title) && !/seamless|\bS1M\b/i.test(title)) {
    native = 1;
    type = "project";
  } else if (/\b(?:seamless\s+1[\s-]+meter|S1M)\b/i.test(title)) {
    // Seamless 1m is assembled on a 1m grid and can contain coarser infill.
    native = null;
    type = "seamless";
  } else if (/\b1\/9\s*arc[\s-]*second\b/i.test(title)) {
    native = 3.5;
    type = "reconnaissance";
  } else if (/\b5[\s-]+met(?:er|re)\b/i.test(title)) {
    native = 5;
    type = "reconnaissance";
  } else if (/\b1\/3\s*arc[\s-]*second\b/i.test(title)) {
    native = 10;
    type = "reconnaissance";
  } else if (/\b1\s+arc[\s-]*second\b/i.test(title)) {
    native = 30;
    type = "reconnaissance";
  } else if (/\b2\s+arc[\s-]*second\b/i.test(title)) {
    native = 60;
    type = "reconnaissance";
  } else {
    return null;
  }
  return {
    id: row.OBJECTID, native, type,
    survey: type === "project" ? /\bx\d+y\d+\s+([A-Za-z0-9][A-Za-z0-9_.-]{0,95})$/i.exec(title)?.[1] : undefined,
    datum: sourceDatum(row.VerticalDatum),
    acquired: dateString(row.AcquisitionDate)
  };
}

/** @param {Attributes} row */
export function imagerySource(row) {
  // NAIP Plus includes commercial and state imagery. Pin only USDA NAIP scenes
  // backed by the USGS EarthExplorer NAIP collection.
  if (typeof row.download_url !== "string"
      || !/^https:\/\/earthexplorer\.usgs\.gov\/download\/options\/naip\/\d+\/?$/i.test(row.download_url)) return null;
  const native = Number(row.resolution_value);
  return {
    id: row.OBJECTID, attributes: row,
    native: typeof row.resolution_units === "string" && /^meters?$/i.test(row.resolution_units) && native > 0 && native <= 10 ? native : null,
    acquired: dateString(row.acquisition_date)
  };
}

/** @param {Attributes} row */
export function fpacSource(row) {
  // The national catalog also contains reduced-resolution overview tiles.
  // Require an original quarter quad with matching identifiers and capture date.
  const match = typeof row.Name === "string" &&
    /^m_(\d{7})_(ne|nw|se|sw)_\d{2}_(030|060|100)_(\d{8})(?:_\d{8})?(?:\.tif)?$/i.exec(row.Name);
  const acquired = dateString(row.QQDATE);
  if (!match || acquired?.replaceAll("-", "") !== match[4]
      || row.QQNAME !== (match[1] + match[2] + match[3]).toUpperCase()) return null;
  return { id: row.OBJECTID, attributes: row, native: Number(match[3]) / 100, acquired };
}

/** @param {Raster} a @param {Raster} b */
function orderElevation(a, b) {
  const spacingDifference = (a.native ?? 1.2) - (b.native ?? 1.2);
  return spacingDifference || (b.acquired ?? "").localeCompare(a.acquired ?? "") || b.id - a.id;
}

/** @param {Raster} a @param {Raster} b */
function orderImagery(a, b) {
  // Use dated acquisitions first, then maximize available detail. Where a
  // newer acquisition offers coarser sampling, report the tradeoff below.
  return Number(!!b.acquired) - Number(!!a.acquired) || (a.native ?? Infinity) - (b.native ?? Infinity)
    || (b.acquired ?? "").localeCompare(a.acquired ?? "") || b.id - a.id;
}

/** @param {Raster} a @param {Raster} b */
function sameSurvey(a, b) {
  return !!a.survey && !!a.acquired && !!a.datum && a.survey === b.survey && a.acquired === b.acquired && a.datum === b.datum;
}

/** @param {Raster} cover @param {Frame} frame @param {Options} options */
async function projectCandidates(cover, frame, options) {
  if (frame.sourceIds || !cover.datum || cover.type === "project" || sampleSpacing(frame) > 3) return;
  // One short, optional query. A covering DEM is still usable on a catalog
  // outage. Never proceed after cancellation, denial, retirement or cooldown.
  const deadline = AbortSignal.timeout(2000);
  let rows;
  try {
    const page = await queryCatalog(elevationCatalog, frame, "esriSpatialRelIntersects", {
      ...options, deadline: options.deadline ? AbortSignal.any([deadline, options.deadline]) : deadline
    });
    rows = page.rows;
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof ProviderFailure ||
        (error instanceof UpstreamStatus && [502, 503].includes(error.status) && error.retryAt == null)) return;
    throw error;
  }
  const projects = rows.map(elevationSource).filter(row => row != null)
    .filter(row => row.type === "project" && row.datum === cover.datum && row.id !== cover.id)
    .sort(orderElevation);
  for (const first of projects) {
    const group = projects.filter(row => sameSurvey(first, row));
    // Do not choose an arbitrary subset of a larger survey.
    if (group.length >= 2 && group.length <= 4)
      return { version: 1, ids: group.map(row => row.id), survey: first.survey, date: first.acquired };
  }
  return undefined;
}

/**
 * @template {Raster} T
 * @param {Catalog} catalog
 * @param {(row: Attributes) => T | null} transform
 * @param {typeof orderElevation} sort
 * @param {Frame} frame
 * @param {Options} options
 */
async function selectSources(catalog, transform, sort, frame, options) {
  if (frame.sourceIds && frame.sourceIds.length > 1) {
    // Lock the original mosaic order. A nearby overlapping scene may be
    // newer or finer and still belong to a different survey than the overview.
    const overlap = await queryCatalog(catalog, frame, "esriSpatialRelIntersects", options);
    const indexed = new Map(overlap.rows.map(transform).filter(source => source != null).map(source => [source.id, source]));
    const sources = frame.sourceIds.map(id => indexed.get(id)).filter(source => source != null);
    if (catalog === elevationCatalog && sources.some(row => !sameSurvey(sources[0], row)))
      return { sources: [], full: false };
    return { sources, full: false, empty: overlap.empty };
  }
  // Within compares the search geometry to the catalog footprint. It selects
  // rasters containing the whole envelope, including the context margin.
  const within = await queryCatalog(catalog, frame, "esriSpatialRelWithin", options);
  const covering = within.rows.map(transform).filter(source => source != null).sort(sort);
  if (covering.length) {
    const first = covering[0];
    const acquired = first.acquired;
    const newer = catalog !== elevationCatalog && acquired && first.native != null
      ? covering.filter(row => row.acquired && row.acquired > acquired && row.native != null)
        .sort((a, b) => (b.acquired ?? "").localeCompare(a.acquired ?? ""))[0] : undefined;
    return { sources: [first], full: true, newer };
  }
  const intersects = await queryCatalog(catalog, frame, "esriSpatialRelIntersects", options);
  const overlapping = intersects.rows.map(transform).filter(source => source != null).sort(sort);
  if (!overlapping.length) return { sources: [], full: false, empty: within.empty && intersects.empty };

  const first = overlapping[0];
  // Without a covering reference, the browser cannot establish continuity
  // across terrain seams. Preserve gaps instead of merging blind.
  if (catalog === elevationCatalog || !first.acquired || first.native == null) return { sources: [first], full: false };
  // The display-only aerial mosaic may include adjacent flight days, never
  // a different season or a different ground sampling distance.
  const start = Date.parse(first.acquired) - 7 * 86400000;
  const compatible = overlapping.filter(row => row.native === first.native && row.acquired && Date.parse(row.acquired) >= start);
  return { sources: compatible.slice(0, sourceLimit), full: false };
}

/** @param {Response} response @param {string} contentType @param {AbortSignal | undefined} signal */
async function rasterStream(response, contentType, signal) {
  const media = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  const image = media === contentType || media === "application/octet-stream";
  const body = boundedBody(response, image ? rasterSizeLimit : catalogSizeLimit);
  if (!body) {
    await response.body?.cancel();
    throw new ProviderFailure(502);
  }
  // Even a raster MIME can carry a JSON error. Inspect the first chunk
  // without buffering the image, then bound any error by the catalog cap.
  const [probe, stream] = body.tee();
  const reader = probe.getReader();
  const first = await reader.read().catch(() => null);
  void reader.cancel().catch(() => {});
  if (!first?.value) {
    signal?.throwIfAborted();
    throw new ProviderFailure(502);
  }
  // An object may start with "{", a UTF-8 BOM, or JSON whitespace.
  if (image && ![0x7b, 0xef, 9, 10, 13, 32].includes(first.value[0])) return stream;
  const error = await readText(stream, catalogSizeLimit).then(JSON.parse).catch(() => null);
  checkAerialError(error, response);
  throw new ProviderFailure(502);
}

/**
 * @param {Catalog} catalog
 * @param {Frame} frame
 * @param {Raster[]} sources
 * @param {Parameters} render
 * @param {string} contentType
 * @param {Headers} headers
 * @param {Options} options
 */
async function exportRaster(catalog, frame, sources, render, contentType, headers, options) {
  const response = await fetchService(catalog.service, "exportImage", {
    f: "image",
    bbox: bounds(frame),
    bboxSR: frame.epsg,
    imageSR: frame.epsg,
    size: [frame.columns, frame.rows].join(","),
    adjustAspectRatio: "false",
    validateExtent: "true",
    interpolation: "RSP_BilinearInterpolation",
    mosaicRule: JSON.stringify({
      mosaicMethod: "esriMosaicLockRaster",
      lockRasterIds: sources.map(row => row.id),
      mosaicOperation: "MT_FIRST"
    }),
    ...render
  }, options);
  const stream = await rasterStream(response, contentType, options.signal);
  const acquired = commonDate(sources);
  if (acquired) headers.set("X-Acquisition-Date", acquired);
  const offset = catalog === fpacCatalog ? fpacOffset : 0;
  headers.set("X-Raster-Source-Ids", sources.map(source => offset + source.id).join(","));
  headers.set("Content-Type", contentType);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(stream, { headers });
}

/** @param {unknown} error @param {string} message */
function providerError(error, message) {
  if (error instanceof UpstreamStatus) {
    // Only a local session failure should trigger a reload of the saved viewport.
    if (error.status === 401 || error.status === 403)
      return errorResponse(403, "Raster access was denied.");
    return error.reply();
  }
  if (error instanceof ProviderFailure) return errorResponse(error.status, message);
  throw error;
}

/** @param {Frame} frame @param {Options} options */
export async function usgsElevation(frame, options = {}) {
  if (!validFrame(frame) || !validSourceIds(frame.sourceIds) || (frame.sourceIds && frame.sourceIds[0] > fpacOffset)) {
    return errorResponse(400, "The elevation request needs a valid, bounded UTM frame and source.");
  }
  try {
    const { sources, full } = await selectSources(elevationCatalog, elevationSource, orderElevation, frame, options);
    if (!sources.length) return errorResponse(404, "USGS has no documented bare-earth elevation raster for this area.");
    const { native, type, datum } = sources[0];
    const sample = sampleSpacing(frame);
    const headers = new Headers({
      "X-Terrain-Source": type === "project" ? "USGS 3DEP 1 m project DEM" : "USGS 3DEP bare-earth elevation",
      "X-Terrain-Coverage": full ? "footprint" : "partial",
      "X-Terrain-Sample-Meters": String(sample),
      "X-Terrain-Vertical-Datum": datum ?? "Unknown",
      "X-Terrain-Units": "m",
      "X-Terrain-Quality": full && type === "project" && datum && sample <= 3 ? "bare-earth" : "reconnaissance"
    });
    if (native != null) headers.set("X-Terrain-Native-Meters", String(native));
    if (sources[0].survey) headers.set("X-Terrain-Survey", sources[0].survey);
    const candidates = full && await projectCandidates(sources[0], frame, options);
    if (candidates) headers.set("X-Terrain-Candidates", JSON.stringify(candidates));
    return await exportRaster(elevationCatalog, frame, sources, {
      format: "tiff",
      compression: "LZW",
      pixelType: "F32",
      noData: "-32768",
      renderingRule: '{"rasterFunction":"None"}'
    }, "image/tiff", headers, options);
  } catch (error) {
    return providerError(error, "USGS elevation is temporarily unavailable. Try again or use overview elevation.");
  }
}

/** @param {{delivery: import("../shared/sources/imagery.ts").ImageryDelivery, catalog: Catalog}} registration
 * @param {Frame} frame @param {ImageryOptions} options */
async function aerialCrop({ delivery, catalog }, frame, options) {
  const fpac = catalog === fpacCatalog;
  try {
    const { sources, full, newer, empty } = await selectSources(catalog, fpac ? fpacSource : imagerySource, orderImagery, frame, options);
    if (!sources.length) {
      const missing = errorResponse(404, "USDA NAIP has no public aerial imagery footprint for this area.");
      if (options.mask && frame.sourceIds && empty) missing.headers.set("X-Imagery-Pins", "empty-v1");
      return missing;
    }
    const headers = new Headers({
      "X-Imagery-Credit": fpac
        ? "USDA National Agriculture Imagery Program, USDA Farm Production and Conservation"
        : "USDA National Agriculture Imagery Program, USGS The National Map",
      "X-Imagery-Source": "USDA NAIP",
      "X-Imagery-Coverage": full ? "footprint" : "partial",
      "X-Imagery-Sample-Meters": String(sampleSpacing(frame))
    });
    if (options.mask) {
      headers.set("X-Imagery-Records", await naipRecords(delivery, catalog, sources, fpac ? fpacOffset : 0));
    }
    if (!fpac && !frame.sourceIds) headers.set("X-Imagery-Delivery", "usgs-naip");
    if (newer) headers.set("X-Imagery-Alternative", JSON.stringify({
      version: 1, id: newer.id + (fpac ? fpacOffset : 0), date: newer.acquired, native: newer.native,
    }));
    if (sources.every(row => row.native != null && row.native === sources[0].native)) {
      headers.set("X-Imagery-Native-Meters", String(sources[0].native));
    }
    // A covering footprint can still contain missing pixels.
    const png = !full || options.mask;
    return await exportRaster(catalog, frame, sources, {
      format: png ? "png32" : "jpg",
      compressionQuality: 90,
      ...(fpac ? { bandIds: "0,1,2", renderingRule: '{"rasterFunction":"None"}' }
        : { renderingRule: '{"rasterFunction":"NaturalColor"}' })
    }, png ? "image/png" : "image/jpeg", headers, options);
  } catch (error) {
    return providerError(error, "USDA aerial imagery is temporarily unavailable. Hillshade is available when elevation loads.");
  }
}

/** @param {Frame} frame @param {ImageryOptions} options */
export async function usgsImagery(frame, options = {}) {
  if (!validFrame(frame) || !validSourceIds(frame.sourceIds)) return errorResponse(400, "The imagery request needs a valid, bounded UTM frame and source.");
  const registration = naipRegistration(frame.sourceIds);
  if (registration instanceof Response) return registration;
  const { delivery, catalog } = registration;
  if (!coversImageryRegion(delivery.region, frame)) return errorResponse(400, "Outside imagery coverage.");
  if (frame.sourceIds) {
    if (catalog === imageryCatalog) return aerialCrop(registration, frame, options);
    const sourceIds = frame.sourceIds.map(id => id - fpacOffset);
    return aerialCrop(registration, { ...frame, sourceIds }, options);
  }

  // Automatic discovery stays on USGS, even on delay, empty coverage or outage.
  return aerialCrop(registration, frame, { ...options, deadline: AbortSignal.timeout(8_000) });
}
