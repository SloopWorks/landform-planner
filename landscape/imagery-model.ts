import { mapSatellitePlane } from "../global-terrain.mjs";
import { surveyDataset } from "./grade.ts";
import { cropAxes } from "./imagery-sampling.ts";
import { cropFrame } from "./imagery-window.ts";
import type { SatelliteInspection } from "./imagery-types.ts";
import type { Frame } from "./inference-labels.ts";
import type { Dataset } from "./model.ts";
import type { XY } from "./types.ts";

type Original = Dataset & {
  satelliteOverview?: SatelliteInspection;
  toGeographic?(x: number, y: number): XY;
};

export function originalSatellite(dataset?: Dataset) {
  const original = surveyDataset(dataset) as Original | undefined;
  // A file or project cannot provide a revocable live inspection.
  if (original?.aerialType !== "Satellite imagery" || Object.prototype.propertyIsEnumerable.call(original, "satelliteOverview"))
    return;
  return original.satelliteOverview;
}

export function satelliteLimit(dataset?: Dataset) {
  return dataset?.aerialType === "Satellite imagery" && !originalSatellite(dataset)
    ? "Saved pixels only. The native cloud mask is unavailable."
    : "";
}

// The original composite picks the first opaque observation in day order.
// A model crop can land between the original centers. Recheck that same
// observation at each new center, without substituting a different date.
export async function satelliteModelPixels(
  dataset: Dataset, inspection: SatelliteInspection, frame: Frame, signal: AbortSignal,
) {
  const original = surveyDataset(dataset) as Original;
  const [west, south, east, north] = original.referenceFrame ?? [];
  const epsg = Number(original.crs?.replace(/^EPSG:/, ""));
  const { columns, rows, observations, scenes } = inspection;
  const contributes = (id: string) => inspection.originalContributors?.includes(id) ?? true;
  const parent = { epsg, west, south, east, north, columns, rows };
  const { left, top, width, height } = frame;
  const crop = cropFrame(parent, [left, top, left + width, top + height], 1024, 10);
  if (!crop || !Number.isInteger(epsg) || observations.length !== scenes.length ||
      Math.abs((east - west) - original.width * .3048) > 1e-6 ||
      Math.abs((north - south) - original.height * .3048) > 1e-6)
    throw Error("The satellite crop does not match this survey.");
  const grid = {
    ...crop, columns: frame.columns, rows: frame.rows,
    toGeographic(x: number, y: number) {
      if (!original.toGeographic) throw Error("Satellite projection unavailable.");
      return original.toGeographic((x - west) / .3048, (north - y) / .3048);
    },
  };
  const { x, y } = cropAxes(parent, grid);
  const count = frame.columns * frame.rows;
  const output = new Uint32Array(count);
  const taken = new Uint8Array(count);
  let remaining = count;
  for (const [i, item] of observations.entries()) {
    signal.throwIfAborted();
    if (!remaining) break;
    if (!contributes(item.id)) continue;
    const mapped = item.support && await mapSatellitePlane(item, scenes[i], parent, grid, signal);
    const pixels = mapped && new Uint32Array(mapped.rgba.buffer);
    let j = 0;
    for (const row of y) {
      for (const col of x) {
        const k = row * columns + col;
        if (!taken[j] && item.rgba[4 * k + 3] === 255) {
          taken[j] = 1;
          remaining--;
          if (pixels && mapped.classes?.[j] === item.classes?.[k]) output[j] = pixels[j];
        }
        j++;
      }
    }
  }
  signal.throwIfAborted();
  if (observations.some(o => contributes(o.id) && o.support?.changed) || originalSatellite(dataset) !== inspection)
    throw new DOMException("The satellite evidence changed.", "AbortError");
  return new Uint8ClampedArray(output.buffer);
}
