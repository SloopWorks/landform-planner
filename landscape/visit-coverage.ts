import type { GaussianView } from "../shared/gaussian.ts";
import { gaussianPlacement, type Placement } from "../shared/gaussian-placement.ts";
import type { LandmarkFit } from "./landmark-fit.ts";
import { inRing, type Site } from "./model.ts";
import { propertyFrame } from "./property-frame.ts";
import { coverage } from "./study-table.ts";
import type { XY } from "./types.ts";

type Alignment = { kind: "estimate"; fit: LandmarkFit } | { kind: "survey"; placement: Placement };
const side = 512;

interface VisitGrid {
  width: number;
  height: number;
  frame: string;
  layout: string;
  /** Study outline at cell centers, independent of appearance and terrain. */
  mask: Uint8Array;
  inside: number;
  /** Top-down color. Alpha zero means no center in this cell. */
  rgba: Uint8ClampedArray;
}

export interface VisitCoverage extends VisitGrid {
  kind: Alignment["kind"];
  present: number;
}

export interface VisitComposite extends VisitGrid {
  /** Index into the input scene array. 255 when there is no color. */
  owner: Uint8Array;
  counts: Uint8Array;
  support: Uint8ClampedArray;
  single: number;
  overlap: number;
  missing: number;
  hasEstimates: boolean;
}

// A landmark fit may have no height, but still has a right-handed display
// orientation. Do not cast it to a Placement or expose a placement downstream.
function validFit(fit: LandmarkFit) {
  if (!fit || !(fit.fit?.count >= 3) || !(fit.metresPerUnit >= 1e-4 && fit.metresPerUnit <= 1e4))
    return false;
  const { originEUSm: origin, displayToEUS: m, hullESm: hull } = fit;
  if (
    origin?.length !== 3 ||
    !Number.isFinite(origin[0]) ||
    !Number.isFinite(origin[2]) ||
    m?.length !== 9 ||
    !m.every(Number.isFinite) ||
    !Array.isArray(hull) ||
    hull.length < 3 ||
    hull.length > 32 ||
    !hull.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))
  )
    return false;
  // In particular, a collapsed hull must never pass every half-plane test.
  for (let i = 0, j = hull.length - 1; i < hull.length; j = i++) {
    const a = hull[j],
      b = hull[i];
    for (let k = 0; k < hull.length; k++) {
      const p = hull[k];
      if (k !== i && k !== j && (b[0] - a[0]) * (p[1] - a[1]) <= (b[1] - a[1]) * (p[0] - a[0])) return false;
    }
  }
  const [a, b, c, d, e, f, g, h, i] = m;
  return (
    Math.abs(Math.hypot(a, b, c) - 1) < 1e-6 &&
    Math.abs(Math.hypot(d, e, f) - 1) < 1e-6 &&
    Math.abs(Math.hypot(g, h, i) - 1) < 1e-6 &&
    Math.abs(a * (e * i - f * h) + b * (f * g - d * i) + c * (d * h - e * g) - 1) < 1e-6
  );
}

function insideHull(hull: XY[], east: number, south: number) {
  for (let i = 0, j = hull.length - 1; i < hull.length; j = i++) {
    const a = hull[j],
      b = hull[i];
    if ((b[0] - a[0]) * (south - a[1]) < (b[1] - a[1]) * (east - a[0])) return false;
  }
  return true;
}

/** The caller binds the file digest and study reference and separately
 * verifies survey placement. This is an appearance preview only. No heights,
 * confidence, terrain validity or control transform leave the projection. */
export function visitCoverage(
  site: Site,
  model: GaussianView,
  alignment?: Alignment,
): VisitCoverage | undefined {
  if (!alignment) return;
  const d = site.dataset,
    ref = propertyFrame(d);
  if (
    !d ||
    !ref ||
    site.boundary.length < 3 ||
    site.boundary.length > 2048 ||
    !site.boundary.every((p) => p.length === 2 && p.every(Number.isFinite))
  )
    return;
  if (alignment.kind === "survey") {
    if (!gaussianPlacement.safeParse(alignment.placement).success || alignment.placement.frame !== ref.label)
      return;
  } else if (alignment.kind !== "estimate" || !validFit(alignment.fit)) return;

  const { count, bytes } = model;
  if (!Number.isInteger(count) || count < 0 || count > 500_000 || bytes.length !== count * 15) return;
  const transform = alignment.kind === "survey" ? alignment.placement : alignment.fit;
  const { displayToEUS: m, originEUSm, metresPerUnit: scale, hullESm } = transform;
  const longest = Math.max(d.width, d.height);
  const width = Math.max(1, Math.round(side * (d.width / longest)));
  const height = Math.max(1, Math.round(side * (d.height / longest)));
  const outline = coverage(site, {
    left: 0,
    top: 0,
    width: d.width,
    height: d.height,
    columns: width,
    rows: height,
  });
  const mask = new Uint8Array(width * height);
  let inside = 0;
  const column = (x: number) => Math.max(0, Math.min(width, Math.ceil((x / d.width) * width - 0.5)));
  for (let row = 0; row < height; row++) {
    const xs = outline.intervals(((row + 0.5) / height) * d.height);
    for (let j = 1; j < xs.length; j += 2) {
      const start = column(xs[j - 1]),
        end = column(xs[j]);
      mask.fill(1, row * width + start, row * width + end);
      inside += end - start;
    }
  }

  // Keep just 5 bytes per cell per visit (20 MiB for sixteen square
  // scenes). Only the current projection needs a transient depth buffer.
  const rgba = new Uint8ClampedArray(mask.length * 4);
  const depth = new Float64Array(mask.length).fill(-Infinity);
  const xyz = new DataView(bytes.buffer, bytes.byteOffset, count * 12);
  let present = 0;
  for (let n = 0; n < count; n++) {
    const x = xyz.getFloat32(n * 12, true),
      y = xyz.getFloat32(n * 12 + 4, true),
      z = xyz.getFloat32(n * 12 + 8, true);
    const east = originEUSm[0] + scale * (m[0] * x + m[1] * y + m[2] * z);
    const south = originEUSm[2] + scale * (m[6] * x + m[7] * y + m[8] * z);
    const u = east / ref.localMetres,
      v = south / ref.localMetres;
    if (!(u >= 0 && u < d.width && v >= 0 && v < d.height)) continue;
    const index = Math.floor((v / d.height) * height) * width + Math.floor((u / d.width) * width);
    const up = m[3] * x + m[4] * y + m[5] * z;
    if (!mask[index] || up <= depth[index] || !insideHull(hullESm, east, south) || !outline.contains(u, v))
      continue;
    if (depth[index] === -Infinity) present++;
    depth[index] = up;
    const from = count * 12 + n * 3,
      to = 4 * index;
    rgba[to] = bytes[from];
    rgba[to + 1] = bytes[from + 1];
    rgba[to + 2] = bytes[from + 2];
    rgba[to + 3] = 255;
  }
  const layout = JSON.stringify([d.width, d.height, site.boundary]);
  return { width, height, mask, inside, rgba, present, layout, kind: alignment.kind, frame: ref.label };
}

/** Selected scene wins. In gaps, choose the first available scene in input
 * order. Count scenes, not splats. No estimate becomes survey evidence. */
export function composeVisits(layers: readonly VisitCoverage[], selectedIndex = -1): VisitComposite {
  if (!layers.length || layers.length > 16) throw Error("Choose 1–16 aligned views.");
  const { width, height, frame, layout, mask, inside } = layers[0];
  const size = width * height;
  if (
    ![width, height].every((n) => Number.isInteger(n) && n >= 1 && n <= side) ||
    layers.some(
      (g) =>
        g.width !== width ||
        g.height !== height ||
        g.frame !== frame ||
        g.layout !== layout ||
        g.mask.length !== size ||
        g.rgba.length !== size * 4,
    )
  )
    throw Error("Use aligned views from the same study grid and outline.");
  const counts = new Uint8Array(size),
    owner = new Uint8Array(size).fill(255);
  const rgba = new Uint8ClampedArray(size * 4),
    support = new Uint8ClampedArray(size * 4);
  for (let layer = 0; layer < layers.length; layer++) {
    const colors = layers[layer].rgba;
    for (let i = 0; i < size; i++) {
      const p = i * 4;
      if (!mask[i] || !colors[p + 3]) continue;
      counts[i]++;
      if (counts[i] > 1 && layer !== selectedIndex) continue;
      owner[i] = layer;
      rgba[p] = colors[p];
      rgba[p + 1] = colors[p + 1];
      rgba[p + 2] = colors[p + 2];
      rgba[p + 3] = 255;
    }
  }
  let single = 0,
    overlap = 0,
    missing = 0;
  for (let i = 0; i < size; i++) {
    if (!mask[i]) continue;
    const n = counts[i],
      p = i * 4;
    if (!n) missing++;
    else if (n === 1) single++;
    else overlap++;
    const color = !n ? 0x243c49 : n === 1 ? 0x48b6a3 : 0xf5bd62;
    support[p] = color >> 16;
    support[p + 1] = (color >> 8) & 255;
    support[p + 2] = color & 255;
    support[p + 3] = n ? 205 : 75;
  }
  return {
    width,
    height,
    frame,
    layout,
    mask,
    inside,
    rgba,
    counts,
    owner,
    support,
    single,
    overlap,
    missing,
    hasEstimates: layers.some((layer) => layer.kind === "estimate"),
  };
}

/** Map local study feet to the same north-up cell as the projector. */
export function visitCell(site: Site, grid: VisitGrid, xy: XY) {
  const d = site.dataset,
    [x, y] = xy;
  if (
    !d ||
    !(x >= 0 && x < d.width && y >= 0 && y < d.height) ||
    !inRing(xy, site.boundary) ||
    propertyFrame(d)?.label !== grid.frame ||
    JSON.stringify([d.width, d.height, site.boundary]) !== grid.layout
  )
    return -1;
  const i = Math.floor((y / d.height) * grid.height) * grid.width + Math.floor((x / d.width) * grid.width);
  return grid.mask[i] ? i : -1;
}

export function coverageCanvas(grid: VisitCoverage | VisitComposite, view: "color" | "support" = "color") {
  const canvas = document.createElement("canvas");
  canvas.width = grid.width;
  canvas.height = grid.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("A canvas is required to preview coverage.");
  const image = ctx.createImageData(grid.width, grid.height);
  image.data.set(
    view === "support" ? ("support" in grid ? grid.support : composeVisits([grid]).support) : grid.rgba,
  );
  ctx.putImageData(image, 0, 0);
  return canvas;
}
