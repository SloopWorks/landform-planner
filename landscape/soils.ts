import clipping from "polygon-clipping";
import { fromArrayBuffer } from "geotiff";
import { readCoverRaster } from "./cover-raster.ts";
import { area, bounds, center } from "./model.ts";
import {
  fieldScale,
  usSurveyArea,
  type Bounds,
  type HazardData,
  type SurveyData,
} from "../shared/providers/soils-contract.ts";
import { boundedRasterWindow, openCrop } from "../global-terrain.mjs";
import { riverWindows } from "../shared/providers/soils-river.ts";
import type { FloodZone, Frame, Grid, Horizon, Ring, Soil, Soils, Source, XY } from "./types.ts";

const surveySource: Source = {
  label: "SSURGO",
  url: "https://www.nrcs.usda.gov/resources/data-and-reports/soil-survey-geographic-database-ssurgo",
  credit: "USDA Natural Resources Conservation Service via Soil Data Access",
  detail:
    "Map summaries show dominant conditions. Profiles are typical of each soil component. Shares do not locate components within a polygon. Ksat describes saturated conductivity in µm/s. Infiltration needs field testing. Treat dual groups as D unless adequate drainage is confirmed.",
};
const floodSource: Source = {
  label: "National Flood Hazard Layer",
  url: "https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28",
  credit: "FEMA · Flood Hazard Zones",
  detail:
    "Special flood hazard areas and the mapped 0.2% annual-chance zone only. Simplified for screening. Confirm effective maps and local flood conditions.",
};
const regionalSource: Source = {
  label: "HiHydroSoil v2.0",
  date: "2020",
  url: "https://data.naturalcapitalalliance.stanford.edu/dataset/sts-cdd01bf6db49adf846783f7d47d9ca1186c9b3143df283e9539a2d8969c07ecb",
  credit:
    "Simons, Koster & Droogers, FutureWater Report 213 · Stanford Natural Capital Alliance · CC BY 4.0",
  detail:
    "Regional hydrologic groups from a 250 m model, clipped and resampled. Dual classes use undrained group D. Verify soils in the field.",
};
const textureSource: Source = {
  label: "SoilGrids",
  url: "https://docs.isric.org/globaldata/soilgrids/SoilGrids_faqs_01.html",
  credit: "ISRIC · World Soil Information · CC BY 4.0",
  detail:
    "Modeled sand and clay near the study center at 250 m resolution. Mean predictions and 5th–95th percentiles are converted from g/kg. Local conditions can vary.",
};

// Sample perimeter segments as well as vertices, then round the query envelope outwards.
function fieldBounds(frame: Frame): Bounds {
  const ring = frame.boundary;
  const sampled: Ring = [];
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = ring[i],
      [a, b] = ring[(i + 1) % ring.length];
    for (let j = 0; j < 4; j++) sampled.push(frame.toGeo(x + ((a - x) * j) / 4, y + ((b - y) * j) / 4));
  }
  const { left, top, width, height } = bounds(sampled);
  const pad = 0.00001;
  return [left - pad, top - pad, left + width + pad, top + height + pad];
}

async function localRequest<T>(endpoint: "ssurgo" | "fema", box: Bounds, signal: AbortSignal): Promise<T> {
  const bbox = box.map((n) => n.toFixed(6)).join(",");
  const response = await fetch("/api/soils/" + endpoint + "?bbox=" + bbox, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15500)]),
  });
  if (!response.ok) throw new Error(response.status === 413 ? "oversize" : "unavailable");
  return response.json();
}

function project(frame: Frame, polygons: Ring[][]): Ring[][] {
  if (!polygons.length) return [];
  const projected = polygons.map((rings) =>
    rings.map((r) =>
      r.map(([lon, lat]) => {
        const p = frame.toLocal(lon, lat);
        if (!p.every(Number.isFinite)) throw new Error("Projection failed.");
        return p;
      }),
    ),
  );
  // Clip multipart features together, dissolving seams between adjacent raster runs.
  return clipping.intersection([frame.boundary], projected);
}

async function localSurvey(frame: Frame, box: Bounds, signal: AbortSignal): Promise<Soils> {
  const data = await localRequest<SurveyData>("ssurgo", box, signal);
  signal.throwIfAborted();
  const units = data.units.flatMap(({ polygons, ...soil }) =>
    project(frame, polygons).map((rings) => ({ ...soil, rings })),
  );
  const source = { ...surveySource, date: data.surveys.join(" · ") };
  const notes = data.profilesUnavailable
    ? ["Horizon data were unavailable. Map-unit attributes are still shown."]
    : [];
  if (data.detailsUnavailable)
    notes.push("Some component profiles or restrictions were unavailable. Missing values remain unknown.");
  const mapped = units.reduce(
    (total, u) => total + area(u.rings[0]) - u.rings.slice(1).reduce((n, h) => n + area(h), 0),
    0,
  );
  if (mapped < 0.999 * area(frame.boundary))
    notes.push("The soil survey has gaps here. Unmapped ground is unknown.");
  return {
    units,
    zones: [],
    sources: [source],
    notes,
  };
}

async function hazards(frame: Frame, box: Bounds, signal: AbortSignal): Promise<Soils> {
  const data = await localRequest<HazardData>("fema", box, signal);
  signal.throwIfAborted();
  const zones = data.flatMap(({ polygons, ...zone }) =>
    project(frame, polygons).map((rings) => ({ ...zone, rings })),
  );
  const notes = zones.length
    ? ["Flood boundaries are approximate. Unmarked areas can still flood."]
    : ["No selected FEMA zones returned. Coverage may be incomplete and flood risk remains unknown."];
  return { units: [], zones, notes, sources: [floodSource] };
}

const riverModel: Source = {
  label: "GloFAS modeled river flooding",
  date: "v2.1.2",
  url: "https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/README.txt",
  credit:
    "Baugh et al. (2024) · European Commission JRC / Copernicus Emergency Management Service · © European Union · ODbL 1.0",
  detail:
    "100-year return period, ~90 m. Clipped positive depth classes for larger rivers only. No local stormwater or coastal flooding. This model cannot define regulatory limits or site-specific flood depths.",
};

// Both raster products use positive classes 1–4. Merge equal neighbors into
// horizontal runs so a single solid area doesn't become thousands of polygons.
function* runs(grid: Grid) {
  const { columns, rows, values, left, top } = grid,
    dx = grid.width / columns,
    dy = grid.height / rows;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns;) {
      const start = x,
        value = values[y * columns + x++];
      while (x < columns && values[y * columns + x] === value) x++;
      if (!(value >= 1 && value <= 4)) continue;
      const a = left + start * dx,
        b = left + x * dx,
        c = top + y * dy,
        d = top + (y + 1) * dy;
      const ring: Ring = [
        [a, c],
        [b, c],
        [b, d],
        [a, d],
        [a, c],
      ];
      yield { value, ring };
    }
  }
}

function regionalUnits(boundary: Ring, grid: Grid): Soil[] {
  const units: Soil[] = [];
  const classes = new Map<number, Ring[][]>();
  for (const { value, ring } of runs(grid)) {
    const polygons = classes.get(value) ?? [];
    polygons.push([ring]);
    classes.set(value, polygons);
  }
  for (const [value, polygons] of classes) {
    const hsg = "ABCD"[value - 1];
    for (const rings of clipping.intersection([boundary], polygons)) {
      units.push({
        rings,
        symbol: "HSG " + hsg,
        name: "Regional estimate · 250 m source",
        hsg,
        drainage: null,
        flooding: null,
        waterTableCm: null,
        component: null,
        share: null,
        horizons: [],
        restrictionCm: null,
      });
    }
  }
  return units;
}

async function riverHazards(frame: Frame, box: Bounds, signal: AbortSignal): Promise<Soils> {
  const zones: FloodZone[] = [],
    sources: Source[] = [],
    notes: string[] = [];
  if (!fieldScale(box)) {
    notes.push("Select a smaller field for river flood screening.");
    return { units: [], zones, sources, notes };
  }
  const windows = riverWindows(box),
    budget = { requests: 16, remaining: 4 * 1024 * 1024 };
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(14000)]);
  let loaded = 0;
  for (const { id, positions } of windows) {
    signal.throwIfAborted();
    try {
      const record = await openCrop("/api/soils/river/" + id, positions, [0, 1], budget, timeout);
      if (!record) continue;
      const { grid, crop } = record,
        img = grid.image;
      if (
        grid.geographic !== 4326 ||
        grid.epsg > 0 ||
        img.getSamplesPerPixel() !== 1 ||
        img.getBitsPerSample() !== 8 ||
        !boundedRasterWindow(img, crop.window) ||
        crop.width * crop.height > 25000
      )
        continue;
      const values = await img.readRasters({
        window: crop.window,
        samples: [0],
        interleave: true,
        signal: timeout,
      });
      if (!(values instanceof Uint8Array)) continue;
      const left = grid.cx + (crop.window[0] - 0.5) * grid.sx;
      const top = grid.cy + (crop.window[1] - 0.5) * grid.sy;
      const cells = {
        values,
        columns: crop.width,
        rows: crop.height,
        left,
        top,
        width: grid.sx * crop.width,
        height: grid.sy * crop.height,
      };
      const polygons: Ring[][] = [];
      for (const { ring } of runs(cells)) {
        polygons.push([ring]);
        if (polygons.length > 800) break;
      }
      if (polygons.length > 800) continue;
      for (const rings of project(frame, polygons))
        zones.push({
          rings,
          zone: "Modeled river flood",
          detail: "GloFAS · 1% annual chance · ~90 m model",
        });
      loaded++;
    } catch {
      signal.throwIfAborted();
    }
  }
  if (loaded) {
    sources.push(riverModel);
    notes.push(
      zones.length
        ? "GloFAS models larger rivers at ~90 m. Check local flood maps and site conditions."
        : "No modeled extent returned. Small streams, local runoff, coastal flooding and data gaps may be missed.",
    );
  }
  if (!loaded || loaded < windows.length)
    notes.push("River flood coverage is incomplete or unavailable. Check local flood maps.");
  return { units: [], zones, sources, notes };
}

async function checkFlood(frame: Frame, box: Bounds, signal: AbortSignal): Promise<Soils> {
  let mapped: Soils | undefined;
  if (fieldScale(box) && usSurveyArea(box)) {
    try {
      mapped = await hazards(frame, box, signal);
      if (mapped.zones.length) return mapped;
    } catch {
      signal.throwIfAborted();
      mapped = {
        units: [],
        zones: [],
        sources: [],
        notes: ["FEMA flood zones unavailable. Check the effective local map."],
      };
    }
  }
  // A US service envelope includes parts of neighboring countries. A missing
  // map or no intersecting FEMA polygons must not suppress the global model.
  const fallback = await riverHazards(frame, box, signal);
  if (mapped) {
    fallback.sources.unshift(...mapped.sources);
    fallback.notes.unshift(...mapped.notes);
  }
  return fallback;
}
/** SoilGrids WCS is independent of the suspended JSON point API. Request a tiny
 * window around the study center. Unmarked zeroes often mask missing values. */
async function soilGrids(
  [lon, lat]: XY,
  property: "sand" | "clay",
  depth: string,
  statistic: "mean" | "Q0.05" | "Q0.95",
  signal: AbortSignal,
) {
  const crs = "http://www.opengis.net/def/crs/EPSG/0/4326";
  const q = new URLSearchParams({
    map: "/map/" + property + ".map",
    SERVICE: "WCS",
    VERSION: "2.0.1",
    REQUEST: "GetCoverage",
    COVERAGEID: property + "_" + depth + "_" + statistic,
    FORMAT: "image/tiff",
    SUBSETTINGCRS: crs,
    OUTPUTCRS: crs,
  });
  const half = 0.0056;
  q.append("SUBSET", "Lat(" + (lat - half).toFixed(6) + "," + (lat + half).toFixed(6) + ")");
  q.append("SUBSET", "Long(" + (lon - half).toFixed(6) + "," + (lon + half).toFixed(6) + ")");
  const response = await fetch("https://maps.isric.org/mapserv?" + q, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
  });
  const maxBytes = 128 * 1024;
  if (response.status === 429) {
    await response.body?.cancel().catch(() => {});
    throw new Error("throttled");
  }
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get("Content-Length")) > maxBytes ||
    !response.headers.get("Content-Type")?.startsWith("image/tiff")
  ) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const reader = response.body.getReader(),
    buf = new Uint8Array(maxBytes);
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (size + value.byteLength > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    buf.set(value, size);
    size += value.byteLength;
  }
  const img = await (await fromArrayBuffer(buf.buffer.slice(0, size))).getImage();
  const w = img.getWidth(),
    h = img.getHeight(),
    [west, south, east, north] = img.getBoundingBox();
  if (
    img.getGeoKeys()?.GeographicTypeGeoKey !== 4326 ||
    img.getSamplesPerPixel() !== 1 ||
    img.getBitsPerSample() !== 16 ||
    w > 32 ||
    h > 32 ||
    img.getTileWidth() * img.getTileHeight() > 512 * 512 ||
    !(west <= lon && east > lon && south < lat && north >= lat)
  )
    return null;
  const samples = await img.readRasters({ samples: [0], interleave: true, signal });
  const x = Math.floor(((lon - west) / (east - west)) * w),
    y = Math.floor(((north - lat) / (north - south)) * h);
  const v = samples[y * w + x];
  return v > 0 && v <= 1000 && v !== img.getGDALNoData() ? v / 10 : null;
}

type RegionalTexture = Pick<Soils, "centerPoint" | "centerProfile" | "context">;
// WCS serves one map per request. Prioritize means, then uncertainty only
// where a mean exists. A single center pixel must never become a field map.
export async function textureAtCenter(frame: Frame, signal: AbortSignal): Promise<RegionalTexture> {
  const centerPoint = center(frame.boundary);
  const point = frame.toGeo(...centerPoint);
  const end = [5, 15, 30, 60, 100, 200];
  const layers: Horizon[] = end.map((bottomCm, i) => ({
    topCm: end[i - 1] ?? 0,
    bottomCm,
    texture: "Unknown",
    ksat: null,
    clayPct: null,
    sandPct: null,
  }));
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
  let throttled = false;
  // Three simultaneous requests, at most 12 means and 24 quantiles.
  async function batch(tasks: Array<() => Promise<void>>) {
    async function run() {
      while (!timeout.aborted && !throttled) {
        const read = tasks.shift();
        if (!read) return;
        await read();
      }
    }
    await Promise.all([run(), run(), run()]);
    signal.throwIfAborted();
  }
  const means: Array<() => Promise<void>> = [],
    quantiles: Array<() => Promise<void>> = [];
  for (const layer of layers)
    for (const property of ["clay", "sand"] as const) {
      const key = property === "clay" ? "clayPct" : "sandPct";
      const depth = layer.topCm + "-" + layer.bottomCm + "cm";
      const read = (statistic: "mean" | "Q0.05" | "Q0.95") =>
        soilGrids(point, property, depth, statistic, timeout).catch((error) => {
          if (error instanceof Error && error.message === "throttled") throttled = true;
          return null;
        });
      means.push(async () => {
        layer[key] = await read("mean");
        if (layer[key] === null) return;
        const values: [number | null, number | null] = [null, null];
        for (const side of [0, 1] as const)
          quantiles.push(async () => {
            values[side] = await read(side === 0 ? "Q0.05" : "Q0.95");
            if (values[0] !== null && values[1] !== null && values[0] <= values[1]) {
              (layer.ranges ??= {})[key] = values;
            }
          });
      });
    }
  await batch(means);
  await batch(quantiles);
  const centerProfile = layers.filter((h) => h.clayPct != null || h.sandPct != null);
  if (!centerProfile.length) return {};
  // Keep the general Landscape summary compact. Full estimates and their
  // prediction intervals are available to the Subsurface inspector.
  const samples: string[] = [];
  for (const h of [layers[0], layers[3]]) {
    const at = " (" + h.topCm + "–" + h.bottomCm + " cm)";
    if (h.clayPct != null) samples.push(h.clayPct.toFixed(1) + "% clay" + at);
    if (h.topCm === 0 && h.sandPct != null) samples.push(h.sandPct.toFixed(1) + "% sand" + at);
  }
  const summary = samples.length ? samples.join(", ") : centerProfile.length + " depth intervals";
  return {
    centerPoint,
    centerProfile,
    context: "SoilGrids near the study center · 250 m model · " + summary + ".",
  };
}

async function regional(frame: Frame, signal: AbortSignal): Promise<Soils> {
  const [model, texture] = await Promise.all([
    readCoverRaster("soil", frame, AbortSignal.any([signal, AbortSignal.timeout(14000)])).catch(() => null),
    textureAtCenter(frame, signal),
  ]);
  signal.throwIfAborted();
  const units = model ? regionalUnits(frame.boundary, model.grid) : [];
  const sources: Source[] = [],
    notes: string[] = [];
  if (units.length) {
    const pitch =
      model &&
      Math.max(model.grid.width / model.grid.columns, model.grid.height / model.grid.rows) * 0.3048;
    sources.push(
      pitch && pitch > 251
        ? {
            ...regionalSource,
            detail: regionalSource.detail + " Display samples up to " + Math.round(pitch) + " m apart.",
          }
        : regionalSource,
    );
    notes.push("Regional groups only. Local drainage and infiltration need field checks.");
    if (model && model.coverage < 1) notes.push("Some soil cells are missing.");
  } else notes.push("No hydrologic soil group map was available.");
  if (texture.context) sources.push(textureSource);
  return { units, zones: [], sources, notes, ...texture };
}

export async function loadSoils(frame: Frame, signal: AbortSignal): Promise<Soils> {
  signal.throwIfAborted();
  const box = fieldBounds(frame),
    us = usSurveyArea(box),
    local = us && fieldScale(box);
  const surveys = async () => {
    const notes: string[] = [];
    if (local) {
      try {
        const data = await localSurvey(frame, box, signal);
        if (data.units.length) return data;
        notes.push("No SSURGO polygons cover this field.");
      } catch (error) {
        signal.throwIfAborted();
        notes.push(
          error instanceof Error && error.message === "oversize"
            ? "The soil survey is too dense. Select a smaller field for local profiles."
            : "The USDA soil survey is unavailable.",
        );
      }
    } else if (us) notes.push("Select a smaller field to request a USDA profile and FEMA zones.");
    const fallback = await regional(frame, signal);
    fallback.notes.unshift(...notes);
    return fallback;
  };
  const [data, hazard] = await Promise.all([
    surveys().catch((): Soils => ({
      units: [],
      zones: [],
      sources: [],
      notes: ["Soil coverage could not be resolved for this area."],
    })),
    checkFlood(frame, box, signal),
  ]);
  signal.throwIfAborted();
  return {
    ...data,
    zones: hazard.zones,
    sources: [...data.sources, ...hazard.sources],
    notes: [...data.notes, ...hazard.notes],
  };
}
