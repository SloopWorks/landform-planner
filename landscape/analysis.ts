import { bounds, contains, coverNames, groundValue, inRing, isBlocking } from "./model.ts";
import type { Site, Route, Plan, Edits, Evidence } from "./model.ts";
import type { Grid, XY, Ring } from "./types.ts";

interface Cell {
  i: number;
  inside: boolean;
  x: number;
  y: number;
}
interface Raster {
  step: number;
  left: number;
  top: number;
  at(x: number, y: number): number;
  cols: number;
  rows: number;
  cells: Cell[];
  byIndex: (Cell | undefined)[];
}
export interface FieldCore {
  grid(s: Site, padded: boolean): Raster;
  drainage(g: Raster): { parent: Int32Array; accum: Float64Array };
  neighbors(g: Raster, i: number): (Cell | undefined)[];
}
export interface FlowLink {
  a: XY;
  b: XY;
  acres: number;
  partial: boolean;
}
export interface Crossing {
  point: XY;
  acres: number;
  partial: boolean;
  name: string;
}
export interface Water {
  links: FlowLink[];
  step: number;
  threshold: number;
}

// Split at bilinear interpolation boundaries. A finite value at both ends
// cannot guarantee coverage between them. Each interval midpoint tests all
// the raster corners that influence that part of a line.
export function gridCuts(a: XY, b: XY, pitch: number, offset: number) {
  // Match the AR path budget. Field steps on admitted DEMs (at most
  // 1.3 million cells) are shorter. Reject malformed offline scales before
  // trying to enumerate an unbounded number of intersections.
  if (!(pitch > 0) || !Number.isFinite(pitch) || dist(a, b) / pitch > 16000) return [];
  const events = [0, 1];
  for (let axis = 0; axis < 2; axis++) {
    const min = Math.min(a[axis], b[axis]),
      max = Math.max(a[axis], b[axis]);
    for (
      let i = Math.floor(min / pitch - offset) + 1;
      Number.isSafeInteger(i) && (i + offset) * pitch < max;
      i++
    ) {
      events.push(((i + offset) * pitch - a[axis]) / (b[axis] - a[axis]));
    }
  }
  return events.sort((x, y) => x - y);
}

// Keep a compact reverse index of the original padded field graph, including
// feeders below the display threshold. Never serialize it with a study.
interface BasinIndex {
  left: number;
  top: number;
  cols: number;
  first: Int32Array;
  next: Int32Array;
  sources: Map<FlowLink, number>;
}
const basins = new WeakMap<Water, BasinIndex>();

export function contributingCells(water: Water, source: FlowLink): XY[] {
  const index = basins.get(water);
  const start = index?.sources.get(source);
  if (!index || start === undefined) return [];
  const { left, top, cols, first, next } = index;
  const cells: XY[] = [];
  const stack = [start];
  while (stack.length) {
    const i = stack.pop()!;
    cells.push([left + ((i % cols) + 0.5) * water.step, top + (Math.floor(i / cols) + 0.5) * water.step]);
    for (let j = first[i]; j >= 0; j = next[j]) stack.push(j);
  }
  return cells;
}

export function routeWater(site: Site, core: FieldCore, threshold: number): Water {
  const g = core.grid(site, true);
  const { accum, parent } = core.drainage(g);
  const partial = new Uint8Array(parent.length);
  const first = new Int32Array(parent.length).fill(-1),
    next = new Int32Array(parent.length).fill(-1);
  const pitch = site.dataset?.spacing ?? 3.125;
  const broken = new Uint8Array(parent.length);
  let interrupted = false;
  // A field step can span several native pixels. Stop rather than joining
  // centers across unsupported terrain, even on a sub-threshold tributary.
  for (const c of g.cells) {
    const p = g.byIndex[parent[c.i]];
    if (p) {
      const a: XY = [c.x, c.y],
        b: XY = [p.x, p.y];
      const events = gridCuts(a, b, pitch, site.dataset ? 0.5 : 0);
      if (!events.length) broken[c.i] = 1;
      for (let j = 1; j < events.length; j++) {
        if (events[j] - events[j - 1] <= 1e-10) continue;
        if (!Number.isFinite(g.at(...lerp(a, b, (events[j] + events[j - 1]) / 2)))) {
          broken[c.i] = 1;
          break;
        }
      }
      if (broken[c.i]) interrupted = true;
      else {
        next[c.i] = first[p.i];
        first[p.i] = c.i;
      }
    }
    // Carry any outer or missing neighbor through the downstream chain.
    if (
      broken[c.i] ||
      c.i < g.cols ||
      c.i >= g.cols * (g.rows - 1) ||
      c.i % g.cols === 0 ||
      c.i % g.cols === g.cols - 1 ||
      core.neighbors(g, c.i).some((n) => !n)
    ) {
      for (let i = c.i; i >= 0 && !partial[i]; i = parent[i]) partial[i] = 1;
    }
  }
  // Preserve the original receivers. Where a link was lost, count supported
  // cells in each remaining tree only. Never transfer area across a gap.
  let supported = accum;
  if (interrupted) {
    supported = new Float64Array(parent.length);
    const order = g.cells.filter((c) => broken[c.i] || parent[c.i] < 0).map((c) => c.i);
    // Expand from all remaining roots, then walk back from the leaves.
    for (let n = 0; n < order.length; n++) {
      for (let j = first[order[n]]; j >= 0; j = next[j]) order.push(j);
    }
    for (let j = order.length - 1; j >= 0; j--) {
      const i = order[j];
      supported[i] += g.step * g.step;
      if (!broken[i] && parent[i] >= 0) supported[parent[i]] += supported[i];
    }
  }
  const links: FlowLink[] = [];
  const sources = new Map<FlowLink, number>();
  for (const c of g.cells) {
    const p = g.byIndex[parent[c.i]],
      acres = supported[c.i] / 43560;
    if (!p || broken[c.i] || acres < threshold) continue;
    function appendLink(a: XY, b: XY) {
      const link = { a, b, acres, partial: !!partial[c.i] };
      links.push(link);
      sources.set(link, c.i);
    }
    // Route using the padded catchment, then clip only the displayed geometry.
    // A narrow notch can cross a link even when both cell centers are inside.
    const a: XY = [c.x, c.y],
      b: XY = [p.x, p.y],
      values = [0, 1];
    cuts(a, b, site.boundary, values);
    if (values.length === 2 && c.inside === p.inside) {
      if (c.inside) appendLink(a, b);
      continue;
    }
    values.sort((x, y) => x - y);
    for (let k = 1; k < values.length; k++) {
      const from = values[k - 1],
        to = values[k];
      if (to - from > 1e-8 && inRing(lerp(a, b, (from + to) / 2), site.boundary))
        appendLink(from === 0 ? a : lerp(a, b, from), to === 1 ? b : lerp(a, b, to));
    }
  }
  const water = { links, step: g.step, threshold };
  if (links.length) basins.set(water, { left: g.left, top: g.top, cols: g.cols, first, next, sources });
  return water;
}
const dist = (a: XY, b: XY) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const lerp = (a: XY, b: XY, t: number): XY => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export function intersection(a: XY, b: XY, c: XY, d: XY): number | null {
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    vx = d[0] - c[0],
    vy = d[1] - c[1];
  const det = dx * vy - dy * vx;
  if (Math.abs(det) < 1e-9) return null;
  const t = ((c[0] - a[0]) * vy - (c[1] - a[1]) * vx) / det;
  const u = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / det;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}
// Every flow link fits within one grid step of its origin. Index each
// origin once and pad route searches by that reach, even across tile edges.
function flowSearch({ links, step }: Water) {
  if (links.length < 64) return () => links;
  const reach = links.reduce(
    (r, l) => Math.max(r, Math.abs(l.a[0] - l.b[0]), Math.abs(l.a[1] - l.b[1])),
    step || 1,
  );
  const tile = (x: number) => Math.floor(x / (2 * reach));
  const bins = new Map<string, FlowLink[]>();
  for (const l of links) {
    const key = tile(l.a[0]) + "," + tile(l.a[1]);
    const bin = bins.get(key);
    if (bin) bin.push(l);
    else bins.set(key, [l]);
  }
  return (a: XY, b: XY) => {
    const left = tile(Math.min(a[0], b[0]) - reach),
      right = tile(Math.max(a[0], b[0]) + reach);
    const top = tile(Math.min(a[1], b[1]) - reach),
      bottom = tile(Math.max(a[1], b[1]) + reach);
    if ((right - left + 1) * (bottom - top + 1) > bins.size) return links;
    const found: FlowLink[] = [];
    for (let j = top; j <= bottom; j++)
      for (let i = left; i <= right; i++) {
        const bin = bins.get(i + "," + j);
        if (bin) found.push(...bin);
      }
    return found;
  };
}
export function crossings(points: Ring, water: Water, name: string): Crossing[] {
  return findHits(points, flowSearch(water), name);
}
function findHits(points: Ring, search: ReturnType<typeof flowSearch>, name: string): Crossing[] {
  const hits: Crossing[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    for (const link of search(a, b)) {
      const t = intersection(a, b, link.a, link.b);
      if (t == null) continue;
      const point = lerp(a, b, t);
      const hit = hits.find((h) => dist(h.point, point) < 0.01);
      if (hit) {
        // At a confluence, contributing areas overlap. Keep the largest, never the sum.
        hit.acres = Math.max(hit.acres, link.acres);
        hit.partial ||= link.partial;
      } else hits.push({ name, point, acres: link.acres, partial: link.partial });
    }
  }
  return hits.sort((a, b) => b.acres - a.acres);
}
const pointToEdge = (p: XY, a: XY, b: XY) => {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1);
  return dist(p, lerp(a, b, Math.min(1, Math.max(0, t))));
};
function edgeDistance(p: XY, r: Ring, closed = true) {
  let best = Infinity;
  for (let i = closed ? 0 : 1, j = closed ? r.length - 1 : 0; i < r.length; j = i++)
    best = Math.min(best, pointToEdge(p, r[j], r[i]));
  return best;
}
export interface Hazard {
  rings: Ring[];
  reason: string;
  blocked: boolean;
  axis?: boolean;
}
export function hazards(e: Evidence, edits: Edits): Hazard[] {
  return [
    ...(e.cover.water || []).map((rings) => ({
      rings,
      reason: "Water",
      blocked: true,
    })),
    ...(e.cover.parking || []).map((rings) => ({
      rings,
      reason: "Parking",
      blocked: true,
    })),
    ...e.cover.buildings.map((b) => ({
      rings: b.rings,
      reason: "Building",
      blocked: true,
    })),
    ...e.cover.roads.map((b) => ({
      rings: [b.points],
      reason: "Road axis",
      blocked: true,
      axis: true,
    })),
    ...e.soils.zones.map((z) => ({
      rings: z.rings,
      reason: "Flood zone",
      blocked: false,
    })),
    ...e.soils.units
      .filter(
        (u) =>
          /^(frequent|very frequent)/i.test(u.flooding || "") || /poorly drained/i.test(u.drainage || ""),
      )
      .map((u) => ({ rings: u.rings, reason: "Wet soil", blocked: false })),
    ...[...e.examples, ...edits.patches]
      .filter((p) => isBlocking(p.kind))
      .map((p) => ({
        rings: [p.ring],
        reason: p.kind === "water" ? "Water" : p.kind === "avoid" ? "Exclusion" : p.name,
        blocked: true,
      })),
  ];
}
interface IndexItem<T> {
  left: number;
  top: number;
  right: number;
  bottom: number;
  item: T;
}
function index<T>(items: T[], ring: (item: T) => Ring, pad: number) {
  return items.map((item) => {
    const b = bounds(ring(item));
    return {
      item,
      left: b.left - pad,
      top: b.top - pad,
      right: b.left + b.width + pad,
      bottom: b.top + b.height + pad,
    };
  });
}
function candidates<T>(items: IndexItem<T>[], r: Ring) {
  const b = bounds(r);
  return items.filter(
    (s) =>
      b.left <= s.right && b.top <= s.bottom && b.left + b.width >= s.left && b.top + b.height >= s.top,
  );
}
export interface Result {
  id: string;
  length: number;
  observed: number;
  canopy: number;
  water: number;
  blocked: number;
  review: number;
  reversals: number;
  turns: number;
  maxGrade: number | null;
  hits: Crossing[];
  reasons: string[];
  issues: Ring[];
  clear: Ring[];
}
function cuts(a: XY, b: XY, r: Ring, values: number[]) {
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const t = intersection(a, b, r[j], r[i]);
    if (t !== null && t > 1e-8 && t < 1 - 1e-8) values.push(t);
  }
}
function append(parts: Ring[], a: XY, b: XY) {
  const last = parts.at(-1);
  if (last && dist(last.at(-1)!, a) < 1e-7) last.push(b);
  else parts.push([a, b]);
}
export function evaluate(plan: Plan, site: Site, e: Evidence, edits: Edits, water: Water, canopy?: Grid) {
  const { width, headland, turn } = edits.controls;
  const field = edits.field || site.boundary;
  const masks = index(hazards(e, edits), (h) => h.rings[0], width / 2);
  const search = flowSearch(water);
  const items = [...plan.keylines, ...plan.guides, ...plan.graded];
  const screen = (line: Route): Result => {
    const res: Result = {
      id: line.id,
      length: 0,
      observed: 0,
      canopy: 0,
      water: 0,
      blocked: 0,
      review: 0,
      reversals: 0,
      turns: 0,
      maxGrade: null,
      hits: [],
      reasons: [],
      issues: [],
      clear: [],
    };
    const reasons = new Set<string>();
    for (const path of line.segments) {
      const pts: Ring = path.map((p) => [p.x, p.y]);
      if (pts.length < 2) continue;
      const nearby = candidates(masks, pts);
      res.hits.push(...findHits(pts, search, line.id));
      let prev = 0;
      for (let j = 1; j < pts.length; j++) {
        const a = pts[j - 1],
          b = pts[j],
          len = dist(a, b);
        if (len <= 1e-6) continue;
        res.length += len;
        // Each graded leg starts at the same anchor and travels outward.
        if (line.kind === "graded" && line.startIndex === j - 1) prev = 0;
        const grade = (100 * (path[j].z - path[j - 1].z)) / len;
        if (Number.isFinite(grade)) {
          res.maxGrade = Math.max(res.maxGrade ?? 0, Math.abs(grade));
          if (Math.abs(grade) > 0.05) {
            if (prev * grade < 0) res.reversals++;
            prev = grade;
          }
        }
        let tight = false;
        if (turn && j > 1) {
          const c = pts[j - 2],
            twice = Math.abs((a[0] - c[0]) * (b[1] - c[1]) - (a[1] - c[1]) * (b[0] - c[0]));
          tight = twice > 1e-7 && (dist(c, a) * len * dist(c, b)) / (2 * twice) < turn;
          if (tight) {
            res.turns++;
            reasons.add("Tight bend");
          }
        }
        const local = candidates(nearby, [a, b]).map((x) => x.item);
        const values = [0, 1];
        cuts(a, b, field, values);
        for (const h of local) if (!h.axis) for (const r of h.rings) cuts(a, b, r, values);
        // Split exactly at vector boundaries. Further subdivision only samples raster and clearance evidence.
        const steps = Math.min(32, Math.ceil(len / Math.max(1, (site.dataset?.spacing ?? 3.125) / 4)));
        for (let k = 1; k < steps; k++) values.push(k / steps);
        values.sort((x, y) => x - y);
        for (let k = 1; k < values.length; k++) {
          const from = values[k - 1],
            to = values[k],
            span = len * (to - from);
          if (span < 1e-7) continue;
          const p = lerp(a, b, (from + to) / 2);
          let block = false,
            review = tight,
            wet = false;
          const h = groundValue(canopy, ...p);
          // Coarse WorldCover pixels warrant inspection, not vector exclusions.
          const code = groundValue(e.cover.classes, ...p);
          if (code === 50 || code === 70 || code === 80 || code === 90 || code === 95) {
            review = true;
            reasons.add(coverNames[code] + " class");
          }
          if (h != null) {
            res.observed += span;
            if (h >= (canopy === e.lidar ? 10 : 5 / 0.3048)) {
              res.canopy += span;
              review = true;
              reasons.add("Canopy");
            }
          } else if (code === 10) {
            review = true;
            reasons.add("Tree class");
          }
          if (
            !inRing(p, field) ||
            (headland + width / 2 > 0 && edgeDistance(p, field) < headland + width / 2)
          ) {
            block = true;
            reasons.add("Field edge");
          }
          for (const hazard of local) {
            const within = !hazard.axis && contains(p, hazard.rings);
            const near =
              hazard.blocked &&
              hazard.rings.some((r) =>
                hazard.axis
                  ? edgeDistance(p, r, false) <= Math.max(span / 2, width / 2)
                  : width > 0 && edgeDistance(p, r) < width / 2,
              );
            if (!within && !near) continue;
            if (hazard.reason === "Water" && within) wet = true;
            reasons.add(hazard.reason);
            if (hazard.blocked) block = true;
            else review = true;
          }
          if (wet) res.water += span;
          if (block) res.blocked += span;
          if (review && !block) res.review += span;
          append(block ? res.issues : res.clear, lerp(a, b, from), lerp(a, b, to));
        }
      }
    }
    if (res.hits.length) reasons.add("Flow path");
    res.reasons = [...reasons];
    res.hits.sort((a, b) => b.acres - a.acres);
    return res;
  };
  const results = items.map(screen);
  const guides = results.slice(plan.keylines.length, plan.keylines.length + plan.guides.length);
  const total = (k: "blocked" | "length" | "water" | "review") => guides.reduce((s, r) => s + r[k], 0);
  const checks = [
    ...results.flatMap((r) => r.hits),
    ...e.cover.roads.flatMap((r) => findHits(r.points, search, r.name || "Road")),
  ].sort((a, b) => b.acres - a.acres);
  return {
    results,
    checks,
    blocked: total("blocked"),
    review: total("review"),
    water: total("water"),
    length: total("length"),
  };
}
export type Assessment = ReturnType<typeof evaluate>;
export function coverage(classes: Grid | undefined, boundary: Ring) {
  const counts = new Map<number, number>();
  let total = 0;
  if (classes) {
    const { left, top, width, height, columns, rows, values } = classes;
    // Bound summary samples on large fields. Never classify a missing pixel as grass.
    const jump = Math.max(1, Math.ceil(Math.sqrt(values.length / 65536)));
    for (let j = 0; j < rows; j += jump)
      for (let i = 0; i < columns; i += jump) {
        const p: XY = [left + ((i + 0.5) * width) / columns, top + ((j + 0.5) * height) / rows];
        if (!inRing(p, boundary)) continue;
        const v = values[i + columns * j] || 0;
        counts.set(v, 1 + (counts.get(v) || 0));
        total++;
      }
  }
  return Array.from(counts, ([code, n]) => ({
    code,
    pct: (n * 100) / total,
  })).sort((a, b) => b.pct - a.pct);
}
