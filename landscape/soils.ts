import { providerError, ProviderError } from "../shared/evidence/transport.ts";
import clipping from "polygon-clipping";
import { fromArrayBuffer } from "geotiff";
import { readCoverRaster, type CoverAccess } from "./cover-raster.ts";
import { expireSiteSession, siteDeadline, siteRequest, siteRetryAt } from "./site-request.ts";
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
  credit: "Simons, Koster & Droogers, FutureWater Report 213 · Stanford Natural Capital Alliance · CC BY 4.0",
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

// Retry replaces the request signal, but a refusal or cooldown belongs to
// this provider for the lifetime of the study, even if a sibling is pending.
function retryGate() {
  const access: CoverAccess = {};
  return {
    access,
    ready(deferred?: (until: number) => void) {
      const deadline = access.refusal ? Infinity : (access.retryAt ?? 0);
      if (Date.now() >= deadline) return true;
      deferred?.(deadline);
      return false;
    },
    pause(error: unknown) {
      const next = siteRetryAt(error);
      if (next == null) return false;
      access.retryAt = Math.max(access.retryAt ?? 0, next);
      return true;
    },
  };
}

type SoilGate = ReturnType<typeof retryGate>;

async function soilRequest(path: string, signal: AbortSignal, gate: SoilGate) {
  const response = await siteRequest(path, signal);
  if (!response.ok) {
    const error = providerError(response);
    gate.pause(error);
    void response.body?.cancel().catch(() => {});
    throw error;
  }
  return response;
}

async function localRequest<T>(
  endpoint: "ssurgo" | "fema",
  box: Bounds,
  signal: AbortSignal,
  gate: SoilGate,
): Promise<T> {
  const bbox = box.map((n) => n.toFixed(6)).join(",");
  const path = "/api/soils/" + endpoint + "?bbox=" + bbox;
  const response = await soilRequest(path, siteDeadline(signal, 15500), gate);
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

async function localSurvey(frame: Frame, box: Bounds, signal: AbortSignal, gate: SoilGate): Promise<Soils> {
  const data = await localRequest<SurveyData>("ssurgo", box, signal, gate);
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

async function hazards(frame: Frame, box: Bounds, signal: AbortSignal, gate: SoilGate): Promise<Soils> {
  const data = await localRequest<HazardData>("fema", box, signal, gate);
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

async function riverHazards(frame: Frame, box: Bounds, signal: AbortSignal, gate: SoilGate): Promise<Soils> {
  const zones: FloodZone[] = [],
    sources: Source[] = [],
    notes: string[] = [];
  if (!fieldScale(box)) {
    notes.push("Select a smaller field for river flood screening.");
    return { units: [], zones, sources, notes };
  }
  const windows = riverWindows(box);
  const budget = {
    requests: 16,
    remaining: 4 * 1024 * 1024,
    access: gate.access,
    onSessionExpired: () => expireSiteSession(signal),
  };
  const timeout = siteDeadline(signal, 14000);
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
    } catch (error) {
      signal.throwIfAborted();
      if (gate.pause("stopped" in budget ? budget.stopped : error)) break;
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

/** SoilGrids WCS is independent of the suspended JSON point API. Request a tiny
 * window around the study center. Unmarked zeroes often mask missing values. */
async function soilGrids(
  [lon, lat]: XY,
  property: "sand" | "clay",
  depth: string,
  statistic: "mean" | "Q0.05" | "Q0.95",
  signal: AbortSignal,
  gate: SoilGate,
) {
  const q = new URLSearchParams({
    lon: lon.toFixed(6),
    lat: lat.toFixed(6),
    property,
    depth,
    statistic,
  });
  const response = await soilRequest("/api/remote/soilgrids?" + q, siteDeadline(signal, 4500), gate);
  const maxBytes = 128 * 1024;
  if (
    !response.body ||
    Number(response.headers.get("Content-Length")) > maxBytes ||
    !response.headers.get("Content-Type")?.startsWith("image/tiff")
  ) {
    await response.body?.cancel().catch(() => {});
    throw new Error("Invalid SoilGrids response.");
  }
  const reader = response.body.getReader(),
    buf = new Uint8Array(maxBytes);
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (size + value.byteLength > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error("Invalid SoilGrids response.");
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
    throw new Error("Invalid SoilGrids response.");
  const samples = await img.readRasters({ samples: [0], interleave: true, signal });
  const x = Math.floor(((lon - west) / (east - west)) * w),
    y = Math.floor(((north - lat) / (north - south)) * h);
  const v = samples[y * w + x];
  return v > 0 && v <= 1000 && v !== img.getGDALNoData() ? v / 10 : null;
}

type RegionalTexture = Pick<Soils, "centerPoint" | "centerProfile" | "context">;
// WCS serves one map per request. Prioritize means, then uncertainty only
// where a mean exists. A single center pixel must never become a field map.
export function textureAtCenter(frame: Frame, signal: AbortSignal) {
  return readTexture(frame, signal, { samples: new Map(), complete: false }, retryGate());
}

interface TextureProgress {
  samples: Map<string, number | null>;
  complete: boolean;
}

async function readTexture(
  frame: Frame,
  signal: AbortSignal,
  state: TextureProgress,
  gate: SoilGate,
): Promise<RegionalTexture> {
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
  const timeout = siteDeadline(signal, 12000);
  let stopped = false;
  state.complete = true;
  // Three simultaneous requests, at most 12 means and 24 quantiles.
  async function batch(tasks: Array<() => Promise<void>>) {
    async function run() {
      while (tasks.length) {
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
      // A valid NoData value is a completed observation. Only failures and
      // cancelled work leave a missing key for a subsequent explicit retry.
      const read = async (statistic: "mean" | "Q0.05" | "Q0.95") => {
        const id = property + ":" + depth + ":" + statistic;
        const stored = state.samples.get(id);
        if (stored !== undefined) return stored;
        // Drain cached samples after a stop, without dispatching the remaining requests.
        if (stopped || timeout.aborted || !gate.ready()) {
          state.complete = false;
          return null;
        }
        try {
          const value = await soilGrids(point, property, depth, statistic, timeout, gate);
          timeout.throwIfAborted();
          state.samples.set(id, value);
          return value;
        } catch (error) {
          state.complete = false;
          if (siteRetryAt(error) != null) stopped = true;
          return null;
        }
      };
      means.push(async () => {
        layer[key] = await read("mean");
        if (layer[key] === null) return;
        const values: [number | null, number | null] = [null, null];
        for (const side of [0, 1] as const)
          quantiles.push(async () => {
            values[side] = await read(side === 0 ? "Q0.05" : "Q0.95");
            if (values[0] !== null && values[1] !== null && values[0] <= values[1]) {
              layer.rangeKind = "quantiles-05-95";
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

async function hydrology(frame: Frame, signal: AbortSignal, access: CoverAccess): Promise<Soils> {
  const model = await readCoverRaster("soil", frame, siteDeadline(signal, 14000), undefined, access);
  signal.throwIfAborted();
  const units = regionalUnits(frame.boundary, model.grid);
  const sources: Source[] = [],
    notes: string[] = [];
  if (units.length) {
    const pitch =
      Math.max(model.grid.width / model.grid.columns, model.grid.height / model.grid.rows) * 0.3048;
    sources.push(
      pitch > 251
        ? {
            ...regionalSource,
            detail: regionalSource.detail + " Display samples up to " + Math.round(pitch) + " m apart.",
          }
        : regionalSource,
    );
    notes.push("Regional groups only. Local drainage and infiltration need field checks.");
    if (model.coverage < 1) notes.push("Some soil cells are missing.");
  } else notes.push("No hydrologic soil group map was available.");
  return { units, zones: [], sources, notes };
}

function empty(notes: string[] = []): Soils {
  return { units: [], zones: [], sources: [], notes };
}

// A study owns both chains. Keep a successful local response (including an
// empty extent) separate from its fallback, so a retry never drops that result.
export function soilReader(frame: Frame) {
  let box: Bounds;
  try {
    box = fieldBounds(frame);
  } catch {
    return () => [Promise.reject<Soils>(new Error("The soil survey requires a registered outline."))];
  }
  const us = usSurveyArea(box),
    small = fieldScale(box);
  const local = us && small;
  let survey: Soils | undefined, flood: Soils | undefined;
  let soilResult = empty(),
    floodResult = empty();
  let model: Soils | undefined, river: Soils | undefined;
  const ssurgo = retryGate(), fema = retryGate(), glofas = retryGate();
  const hiHydro = retryGate(), soilGrids = retryGate();
  let texture: RegionalTexture = {};
  let progress: TextureProgress = { samples: new Map(), complete: false };
  const needRiver = () => !river || (small && !river.sources.length);
  async function regional(signal: AbortSignal): Promise<Soils> {
    const next = { ...progress, samples: new Map(progress.samples) };
    const [groups, profile] = await Promise.all([
      !model && hiHydro.ready()
        ? hydrology(frame, signal, hiHydro.access).catch((error) => {
            hiHydro.pause(error);
            return undefined;
          })
        : model,
      !progress.complete && soilGrids.ready() ? readTexture(frame, signal, next, soilGrids) : texture,
    ]);
    signal.throwIfAborted();
    model = groups;
    texture = profile;
    progress = next;
    const base = model ?? empty(["No hydrologic soil group map was available."]);
    return {
      ...base,
      ...texture,
      notes: progress.complete ? base.notes : [...base.notes, "Some SoilGrids estimates are unavailable."],
      sources: texture.context ? [...base.sources, textureSource] : base.sources,
    };
  }

  function compose(): Soils {
    return {
      ...soilResult,
      zones: floodResult.zones,
      sources: [...soilResult.sources, ...floodResult.sources],
      notes: [...soilResult.notes, ...floodResult.notes],
    };
  }
  async function soils(signal: AbortSignal) {
    let primary = survey;
    const notes: string[] = [];
    if (local) {
      if (!primary && ssurgo.ready()) {
        try {
          primary = await localSurvey(frame, box, signal, ssurgo);
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof ProviderError && error.reason === "oversize")
            primary = empty(["The soil survey is too dense. Select a smaller field for local profiles."]);
        }
      }
      if (!primary) notes.push("The USDA soil survey is unavailable.");
      else if (!primary.units.length) notes.push(primary.notes[0] ?? "No SSURGO polygons cover this field.");
    } else if (us) notes.push("Select a smaller field to request a USDA profile and FEMA zones.");
    const fallback = primary?.units.length ? undefined : await regional(signal);
    signal.throwIfAborted();
    survey = primary;
    soilResult = fallback ? { ...fallback, notes: [...notes, ...fallback.notes] } : primary!;
    return compose();
  }

  async function floods(signal: AbortSignal) {
    let primary = flood;
    if (local && !primary && fema.ready()) {
      try {
        primary = await hazards(frame, box, signal, fema);
      } catch {
        signal.throwIfAborted();
      }
    }
    // An empty FEMA response may reflect a neighboring country. Keep it and
    // check the river model independently, never inferring safety from gaps.
    let fallback = primary?.zones.length ? undefined : river;
    if (!primary?.zones.length && needRiver() && glofas.ready())
      fallback = await riverHazards(frame, box, signal, glofas);
    signal.throwIfAborted();
    flood = primary;
    river = fallback;
    const first =
      primary ?? empty(local ? ["FEMA flood zones unavailable. Check the effective local map."] : []);
    floodResult = fallback
      ? {
          ...fallback,
          sources: [...first.sources, ...fallback.sources],
          notes: [...first.notes, ...fallback.notes],
        }
      : first;
    return compose();
  }

  return (signal: AbortSignal, deferred?: (until: number) => void) => {
    signal.throwIfAborted();
    const needSurvey = local && !survey && ssurgo.ready(deferred);
    const needMap = !survey?.units.length && !model && hiHydro.ready(deferred);
    const needTexture = !survey?.units.length && !progress.complete && soilGrids.ready(deferred);
    const needFlood = local && !flood && fema.ready(deferred);
    const needScreening = !flood?.zones.length && needRiver() && glofas.ready(deferred);
    const timeout = siteDeadline(signal, 34000);
    const jobs: Promise<Soils>[] = [];
    if (needSurvey || needMap || needTexture) jobs.push(soils(timeout));
    if (needFlood || needScreening) jobs.push(floods(timeout));
    return jobs;
  };
}

export async function loadSoils(frame: Frame, signal: AbortSignal): Promise<Soils> {
  let result: Soils | undefined;
  await Promise.all(soilReader(frame)(signal).map((job) => job.then((data) => (result = data))));
  signal.throwIfAborted();
  return result!;
}
