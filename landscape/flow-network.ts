import type { FlowLink } from "./analysis.ts";
import type { XY } from "./types.ts";

export interface FlowPath {
  /** Ordered upstream to downstream. Every step is one modeled link. */
  points: XY[];
  /** Signed distance to the visible outlet in feet. Add distance along the path. */
  start: number;
  /** Relative stroke weight from the largest contributing area on this reach. */
  width: number;
  acres: number;
  partial: boolean;
}

export interface FlowNetwork {
  paths: FlowPath[];
  /** Total length of the unique visible links, in feet. */
  length: number;
  maxAcres: number;
}

interface Vertex {
  point: XY;
  upstream: Vertex[];
  /** One modeled receiver. Undefined at outlets, null for conflicting directions. */
  next?: Vertex | null;
  distance: number;
  length: number;
  acres: number;
  partial: boolean;
}

function beginsReach(v: Vertex) {
  return v.upstream.length !== 1 || v.upstream[0].partial !== v.partial;
}

/**
 * Both field routing and the landscape grid supply one downstream receiver
 * per source. Join only exact endpoints: clipped gaps, nearby channels and
 * lines crossing between nodes must stay separate. No routing is inferred.
 */
export function buildFlowNetwork(links: readonly FlowLink[]): FlowNetwork {
  const columns = new Map<number, Map<number, Vertex>>();
  const vertices: Vertex[] = [];
  function vertex([x, y]: XY) {
    let column = columns.get(x);
    if (!column) columns.set(x, (column = new Map()));
    let v = column.get(y);
    if (!v) {
      v = { point: [x, y], upstream: [], distance: 0, length: 0, acres: 0, partial: false };
      column.set(y, v);
      vertices.push(v);
    }
    return v;
  }

  for (const { a, b, acres, partial } of links) {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!Number.isFinite(length) || !length || !Number.isFinite(acres) || acres < 0) continue;
    const from = vertex(a);
    const to = vertex(b);
    // Never choose between contradictory outflows based on input order.
    if (from.next !== undefined && from.next !== to) {
      from.next = null;
      continue;
    }
    from.next = to;
    from.length = length;
    from.acres = Math.max(from.acres, acres);
    from.partial ||= partial;
  }

  // Walk upstream once from each outlet. This gives every tributary the
  // same phase at a junction, including branches of unequal length. A cycle
  // has no reachable outlet and is omitted. No recursion on long channels.
  const queue: Vertex[] = [];
  for (const v of vertices) {
    if (v.next) v.next.upstream.push(v);
    else queue.push(v);
  }
  let maxAcres = 0;
  for (let i = 0; i < queue.length; i++) {
    const v = queue[i];
    for (const source of v.upstream) {
      source.distance = v.distance - source.length;
      maxAcres = Math.max(maxAcres, source.acres);
      queue.push(source);
    }
  }

  const paths: FlowPath[] = [];
  const scale = Math.log1p(maxAcres) || 1;
  for (const head of queue) {
    if (!head.next || !beginsReach(head)) continue;
    const points: XY[] = [head.point];
    let v = head;
    let area = 0;
    // Each link belongs to one reach. Keep bends and exact clip vertices.
    while (v.next) {
      area = Math.max(area, v.acres);
      v = v.next;
      points.push(v.point);
      if (beginsReach(v)) break;
    }
    paths.push({
      points,
      start: head.distance,
      width: Math.log1p(area) / scale,
      acres: area,
      partial: head.partial,
    });
  }
  // Paint larger channels last. Stable tie breaks also make the output
  // independent of the order in which the model emitted links.
  paths.sort(
    (a, b) => a.width - b.width || a.points[0][0] - b.points[0][0] || a.points[0][1] - b.points[0][1],
  );
  let length = 0;
  for (const { points } of paths)
    for (let i = 1; i < points.length; i++)
      length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  return { paths, length, maxAcres };
}
