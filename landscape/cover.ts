import { readCoverRaster } from "./cover-raster.ts";
import { readVectors } from "./cover-vectors.ts";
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

/** Each provider is independent. A failed layer must not remove valid ones. */
export async function loadCover(frame: Frame, signal: AbortSignal): Promise<Cover> {
  signal.throwIfAborted();
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(28_000)]);
  const [classes, canopy, features] = await Promise.allSettled([
    readCoverRaster("worldcover", frame, timeout),
    readCoverRaster("canopy", frame, timeout),
    readVectors(frame, timeout),
  ]);
  signal.throwIfAborted();
  const out: Cover = { buildings: [], roads: [], sources: [], notes: [] };
  for (const [key, layer, source] of [
    ["classes", classes, worldCover],
    ["canopy", canopy, canopyModel()],
  ] as const) {
    if (layer.status === "rejected") {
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
  if (classes.status === "fulfilled" || canopy.status === "fulfilled")
    out.sources.push({
      label: "CC BY 4.0",
      url: "https://creativecommons.org/licenses/by/4.0/",
      credit: "License for WorldCover and CHMv2",
    });
  if (features.status === "fulfilled") {
    const { notes, sources, ...vectors } = features.value;
    Object.assign(out, vectors);
    out.notes.push(...notes);
    out.sources.push(...sources);
  } else
    out.notes.push(
      "Detailed buildings, roads and water are unavailable for this selection. Try a smaller outline.",
    );
  return out;
}
