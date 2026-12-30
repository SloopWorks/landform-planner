import { readCoverRaster, type CoverAccess } from "./cover-raster.ts";
import { readVectors } from "./cover-vectors.ts";
import { siteAccess, siteDeadline, siteRetryAt } from "./site-request.ts";
import type { Cover, Frame, Source } from "./types.ts";

const worldCover: Source = {
  label: "ESA WorldCover",
  url: "https://esa-worldcover.org/en/data-access",
  date: "2021",
  credit:
    "© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium",
  detail:
    "V200 land classes at ~10 m. Clipped and resampled. Mixed cells cannot establish a parcel's use or permeability.",
};

function canopyModel(): Source {
  return {
    label: "CHMv2",
    url: "https://registry.opendata.aws/dataforgood-fb-forestsv2/",
    credit:
      "Meta and World Resources Institute (2026). Version 2 High Resolution Canopy Height Maps. Source imagery for CHM © 2016 Vantor.",
    detail:
      "Accessed " +
      new Date().toISOString().slice(0, 10) +
      " UTC. Image-based height estimates at ~1 m, clipped and resampled. Local capture dates vary.",
  };
}

// A reader belongs to exactly one immutable study frame. Retry retains each
// completed component and rebuilds the presentation in a deterministic order.
export function coverReader(frame: Frame, direct = siteAccess()) {
  type Raster = Awaited<ReturnType<typeof readCoverRaster>>;
  type Result<T> = PromiseSettledResult<T>;
  const { worldCover: worldAccess, canopy: canopyAccess, openFreeMap: mapAccess } = direct;
  let classes: Result<Raster> | undefined, canopy: Result<Raster> | undefined;
  let features: Result<Awaited<ReturnType<typeof readVectors>>> | undefined;
  function retryTime(access: CoverAccess, state: Result<{ retry?: { retryAt?: number } }> | undefined) {
    if (access.refusal) return Infinity;
    const until = state?.status === "fulfilled" ? state.value.retry?.retryAt : siteRetryAt(state?.reason);
    return Math.max(until ?? 0, access.retryAt ?? 0);
  }
  function compose(): Cover {
    const out: Cover = { buildings: [], roads: [], sources: [], notes: [] };
    for (const [key, layer, source] of [
      ["classes", classes, worldCover],
      ["canopy", canopy, canopyModel()],
    ] as const) {
      if (!layer) continue;
      if (layer.status === "rejected" || !layer.value.coverage) {
        out.notes.push(source.label + " is unavailable for this extent.");
        continue;
      }
      const { grid, coverage } = layer.value;
      out[key] = grid;
      const resolution = Math.max(grid.width / grid.columns, grid.height / grid.rows) * 0.3048;
      const label = resolution < 10 ? resolution.toFixed(1) : Math.round(resolution);
      out.sources.push({
        ...source,
        detail: source.detail + " Display grid up to " + label + " m per cell.",
      });
      if (coverage < 1) out.notes.push(source.label + " has gaps. Missing pixels are unknown.");
    }
    if (out.classes || out.canopy)
      out.sources.push({
        label: "CC BY 4.0",
        url: "https://creativecommons.org/licenses/by/4.0/",
        credit: "License for WorldCover and CHMv2",
      });
    if (features?.status === "fulfilled") {
      const { notes, sources, retry: _, ...vectors } = features.value;
      Object.assign(out, vectors);
      out.notes.push(...notes);
      out.sources.push(...sources);
    } else if (features)
      out.notes.push(
        "Detailed buildings, roads and water are unavailable for this selection." +
          (mapAccess.refusal ? "" : " Try a smaller outline."),
      );
    // A newer attempt can stop a source while an earlier partial layer is
    // still displayed. Report recovery advice from the current access state.
    for (const [name, state, access] of [
      [worldCover.label, classes, worldAccess],
      ["CHMv2", canopy, canopyAccess],
      ["OpenFreeMap", features, mapAccess],
    ] as const) {
      const after = retryTime(access, state);
      if (after === Infinity) {
        out.notes.push(name + " is incomplete. Requests to this source have stopped for this study.");
        continue;
      }
      if (state?.status === "fulfilled" && state.value.retry)
        out.notes.push(name + " is incomplete. Retry to load missing tiles.");
      if (after > Date.now())
        out.notes.push(
          name + " requests are limited. Retry after " + new Date(after).toLocaleTimeString() + ".",
        );
    }
    return out;
  }
  return (signal: AbortSignal, deferred?: (until: number) => void) => {
    signal.throwIfAborted();
    const timeout = siteDeadline(signal, 28000);
    const jobs: Promise<Cover>[] = [];
    function start<T extends Raster | Awaited<ReturnType<typeof readVectors>>>(
      state: Result<T> | undefined,
      access: CoverAccess,
      read: (previous: T["retry"], access: CoverAccess) => Promise<T>,
      update: (result: Result<T>) => void,
    ) {
      const until = retryTime(access, state);
      if (until > Date.now()) {
        deferred?.(until);
        return;
      }
      if (state?.status === "fulfilled" && !state.value.retry) return;
      jobs.push(
        read(state?.status === "fulfilled" ? state.value.retry : undefined, access).then(
          (value) => {
            signal.throwIfAborted();
            update({ status: "fulfilled", value });
            return compose();
          },
          (reason) => {
            signal.throwIfAborted();
            // A deadline while rebuilding a tile plan must not clear the last usable result.
            if (state?.status !== "fulfilled") update({ status: "rejected", reason });
            return compose();
          },
        ),
      );
    }
    start(
      classes,
      worldAccess,
      (prior, access) => readCoverRaster("worldcover", frame, timeout, prior, access),
      (result) => (classes = result),
    );
    start(
      canopy,
      canopyAccess,
      (prior, access) => readCoverRaster("canopy", frame, timeout, prior, access),
      (result) => (canopy = result),
    );
    start(
      features,
      mapAccess,
      (prior, access) => readVectors(frame, timeout, prior, access),
      (result) => (features = result),
    );
    return jobs;
  };
}

export async function loadCover(frame: Frame, signal: AbortSignal): Promise<Cover> {
  let result: Cover | undefined;
  await Promise.all(coverReader(frame)(signal).map((job) => job.then((cover) => (result = cover))));
  signal.throwIfAborted();
  return result!;
}
