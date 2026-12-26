import { workSlice } from "./cover-work.ts";

/**
 * Multiple-flow accumulation (Freeman, 1991) on a grid with a one-cell
 * NaN border. Edges go strictly downhill, so each donor is processed once.
 * Include the receiving cell's own area. Keep sinks and flats as terminals.
 */
export async function drainage(z: Float64Array, stride: number, step: number, signal: AbortSignal) {
  const check = workSlice(signal);
  const area = new Float64Array(z.length);
  const partial = new Uint8Array(z.length);
  const outgoing = new Uint8Array(z.length);
  const donors = new Uint8Array(z.length);
  const queue = new Int32Array(z.length);
  const weights = new Float64Array(8);
  const directions = [
    [-1, 0],
    [1, 0],
    [0, -stride],
    [0, stride],
    [-1, -stride],
    [1, -stride],
    [-1, stride],
    [1, stride],
  ];
  const offsets = directions.map(([dx, dy]) => dx + dy);
  let end = 0;
  for (let i = 0; i < z.length; i++) {
    if (i % 4096 === 0) {
      const wait = check();
      if (wait) await wait;
    }
    if (!Number.isFinite(z[i])) continue;
    area[i] = step * step;
    for (let k = 0; k < 8; k++) {
      const other = z[i + offsets[k]];
      if (!Number.isFinite(other)) {
        partial[i] = 1;
        continue;
      }
      // Do not connect across the corner of a NoData cell.
      if (
        k >= 4 &&
        (!Number.isFinite(z[i + directions[k][0]]) || !Number.isFinite(z[i + directions[k][1]]))
      )
        continue;
      if (other > z[i]) donors[i]++;
      if (other < z[i]) outgoing[i] |= 1 << k;
    }
    if (!donors[i]) queue[end++] = i;
  }

  for (let head = 0; head < end; head++) {
    if (head % 2048 === 0) {
      const wait = check();
      if (wait) await wait;
    }
    const i = queue[head];
    if (!outgoing[i]) continue;
    let total = 0;
    for (let k = 0; k < 8; k++) {
      if (!(outgoing[i] & (1 << k))) continue;
      const drop = z[i] - z[i + offsets[k]];
      // The common cell pitch cancels when normalizing the slope weights.
      weights[k] = Math.pow(k < 4 ? drop : drop * Math.SQRT1_2, 1.1);
      total += weights[k];
    }
    for (let k = 0; k < 8; k++) {
      if (!(outgoing[i] & (1 << k))) continue;
      const j = i + offsets[k];
      area[j] += area[i] * (weights[k] / total);
      partial[j] |= partial[i];
      if (--donors[j] === 0) queue[end++] = j;
    }
  }
  return { area, partial, outgoing };
}
