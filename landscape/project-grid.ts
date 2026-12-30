import { fineSurvey } from "../shared/survey.ts";
import type { Snapshot } from "../shared/schema.ts";
import { copySurvey, visualOnlyAerial, type Dataset } from "./model.ts";
import { base64 } from "./offline-codec.ts";
import { hasSurvey } from "./survey-grid.ts";

// Snapshot v1 stores absolute Float32 feet without scale or offset metadata.
export function encodeGrid(d: Dataset, aerial?: string) {
  if (
    !hasSurvey(d) ||
    !(d.elevations instanceof Float32Array) ||
    d.elevationOffset !== 0 ||
    d.elevationScale !== 1 ||
    (d.noData ?? -32768) !== -32768
  )
    throw Error("This elevation format cannot be saved.");
  elevationRange(d.elevations);
  return {
    ...copySurvey(d),
    aerial: visualOnlyAerial(d) ? undefined : aerial,
    samples: base64(new Uint8Array(d.elevations.buffer, d.elevations.byteOffset, d.elevations.byteLength)),
  };
}

function elevationRange(elevations: Float32Array) {
  let low = Infinity,
    high = -Infinity;
  for (const z of elevations) {
    if (z === -32768) continue;
    if (!Number.isFinite(z) || z < -50000 || z > 50000) throw Error("Unsupported elevation sample.");
    low = Math.min(low, z);
    high = Math.max(high, z);
  }
  if (high < low) throw Error("No usable elevation samples.");
  return high - low;
}

export function decodeGrid(grid: NonNullable<Snapshot["grid"]>, name: string) {
  const { samples, width, height, ...meta } = grid;
  const bytes = atob(samples);
  if (bytes.length !== meta.columns * meta.rows * 4) throw Error("The saved elevation grid is incomplete.");
  const raw = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) raw[i] = bytes.charCodeAt(i);
  const elevations = new Float32Array(raw.buffer);
  const range = elevationRange(elevations);
  return {
    ...meta,
    name,
    width,
    height,
    coverage: [
      [0, 0],
      [width, 0],
      [width, height],
      [0, height],
    ],
    planningAllowed: fineSurvey(meta),
    minimumInterval: Math.max(meta.minimumInterval, range / 300),
    elevations,
    noData: -32768,
    elevationOffset: 0,
    elevationScale: 1,
  };
}
