import type { Grid } from "./types.ts";

/** Four contiguous unsigned bands in RGB, near-infrared order. */
export interface Multispectral extends Omit<Grid, "values"> {
  rgbn: Uint8Array;
}
// NC OneMap uses 1–255 in each band. Conservatively withhold red or
// near-infrared at the byte ceiling because clipping cannot be excluded.
export function validRgbn(rgbn: Uint8Array, p: number) {
  return (
    rgbn[p] > 0 &&
    rgbn[p] < 255 &&
    rgbn[p + 1] > 0 &&
    rgbn[p + 2] > 0 &&
    rgbn[p + 3] > 0 &&
    rgbn[p + 3] < 255
  );
}
// A contrast of digital numbers within one image. No reflectance scale,
// atmospheric correction or temporal comparability is implied.
export function relativeGreenness(red: number, nir: number) {
  return red + nir > 0 ? (nir - red) / (nir + red) : NaN;
}
const cache = new WeakMap<Multispectral, Grid>();
export function greenness(photo: Multispectral): Grid {
  const result = cache.get(photo);
  if (result) return result;
  const { rgbn, ...frame } = photo;
  if (rgbn.length !== frame.columns * frame.rows * 4)
    throw Error("Four-band image does not match the terrain frame.");
  const values = new Float32Array(rgbn.length / 4);
  for (let i = 0; i < values.length; i++) {
    const p = 4 * i;
    values[i] = validRgbn(rgbn, p) ? relativeGreenness(rgbn[p], rgbn[p + 3]) : NaN;
  }
  const grid = { ...frame, values };
  cache.set(photo, grid);
  return grid;
}
export function analysisPhoto(photo: Multispectral) {
  const { rgbn, ...frame } = photo;
  const index = greenness(photo);
  const rgba = new Uint8ClampedArray(rgbn);
  const nir = new Float32Array(index.values.length);
  for (let i = 0; i < nir.length; i++) {
    nir[i] = rgbn[4 * i + 3];
    rgba[4 * i + 3] = Number.isFinite(index.values[i]) ? 255 : 0;
  }
  return { frame, rgba, bands: [nir, Float32Array.from(index.values)] };
}
export const vegetationLegend: [number, string, string][] = [
  [0, "#645583", "Below 0"],
  [0.2, "#e5c78a", "0–0.2"],
  [0.4, "#adcf70", "0.2–0.4"],
  [0.6, "#529951", "0.4–0.6"],
  [Infinity, "#185335", "0.6 and up"],
];
