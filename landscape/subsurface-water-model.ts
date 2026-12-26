import type { Horizon, SoilComponent } from "./types.ts";

export const durations = [0.25, 0.5, 1, 3, 6, 12, 24] as const;
export const followMinutes = 360;

export interface WaterOptions {
  durationHours: number;
  elapsedMinutes: number;
  moisture: "dry" | "typical" | "wet";
  paused: boolean;
  conductivity?: "low" | "typical" | "high";
}

export function waterDefaults(): WaterOptions {
  return {
    durationHours: 1,
    elapsedMinutes: 60,
    moisture: "typical",
    conductivity: "typical",
    paused: typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches,
  };
}

export interface WaterLayer {
  topCm: number;
  bottomCm: number;
  horizon: Horizon;
  kMmH: number;
  fieldMm: number;
  wiltMm: number | null;
  capacityMm: number;
  initialMm: number;
  storedMm: number;
  saturationPct: number;
  /** Actual downward flux in the final model step. */
  fluxMmH: number;
  /** Total that crossed this interface in this run. */
  passedMm: number;
  /** Water currently above field capacity behind a limiting interface. */
  heldMm: number;
}
export interface WaterRun {
  layers: WaterLayer[];
  rainMm: number;
  enteredMm: number;
  excessMm: number;
  initialMm: number;
  storedMm: number;
  changeMm: number;
  deepMm: number;
  incomingMmH: number;
  entryMmH: number;
  sourceLimitCm: number;
  boundary: "restriction" | "survey" | "window" | "gap";
  baseLimitMmH: number | null;
  /** The sensitivity check is not another outflow from the 1D balance. */
  lateralCheckMmH: number | null;
  heldAtCm: number | null;
  heldMm: number;
  rootDepthCm: number;
  availableMm: number | null;
  awcMm: number | null;
  refillMm: number;
}
export type WaterResult = WaterRun | null;

// Avoid extrapolating through data gaps or past the first reported restriction.
// Ksat is in micrometres/second. Storage and fluxes below are mm and mm/hour.
function numeric(n: unknown, max: number): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= max;
}

function conductivity(h: Horizon, scenario: WaterOptions["conductivity"]) {
  const k = scenario === "low" ? h.ranges?.ksat?.[0] : scenario === "high" ? h.ranges?.ksat?.[1] : h.ksat;
  return numeric(k, 100_000) ? k * 3.6 : null;
}

const profileDepth = 200;

function column(component: SoilComponent, options: WaterOptions) {
  const layers: WaterLayer[] = [];
  if (!component.horizons.length || component.horizons.length > 64) return null;
  let barrier = Infinity;
  for (const r of component.restrictions) {
    if (numeric(r.depthCm, profileDepth)) barrier = Math.min(barrier, r.depthCm);
  }
  const limit = Math.min(profileDepth, barrier);
  const ordered = component.horizons.slice().sort((a, b) => a.topCm - b.topCm);
  let top = 0;
  let baseLimitMmH: number | null = null;
  let boundary: WaterRun["boundary"] = "survey";
  for (const h of ordered) {
    if (top >= limit) break;
    if (h.topCm < top) return null; // Overlaps cannot be assigned to either horizon.
    if (h.topCm !== top || !Number.isFinite(h.bottomCm) || h.bottomCm <= top) {
      boundary = "gap";
      break;
    }
    const kMmH = conductivity(h, options.conductivity);
    const { fieldCapacityPct: fc, saturationPct: sat, wiltingPointPct: wp } = h;
    const bottomCm = Math.min(h.bottomCm, limit);
    const depthMm = (bottomCm - top) * 10;
    if (
      kMmH === null ||
      !numeric(fc, 100) ||
      !numeric(sat, 100) ||
      sat - fc < 1e-6 ||
      (options.moisture === "dry" && !numeric(wp, fc))
    ) {
      boundary = "gap";
      baseLimitMmH = kMmH;
      break;
    }
    const fieldMm = (fc / 100) * depthMm;
    const capacityMm = (sat / 100) * depthMm;
    const wiltMm = numeric(wp, fc) ? (wp / 100) * depthMm : null;
    const initialMm =
      options.moisture === "dry" && wiltMm !== null
        ? (fieldMm + wiltMm) / 2
        : options.moisture === "wet"
          ? fieldMm + 0.75 * (capacityMm - fieldMm)
          : fieldMm;
    layers.push({
      horizon: h,
      topCm: top,
      bottomCm,
      kMmH,
      fieldMm,
      capacityMm,
      wiltMm,
      initialMm,
      storedMm: initialMm,
      fluxMmH: 0,
      passedMm: 0,
      heldMm: 0,
      saturationPct: 0,
    });
    top = bottomCm;
  }
  if (!layers.length) return null;
  if (top === barrier) {
    boundary = "restriction";
    // Unmeasured conductivity at a known barrier uses the explicit sealed-base
    // sensitivity assumption. In particular never extend a soil K into rock.
    const next = ordered.find((h) => h.topCm === top && h.bottomCm > top);
    baseLimitMmH = next ? conductivity(next, options.conductivity) : null;
  } else if (top === profileDepth) boundary = "window";
  return { layers, boundary, baseLimitMmH, sourceLimitCm: top };
}

/** Short, uniform storm over exposed soil. Discrete storage routing follows
 * the SWAT+ exponential depletion form, with conservative interface limits.
 * See docs/subsurface-water.md for assumptions and differences from SWAT+. */
export function waterModel(
  component: SoilComponent | undefined,
  options: WaterOptions,
  rainIn: number,
  slopePct?: number | null,
): WaterResult {
  const { durationHours, elapsedMinutes } = options;
  if (
    !component ||
    !numeric(rainIn, 6) ||
    !numeric(durationHours, 24) ||
    durationHours < 0.25 ||
    !numeric(elapsedMinutes, durationHours * 60 + followMinutes) ||
    !["dry", "typical", "wet"].includes(options.moisture) ||
    !["low", "typical", "high"].includes(options.conductivity ?? "typical")
  )
    return null;
  const profile = column(component, options);
  if (!profile) return null;
  const { layers, boundary, baseLimitMmH, sourceLimitCm } = profile;
  const base = baseLimitMmH ?? (boundary === "restriction" ? 0 : Infinity);
  const stormEnd = durationHours * 60;
  const rate = (rainIn * 25.4) / durationHours;
  const released = (l: WaterLayer, hours: number) =>
    -Math.expm1((-hours * l.kMmH) / (l.capacityMm - l.fieldMm));
  const minute = layers.map((layer) => released(layer, 1 / 60));
  let rainMm = 0,
    enteredMm = 0,
    entryMmH = 0,
    incomingMmH = 0;
  // Step across the event boundary exactly. Drain bottom-up, so fresh
  // water cannot cross several horizons in one time step.
  for (let t = 0; t < elapsedMinutes;) {
    const next = Math.min(t + 1, elapsedMinutes, t < stormEnd ? stormEnd : Infinity);
    const hours = (next - t) / 60;
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i],
        below = layers[i + 1];
      const drainable = Math.max(0, layer.storedMm - layer.fieldMm);
      const request = drainable * (hours === 1 / 60 ? minute[i] : released(layer, hours));
      const room = below ? Math.max(0, below.capacityMm - below.storedMm) : Infinity;
      const passed = Math.min(request, hours * (below?.kMmH ?? base), room);
      layer.storedMm -= passed;
      layer.passedMm += passed;
      layer.fluxMmH = passed / hours;
      layer.heldMm = request > passed + 1e-9 ? drainable - passed : 0;
      if (below) below.storedMm += passed;
    }
    const surface = layers[0];
    incomingMmH = t < stormEnd ? rate : 0;
    const intake = Math.min(
      incomingMmH * hours,
      surface.kMmH * hours,
      Math.max(0, surface.capacityMm - surface.storedMm),
    );
    rainMm += incomingMmH * hours;
    enteredMm += intake;
    entryMmH = intake / hours;
    surface.storedMm += intake;
    t = next;
  }
  let initialMm = 0,
    storedMm = 0,
    heldMm = 0,
    refillMm = 0;
  let heldAtCm: number | null = null;
  let availableMm: number | null = 0;
  let awcMm: number | null = 0;
  const slope = numeric(slopePct, 1000) ? slopePct / 100 : null;
  let lateralCheckMmH: number | null = slope === null ? null : 0;
  const rootDepthCm = Math.min(60, sourceLimitCm);
  for (const [i, layer] of layers.entries()) {
    const { topCm, bottomCm, capacityMm, fieldMm, wiltMm } = layer;
    layer.saturationPct = Math.min(100, (100 * layer.storedMm) / capacityMm);
    initialMm += layer.initialMm;
    storedMm += layer.storedMm;
    if (layer.heldMm > 0) {
      // Current excess storage, never a sum of rejected flows across time.
      layer.heldMm = Math.max(0, layer.storedMm - fieldMm);
      heldMm += layer.heldMm;
      heldAtCm ??= bottomCm;
      if (lateralCheckMmH !== null && slope !== null && i > 0) {
        // Sensitivity only. 50 m comparison slope and unit coefficient.
        const porosity = (capacityMm - fieldMm) / ((bottomCm - topCm) * 10);
        const rate = (0.002 * layer.heldMm * layer.kMmH * slope) / (porosity * 50);
        lateralCheckMmH += Math.min(layer.heldMm, rate);
      }
    }
    if (topCm < rootDepthCm) {
      const part = (Math.min(rootDepthCm, bottomCm) - topCm) / (bottomCm - topCm);
      const awc = layer.horizon.awc;
      if (!numeric(awc, 1)) awcMm = null;
      else if (awcMm !== null) awcMm += (Math.min(rootDepthCm, bottomCm) - topCm) * 10 * awc;
      refillMm += Math.max(0, fieldMm - layer.storedMm) * part;
      if (wiltMm === null) availableMm = null;
      else if (availableMm !== null)
        availableMm += Math.max(0, Math.min(fieldMm, layer.storedMm) - wiltMm) * part;
    }
  }
  return {
    ...profile,
    rainMm,
    enteredMm,
    incomingMmH,
    entryMmH,
    excessMm: Math.max(0, rainMm - enteredMm),
    initialMm,
    storedMm,
    changeMm: storedMm - initialMm,
    deepMm: layers[layers.length - 1].passedMm,
    heldMm,
    heldAtCm,
    lateralCheckMmH,
    rootDepthCm,
    availableMm,
    awcMm,
    refillMm,
  };
}

export function saturationAt(result: WaterResult, depthCm: number): number | null {
  if (!result || !numeric(depthCm, profileDepth)) return null;
  const match = result.layers.find(
    (layer) =>
      depthCm >= layer.topCm &&
      (depthCm < layer.bottomCm ||
        (depthCm === profileDepth &&
          layer.bottomCm === profileDepth &&
          layer.horizon.bottomCm > depthCm &&
          result.boundary !== "restriction")),
  );
  return match?.saturationPct ?? null;
}
