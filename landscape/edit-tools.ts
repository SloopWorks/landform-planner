import type { Annotation, Point, Room } from "../shared/project.ts";
import type { Ring, XY } from "./types.ts";
import { coveredStroke } from "./workspace-paint.ts";

// The tool defines how to collect a draft. The contract only carries the
// reviewed, sampled geometry, never a client command or pointer events.
export const editTools = {
  pin: {
    title: "Flag",
    hint: "Pick a spot on covered ground.",
    kind: "point",
    icon: "M5 22V3m0 1c5-5 9 4 15-1v10c-6 5-10-4-15 1",
  },
  line: {
    title: "Line",
    hint: "Place vertices. Drag any vertex to adjust the line.",
    kind: "path",
    icon: "M5 17 10 7m4 0 5 8M2 17h4v4H2zM10 3h4v4h-4zM18 15h4v4h-4z",
  },
  paint: {
    title: "Freehand",
    hint: "Drag to sketch a path. Drag again to replace it.",
    kind: "stroke",
    icon: "M2 16C8 0 17 3 10 11S6 26 22 9",
  },
  circle: {
    title: "Circle",
    hint: "Choose the center and one point on the edge.",
    kind: "shape",
    icon: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 12h9M12 11v2",
  },
  rectangle: {
    title: "Rectangle",
    hint: "Place two opposite corners. Drag to adjust.",
    kind: "shape",
    icon: "M3 8v11h13M8 5h13v10M3 3h5v5H3zM16 15h5v5h-5z",
  },
  grade: {
    title: "Grade",
    hint: "Drag back and forth. Repeated passes add up.",
    kind: "surface",
    icon: "M2 18q5-8 11-3t9-2M2 22q5-8 11-3t9-2M12 11V2m-4 4 4-4 4 4",
  },
} as const;
export type EditTool = keyof typeof editTools;

export function outline(tool: EditTool, controls: XY[]): XY[] {
  if (controls.length !== 2) return controls;
  const [a, b] = controls;
  if (tool === "rectangle") return [a, [b[0], a[1]], b, [a[0], b[1]], a];
  if (tool !== "circle") return controls;
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  const ring: XY[] = Array.from({ length: 64 }, (_, i) => {
    const t = (i * Math.PI) / 32;
    return [a[0] + dx * Math.cos(t) - dy * Math.sin(t), a[1] + dx * Math.sin(t) + dy * Math.cos(t)];
  });
  ring.push(ring[0]);
  return ring;
}

export function sampleDrawing(
  tool: EditTool,
  controls: XY[],
  site: { boundary: Ring; dataset?: { spacing: number } },
  sample: (p: XY) => Point | undefined,
): Point[] | undefined {
  const kind = editTools[tool].kind;
  if (
    !controls.length ||
    controls.length > 256 ||
    (kind === "point" ? controls.length !== 1 : controls.length < 2) ||
    (kind === "shape" && controls.length !== 2)
  )
    return;
  const points: Point[] = [];
  const path = outline(tool, controls);
  for (const [i, xy] of path.entries()) {
    const p = sample(xy);
    if (!p || !p.every(Number.isFinite)) return;
    if (
      i &&
      (!coveredStroke(path[i - 1], xy, site, sample) ||
        Math.hypot(xy[0] - path[i - 1][0], xy[1] - path[i - 1][1]) < 1e-6)
    )
      return;
    points.push(p);
  }
  return points;
}

export const layerKey = (a: Annotation) => a.layerId ?? "";
export function visibleMarks(room: Room, hidden: Set<string>) {
  const allowed = new Set(["", ...(room.layers ?? []).map((l) => l.id)]);
  return room.annotations.filter((a) => allowed.has(layerKey(a)) && !hidden.has(layerKey(a)));
}

// A click hits the actual stroke, including the middle of long segments.
// Resolve ties in paint order, including overlapping flags.
export function hitMark(marks: Annotation[], [x, y]: XY, tolerance: number) {
  let hit: Annotation | undefined;
  let limit = tolerance ** 2;
  for (const mark of marks) {
    const path = mark.points;
    for (let i = 0; i < path.length; i++) {
      const [ax, ay] = path[i],
        [bx, by] = path[i + 1] ?? path[i];
      const dx = bx - ax,
        dy = by - ay;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      const squared = (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2;
      if (squared <= limit) {
        limit = squared;
        hit = mark;
      }
    }
  }
  return hit;
}

export function dimensions(points: Point[]) {
  let area = 0,
    length = 0;
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i - 1],
      [u, v] = points[i];
    length += Math.hypot(u - x, v - y);
    area += x * v - y * u;
  }
  const [x, y] = points[0],
    [u, v] = points.at(-1)!;
  return { length, area: x === u && y === v ? Math.abs(area) / 2 : 0 };
}
