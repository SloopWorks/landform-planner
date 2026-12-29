import { contributingCells, type FlowLink, type Water } from "./analysis.ts";
import { buildFlowNetwork } from "./flow-network.ts";
import type { XY } from "./types.ts";

export interface FlowTrace {
  /** Visible route from the snapped point to the last connected link. */
  points: XY[];
  distances: number[];
  heights: (number | null)[];
  /** Each outgoing link's contributing area. Repeat the last value at the
   * visible end because its receiver's contributing area is unknown. */
  areas: number[];
  /** Horizontal probe-to-route distance, in study feet. */
  offset: number;
  acres: number;
  endAcres: number;
  partial: boolean;
  upstream: FlowLink[];
  downstream: FlowLink[];
  /** Padded cell centers, including those below the visibility threshold.
   * Clip these for display only. Empty for links without a source grid. */
  cells: XY[];
  endCells: XY[];
}

const key = (p: XY) => p.join(",");
const length = (a: XY, b: XY) => Math.hypot(b[0] - a[0], b[1] - a[1]);

// Use the animation's validated network for direction, exact joins, cycles
// and conflicting receivers. Retain individual links for area and basin lookup.
function index(links: FlowLink[]) {
  const sources = new Map<string, FlowLink>();
  for (const link of links) {
    const d = length(link.a, link.b);
    if (!Number.isFinite(d) || !d || !Number.isFinite(link.acres) || link.acres < 0) continue;
    const id = key(link.a);
    if ((sources.get(id)?.acres ?? -1) < link.acres) sources.set(id, link);
  }
  const outgoing = new Map<string, FlowLink>();
  const feeders = new Map<string, FlowLink[]>();
  let longest: FlowLink | undefined;
  let distance = 0;
  for (const path of buildFlowNetwork(links).paths) {
    for (let i = 0; i < path.points.length - 1; i++) {
      const id = key(path.points[i]);
      const source = sources.get(id)!;
      const link = source.partial === path.partial ? source : { ...source, partial: path.partial };
      outgoing.set(id, link);
      const to = key(link.b);
      const incoming = feeders.get(to);
      if (incoming) incoming.push(link);
      else feeders.set(to, [link]);
      if (!i && -path.start > distance) {
        longest = link;
        distance = -path.start;
      }
    }
  }
  return { outgoing, feeders, longest };
}

const networks = new WeakMap<FlowLink[], ReturnType<typeof index>>();

function snap(graph: ReturnType<typeof index>, probe: XY | "longest") {
  if (probe === "longest") {
    if (graph.longest) return { link: graph.longest, point: graph.longest.a, offset: 0, t: 0 };
    return;
  }
  if (!probe.every(Number.isFinite)) return;
  let best: { link: FlowLink; point: XY; offset: number; t: number } | undefined;
  for (const link of graph.outgoing.values()) {
    const { a, b } = link;
    const dx = b[0] - a[0],
      dy = b[1] - a[1];
    const t = Math.max(
      0,
      Math.min(1, ((probe[0] - a[0]) * dx + (probe[1] - a[1]) * dy) / (dx * dx + dy * dy)),
    );
    const point: XY = t === 0 ? a : t === 1 ? b : [a[0] + dx * t, a[1] + dy * t];
    const offset = length(probe, point);
    // At a confluence use the link *leaving* the vertex. Break any
    // remaining ties by area and then stable network order.
    if (
      !best ||
      offset < best.offset ||
      (offset === best.offset &&
        ((t === 0 && best.t !== 0) || ((t === 0) === (best.t === 0) && link.acres > best.link.acres)))
    )
      best = { link, point, offset, t };
  }
  return best;
}

export function traceFlow(
  water: Water,
  probe: XY | "longest",
  ground: (x: number, y: number) => number,
): FlowTrace | undefined {
  let graph = networks.get(water.links);
  if (!graph) networks.set(water.links, (graph = index(water.links)));
  const start = snap(graph, probe);
  if (!start) return;
  const { link, point, offset, t } = start;
  const upstream: FlowLink[] = [];
  if (t > 0) upstream.push(t === 1 ? link : { ...link, b: point });
  const stack = [link.a];
  while (stack.length) {
    const p = stack.pop()!;
    for (const feeder of graph.feeders.get(key(p)) ?? []) {
      upstream.push(feeder);
      stack.push(feeder.a);
    }
  }
  const downstream: FlowLink[] = [];
  const points = [point],
    distances = [0],
    areas: number[] = [];
  let end = link;
  for (let current: FlowLink | undefined = link; current; current = graph.outgoing.get(key(current.b))) {
    end = current;
    if (current === link && t === 1) continue;
    const segment = current === link && t > 0 ? { ...link, a: point } : current;
    downstream.push(segment);
    points.push(segment.b);
    distances.push(distances.at(-1)! + length(segment.a, segment.b));
    areas.push(segment.acres);
  }
  areas.push(end.acres);
  const heights = points.map((p) => {
    const z = ground(...p);
    return Number.isFinite(z) ? z : null;
  });
  const cells = contributingCells(water, link);
  return {
    points,
    distances,
    heights,
    areas,
    offset,
    acres: link.acres,
    endAcres: end.acres,
    partial: link.partial || upstream.some((l) => l.partial) || downstream.some((l) => l.partial),
    upstream,
    downstream,
    cells,
    endCells: end === link ? cells : contributingCells(water, end),
  };
}
