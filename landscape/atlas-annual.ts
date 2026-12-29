import { ProviderError } from "../shared/evidence/transport.ts";
import { annualYears } from "../shared/sources/atlas.ts";
import type { AtlasFrame, AtlasGrid, AtlasLayer } from "../shared/providers/atlas-contract.ts";
import type { Frame } from "./types.ts";
import { layout, type Layout } from "./atlas-crops-raster.ts";

export const landCoverYears = Array.from(
  { length: annualYears.last - annualYears.first + 1 },
  (_, i) => annualYears.last - i,
);

export type AnnualOptions = {
  year?: number;
  history?: boolean;
  previous?: AtlasLayer;
  publish?: (layer: AtlasLayer, progress: string) => void;
};

export function invalidatesLayer(error: unknown) {
  return error instanceof ProviderError && (error.reason === "denied" || error.reason === "retired");
}

// A second in-flight failure can invalidate the whole batch. Keep the most
// restrictive response even if an ordinary request error arrived first.
function stopPriority(error: Error) {
  if (!(error instanceof ProviderError)) return 0;
  if (error.sessionExpired) return 4;
  if (error.reason === "denied") return 3;
  if (error.reason === "retired") return 2;
  return error.reason === "throttled" ? 1 : 0;
}

export function cropStop(stopped: Error | undefined, cause: unknown) {
  if (!(cause instanceof ProviderError) || (cause.reason === "unavailable" && cause.retryAt === undefined))
    return stopped;
  return !stopped || stopPriority(cause) > stopPriority(stopped) ? cause : stopped;
}

type MapFrame = AtlasFrame & { grid: AtlasGrid };

// At most one immutable 30 m sampling layout for a study. A changed outline,
// transform, extent or access generation cannot reuse a previous mask.
type Footprint = { project: Frame["toGeo"]; boundary: Frame["boundary"]; key: string };
type Plan = { footprint: Footprint; layout: Layout };
const plans = new WeakMap<AbortSignal, Plan>();
const previousPlans = new WeakMap<AtlasLayer, Plan>();
export function landCoverPlan(frame: Frame, signal: AbortSignal, previous?: AtlasLayer) {
  const { left, top, width, height, boundary, toGeo: project } = frame;
  const key = JSON.stringify([left, top, width, height, boundary]);
  const matches = (f?: Footprint) => f?.project === project && f.boundary === boundary && f.key === key;
  const entry = previous ? previousPlans.get(previous) : plans.get(signal);
  if (previous && !matches(entry?.footprint)) throw Error("The active study changed.");
  const plan =
    entry && matches(entry.footprint)
      ? entry
      : { footprint: { project, boundary, key }, layout: layout(frame, 30) };
  plans.set(signal, plan);
  return {
    layout: plan.layout,
    bind(layer: AtlasLayer) {
      previousPlans.set(layer, plan);
      return layer;
    },
  };
}

// History is an explicit operation. Keep completed frame objects so selected
// and pinned frames can follow their identities through out-of-order inserts.
export async function landCover(
  options: AnnualOptions,
  signal: AbortSignal,
  read: (year: number, deadline?: number) => Promise<MapFrame>,
  present: (frames: MapFrame[]) => AtlasLayer,
) {
  const { year = annualYears.last, history, previous, publish } = options;
  if (!landCoverYears.includes(year)) throw Error("Choose a supported land cover year.");
  const known = new Map<number, MapFrame>();
  if (previous?.id === "nlcd") {
    for (const f of previous.frames ?? []) {
      const y = f.annual?.verifiedYear;
      if (y && f.grid?.legend.length && f.date === String(y)) known.set(y, f as MapFrame);
    }
  }
  const result = () => present([...known.values()].sort((a, b) => Number(a.date) - Number(b.date)));
  if (!history) {
    const f = await read(year);
    signal.throwIfAborted();
    if (!f.grid.legend.length) {
      if (known.size) throw Error("No classified samples for the requested year.");
      return present([]);
    }
    if (!f.annual?.verifiedYear) {
      if (known.size) throw Error("Cannot verify the requested year. Keeping verified maps.");
      return present([f]);
    }
    known.set(year, f);
    return result();
  }

  const queue = landCoverYears.filter((y) => !known.has(y));
  const deadline = Date.now() + 120000;
  let next = 0,
    consecutiveErrors = 0,
    ready = 0;
  let stopped: Error | undefined;
  async function run() {
    while (!stopped && next < queue.length) {
      signal.throwIfAborted();
      const y = queue[next++];
      try {
        const f = await read(y, deadline);
        signal.throwIfAborted();
        if (invalidatesLayer(stopped)) return;
        consecutiveErrors = 0;
        if (f.annual?.verifiedYear !== y || !f.grid.legend.length) continue;
        known.set(y, f);
        ready++;
      } catch (cause) {
        signal.throwIfAborted();
        stopped = cropStop(stopped, cause);
        // Isolated gaps should not stop nearby years. Pause a recurring
        // server or decoding failure before spending the whole history budget.
        if (++consecutiveErrors >= 3) stopped ??= Error("History interrupted. Retry to load missing years.");
        if (Date.now() >= deadline) stopped ??= Error("History timed out. Retry to load missing years.");
        continue;
      }
      publish?.(result(), known.size + " of " + landCoverYears.length + " verified years loaded.");
    }
  }
  await Promise.all([run(), run()]);
  signal.throwIfAborted();
  if (stopped && (invalidatesLayer(stopped) || !ready || publish)) throw stopped;
  if (!known.size) throw Error("No verified maps available. Try a single year.");
  const layer = result();
  const missing = queue.filter((y) => !known.has(y));
  if (missing.length)
    layer.note += " Missing or unverified years · " + missing.join(", ") + ". Retry history to fill gaps.";
  return layer;
}
