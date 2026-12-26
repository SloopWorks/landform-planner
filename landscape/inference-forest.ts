import { workSlice } from "./cover-work.ts";

// Each feature is a column indexed like the photo. Only the small set of
// labeled row indices ever needs to be shuffled, bootstrapped or partitioned.
export interface Samples {
  code: number;
  pixels: number[];
}

export function seededRandom() {
  let seed = 0x4c414e44;
  return () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
}

type Tree = number | { feature: Float32Array; cut: number; low: Tree; high: Tree };

const treeCount = 25;
const minVotes = Math.ceil(treeCount * 0.75);

// A small, class-balanced forest. Use random subsets of features and
// thresholds at each node, selecting the best reduction in Gini impurity.
export async function fitForest(features: Float32Array[], groups: Samples[], signal: AbortSignal) {
  const random = seededRandom();
  const yieldIfBusy = workSlice(signal);
  const trees: Tree[] = [];
  const size = Math.min(200, ...groups.map((g) => 2 * g.pixels.length));
  const labels = new Uint8Array(features[0].length);
  for (const [label, group] of groups.entries()) {
    for (const i of group.pixels) labels[i] = label;
  }

  function branch(rows: number[], depth: number): Tree {
    const counts = new Uint16Array(groups.length);
    for (const i of rows) counts[labels[i]]++;
    const biggest = Math.max(...counts);
    const winner = counts.indexOf(biggest);
    // An exact tie casts no vote, even if every feature is identical.
    const leaf = counts.lastIndexOf(biggest) === winner ? winner : -1;
    if (depth >= 9 || rows.length < 10 || biggest === rows.length) return leaf;

    const subset = [...features];
    let best = counts.reduce((s, n) => s + n * n, 0) / rows.length;
    let cut = 0;
    let feature: Float32Array | undefined;
    const below = new Uint16Array(groups.length);
    for (let trial = 0; trial < 4; trial++) {
      const [column] = subset.splice(Math.floor(random() * subset.length), 1);
      let min = Infinity,
        max = -Infinity;
      for (const i of rows) {
        min = Math.min(min, column[i]);
        max = Math.max(max, column[i]);
      }
      if (max === min) continue;
      for (let t = 0; t < 4; t++) {
        const threshold = min + random() * (max - min);
        below.fill(0);
        let n = 0;
        for (const i of rows) {
          if (column[i] <= threshold) {
            n++;
            below[labels[i]]++;
          }
        }
        if (n < 4 || rows.length - n < 4) continue;
        let score = 0;
        for (let j = 0; j < groups.length; j++) {
          score += below[j] ** 2 / n + (counts[j] - below[j]) ** 2 / (rows.length - n);
        }
        if (score > best) {
          best = score;
          feature = column;
          cut = threshold;
        }
      }
    }
    if (!feature) return leaf;
    const low: number[] = [],
      high: number[] = [];
    for (const i of rows) (feature[i] <= cut ? low : high).push(i);
    return { feature, cut, low: branch(low, depth + 1), high: branch(high, depth + 1) };
  }

  for (let n = 0; n < treeCount; n++) {
    const wait = yieldIfBusy();
    if (wait) await wait;
    const rows: number[] = [];
    for (const { pixels } of groups) {
      for (let s = 0; s < size; s++) rows.push(pixels[Math.floor(random() * pixels.length)]);
    }
    trees.push(branch(rows, 0));
  }

  // Trees extrapolate beyond all training colors. Require a nearby observed
  // color in the winning class too, using a small RGB lookup per class.
  const [red, green, blue] = features;
  // Sixteen bins per channel, plus one padding bin at each end.
  const bin = (i: number) =>
    ((red[i] >> 4) + 1) * 18 * 18 + ((green[i] >> 4) + 1) * 18 + (blue[i] >> 4) + 1;
  const support = groups.map(({ pixels }) => {
    const bins = new Uint8Array(18 ** 3);
    for (const i of pixels) {
      const center = bin(i);
      for (let r = -1; r <= 1; r++)
        for (let g = -1; g <= 1; g++)
          for (let b = -1; b <= 1; b++) bins[center + r * 18 * 18 + g * 18 + b] = 1;
    }
    return bins;
  });

  const votes = new Uint8Array(groups.length);
  return (i: number, agreement: Float32Array) => {
    votes.fill(0);
    let best = 0;
    for (let node of trees) {
      while (typeof node !== "number") {
        node = node.feature[i] <= node.cut ? node.low : node.high;
      }
      if (node >= 0 && ++votes[node] > votes[best]) best = node;
    }
    agreement[i] = votes[best] / treeCount;
    return votes[best] >= minVotes && support[best][bin(i)] ? groups[best].code : 0;
  };
}
