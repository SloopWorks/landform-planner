import { clipRoad } from "./cover-vectors.ts";
import { bounds, contains, groundValue, isBlocking, labels } from "./model.ts";
import type { AtlasFeature } from "../shared/providers/atlas-contract.ts";
import type { Grid, ProposedTree, Ring, XY } from "./types.ts";
import type { ViewState } from "./view.ts";

export interface CanopyPlan {
  line: Ring;
  paths: Ring[];
  stage: number;
  placements: number;
  trees: ProposedTree[];
  conflicts: { point: XY; reason: string }[];
  lengthFt: number;
  knownFt: number;
  beforeFt: number;
  afterFt: number;
  gapBeforeFt: number | null;
  gapAfterFt: number | null;
  note: string;
}

const crownFt = 10;
const maxStations = 512;
const distance = ([x, y]: XY, [a, b]: XY) => Math.hypot(x - a, y - b);
const at = ([x, y]: XY, [a, b]: XY, t: number): XY => [x + (a - x) * t, y + (b - y) * t];
function near(p: XY, line: Ring, limit: number, closed = true) {
  for (let i = closed ? 0 : 1, j = closed ? line.length - 1 : 0; i < line.length; j = i++) {
    const a = line[j],
      b = line[i],
      dx = b[0] - a[0],
      dy = b[1] - a[1];
    const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1);
    if (distance(p, at(a, b, Math.max(0, Math.min(1, t)))) < limit) return true;
  }
  return false;
}

function screens(v: ViewState, extra: AtlasFeature[]) {
  const { cover } = v.data;
  const masks: { box: ReturnType<typeof bounds>; rings: Ring[]; reason: string; axis: boolean }[] = [];
  function add(rings: Ring[], reason: string, axis = false) {
    if (rings[0]?.length) masks.push({ box: bounds(rings[0]), rings, reason, axis });
  }
  for (const b of cover.buildings) add(b.rings, "Building");
  for (const r of cover.roads) add([r.points], "Road axis", true);
  for (const rings of cover.parking ?? []) add(rings, "Parking");
  for (const rings of cover.water ?? []) add(rings, "Water");
  for (const f of extra) if (f.kind === "polygon") add(f.paths, "Mapped wetland or water");
  for (const patch of v.edits.patches.concat(v.data.examples)) {
    if (isBlocking(patch.kind)) add([patch.ring], labels[patch.kind]);
  }
  return (p: XY) => {
    const [x, y] = p;
    if (near(p, v.site.boundary, crownFt)) return "Study edge";
    for (const { box: b, rings, reason, axis } of masks) {
      const radius = axis ? crownFt + 10 : crownFt;
      if (
        x + radius < b.left ||
        y + radius < b.top ||
        x - radius > b.left + b.width ||
        y - radius > b.top + b.height
      )
        continue;
      if ((!axis && contains(p, rings)) || rings.some((r) => near(p, r, radius, !axis))) return reason;
    }
    const world = groundValue(cover.classes, x, y);
    if (world === 50) return "Built-up cell";
    if (world === 80 || world === 90 || world === 95) return "Water or wetland cell";
    if (!Number.isFinite(v.ground(x, y, v.site.dataset))) return "Missing ground";
    return null;
  };
}

// Step by exact arclength across vertices. Center the row so unused length is
// shared between both ends. Spacing is a design choice, independent of growth.
function stations(paths: Ring[], spacing: number) {
  const points: Ring = [];
  let length = 0;
  for (const path of paths) {
    const span = path.slice(1).reduce((n, p, i) => n + distance(p, path[i]), 0);
    length += span;
    const count = Math.max(1, Math.floor(span / spacing));
    if (points.length + count > maxStations) return null;
    let d = (span - spacing * (count - 1)) / 2;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1],
        b = path[i],
        len = distance(a, b);
      if (!len) continue;
      while (d <= len) {
        points.push(at(a, b, d / len));
        d += spacing;
      }
      d -= len;
    }
  }
  return { points, length };
}

interface Cut {
  t: number;
  delta: number;
}
function gridCuts(events: Cut[], start: number, end: number, origin: number, extent: number, n: number) {
  if (end === start) return;
  const from = ((start - origin) * n) / extent,
    to = ((end - origin) * n) / extent;
  for (
    let k = Math.max(0, Math.ceil(Math.min(from, to)));
    k <= Math.min(n, Math.floor(Math.max(from, to)));
    k++
  ) {
    const t = (k - from) / (to - from);
    if (t > 0 && t < 1) events.push({ t, delta: 0 });
  }
}

// Intersect the drawn line with exact cell edges and the proposed circular
// crown footprints. Sweep the union, so overlapping crowns never add coverage
// twice. Break both gaps at unknown samples and where the line leaves the site.
function compare(plan: CanopyPlan, grid: Grid, threshold: number) {
  let beforeGap = 0,
    afterGap = 0;
  for (const path of plan.paths) {
    beforeGap = afterGap = 0;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1],
        b = path[i],
        length = distance(a, b);
      if (!length) continue;
      const events: Cut[] = [
        { t: 0, delta: 0 },
        { t: 1, delta: 0 },
      ];
      gridCuts(events, a[0], b[0], grid.left, grid.width, grid.columns);
      gridCuts(events, a[1], b[1], grid.top, grid.height, grid.rows);
      const dx = (b[0] - a[0]) / length,
        dy = (b[1] - a[1]) / length;
      for (const { point, radiusFt } of plan.trees) {
        const x = point[0] - a[0],
          y = point[1] - a[1];
        const along = dx * x + dy * y,
          cross = dx * y - dy * x;
        if (Math.abs(cross) >= radiusFt) continue;
        const half = Math.sqrt(radiusFt ** 2 - cross ** 2);
        const from = Math.max(0, (along - half) / length),
          to = Math.min(1, (along + half) / length);
        if (to > from) events.push({ t: from, delta: 1 }, { t: to, delta: -1 });
      }
      events.sort((a, b) => a.t - b.t);
      let overlap = 0;
      for (let j = 1; j < events.length; j++) {
        const { t: from, delta } = events[j - 1],
          to = events[j].t;
        overlap += delta;
        if (to <= from) continue;
        const h = groundValue(grid, ...at(a, b, (from + to) / 2));
        if (h === null || h < 0) {
          beforeGap = afterGap = 0;
          continue;
        }
        const len = length * (to - from);
        plan.knownFt += len;
        if (h >= threshold) {
          plan.beforeFt += len;
          beforeGap = 0;
        } else beforeGap += len;
        if (h >= threshold || overlap > 0) {
          plan.afterFt += len;
          afterGap = 0;
        } else afterGap += len;
        plan.gapBeforeFt = Math.max(plan.gapBeforeFt ?? 0, beforeGap);
        plan.gapAfterFt = Math.max(plan.gapAfterFt ?? 0, afterGap);
      }
    }
  }
}

export function canopyPlan(
  v: ViewState,
  line: Ring,
  stage: number,
  spacingFt = 18,
  extra: AtlasFeature[] = [],
): CanopyPlan {
  const plan: CanopyPlan = {
    line,
    stage,
    paths: [],
    placements: 0,
    trees: [],
    conflicts: [],
    lengthFt: 0,
    knownFt: 0,
    beforeFt: 0,
    afterFt: 0,
    gapBeforeFt: null,
    gapAfterFt: null,
    note: "Draw a line inside the study to compare canopy gaps.",
  };
  if (line.length < 2) return plan;
  if (
    ![0, 1, 2].includes(stage) ||
    !Number.isFinite(spacingFt) ||
    spacingFt <= 0 ||
    line.length > 256 ||
    line.some((p) => !p.every(Number.isFinite))
  ) {
    plan.note = "Use a positive spacing, a valid stage and a line of up to 256 vertices.";
    return plan;
  }
  plan.paths = clipRoad(line, [v.site.boundary]);
  if (!plan.paths.length) return plan;
  const row = stations(plan.paths, spacingFt);
  if (!row) {
    plan.note = "Shorten this line or increase spacing to stay within 512 planting positions.";
    return plan;
  }
  plan.lengthFt = row.length;
  const grid = v.maps.chm ? v.data.cover.canopy : (v.data.lidar ?? v.data.cover.canopy);
  if (!grid) {
    plan.note = "Canopy height is unavailable. Verify the row in the field before comparing gaps.";
    return plan;
  }
  const threshold = grid === v.data.lidar ? 10 : 5 / 0.3048;
  const blocked = screens(v, extra);
  const accepted: Ring = [];
  for (const point of row.points) {
    const h = groundValue(grid, ...point);
    const reason =
      blocked(point) ??
      (h === null || h < 0
        ? "Unknown canopy"
        : h >= threshold
          ? "Existing canopy"
          : accepted.some((p) => distance(p, point) < spacingFt * 0.75)
            ? "Overlapping spacing"
            : null);
    if (reason) plan.conflicts.push({ point, reason });
    else accepted.push(point);
  }
  plan.placements = accepted.length;
  const radiusFt = stage === 1 ? 3 : crownFt;
  if (stage > 0) plan.trees = accepted.map((point) => ({ point, heightFt: stage === 1 ? 8 : 26, radiusFt }));
  compare(plan, grid, threshold);
  const fmt = (n: number) => v.u.format(n, "ft", 1);
  plan.note =
    (grid === v.data.lidar ? "LiDAR" : "Modeled canopy") +
    " ≥ " +
    fmt(threshold) +
    ". " +
    (stage === 0 ? "Existing cover only. " : "Proposed crowns " + fmt(2 * radiusFt) + " wide. ") +
    (plan.knownFt + 0.01 < plan.lengthFt ? "Unmeasured stretches break gaps. " : "") +
    "Check clearances on foot. Cover alone cannot establish wildlife use.";
  return plan;
}

export function paintCanopy(ctx: CanvasRenderingContext2D, plan: CanopyPlan, step: number, flat = true) {
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  for (const path of plan.paths) {
    ctx.moveTo(...path[0]);
    for (let i = 1; i < path.length; i++) ctx.lineTo(...path[i]);
  }
  ctx.strokeStyle = "#133931";
  ctx.lineWidth = step * 4;
  ctx.stroke();
  ctx.setLineDash([step * 6, step * 4]);
  ctx.lineWidth = step * 2;
  ctx.strokeStyle = "#ffebae";
  ctx.stroke();
  ctx.setLineDash([]);
  if (plan.line.length === 1) {
    ctx.beginPath();
    ctx.arc(...plan.line[0], step * 5, 0, Math.PI * 2);
    ctx.fillStyle = "#ffebae";
    ctx.fill();
  }
  if (flat)
    for (const {
      point: [x, y],
      radiusFt: r,
    } of plan.trees) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = "#5cdccc";
      ctx.fill();
      ctx.strokeStyle = "#114941";
      ctx.lineWidth = step;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x - r * 0.2, y - r * 0.2, r * 0.51, 0, Math.PI * 2);
      ctx.fillStyle = "#caffcb";
      ctx.fill();
    }
  if (plan.stage)
    for (const {
      point: [x, y],
    } of plan.conflicts) {
      const s = step * 2.7;
      ctx.beginPath();
      ctx.moveTo(x - s, y - s);
      ctx.lineTo(x + s, y + s);
      ctx.moveTo(x - s, y + s);
      ctx.lineTo(x + s, y - s);
      ctx.strokeStyle = "#6a3020";
      ctx.lineWidth = step * 3;
      ctx.stroke();
      ctx.strokeStyle = "#ffbc7a";
      ctx.lineWidth = step * 1.6;
      ctx.stroke();
    }
  ctx.restore();
}
