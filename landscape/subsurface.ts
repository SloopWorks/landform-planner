import { contactModel } from "./contact-model.ts";
import { bounds, contains, center, inRing, type Site } from "./model.ts";
import type { Ground, ViewState } from "./view.ts";
import type { Soil, SoilComponent, SoilRestriction, XY, Horizon, Ring, Soils } from "./types.ts";
import { waterDefaults, waterModel, saturationAt, type WaterOptions } from "./subsurface-water.ts";
import type { FieldLog, WellSearch } from "./subsurface-records.ts";
import type { SubsurfaceScene } from "./subsurface-3d.ts";

export const unknown = "#a5afaf";
export const textureColors = {
  Sand: "#f0d28b",
  "Sandy loam": "#dda761",
  Loam: "#a88e5f",
  Silt: "#a2ae77",
  "Clay loam": "#cd8062",
  Clay: "#9e4735",
  Organic: "#594136",
  "Weathered rock": "#788295",
  "Hard rock": "#424e62",
  Other: "#957b70",
};
export function textureClass(text: string): keyof typeof textureColors | null {
  const t = text.toLowerCase().trim();
  if (!t || /unknown|unreported|unclassified|not reported/.test(t)) return null;
  if (/paralithic|weathered|saprolite|soft bedrock/.test(t)) return "Weathered rock";
  if (/bedrock|lithic|granite|gneiss|schist|basalt/.test(t)) return "Hard rock";
  if (/muck|peat|organic/.test(t)) return "Organic";
  if (/clay.*loam/.test(t)) return "Clay loam";
  if (/clay/.test(t)) return "Clay";
  if (/sandy.*loam/.test(t)) return "Sandy loam";
  if (/sand/.test(t)) return "Sand";
  if (/silt/.test(t)) return "Silt";
  if (/loam/.test(t)) return "Loam";
  return "Other";
}
export const textureColor = (text: string) => {
  const key = textureClass(text);
  return key ? textureColors[key] : null;
};
const wet = ["#a35c37", "#daaa6d", "#bfc99f", "#63aba9", "#25739e", "#183e75"];
const soil = ["#f2e3a9", "#e9bd77", "#d39754", "#bc6d45", "#8a4534", "#542d32"];
const deep = ["#902e3e", "#c96343", "#e4a36c", "#e1cf9a", "#99b7b2", "#426986"];
interface Scale {
  label: string;
  unit: string;
  limits: number[];
  colors: string[];
}
export const scales: Record<string, Scale> = {
  clayPct: { label: "Clay", unit: "%", limits: [10, 20, 35, 45, 60], colors: soil },
  sandPct: { label: "Sand", unit: "%", limits: [10, 25, 40, 55, 75], colors: soil },
  siltPct: { label: "Silt", unit: "%", limits: [10, 25, 40, 55, 75], colors: soil },
  ksat: { label: "Conductivity · Ksat", unit: "µm/s", limits: [0.1, 1, 4, 10, 30], colors: wet },
  awc: { label: "Available water", unit: "cm/cm", limits: [0.05, 0.08, 0.12, 0.16, 0.2], colors: wet },
  omPct: { label: "Organic matter", unit: "%", limits: [0.25, 0.5, 1, 2, 4], colors: soil },
  fragmentsPct: { label: "Rock fragments", unit: "%", limits: [1, 5, 15, 35, 60], colors: deep },
  ph: { label: "pH", unit: "", limits: [4.5, 5, 5.5, 6.5, 7.5], colors: deep },
  bulkDensity: { label: "Bulk density", unit: "g/cm³", limits: [1, 1.2, 1.4, 1.6, 1.8], colors: soil },
  seasonal: {
    label: "Seasonal water depth",
    unit: "cm",
    limits: [15, 30, 60, 100, 150],
    colors: [...wet].reverse(),
  },
  rock: { label: "Shallowest rock in unit", unit: "cm", limits: [25, 50, 75, 100, 150], colors: deep },
  weathered: { label: "Logged weathered rock", unit: "cm", limits: [25, 50, 75, 100, 150], colors: deep },
  hard: { label: "Logged hard rock", unit: "cm", limits: [50, 100, 150, 200, 500], colors: deep },
  storage: { label: "Storm saturation", unit: "%", limits: [20, 40, 60, 80, 95], colors: wet },
};
export const layers: [string, string][] = [
  ["texture", "Soil texture"],
  ...Object.entries(scales).map(([k, v]): [string, string] => [k, v.label]),
];
export interface SubState {
  mode: SubsurfaceScene["mode"];
  cut: SubsurfaceScene["cut"];
  section: [XY, XY];
  depthCm: number;
  maxDepthCm: number;
  exaggeration: number;
  levelFt: number;
  tab: "soil" | "water" | "records";
  layer: string;
  componentKey: string;
  water: WaterOptions;
  logs: FieldLog[];
  wells?: WellSearch;
  error?: string;
}
export function across(site: Site, p: XY, vertical = false): [XY, XY] {
  const b = bounds(site.boundary);
  return vertical
    ? [
        [p[0], b.top],
        [p[0], b.top + b.height],
      ]
    : [
        [b.left, p[1]],
        [b.left + b.width, p[1]],
      ];
}
export function interpolate([a, b]: [XY, XY], t: number): XY {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}
export function nearest([a, b]: [XY, XY], p: XY) {
  const x = b[0] - a[0],
    y = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / (x * x + y * y || 1)));
  return { t, distance: Math.hypot(p[0] - a[0] - t * x, p[1] - a[1] - t * y) };
}
export function scaleFactor(site: Site, maxDepthCm: number) {
  const b = bounds(site.boundary);
  return Math.max(1, Math.min(500, Math.round((0.15 * Math.max(b.width, b.height) * 30.48) / maxDepthCm)));
}
export function subDefaults(site: Site, p: XY, ground: Ground): SubState {
  const z = ground(...p, site.dataset);
  return {
    mode: "surface",
    cut: "left",
    section: across(site, p),
    depthCm: 40,
    maxDepthCm: 200,
    levelFt: Number.isFinite(z) ? z - 1 : 0,
    exaggeration: scaleFactor(site, 200),
    layer: "texture",
    tab: "soil",
    componentKey: "",
    water: waterDefaults(),
    logs: [],
  };
}
const legacy = new WeakMap<Soil, SoilComponent[]>();
export function components(s?: Soil): SoilComponent[] {
  if (!s) return [];
  if (s.components?.length) return s.components;
  if (!s.horizons.length && !s.component) return [];
  if (!legacy.has(s))
    legacy.set(s, [
      {
        key: s.symbol,
        name: s.component || s.name,
        share: s.share,
        hsg: s.hsg,
        drainage: s.drainage,
        waterTableCm: null,
        restrictions:
          s.restrictionCm == null
            ? []
            : [{ kind: "Unspecified restriction", depthCm: s.restrictionCm, lowCm: null, highCm: null }],
        horizons: s.horizons,
      },
    ]);
  return legacy.get(s)!;
}
export function shallowRock(s?: Soil) {
  let result: { layer: SoilRestriction; component: SoilComponent } | undefined;
  for (const c of components(s))
    for (const layer of c.restrictions) {
      if (
        /bedrock/i.test(layer.kind) &&
        layer.depthCm != null &&
        layer.depthCm < (result?.layer.depthCm ?? Infinity)
      )
        result = { layer, component: c };
    }
  return result;
}
export function atDepth(profile: Horizon[] | undefined, depth: number) {
  return profile?.find((h) => depth >= h.topCm && depth < h.bottomCm);
}
export function colorAt(scale: Scale, n: number | null | undefined) {
  if (n == null || !Number.isFinite(n)) return null;
  const i = scale.limits.findIndex((limit) => n < limit);
  return scale.colors[i < 0 ? scale.colors.length - 1 : i];
}
export function planeDepth(v: ViewState) {
  return (v.ground(...v.probe, v.site.dataset) - v.sub.levelFt) * 30.48;
}
export function localDepth(v: ViewState) {
  const d = v.sub.mode === "level" ? planeDepth(v) : v.sub.depthCm;
  if (!Number.isFinite(d) || d < -1e-5 || d > v.sub.maxDepthCm + 1e-5) return null;
  return Math.round(Math.max(0, d) * 100) / 100;
}
// Keep exact polygon tests at the probe and section. Filter by extent before
// sampling a cut face so a complex field never scans every polygon per pixel.
function spatial(soils: Soils) {
  const entries = soils.units.map((s) => ({ s, ...bounds(s.rings[0]) }));
  let px = NaN,
    py = NaN,
    last: Soil | undefined;
  return (x: number, y: number) => {
    if (x === px && y === py) return last;
    px = x;
    py = y;
    last = entries.find(
      (r) =>
        x >= r.left &&
        y >= r.top &&
        x <= r.left + r.width &&
        y <= r.top + r.height &&
        contains([x, y], r.s.rings),
    )?.s;
    return last;
  };
}
export function makeSample(
  soils: Soils,
  sub: SubState,
  rain: number,
  contact?: ReturnType<typeof contactModel>,
) {
  const find = spatial(soils),
    { layer, water } = sub;
  const runs = new Map<SoilComponent, ReturnType<typeof waterModel>>();
  function storm(c?: SoilComponent) {
    if (!c) return null;
    if (!runs.has(c)) runs.set(c, waterModel(c, water, rain));
    return runs.get(c) ?? null;
  }
  function waterFlux(x: number, y: number, z: number) {
    const run = storm(components(find(x, y))[0]);
    if (!run) return null;
    const i = run.layers.findIndex((h) => h.topCm <= z && z < h.bottomCm);
    if (i < 0) return null;
    // Flux enters the layer through its top during the last model step.
    return i === 0 ? run.entryMmH : run.layers[i - 1].fluxMmH;
  }
  const colors = new Map<Soil, (z: number) => string | null>();
  function color(s: Soil | undefined, z: number) {
    if (!s || !Number.isFinite(z) || z < 0) return null;
    let fn = colors.get(s);
    if (!fn) {
      const comp = components(s)[0],
        scale = scales[layer];
      if (layer === "seasonal" || layer === "rock") {
        const boundary = layer === "seasonal" ? s.waterTableCm : shallowRock(s)?.layer.depthCm;
        const tint = colorAt(scale, boundary);
        // A unit-level indicator is drawn as a thin marker at its reported depth.
        fn = (depth) => (boundary != null && Math.abs(boundary - depth) <= 3 ? tint : null);
      } else if (layer === "storage") {
        const run = storm(comp);
        fn = (depth) => colorAt(scale, saturationAt(run, depth));
      } else {
        const rows =
          comp?.horizons.map((h) => ({
            h,
            tint:
              layer === "texture"
                ? textureColor(h.texture)
                : colorAt(scale, h[layer as keyof Horizon] as number | null),
          })) || [];
        fn = (depth) => rows.find(({ h }) => depth >= h.topCm && depth < h.bottomCm)?.tint ?? null;
      }
      colors.set(s, fn);
    }
    return fn(z);
  }
  function planColor(s: Soil | undefined, z: number) {
    if (layer === "seasonal") return colorAt(scales.seasonal, s?.waterTableCm);
    if (layer === "rock") return colorAt(scales.rock, shallowRock(s)?.layer.depthCm);
    return color(s, z);
  }
  const contactColor = (x: number, y: number) => colorAt(scales[layer], contact?.estimate(x, y));
  const sample = (x: number, y: number, z: number) => {
    if (!contact) return color(find(x, y), z);
    const d = contact.estimate(x, y);
    return d != null && Math.abs(z - d) <= (d <= 300 ? 3 : Math.max(3, (sub.maxDepthCm - 300) / 64))
      ? colorAt(scales[layer], d)
      : null;
  };
  const samplePlan = (x: number, y: number, z: number) =>
    contact ? contactColor(x, y) : planColor(find(x, y), z);
  return { sample, samplePlan, storm, waterFlux, find, color, planColor, layer, contact, contactColor };
}
type Source = ReturnType<typeof makeSample>;
const cache = new WeakMap<
  Soils,
  { key: string; source: Source; logs: FieldLog[]; boundary: Ring; geology: ViewState["data"]["geology"] }
>();
export function sampler(v: ViewState) {
  const s = v.sub,
    soils = v.data.soils;
  const key = JSON.stringify([s.layer, s.maxDepthCm, s.layer === "storage" ? [s.water, v.rain] : null]);
  const old = cache.get(soils);
  if (
    old?.key === key &&
    old.logs === s.logs &&
    old.boundary === v.site.boundary &&
    old.geology === v.data.geology
  )
    return old.source;
  const contact =
    s.layer === "hard" || s.layer === "weathered"
      ? contactModel(s.logs, s.layer, v.site.boundary, v.data.geology)
      : undefined;
  const source = makeSample(soils, s, v.rain, contact);
  cache.set(soils, { key, source, logs: s.logs, boundary: v.site.boundary, geology: v.data.geology });
  return source;
}
export function inspector(v: ViewState) {
  const unit = sampler(v).find(...v.probe),
    choices = components(unit);
  const component = choices.find((c) => c.key === v.sub.componentKey) ?? choices[0];
  const horizon = atDepth(component?.horizons, localDepth(v) ?? NaN);
  return { unit, choices, component, horizon };
}
export function subScene(v: ViewState, onPick: NonNullable<SubsurfaceScene["onPick"]>): SubsurfaceScene {
  const { section, depthCm, maxDepthCm, exaggeration, mode, cut, levelFt, logs } = v.sub;
  return {
    section,
    depthCm,
    maxDepthCm,
    exaggeration,
    mode,
    cut,
    levelFt,
    probe: v.probe,
    onPick,
    ...(v.sub.layer === "storage" && v.sub.tab === "water"
      ? { waterFlux: sampler(v).waterFlux, paused: v.sub.water.paused }
      : {}),
    sample: sampler(v).sample,
    samplePlan: sampler(v).samplePlan,
    logs: logs.map((r) => ({ ...r, color: textureColor(r.material) ?? "#eaaf38" })),
  };
}
export function sectionCenter(section: [XY, XY], boundary: Ring) {
  for (let i = 0; i <= 100; i++) {
    const p = interpolate(section, 0.5 + Math.ceil(i / 2) * 0.01 * (i % 2 ? 1 : -1));
    if (inRing(p, boundary)) return p;
  }
  return center(boundary);
}
