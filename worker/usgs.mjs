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

const imageryCatalog = {
  service: imageryService,
  where: "Category=1 AND download_url LIKE '%/naip/%'",
  fields: "OBJECTID,download_url,resolution_value,resolution_units,acquisition_date"
};

const fpacCatalog = {
  service: "https://apps.geo.fpac.usda.gov/geo-imagery/rest/services/naip/conus_naip/ImageServer",
  where: "Category=1 AND QQDATE IS NOT NULL",
  fields: "OBJECTID,Name,QQNAME,QQDATE"
};

export function parseRasterSourceIds(text) {
  if (typeof text !== "string" || !/^[1-9]\d{0,9}(,[1-9]\d{0,9}){0,7}$/.test(text)) return null;
  const ids = text.split(",").map(Number);
  const offset = ids[0] > fpacOffset ? fpacOffset : 0;
  return ids.every(id => id > offset && id < offset + fpacOffset) && new Set(ids).size === ids.length ? ids : null;
}

function validSourceIds(ids) {
  return ids === undefined || (Array.isArray(ids) && ids.every(Number.isSafeInteger) && parseRasterSourceIds(ids.join(",")) !== null);
}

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

function bounds(frame) {
  return [frame.west, frame.south, frame.east, frame.north].join(",");
}

function sampleSpacing(frame) {
  return Math.max((frame.east - frame.west) / frame.columns, (frame.north - frame.south) / frame.rows);
}

function errorResponse(status, message) {
  return Response.json({ message }, { status, headers: { "Cache-Control": "no-store" } });
}

class ProviderFailure extends Error {
  constructor(status) {
    super("Raster provider request failed.");
    this.status = status;
  }
}

async function fetchService(service, operation, parameters, { signal, deadline, fetch: fetcher = (...args) => globalThis.fetch(...args) }) {
  const url = new URL(service + "/" + operation);
  url.search = new URLSearchParams(parameters).toString();
  const timeLimit = deadline ?? AbortSignal.timeout(upstreamTimeout);
  const requestSignal = signal ? AbortSignal.any([signal, timeLimit]) : timeLimit;
  let response;
  try {
    response = await fetcher(url, { signal: requestSignal, cache: "no-store", redirect: "manual" });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ProviderFailure(503);
  }
  if (response.status === 429 || response.status === 503) throw new UpstreamStatus(response);
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new ProviderFailure(502);
  }
  return response;
}

function boundedBody(response, limit) {
  const advertisedSize = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(advertisedSize) && advertisedSize > limit) {
    return null;
  }
  let size = 0;
  const sizeCheck = new TransformStream({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > limit) controller.error(new Error("Raster response exceeded its size limit."));
      else controller.enqueue(chunk);
    }
  });
  return response.body.pipeThrough(sizeCheck);
}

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
    await response.body.cancel();
    throw new ProviderFailure(502);
  }
  let result;
  try {
    result = await new Response(body).json();
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ProviderFailure(502);
  }
  if (!Array.isArray(result.features)) throw new ProviderFailure(502);
  return result.features.map(feature => feature?.attributes).filter(row =>
    Number.isSafeInteger(row?.OBJECTID) && row.OBJECTID > 0 && row.OBJECTID < fpacOffset
    && (!frame.sourceIds || frame.sourceIds.includes(row.OBJECTID)));
}

function dateString(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return null;
  const date = new Date(milliseconds);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

function commonDate(sources) {
  const dates = Array.from(new Set(sources.map(row => row.acquired)));
  return dates.length === 1 ? dates[0] : null;
}

function sourceDatum(value) {
  if (typeof value !== "string") return null;
  if (/NAVD\s*88|North American Vertical Datum of 1988/i.test(value)) return "NAVD88";
  if (/NGVD\s*29|National Geodetic Vertical Datum of 1929/i.test(value)) return "NGVD29";
  return null;
}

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
    datum: sourceDatum(row.VerticalDatum),
    acquired: dateString(row.AcquisitionDate)
  };
}

function imagerySource(row) {
  // NAIP Plus includes commercial and state imagery. Pin only USDA NAIP scenes
  // backed by the USGS EarthExplorer NAIP collection.
  if (typeof row.download_url !== "string"
      || !/^https:\/\/earthexplorer\.usgs\.gov\/download\/options\/naip\/\d+\/?$/i.test(row.download_url)) return null;
  const native = Number(row.resolution_value);
  return {
    id: row.OBJECTID,
    native: /^meters?$/i.test(row.resolution_units) && native > 0 && native <= 10 ? native : null,
    acquired: dateString(row.acquisition_date)
  };
}

function fpacSource(row) {
  // The national catalog also contains reduced-resolution overview tiles.
  // Require an original quarter quad with matching identifiers and capture date.
  const match = typeof row.Name === "string" &&
    /^m_(\d{7})_(ne|nw|se|sw)_\d{2}_(030|060|100)_(\d{8})(?:_\d{8})?(?:\.tif)?$/i.exec(row.Name);
  const acquired = dateString(row.QQDATE);
  if (!match || acquired?.replaceAll("-", "") !== match[4]
      || row.QQNAME !== (match[1] + match[2] + match[3]).toUpperCase()) return null;
  return { id: row.OBJECTID, native: Number(match[3]) / 100, acquired };
}

function orderElevation(a, b) {
  const spacingDifference = (a.native ?? 1.2) - (b.native ?? 1.2);
  return spacingDifference || (b.acquired ?? "").localeCompare(a.acquired ?? "") || b.id - a.id;
}

function orderImagery(a, b) {
  return (b.acquired ?? "").localeCompare(a.acquired ?? "") || (a.native ?? Infinity) - (b.native ?? Infinity) || b.id - a.id;
}

async function selectSources(catalog, transform, sort, frame, options) {
  if (frame.sourceIds?.length > 1) {
    // Lock the original mosaic order. A nearby overlapping scene may be
    // newer or finer and still belong to a different survey than the overview.
    const overlap = await queryCatalog(catalog, frame, "esriSpatialRelIntersects", options);
    const indexed = new Map(overlap.map(transform).filter(Boolean).map(source => [source.id, source]));
    return { sources: frame.sourceIds.map(id => indexed.get(id)).filter(Boolean), full: false };
  }
  // Within compares the search geometry to the catalog footprint. It selects
  // rasters containing the whole envelope, including the context margin.
  const covering = (await queryCatalog(catalog, frame, "esriSpatialRelWithin", options)).map(transform).filter(Boolean).sort(sort);
  if (covering.length) return { sources: [covering[0]], full: true };
  const overlapping = (await queryCatalog(catalog, frame, "esriSpatialRelIntersects", options)).map(transform).filter(Boolean).sort(sort);
  if (!overlapping.length) return { sources: [], full: false };

  const first = overlapping[0];
  let compatible = overlapping;
  if (catalog === elevationCatalog) {
    compatible = first.datum
      ? overlapping.filter(row => row.native === first.native && row.type === first.type && row.datum === first.datum)
      : [first];
  }
  return { sources: compatible.slice(0, sourceLimit), full: false };
}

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
  const media = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (media !== contentType && media !== "application/octet-stream") {
    await response.body.cancel();
    throw new ProviderFailure(502);
  }
  const body = boundedBody(response, rasterSizeLimit);
  if (!body) {
    await response.body.cancel();
    throw new ProviderFailure(502);
  }
  const acquired = commonDate(sources);
  if (acquired) headers.set("X-Acquisition-Date", acquired);
  const offset = catalog === fpacCatalog ? fpacOffset : 0;
  headers.set("X-Raster-Source-Ids", sources.map(source => offset + source.id).join(","));
  headers.set("Content-Type", contentType);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(body, { headers });
}

function providerError(error, message) {
  if (error instanceof UpstreamStatus) return error.reply();
  if (error instanceof ProviderFailure) return errorResponse(error.status, message);
  throw error;
}

export async function usgsElevation(frame, options = {}) {
  if (!validFrame(frame) || !validSourceIds(frame.sourceIds) || frame.sourceIds?.[0] > fpacOffset) {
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

async function aerialCrop(catalog, frame, options) {
  const fpac = catalog === fpacCatalog;
  try {
    const { sources, full } = await selectSources(catalog, fpac ? fpacSource : imagerySource, orderImagery, frame, options);
    if (!sources.length) return errorResponse(404, "USDA NAIP has no public aerial imagery footprint for this area.");
    const headers = new Headers({
      "X-Imagery-Credit": fpac
        ? "USDA National Agriculture Imagery Program, USDA Farm Production and Conservation"
        : "USDA National Agriculture Imagery Program, USGS The National Map",
      "X-Imagery-Source": "USDA NAIP",
      "X-Imagery-Coverage": full ? "footprint" : "partial",
      "X-Imagery-Sample-Meters": String(sampleSpacing(frame))
    });
    if (sources.every(row => row.native != null && row.native === sources[0].native)) {
      headers.set("X-Imagery-Native-Meters", String(sources[0].native));
    }
    return await exportRaster(catalog, frame, sources, {
      format: full ? "jpg" : "png32",
      compressionQuality: 90,
      ...(fpac ? { bandIds: "0,1,2", renderingRule: '{"rasterFunction":"None"}' }
        : { renderingRule: '{"rasterFunction":"NaturalColor"}' })
    }, full ? "image/jpeg" : "image/png", headers, options);
  } catch (error) {
    return providerError(error, "USDA aerial imagery is temporarily unavailable. Hillshade is available when elevation loads.");
  }
}

export async function usgsImagery(frame, options = {}) {
  if (!validFrame(frame) || !validSourceIds(frame.sourceIds)) return errorResponse(400, "The imagery request needs a valid, bounded UTM frame and source.");
  if (frame.sourceIds) {
    if (frame.sourceIds[0] < fpacOffset) return aerialCrop(imageryCatalog, frame, options);
    const sourceIds = frame.sourceIds.map(id => id - fpacOffset);
    return aerialCrop(fpacCatalog, { ...frame, sourceIds }, options);
  }

  // Give USGS a head start. On failure or delay race USDA within the same
  // overview deadline. Only the winning stream may continue to the client.
  const deadline = AbortSignal.timeout(8_000);
  // The FPAC service is limited to the contiguous US (UTM zones 10–19).
  if (frame.epsg < 32610 || frame.epsg > 32619) return aerialCrop(imageryCatalog, frame, { ...options, deadline });
  const usgs = new AbortController();
  const fpac = new AbortController();
  const start = (catalog, controller) => aerialCrop(catalog, frame, {
    ...options, deadline: AbortSignal.any([deadline, controller.signal])
  }).then(response => ({ response, controller }));
  const primary = start(imageryCatalog, usgs);
  let timer;
  const delay = new Promise(resolve => { timer = setTimeout(() => resolve(null), 1_200); });
  const early = await Promise.race([primary, delay]).finally(() => clearTimeout(timer));
  const cooldown = response => response.status === 429 || response.headers.has("Retry-After");
  if (early && (early.response.ok || early.response.status === 404 || cooldown(early.response))) return early.response;
  options.signal?.throwIfAborted();
  const alternate = start(fpacCatalog, fpac);
  const first = early ?? await Promise.race([primary, alternate]);
  if (first.response.ok || cooldown(first.response)) {
    const other = first.controller === usgs ? fpac : usgs;
    other.abort();
    return first.response;
  }
  const [a, b] = await Promise.all([primary, alternate]);
  return b.response.ok || cooldown(b.response) ? b.response : a.response;
}
