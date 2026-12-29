import proj4 from "proj4";
import type { Frame, XY } from "./types.ts";
import type { AtlasGrid, AtlasLayer } from "../shared/providers/atlas-contract.ts";
import { inRing } from "./model.ts";

export interface Embeddings {
  frame: number[];
  years: Record<string, string>;
}
const credit =
  "The AlphaEarth Foundations Satellite Embedding dataset is produced by Google and Google DeepMind.";
const reject = (): never => {
  throw Error("Use an aligned AlphaEarth pack for this area with 2–4 years and up to 20,000 cells.");
};
const cache = new WeakMap<Embeddings, ReturnType<typeof unpack>>();
function unpack(pack: Embeddings) {
  const [crs, x, y, dy, w, h] = pack.frame;
  const dates = Object.keys(pack.years).sort();
  if (
    !pack.frame.every(Number.isFinite) ||
    ![326, 327].includes(Math.floor(crs / 100)) ||
    !Number.isInteger(crs) ||
    crs % 100 < 1 ||
    crs % 100 > 60 ||
    !Number.isInteger(w) ||
    !Number.isInteger(h) ||
    Math.abs(dy) !== 10 ||
    w < 1 ||
    h < 1 ||
    w * h > 20000 ||
    dates.length < 2 ||
    dates.length > 4 ||
    !dates.every((k) => /^20\d\d$/.test(k))
  )
    return reject();
  const projection = proj4(
    "EPSG:4326",
    `+proj=utm +zone=${crs % 100} ${crs >= 32700 ? "+south " : ""}+datum=WGS84 +units=m +no_defs`,
  );
  const arrays = dates.map((k) => {
    const s = atob(pack.years[k]);
    if (s.length !== w * h * 64) return reject();
    const floats = new Float32Array(s.length);
    for (let start = 0; start < s.length; start += 64) {
      let n2 = 0;
      for (let i = start; i < start + 64; i++) {
        const b = (s.charCodeAt(i) << 24) >> 24;
        if (b === -128) {
          n2 = 0;
          break;
        }
        const f = (b * Math.abs(b)) / 127.5 ** 2;
        floats[i] = f;
        n2 += f * f;
      }
      if (n2 > 0) for (let i = start; i < start + 64; i++) floats[i] /= Math.sqrt(n2);
      else floats.fill(NaN, start, start + 64);
    }
    return floats;
  });
  const locate = (lonlat: XY) => {
    const [a, b] = projection.forward(lonlat),
      col = Math.floor((a - x) / 10),
      row = Math.floor((b - y) / dy);
    return col >= 0 && row >= 0 && col < w && row < h ? (col + w * row) * 64 : -1;
  };
  return { dates, arrays, locate };
}
export function similarity(a: Float32Array, i: number, b: Float32Array, j: number) {
  if (i < 0 || j < 0 || !Number.isFinite(a[i]) || !Number.isFinite(b[j])) return null;
  let d = 0;
  for (let k = 0; k < 64; k++) d += a[i + k] * b[j + k];
  return Math.min(1, Math.max(-1, d));
}
export function embeddingLayer(pack: Embeddings, frame: Frame, anchor?: XY): AtlasLayer {
  const model = cache.get(pack) ?? unpack(pack);
  cache.set(pack, model);
  const { dates, arrays, locate } = model;
  const base = arrays[0],
    latest = arrays.at(-1)!;
  const ref = anchor ? locate(frame.toGeo(...anchor)) : -1;
  if (anchor && !Number.isFinite(latest[ref])) throw Error("Move the probe to a valid satellite cell.");
  const { left, top, width, height } = frame,
    columns = Math.max(1, Math.round(width * 0.03048)),
    rows = Math.max(1, Math.round(height * 0.03048));
  if (columns * rows > 24000) return reject();
  const offsets = Array.from({ length: columns * rows }, (_, i) => {
    const x = left + (((i % columns) + 0.5) * width) / columns,
      y = top + ((Math.floor(i / columns) + 0.5) * height) / rows;
    if (!inRing([x, y], frame.boundary)) return -1;
    const k = locate(frame.toGeo(x, y));
    if (k < 0) return reject();
    return k;
  });
  const frames = arrays.slice(anchor ? 0 : 1).map((a, idx) => {
    const values = offsets.map((k) => {
      const dot = anchor ? similarity(a, k, latest, ref) : similarity(a, k, base, k);
      return dot === null ? null : +(anchor ? dot : 1 - dot).toFixed(4);
    });
    const valid = values.filter((n) => n !== null);
    if (!valid.length) return reject();
    const thresholds = anchor ? [0.65, 0.75, 0.85, 0.92, 1] : [0.05, 0.1, 0.2, 0.35, 2];
    const labels = anchor
      ? ["≤ .65", ".65–.75", ".75–.85", ".85–.92", "> .92"]
      : ["≤ .05", ".05–.10", ".10–.20", ".20–.35", "> .35"];
    const colors = anchor
      ? ["#423e65", "#71669a", "#218e97", "#8adfbc", "#fff09a"]
      : ["#16464b", "#238783", "#8acbad", "#f4cb6b", "#f16952"];
    const grid: AtlasGrid = {
      left,
      top,
      width,
      height,
      columns,
      rows,
      values,
      ramp: true,
      unit: anchor ? "similarity" : "distance",
      legend: thresholds.map((value, i) => ({ value, label: labels[i], color: colors[i] })),
    };
    const summary = anchor
      ? "Similarity to " + dates.at(-1) + " reference"
      : "Pattern change since " + dates[0];
    return {
      date: dates[idx + (anchor ? 0 : 1)],
      grid,
      summary:
        summary +
        " · mean " +
        (valid.reduce((p, c) => p + c, 0) / valid.length).toFixed(2) +
        " · " +
        valid.length.toLocaleString("en-US") +
        " valid samples",
    };
  });
  return {
    id: "alphaearth",
    scope: "study",
    evidence: "modeled",
    date: dates.join(" · "),
    credit,
    summary: frames.at(-1)!.summary,
    frames,
    note:
      "CC BY 4.0 · Reprojected 10 m annual vectors, 64 dimensions. " +
      (anchor
        ? "Higher cosine similarity means closer to the marked example."
        : "Higher cosine distance means greater change.") +
      " Weather, land management and sensor differences can all contribute. Verify with a site visit.",
  };
}
