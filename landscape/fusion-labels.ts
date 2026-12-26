import { workSlice } from "./cover-work.ts";
import { seededRandom, type Samples } from "./inference-forest.ts";
import type { Fusion, FusionLabel } from "./fusion.ts";

const budget = 320;
const codes = [10, 30, 40, 50, 60, 80];

// In pixel-edge coordinates a center exactly on an edge belongs to the
// eastern/southern pixel. Calculate once in image space to avoid drift from
// subtracting large projected coordinates or nonintegral crop origins.
export function centerIndex({ frame, request }: Pick<Fusion, "frame" | "request">, id: number) {
  const x = Math.floor(((((id - 1) % request.columns) + 0.5) * frame.columns) / request.columns);
  const y = Math.floor(((Math.floor((id - 1) / request.columns) + 0.5) * frame.rows) / request.rows);
  return y * frame.columns + x;
}

export async function training(fusion: Fusion, labels: FusionLabel[], signal: AbortSignal) {
  const { valid, rgba, mask, frame, request } = fusion;
  const random = seededRandom();
  const check = workSlice(signal);
  // Separate, bounded reservoirs keep big polygons from crowding out small
  // marked areas or the image model. Samples are never sent to the model.
  function reservoir() {
    const pixels: number[] = [];
    let count = 0;
    return {
      pixels,
      add(i: number) {
        count++;
        const slot = count <= budget ? count - 1 : Math.floor(random() * count);
        if (slot < budget) pixels[slot] = i;
      },
    };
  }
  const pools = new Map(
    codes.map((code) => [
      code,
      {
        weak: reservoir(),
        drawn: reservoir(),
        mapped: reservoir(),
      },
    ]),
  );
  const available = new Set(request.cells.map((c) => c.id));
  const selected = new Uint8Array(valid.length);
  const { columns, rows } = frame;
  const dx = columns / request.columns,
    dy = rows / request.rows;
  const radius = Math.max(1, Math.min(8, Math.floor(Math.min(dx, dy) * 0.12)));
  let accepted = 0;
  // Interpret each ID as a point. Sample a compact neighborhood with colors
  // close to the center and reject mixed edges. Never fill or learn a whole
  // grid rectangle on the strength of a single model observation.
  for (const { id, code } of [...labels].sort((a, b) => a.id - b.id)) {
    const pool = pools.get(code);
    if (!available.delete(id) || !pool)
      throw new Error("Unknown or repeated image label. Prepare a new review.");
    const center = centerIndex(fusion, id);
    if (!valid[center] || (mask[center] && mask[center] % 100 !== code)) continue;
    const neighbors: number[] = [];
    let total = 0;
    for (let v = -radius; v <= radius; v++) {
      for (let u = -radius; u <= radius; u++) {
        if (u * u + v * v > radius * radius) continue;
        total++;
        const i = center + v * columns + u;
        if (!valid[i] || (mask[i] && mask[i] % 100 !== code)) continue;
        let contrast = 0;
        for (let b = 0; b < 3; b++) contrast += (rgba[i * 4 + b] - rgba[center * 4 + b]) ** 2;
        if (contrast <= 3 * 40 ** 2) neighbors.push(i);
      }
    }
    if (neighbors.length < total / 2) continue;
    accepted++;
    for (const i of neighbors) {
      selected[i] = 1;
      pool.weak.add(i);
    }
  }
  const groups: Samples[] = [];
  if (!accepted) return { groups, accepted };
  for (let y = 1; y < rows - 1; y++) {
    const wait = check();
    if (wait) await wait;
    for (let i = y * columns + 1; i < (y + 1) * columns - 1; i++) {
      const label = mask[i];
      if (
        !valid[i] ||
        !label ||
        selected[i] ||
        mask[i - 1] !== label ||
        mask[i + 1] !== label ||
        mask[i - columns] !== label ||
        mask[i + columns] !== label
      )
        continue;
      pools.get(label % 100)?.[label >= 100 ? "drawn" : "mapped"].add(i);
    }
  }
  for (const [code, { weak, drawn, mapped }] of pools) {
    const pixels: number[] = [];
    for (let n = 0; n < budget; n++) {
      for (const source of [weak, drawn, mapped]) {
        if (n < source.pixels.length && pixels.length < budget) pixels.push(source.pixels[n]);
      }
    }
    if (pixels.length >= 12) groups.push({ code, pixels });
  }
  // A map trained from local polygons alone belongs to the on-device path.
  if (!groups.some((g) => pools.get(g.code)!.weak.pixels.length)) groups.length = 0;
  return { groups, accepted };
}
