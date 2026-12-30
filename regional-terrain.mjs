import { fromArrayBuffer } from "geotiff";
import proj4 from "proj4";
import { regionalCandidates } from "./field-data.mjs";
import { boundedRasterWindow, catalogBounds, rasterRequest, readDemTile, stopFallback } from "./global-terrain.mjs";

const missing = -32768;
const projections = {
  2056: "+proj=somerc +lat_0=46.95240555555556 +lon_0=7.439583333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +towgs84=674.374,15.056,405.346,0,0,0,0 +units=m",
  2154: "+proj=lcc +lat_1=49 +lat_2=44 +lat_0=46.5 +lon_0=3 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m",
  3067: "+proj=utm +zone=35 +ellps=GRS80 +units=m",
};

function projection(epsg) {
  if (epsg === 3857 || epsg === 900913 || epsg === 102100) return "EPSG:3857";
  if (projections[epsg]) return projections[epsg];
  const band = Math.floor(epsg / 100),
    zone = epsg % 100;
  if ([258, 326, 327].includes(band) && zone >= 1 && zone <= 60) {
    return "+proj=utm +zone=" + zone + (band === 327 ? " +south" : "") + " +datum=WGS84 +units=m";
  }
  throw new Error("Unsupported regional raster projection.");
}

function frameBounds(frame, project) {
  const pts = [];
  for (const u of [0, 0.5, 1])
    for (const v of [0, 0.5, 1]) {
      pts.push(
        project(frame.toGeographic(frame.west + (frame.east - frame.west) * u, frame.south + (frame.north - frame.south) * v)),
      );
    }
  return [
    Math.min(...pts.map((p) => p[0])),
    Math.min(...pts.map((p) => p[1])),
    Math.max(...pts.map((p) => p[0])),
    Math.max(...pts.map((p) => p[1])),
  ];
}

// Both coordinate systems are locally smooth. Reproject short runs between exact
// endpoints to keep million-cell field queries interactive on a phone.
function eachPosition(frame, project, visit) {
  const step = frame.spacing;
  for (let row = 0; row < frame.rows; row++) {
    const y = frame.north - (row + 0.5) * step;
    const at = (col) => project(frame.toGeographic(frame.west + (col + 0.5) * step, y));
    let a = at(0);
    for (let from = 0; from < frame.columns; from += 8) {
      const last = Math.min(from + 8, frame.columns);
      const b = at(last);
      for (let col = from; col < last; col++) {
        const t = (col - from) / (last - from);
        visit(row * frame.columns + col, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
      }
      a = b;
    }
  }
}

async function gridFromService(source, frame, signal, budget) {
  const projector = (epsg) => proj4("EPSG:4326", projection(epsg)).forward;
  const bounds = frameBounds(frame, projector(source.epsg));
  const scale = source.epsg === 3857 ? 1 / Math.cos((frame.lat * Math.PI) / 180) : 1;
  const pad = 2 * frame.spacing * scale;
  const bbox = bounds.map((value, i) => value + (i < 2 ? -pad : pad));
  const pixel = Math.max(frame.spacing * scale, (bbox[2] - bbox[0]) / 1240, (bbox[3] - bbox[1]) / 1240);
  const width = Math.ceil((bbox[2] - bbox[0]) / pixel),
    height = Math.ceil((bbox[3] - bbox[1]) / pixel);
  const params = new URLSearchParams({ bbox: bbox.join(","), width, height, epsg: source.epsg });
  const response = await rasterRequest("/api/regional/" + source.id + "?" + params, signal, budget, 14 * 1024 * 1024);
  if (!response) return null;
  const buffer = await response.arrayBuffer();
  let epsg = source.epsg,
    cols = width,
    rows = height,
    x0 = bbox[0],
    y0 = bbox[3];
  let dx = (bbox[2] - x0) / cols,
    dy = (bbox[1] - y0) / rows,
    nodata = -9999,
    samples,
    center = 0.5;
  if (response.headers.get("Content-Type") === "application/octet-stream" && source.protocol === "bil") {
    if (buffer.byteLength !== 4 * cols * rows) return null;
    samples = new Float32Array(buffer);
  } else {
    const tiff = await fromArrayBuffer(buffer);
    const image = await tiff.getImage();
    epsg = Number(image.getGeoKeys()?.ProjectedCSTypeGeoKey);
    if (!epsg) return null;
    cols = image.getWidth();
    rows = image.getHeight();
    if (cols * rows > 2_200_000 || image.getSamplesPerPixel() !== 1 || !boundedRasterWindow(image, [0, 0, cols, rows]))
      return null;
    [x0, y0] = image.getOrigin();
    [dx, dy] = image.getResolution();
    const transform = image.fileDirectory?.getValue("ModelTransformation");
    if (transform) {
      if (transform[1] || transform[4]) return null;
      dx = transform[0];
      dy = transform[5];
    }
    if (!(dx > 0 && dy < 0)) return null;
    nodata = image.getGDALNoData();
    center = image.getGeoKeys()?.GTRasterTypeGeoKey === 2 ? 0 : 0.5;
    samples = await image.readRasters({ samples: [0], interleave: true, signal });
  }
  const elevations = new Float32Array(frame.columns * frame.rows).fill(missing);
  let valid = 0;
  eachPosition(frame, projector(epsg), (i, x, y) => {
    const px = (x - x0) / dx - center,
      py = (y - y0) / dy - center,
      c = Math.floor(px),
      r = Math.floor(py);
    if (r < 0 || c < 0 || r + 1 >= rows || c + 1 >= cols) return;
    const a = samples[r * cols + c],
      b = samples[r * cols + c + 1],
      d = samples[(r + 1) * cols + c],
      e = samples[(r + 1) * cols + c + 1];
    if (![a, b, d, e].every((v) => Number.isFinite(v) && v !== nodata && v >= -800 && v <= 9500)) return;
    const u = px - c,
      v = py - r;
    elevations[i] = (1 - v) * ((1 - u) * a + u * b) + v * ((1 - u) * d + u * e);
    valid++;
  });
  // Some WCS mosaics return an unmarked constant zero tile outside their measured footprint.
  if (!valid || (source.id === "no" && !elevations.some((z) => z !== missing && z !== 0))) return null;
  const delivered = Math.max(dx, -dy) * (epsg === 3857 ? Math.cos((frame.lat * Math.PI) / 180) : 1);
  return {
    elevations,
    nodata: missing,
    detail: { kind: "regional", source },
    source: {
      ...source,
      class: "bare-earth",
      // A coarsened source crop cannot acquire a finer effective resolution by resampling.
      effectiveSpacing: Math.max(source.nativeSpacing ?? 0, delivered),
      coveragePercent: (100 * valid) / elevations.length,
    },
  };
}

async function swissFiles(frame, signal, budget) {
  const bbox = frameBounds(frame, (p) => p);
  const response = await rasterRequest("/api/remote/swiss?" + catalogBounds(bbox), signal, budget, 2 * 1024 * 1024);
  const items = await response?.json();
  const files = new Map();
  if (!Array.isArray(items?.features) || items.features.length > 100) return files;
  for (const feature of items.features) {
    const match = /^swissalti3d_(\d{4})_(\d{4}-\d{4})$/.exec(feature.id);
    if (!match) continue;
    const asset = feature.assets?.[feature.id + "_2_2056_5728.tif"];
    if (!asset || files.get(match[2])?.year >= match[1]) continue;
    const expected = "https://data.geo.admin.ch/ch.swisstopo.swissalti3d/" + feature.id + "/" + feature.id + "_2_2056_5728.tif";
    if (asset.href === expected) {
      const url = "/api/remote/swiss-tile?" + new URLSearchParams({ id: feature.id });
      files.set(match[2], { url, year: match[1] });
    }
  }
  return files;
}

async function swissGrid(source, frame, signal, budget, files) {
  files ??= await swissFiles(frame, signal, budget);
  if (!files.size || files.size > 36) return null;
  const count = frame.rows * frame.columns,
    groups = new Map(),
    positions = new Float64Array(count * 2);
  eachPosition(frame, proj4("EPSG:4326", projection(2056)).forward, (i, x, y) => {
    const key = Math.floor(x / 1000) + "-" + Math.floor(y / 1000);
    if (!files.has(key)) return;
    positions[i * 2] = x;
    positions[i * 2 + 1] = y;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  });
  const elevations = new Float32Array(count).fill(missing);
  const dates = new Set();
  const contributing = new Map();
  for (const [key, indices] of groups) {
    const file = files.get(key);
    const matched = await readDemTile(file.url, positions, indices, elevations, budget, signal, 2056).catch(error => {
      if (error.code === "raster-missing") return 0;
      throw error;
    });
    if (matched) {
      dates.add(file.year);
      contributing.set(key, file);
    }
  }
  if (!dates.size) return null;
  return {
    elevations,
    nodata: missing,
    detail: { kind: "regional", source, files: contributing },
    source: { ...source, class: "bare-earth", date: [...dates].sort().join(", "), verticalDatum: "LN02" },
  };
}

export function inSourceRegion(coverage, id, lon, lat) {
  const ringContains = (ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i],
        b = ring[j];
      if (a[1] > lat !== b[1] > lat && lon < ((b[0] - a[0]) * (lat - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    return inside;
  };
  return coverage[id]?.some(
    ([box, outer, ...holes]) =>
      lon >= box[0] && lat >= box[1] && lon <= box[2] && lat <= box[3] && ringContains(outer) && !holes.some(ringContains),
  );
}

export async function canadianSurveyProjects(frame, signal, budget) {
  const [lon, lat] = frame.toGeographic((frame.west + frame.east) / 2, (frame.north + frame.south) / 2);
  const query = new URLSearchParams({ lon: lon.toFixed(6), lat: lat.toFixed(6) });
  const active = AbortSignal.any([signal, AbortSignal.timeout(3500)]);
  const response = await rasterRequest("/api/remote/canada?" + query, active, budget, 512 * 1024);
  const catalog = await response?.json();
  if (!Array.isArray(catalog?.features)) return [];
  return (catalog.features ?? [])
    .slice(0, 8)
    .map((feature) => {
      const project = String(feature.id ?? "")
        .slice(0, 100)
        .replaceAll("_", " ");
      const date = feature.properties?.datetime?.slice(0, 10);
      return date ? project + " (" + date + ")" : project;
    })
    .filter(Boolean);
}

export async function sourcesForArea(area) {
  const center=area.toGeographic((area.x1+area.x2)/2,(area.y1+area.y2)/2);
  const points=area.outline||[];
  const probes=[center,...points.filter((_,i)=>i%Math.max(1,Math.floor(points.length/32))===0).map(([x,y])=>area.toGeographic(x,y))];
  const possible=new Map();
  for(const [lon,lat] of probes){
    for(const source of regionalCandidates({lon,lat}))possible.set(source.id,source);
  }
  if(!possible.size)return [];
  const {coverage}=await import(new URL("./assets/provider-regions.mjs",import.meta.url).href);
  return [...possible.values()].flatMap(source=>{
    const hits=probes.map(([lon,lat])=>inSourceRegion(coverage,source.id,lon,lat));
    if(source.id==="ca"){
      // Routing polygons are generalized. Probe a 4 km neighborhood to catch fields
      // along the true international boundary; both survey footprints still decide coverage.
      const lonPad=.036/Math.max(.1,Math.cos(center[1]*Math.PI/180));
      for(const dx of [-lonPad,0,lonPad])for(const dy of [-.036,.036])
        hits.push(inSourceRegion(coverage,source.id,center[0]+dx,center[1]+dy));
    }
    if(!hits.some(Boolean))return [];
    return [{...source,crossesBorder:source.id==="ca" && hits.some(hit=>!hit)}];
  });
}

export async function loadRegionalTerrain(frame, signal, onProgress, candidates,
  { budget = { remaining: 32 * 1024 * 1024, requests: 48 }, deferSurveys = false } = {}) {
  let failed;
  candidates ??= await sourcesForArea(frame);
  // Each service clips to published coverage. Border areas can match several
  // envelopes; prefer the first usable source and keep its unobserved cells empty.
  for (const source of candidates) {
    signal?.throwIfAborted();
    onProgress?.("Checking " + source.name + " coverage…");
    try {
      const deadline = AbortSignal.timeout(20_000);
      const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
      const result = await (source.protocol === "stac" ? swissGrid : gridFromService)(source, frame, active, budget);
      if (result) {
        if (source.id === "ca" && !deferSurveys) {
          result.source.surveys = await canadianSurveyProjects(frame, active, budget).catch(error => {
            if (stopFallback(error)) throw error;
            return [];
          });
        }
        signal?.throwIfAborted();
        return result;
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (stopFallback(error)) throw error;
      failed = error;
    }
  }
  if (failed) throw failed;
  return null;
}

export function loadRegionalDetail(frame, signal, { source, files }, access) {
  const budget = { remaining: 32 * 1024 * 1024, requests: 48, access };
  return source.protocol === "stac" ? swissGrid(source, frame, signal, budget, files) : gridFromService(source, frame, signal, budget);
}

const gemCatalog =
  "https://developers.google.com/earth-engine/datasets/catalog/projects_climate-and-sustainability_assets_gem-15_v1_1";
export function gemAsset(lat, lon) {
  return "/api/remote/gem?" + new URLSearchParams({ lat, lon });
}

export async function loadGemTerrain(frame, signal, budget = { remaining: 40 * 1024 * 1024, requests: 48 }) {
  if (frame.lat < -60 || frame.lat > 84) return null;
  const size = frame.rows * frame.columns,
    positions = new Float64Array(size * 2),
    tiles = new Map();
  // Choose the degree tile for each cell, then its UTM projection. A study area
  // can straddle a UTM boundary or the antimeridian.
  for (let row = 0; row < frame.rows; row++)
    for (let col = 0; col < frame.columns; col++) {
      const i = row * frame.columns + col;
      const ll = frame.toGeographic(frame.west + (col + 0.5) * frame.spacing, frame.north - (row + 0.5) * frame.spacing);
      const lat = Math.floor(ll[1]),
        lon = Math.floor(ll[0]),
        key = lat + "," + lon;
      if (lat < -60 || lat > 84) continue;
      let tile = tiles.get(key);
      if (!tile) {
        const epsg = (lat < 0 ? 32700 : 32600) + Math.floor((lon + 180) / 6) + 1;
        tile = { indices: [], url: gemAsset(lat, lon), epsg, project: proj4("EPSG:4326", projection(epsg)).forward };
        tiles.set(key, tile);
        if (tiles.size > 12) return null;
      }
      const [x, y] = tile.project(ll);
      positions[2 * i] = x;
      positions[2 * i + 1] = y;
      tile.indices.push(i);
    }
  const elevations = new Float32Array(size).fill(missing);
  let valid = 0;
  for (const tile of tiles.values()) {
    try {
      valid += await readDemTile(tile.url, positions, tile.indices, elevations, budget, signal, tile.epsg);
    } catch (error) {
      signal?.throwIfAborted();
      if (error.code !== "raster-missing") throw error;
    }
  }
  // A missing GEM tile leaves the complete area to the existing Copernicus
  // mosaic, avoiding artificial steps between unrelated vertical references.
  if (valid < 0.96 * size) return null;
  return {
    elevations,
    nodata: missing,
    detail: { kind: "gem" },
    source: {
      name: "Google GEM-15 v1.1 experimental terrain model",
      class: "reconnaissance",
      nativeSpacing: 15,
      verticalDatum: "EGM2008",
      link: gemCatalog,
      credit: "This dataset is produced by Google · CC BY 4.0",
      coveragePercent: (100 * valid) / size,
    },
  };
}
