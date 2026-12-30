import { imageryRegionPoint } from "../shared/evidence/imagery-grid.ts";
import { imagerySource } from "../shared/sources/imagery.ts";
import { surveyDataset } from "./grade.ts";
import { modelExclusionSignal, originalSatellite } from "./imagery-model.ts";
import { bounds, inRing, visualOnlyAerial, type Site, type Dataset } from "./model.ts";
import type { XY } from "./types.ts";

// A correction or an original without a coverage mask can leave the URL
// visible as a reference. The survey owns both flags, even under a grade.
function originalSurvey(dataset?: Dataset) {
  const survey = surveyDataset(dataset);
  return !visualOnlyAerial(survey) && survey?.aerial === dataset?.aerial ? survey : undefined;
}

export function modelImage(dataset?: Dataset) {
  return originalSurvey(dataset)?.aerial;
}

export function guardModelImage(site: Site, { acquiringDetail = false } = {}) {
  const { dataset } = site;
  const original = dataset?.aerial;
  const satellite = originalSatellite(dataset);
  const exclusions = acquiringDetail ? undefined : modelExclusionSignal(satellite);
  return (current = site) => {
    if (!original || current !== site || site.dataset !== dataset || modelImage(dataset) !== original ||
        originalSatellite(dataset) !== satellite)
      throw new DOMException("The study image changed. Reload the study before review.", "AbortError");
    if (exclusions?.aborted)
      throw new DOMException("New satellite gaps were found. Run the image review again.", "AbortError");
  };
}

// RGB identifies the original registered overview only. Regional display
// previews and four-band observations never become exportable model inputs.
export function imagerySources(site: Site) {
  const d = site.dataset as Dataset & { aerialType?: string; toGeographic?: (x: number, y: number) => XY };
  if (!d?.live || d.localImport) return {};
  const naip = imagerySource("usgs-naip");
  const display =
    d.aerialType === "Aerial imagery" && naip
      ? { id: naip.product, label: "USDA NAIP" }
      : d.aerialType === "Satellite imagery"
        ? { id: "sentinel-2-l2a", label: "Copernicus Sentinel-2" }
        : undefined;
  const center: XY | undefined = site.center
    ? [site.center.lon, site.center.lat]
    : d.toGeographic?.(d.width / 2, d.height / 2);
  const source = imagerySource("nc-rgbn");
  const analysis =
    source?.operation === "analysis" &&
    !site.privateProject &&
    center &&
    imageryRegionPoint(source.region, center) &&
    /^EPSG:3261[78]$/.test(d.crs ?? "")
      ? source
      : undefined;
  return { display: originalSurvey(d) ? display : undefined, analysis };
}

export const maxSide = 1024;

// The enclosing rectangle is distinct from the actual outline. Consumers
// mask cell centers against the outline before displaying or using a sample.
export function windowArea(site: Site, focus: XY | undefined, spacing: number) {
  const area = bounds(site.boundary);
  if (
    !site.dataset ||
    ![area.left, area.top, area.width, area.height].every(Number.isFinite) ||
    area.width <= 0 ||
    area.height <= 0 ||
    area.left < 0 ||
    area.top < 0 ||
    area.left + area.width > site.dataset.width ||
    area.top + area.height > site.dataset.height
  )
    throw new Error("The outline falls outside the registered image.");
  if (!focus) return area;
  if (!inRing(focus, site.boundary)) throw new Error("Place the probe inside the study first.");
  const width = Math.min(area.width, spacing * maxSide);
  const height = Math.min(area.height, spacing * maxSide);
  const left = Math.max(area.left, Math.min(focus[0] - width / 2, area.left + area.width - width));
  const top = Math.max(area.top, Math.min(focus[1] - height / 2, area.top + area.height - height));
  return { left, top, width, height };
}
