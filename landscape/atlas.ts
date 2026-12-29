import { climateIds } from "../shared/evidence/climate.ts";
import { loadClimate } from "./atlas-climate.ts";
import { bindProviders } from "./atlas-providers.ts";
import type { AtlasFeature, AtlasFrame, AtlasGrid, AtlasLayer, AtlasProvider } from "../shared/providers/atlas-contract.ts";
import type { Frame, Ring, XY } from "./types.ts";
import type { ViewState } from "./view.ts";
import { bounds, contains, inRing } from "./model.ts";
import catalog from "./atlas-catalog.json" with { type: "json" };
import climate from "./atlas-climate-study.json" with { type: "json" };
import { loadVector, sampleVectors, vectorIds } from "./atlas-vectors.ts";
import { cropIds, loadCrop, sampleCrops } from "./atlas-crops.ts";
import { lifeIds, loadLife, sampleLife } from "./atlas-life.ts";
import { embeddingLayer, type Embeddings } from "./atlas-embeddings.ts";
import { canopyPlan } from "./atlas-canopy.ts";

export const sources: Record<string, typeof catalog.cdl> = catalog;
export { climateIds, loadClimate };
export const lensNames = {
  water: "Water",
  field: "Fields",
  climate: "Climate",
  wildlife: "Wildlife",
  plant: "Planting",
  model: "AI change",
  sources: "Sources",
};
export type Lens = keyof typeof lensNames;
export const menus: Record<Lens, string[]> = {
  water: [
    "usgs3dhp",
    "nwi",
    "barriers",
    "crossings",
    "ncstreams",
    "jrc",
    "opera",
    "hydrobasins",
    "wqp",
    "streamstats",
  ],
  field: ["cdl", "nlcd", "hls", "csb", "rap", "parcels", "dynamic", "openet", "worldcereal"],
  climate: ["atlas14", "prism", "gridmet", "econet", "mtbs", "smap"],
  wildlife: [
    "gbif",
    "inat",
    "bees",
    "phenology",
    "eddmaps",
    "nccpt",
    "padus",
    "ecoregions",
    "gap",
    "ebird",
    "ncnhp",
    "ipac",
  ],
  plant: ["plants", "edit", "landfire", "treemap", "ecoregions", "nwi", "phenology"],
  model: ["alphaearth", "hls", "nlcd", "cdl", "dynamic"],
  sources: Object.keys(catalog),
};
export const short: Record<string, string> = {
  usgs3dhp: "Channels",
  nwi: "Wetlands",
  ncstreams: "Major streams",
  crossings: "Crossings",
  barriers: "Barriers",
  jrc: "Water history",
  opera: "Radar water",
  cdl: "Crop history",
  nlcd: "Land cover",
  csb: "Field boundaries",
  hls: "Greenness",
  rap: "Forage",
  atlas14: "Design storm",
  gridmet: "2025 weather",
  prism: "30-year normal",
  econet: "Weather station",
  parcels: "Parcel edges",
  gbif: "Species calendar",
  inat: "Observations",
  bees: "Bee records",
  phenology: "Flowering",
  nccpt: "Habitat",
  plants: "Native plants",
  landfire: "Vegetation",
  alphaearth: "Satellite patterns",
};
export type AtlasState = {
  nlcdYear?: number;
  nlcdProgress?: string;
  lens: Lens;
  id: string;
  layers: Record<string, AtlasLayer>;
  origin: Record<string, "sample" | "live" | "local">;
  pending: string[];
  errors: Record<string, string>;
  visible: string[];
  index: number;
  pin: number;
  split: number;
  opacity: number;
  initialized: boolean;
  offline: boolean;
  playing: boolean;
  group: string;
  filter: string;
  month: number;
  storm: number;
  period: number;
  sun: string;
  moisture: string;
  line: Ring;
  stage: number;
  spacing: number;
  pack?: Embeddings;
  anchor?: XY;
  report: string;
  notice: string;
};
export function defaultsAtlas(offline: boolean): AtlasState {
  return {
    lens: "water",
    id: "usgs3dhp",
    layers: {},
    origin: {},
    pending: [],
    errors: {},
    visible: ["nwi", "usgs3dhp", "barriers"],
    index: 0,
    pin: -1,
    split: 50,
    opacity: 82,
    initialized: false,
    offline,
    playing: false,
    group: "All",
    filter: "All",
    month: 5,
    storm: 2,
    period: 3,
    sun: "auto",
    moisture: "auto",
    line: [],
    stage: 2,
    spacing: 18,
    report: "",
    notice: "",
  };
}
export function siteFrame(v: ViewState): Frame | undefined {
  const { boundary } = v.site;
  return v.transform ? { ...bounds(boundary), boundary, ...v.transform } : undefined;
}
// One selector for registered domains and the remaining legacy capabilities.
const legacy = new Map<string, AtlasProvider>();
for (const [ids, load] of [
  [vectorIds, loadVector],
  [cropIds, loadCrop],
  [lifeIds, loadLife],
  [climateIds, loadClimate],
] as const)
  for (const id of ids) legacy.set(id, load);
const adapterFor = bindProviders(
  [
    { id: "hls", route: "pc-hls-s30", family: "crops", load: loadCrop },
    { id: "opera", route: "gibs-dswx-s1", family: "crops", load: loadCrop },
    { id: "nlcd", route: "esri-nlcd", family: "crops", load: loadCrop },
    { id: "hydrobasins", route: "usgs-hydrobasins", family: "vectors", load: loadVector },
    { id: "gridmet", route: "thredds-precipitation", family: "climate", load: loadClimate },
  ],
  legacy,
);
export function provider(id: string) {
  if (!Object.hasOwn(sources, id)) return;
  return adapterFor(id);
}
export function initialize(a: AtlasState, f?: Frame) {
  if (a.initialized || !f) return;
  a.initialized = true;
  const vectors = sampleVectors(f);
  if (!vectors.length) return;
  const data = [...vectors, ...sampleCrops(f), ...sampleLife(f), ...(climate as AtlasLayer[])];
  const pack = (globalThis as { LandformEmbeddings?: Embeddings }).LandformEmbeddings;
  if (pack)
    try {
      data.push(embeddingLayer(pack, f));
      a.pack = pack;
    } catch {
      a.errors.alphaearth = "Satellite window unavailable.";
    }
  for (const layer of data) {
    a.layers[layer.id] = layer;
    a.origin[layer.id] = "sample";
  }
}
export const isSpatial = (layer?: AtlasLayer) =>
  !!(layer?.features?.length || layer?.frames?.some((x) => x.grid || x.features?.length));
export const frames = (a: AtlasState) => a.layers[a.id]?.frames ?? [];
export const current = (a: AtlasState) => frames(a)[a.index];
export const frameFor = (a: AtlasState, id: string) =>
  id === a.id ? current(a) : a.layers[id]?.frames?.at(-1);
export function cell(g: AtlasGrid, [x, y]: XY) {
  const col = Math.floor(((x - g.left) * g.columns) / g.width),
    row = Math.floor(((y - g.top) * g.rows) / g.height);
  return col >= 0 && col < g.columns && row >= 0 && row < g.rows ? g.values[col + row * g.columns] : null;
}
export function classify(g: AtlasGrid, n: number | null) {
  return n === null ? undefined : g.legend.find((k) => (g.ramp ? n <= k.value : n === k.value));
}
export function readAt(f: AtlasFrame | undefined, point: XY) {
  const g = f?.grid;
  if (!g) return "";
  const n = cell(g, point);
  if (n === null) return "No sample";
  return g.ramp || g.unit
    ? Number(n.toFixed(3)) + " " + (g.unit ?? "")
    : (classify(g, n)?.label ?? String(n));
}
export function nearestFeature(point: XY, features: AtlasFeature[]) {
  let best = Infinity,
    match: AtlasFeature | undefined,
    target: XY | undefined;
  const test = (p: XY, f: AtlasFeature) => {
    const d = Math.hypot(point[0] - p[0], point[1] - p[1]);
    if (d < best) {
      best = d;
      match = f;
      target = p;
    }
  };
  for (const f of features) {
    if (f.kind === "polygon" && contains(point, f.paths)) {
      test(point, f);
      break;
    }
    for (const path of f.paths) {
      if (!path.length) continue;
      test(path[0], f);
      for (let i = 1; i < path.length + (f.kind === "polygon" ? 1 : 0); i++) {
        const [x, y] = path[i - 1],
          [u, v] = path[i % path.length],
          dx = u - x,
          dy = v - y;
        const t = Math.min(
          1,
          Math.max(0, ((point[0] - x) * dx + (point[1] - y) * dy) / (dx * dx + dy * dy || 1)),
        );
        test([x + t * dx, y + t * dy], f);
      }
    }
  }
  return match && target ? { distance: best, feature: match, point: target } : null;
}
export function stormChoice(a: AtlasState) {
  const series = a.layers.atlas14?.series;
  const [rain, low, high] = [0, 1, 2].map((i) => series?.[a.storm * 3 + i]?.values[a.period] ?? null);
  const hours = [1, 6, 24][a.storm];
  return {
    rain,
    low,
    high,
    hours,
    rounded: rain !== null && rain >= 0.25 && rain <= 6 ? Math.round(rain * 4) / 4 : null,
  };
}
let cached: { keys: unknown[]; plan: ReturnType<typeof canopyPlan> } | undefined;
export function proposed(v: ViewState, includeHidden = false) {
  const { atlas: a, data: e } = v;
  if ((!includeHidden && a.lens !== "plant") || a.line.length < 2) return;
  const water = a.layers.nwi?.features;
  const keys = [v.site, e.cover, e.lidar, v.edits, a.line, a.stage, a.spacing, water, v.maps.chm];
  if (cached && keys.every((k, i) => cached!.keys[i] === k)) return cached.plan;
  cached = {
    keys,
    plan: canopyPlan(
      v,
      a.line,
      a.stage,
      a.spacing,
      water?.filter((f) => f.kind === "polygon"),
    ),
  };
  return cached.plan;
}
// Trace a field check back to an actual source cell. Exclude no-data and pixels outside the study.
export function strongest(v: ViewState) {
  const g = current(v.atlas)?.grid;
  if (!g) return;
  let best = -Infinity,
    p: XY | undefined;
  g.values.forEach((n, i) => {
    if (n === null || n <= best) return;
    const xy: XY = [
      g.left + (((i % g.columns) + 0.5) * g.width) / g.columns,
      g.top + ((Math.floor(i / g.columns) + 0.5) * g.height) / g.rows,
    ];
    if (
      v.atlas.id === "alphaearth" &&
      v.atlas.anchor &&
      Math.hypot(v.atlas.anchor[0] - xy[0], v.atlas.anchor[1] - xy[1]) < 165
    )
      return;
    if (inRing(xy, v.site.boundary)) {
      p = xy;
      best = n;
    }
  });
  return p;
}
export function sampleLine(v: ViewState): Ring {
  const b = bounds(v.site.boundary);
  let best: Ring = [],
    score = -Infinity;
  for (let i = 1; i < 12; i++) {
    const y = b.top + (i * b.height) / 12;
    const line: Ring = [
      [b.left + b.width * 0.18, y],
      [b.left + b.width * 0.82, y],
    ];
    if (
      !Array.from({ length: 41 }, (_, j) =>
        inRing([line[0][0] + (j * (line[1][0] - line[0][0])) / 40, y], v.site.boundary),
      ).every(Boolean)
    )
      continue;
    const plan = canopyPlan(
      v,
      line,
      2,
      v.atlas.spacing,
      v.atlas.layers.nwi?.features?.filter((f) => f.kind === "polygon"),
    );
    const s = plan.trees.length - 0.15 * plan.conflicts.length;
    if (s > score) {
      best = line;
      score = s;
    }
  }
  return best;
}
