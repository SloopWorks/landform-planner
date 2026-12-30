import { hlsBands, type HlsProof } from "../shared/evidence/hls-grid.ts";

// Keep the six delivered samples together, including fill, saturation and QA.
// The verified release fixes all four reflectance bands to the same encoding.
export interface HlsObservation {
  proof: HlsProof;
  epoch: number | null;
  samples: Int16Array;
}
export const channels = hlsBands.length + 1;
export const noPixel = 65535; // larger than every offset in a 192 by 192 crop

function problem(n: number) {
  if (n === -9999) return "fill";
  if (n === 12000) return "saturated";
  // Conservative screening for ratios, retaining the original DN for inspection.
  if (!Number.isInteger(n) || n < 0 || n > 10000) return "outside range";
  return undefined;
}
function quality(mask: number, alpha: number) {
  if (alpha !== 255) return "missing or partial coverage";
  if (!Number.isInteger(mask) || mask < 0 || mask >= 255) return "missing quality";
  if (mask & 1) return "reserved flag";
  if (mask & 2) return "cloud";
  if (mask & 4) return "near cloud or shadow";
  if (mask & 8) return "shadow";
  if (mask & 16) return "snow or ice";
  if ((mask & 192) === 192) return "high aerosol";
  return undefined;
}

// S30 v2.0 scale 0.0001 and offset 0. The common multiplier cancels out.
// Leave a zero denominator unknown. Never clamp a bad measurement into range.
function ratio(a: number, b: number) {
  return problem(a) || problem(b) || a + b === 0 ? null : (a - b) / (a + b);
}
export function hlsIndices(
  red: number,
  nir: number,
  swir: number,
  green: number,
  mask: number,
  alpha: number,
) {
  if (quality(mask, alpha)) return [null, null, null];
  const water = mask & 32;
  return [water ? null : ratio(nir, red), water ? null : ratio(nir, swir), ratio(green, swir)];
}
export function nativeIndices(samples: Int16Array, pixel: number) {
  const i = pixel * channels;
  return hlsIndices(
    samples[i],
    samples[i + 1],
    samples[i + 2],
    samples[i + 3],
    samples[i + 4],
    samples[i + 5],
  );
}
export function probeText({ proof, samples }: HlsObservation, pixel: number) {
  const date = proof.date + " · " + proof.tile;
  if (pixel === noPixel) return date + " · No sample here.";
  const i = pixel * channels,
    mask = samples[i + 4],
    alpha = samples[i + 5];
  const flag = quality(mask, alpha);
  const text = date + " · Fmask " + mask + " · ";
  if (flag) return text + flag + ". Indices unavailable.";
  const notes: string[] = [];
  if (mask & 32) notes.push("water flag");
  notes.push(["aerosol climatology", "low aerosol", "medium aerosol"][mask >> 6]);
  for (let band = 0; band < 4; band++) {
    const warning = problem(samples[i + band]);
    if (warning) notes.push(hlsBands[band] + " " + warning);
  }
  const indices = nativeIndices(samples, pixel);
  if (indices.includes(null) && notes.length === 1) notes.push("zero denominator");
  const values = ["NDVI", "NDMI", "MNDWI"].map(
    (name, k) => name + " " + (indices[k]?.toFixed(3) ?? "unknown"),
  );
  return text + notes.join(", ") + " · " + values.join(" · ");
}
