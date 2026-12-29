import { bounds, inRing, type Site } from "./model.ts";
import { type Sample } from "./ar-math.ts";
import { runoff } from "./ar-flow.ts";
import { flowVertices } from "./flow-gl.ts";
import type { FlowNetwork } from "./flow-network.ts";
import type { ARPath } from "../shared/ar-contract.ts";
import type { Capture, PointView } from "./capture-model.ts";
import type { StudyOrigin } from "../shared/study-view.ts";
import type { XY } from "./types.ts";

import { metresPerFoot as scale, propertyFrame } from "./property-frame.ts";
import { toDisplay, type Placement } from "./gaussian-placement.ts";
import { clipSurveySegment } from "./gaussian-marks.ts";
export { surveyLabel } from "./property-frame.ts";

export interface LocalView {
  model: Capture;
  origin?: StudyOrigin;
}
export function verifiedCenter(site: Site, sample: Sample, capture: LocalView) {
  const { origin, model } = capture;
  const reference = propertyFrame(site.dataset);
  if (!origin || !reference || model.demo || origin.frame !== reference.label)
    throw Error("The survey references differ. Use the separate capture view.");
  const [x, y, height] = reference.fromEUS(origin.centerEUSm);
  const xy: XY = [x, y];
  const ground = sample(...xy);
  if (!ground || !inRing(xy, site.boundary))
    throw Error("The model center needs covered terrain inside this outline.");
  if (Math.abs(ground[2] - height) * reference.localMetres > model.span + 1)
    throw Error("The heights disagree. Check the vertical datum.");
  return xy;
}
export interface StudyCrop {
  left: number;
  top: number;
  width: number;
  height: number;
  columns: number;
  rows: number;
}
export function crop(site: Site, capture?: LocalView): StudyCrop {
  const box = bounds(site.boundary);
  if (capture?.origin) {
    const k = scale(site.dataset);
    const [east, , south] = capture.origin.centerEUSm;
    const side = (2.2 * capture.model.span) / k;
    Object.assign(box, { left: east / k - side / 2, top: south / k - side / 2, width: side, height: side });
  }
  const size = capture ? 310 : 448;
  const step = Math.max(box.width, box.height) / size;
  return {
    ...box,
    columns: Math.max(1, Math.round(box.width / step)),
    rows: Math.max(1, Math.round(box.height / step)),
  };
}

// Bin edges by row so a 500-vertex boundary does not require 120 million
// ray intersections on every layer change. Keep inRing's half-open convention.
export function coverage(site: Site, box: StudyCrop) {
  const { top, height, rows } = box,
    ring = site.boundary;
  const row = (y: number) => Math.floor(((y - top) * rows) / height);
  const edges = Array.from({ length: rows }, () => [] as number[]);
  for (let i = 0; i < ring.length; i++) {
    const a = row(ring[i][1]),
      b = row(ring[(i + 1) % ring.length][1]);
    for (let j = Math.max(0, Math.min(a, b)); j <= Math.min(rows - 1, Math.max(a, b)); j++) edges[j].push(i);
  }
  function crosses(y: number, visit: (x: number) => void) {
    for (const i of edges[row(y)] ?? []) {
      const [a, b] = ring[i],
        [c, d] = ring[(i + 1) % ring.length];
      if (b > y !== d > y) visit(a + ((c - a) * (y - b)) / (d - b));
    }
  }
  return {
    intervals(y: number) {
      const xs: number[] = [];
      crosses(y, (x) => xs.push(x));
      return xs.sort((a, b) => a - b);
    },
    contains(x: number, y: number) {
      let inside = false;
      crosses(y, (c) => {
        if (x < c) inside = !inside;
      });
      return inside;
    },
  };
}

// Use one scene layout for screenshots, headsets and the desktop preview. Holes are
// skipped before shading. The color buffer cannot contribute height or coverage.
export function studyTable(
  site: Site,
  sample: Sample,
  box: StudyCrop,
  pixels?: Uint8ClampedArray,
  capture?: LocalView,
  showCapture = true,
): PointView & { frame: StudyFrame } {
  const { left, top, width, height, columns, rows } = box;
  const k = scale(site.dataset);
  const cx = left + width / 2,
    cy = top + height / 2;
  const size = columns * rows;
  const z = new Float64Array(size).fill(NaN);
  const dx = width / columns,
    dy = height / rows;
  const x = (i: number) => left + ((i % columns) + 0.5) * dx;
  const y = (i: number) => top + (Math.floor(i / columns) + 0.5) * dy;
  let lo = Infinity,
    hi = -Infinity,
    n = 0;
  const mask = coverage(site, box);
  for (let j = 0; j < rows; j++) {
    const south = y(j * columns),
      xs = mask.intervals(south);
    let boundary = 0;
    for (let i = j * columns; i < (j + 1) * columns; i++) {
      const east = x(i);
      while (boundary < xs.length && east >= xs[boundary]) boundary++;
      if (!(boundary % 2)) continue;
      const h = sample(east, south)?.[2];
      if (h == null || !Number.isFinite(h)) continue;
      z[i] = h;
      lo = Math.min(h, lo);
      hi = Math.max(h, hi);
      n++;
    }
  }
  if (n < 4) throw Error("Too little terrain here. Check the study outline and elevation coverage.");
  const cz = (hi + lo) / 2;
  const span = Math.max(width, height, hi - lo) * k;
  const limit = 240000 - n;
  const points = showCapture && capture ? capture.model.count : 0;
  const stride = Math.max(1, Math.ceil(points / limit));
  const capacity = n + Math.ceil(points / stride);
  const pos = new Float32Array(capacity * 3),
    rgb = new Uint8ClampedArray(capacity * 3);
  let count = 0;
  const stations: PointView["stations"] = [];
  if (capture) {
    verifiedCenter(site, sample, capture);
    const { model } = capture;
    const [east, up, south] = capture.origin!.centerEUSm;
    // Apply the same EUS translation to the recovered cameras and points.
    // Hiding the points keeps these viewpoints and the local crop unchanged.
    for (const { eye, forward } of model.stations)
      stations.push({
        eye: [eye[0] + (east - cx * k), eye[1] + (up - cz * k), eye[2] + (south - cy * k)],
        forward: [...forward],
      });
    const coords = new Float32Array(model.bytes.buffer, model.bytes.byteOffset, model.count * 3);
    for (let j = 0; j < points; j += stride) {
      const e = (east + coords[3 * j]) / k,
        s = (south + coords[3 * j + 2]) / k;
      if (!sample(e, s) || !mask.contains(e, s)) continue;
      pos.set([(e - cx) * k, up + coords[3 * j + 1] - cz * k, (s - cy) * k], count * 3);
      const c = 12 * model.count + 3 * j;
      rgb.set(model.bytes.subarray(c, c + 3), count++ * 3);
    }
    if (points && !count) throw Error("No captured points overlap covered terrain.");
  }
  for (let i = 0; i < size; i++) {
    const h = z[i];
    if (!Number.isFinite(h)) continue;
    const a = i % columns && Number.isFinite(z[i - 1]) ? (h - z[i - 1]) / dx : 0;
    const b = i >= columns && Number.isFinite(z[i - columns]) ? (h - z[i - columns]) / dy : 0;
    const light = Math.max(0.45, Math.min(1.28, 0.38 + (0.59 + 0.6 * a + 0.49 * b) / Math.hypot(1, a, b)));
    pos.set([(x(i) - cx) * k, (h - cz) * k, (y(i) - cy) * k], count * 3);
    const t = (h - lo) / Math.max(0.01, hi - lo);
    const alpha = (pixels?.[4 * i + 3] ?? 0) / 255;
    const color = (channel: number, value: number) =>
      light * (alpha * (pixels?.[4 * i + channel] ?? 0) + (1 - alpha) * value);
    rgb[3 * count] = color(0, 58 + t * 166);
    rgb[3 * count + 1] = color(1, 111 + t * 112);
    rgb[3 * count + 2] = color(2, 104 + t * 70);
    count++;
  }
  const bytes = new Uint8Array(count * 15);
  bytes.set(new Uint8Array(pos.buffer, 0, count * 12));
  bytes.set(rgb.subarray(0, count * 3), count * 12);
  // Virtual survey viewpoints stay above the highest sampled elevation.
  if (!capture)
    for (let i = 0; i < 8; i++) {
      const angle = (i * Math.PI) / 4;
      const eye: [number, number, number] = [
        span * 0.55 * Math.sin(angle),
        span * 0.23 + (hi - cz) * k,
        span * 0.55 * Math.cos(angle),
      ];
      const length = Math.hypot(...eye);
      stations.push({ eye, forward: [-eye[0] / length, -eye[1] / length, -eye[2] / length] });
    }
  return { count, span, stations, bytes, frame: { box, k, cx, cy, cz } };
}

// Local-only transform for layered study drawings. Keep it out of Capture.
export type StudyFrame = { box: StudyCrop; k: number; cx: number; cy: number; cz: number };

// The confirmed comparison uses the same gap-split, bounded directed paths
// as Field AR. Neither private points nor camera stops enter this calculation.
export function gaussianFlow(site: Site, placement: Placement, paths: ARPath[], sample: Sample) {
  const k = scale(site.dataset);
  const hull = placement.hullESm.map(([e, s]): XY => [e / k, s / k]);
  const box = { ...bounds(hull), columns: 1, rows: 1 };
  return comparisonFlow({ box, k, cx: 0, cy: 0, cz: 0 }, paths, sample, { hull, placement });
}

export function comparisonFlow(
  { box, k, cx, cy, cz }: StudyFrame,
  paths: ARPath[],
  sample: Sample,
  registered?: { hull: XY[]; placement: Placement },
) {
  const network: FlowNetwork = { paths: [], length: 0, maxAcres: 0 };
  for (const path of paths) {
    const reach = runoff(path);
    if (!reach) continue;
    network.paths.push({ ...reach, points: path.points.map(([x, y]) => [x, y]) });
    network.length += reach.length;
    network.maxAcres = Math.max(network.maxAcres, reach.acres);
  }
  // Keep large channels on top at confluences.
  network.paths.sort((a, b) => a.width - b.width);
  return flowVertices(network, ([x, y], [u, v], emit) => {
    const dx = u - x,
      dy = v - y,
      length = Math.hypot(dx, dy);
    // Clip crossing segments even when both ends are outside the window.
    // Carry the unclipped length forward to keep the downstream phase.
    let from = 0,
      to = 1;
    for (const [p, d, size] of [
      [x - box.left, dx, box.width],
      [y - box.top, dy, box.height],
    ]) {
      if (!d) {
        if (p < 0 || p > size) return length;
        continue;
      }
      const a = -p / d,
        b = (size - p) / d;
      from = Math.max(from, Math.min(a, b));
      to = Math.min(to, Math.max(a, b));
    }
    if (registered) {
      // Clip each segment to the intersection of the fit hull's inward
      // half-planes. A rectangular crop alone would extrapolate past control.
      const span = clipSurveySegment(registered.hull, x, y, dx, dy);
      if (!span) return length;
      from = Math.max(from, span[0]);
      to = Math.min(to, span[1]);
    }
    if (to <= from) return length;
    function point(t: number) {
      const p = sample(x + t * dx, y + t * dy);
      if (!p) return;
      const eus: [number, number, number] = [(p[0] - cx) * k, (p[2] - cz) * k, (p[1] - cy) * k];
      return registered ? toDisplay(registered.placement, eus) : eus;
    }
    const a = point(from),
      b = point(to);
    if (a && b) emit(a, b, from * length, to * length);
    return length;
  });
}
