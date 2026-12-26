import { contains, imageNames, groundValue, inRing } from "./model.ts";
import type { Evidence, Edits } from "./model.ts";
import type { Water } from "./analysis.ts";
import type { Grid, XY } from "./types.ts";

/** Cross-check a prediction without reclassifying the observations it learned from. */
export function reviewPoint(e: Evidence, edits: Edits, water: Water, p: XY, result = e.inference) {
  if (!result) return;
  const code = groundValue(result.classes, ...p) || 0;
  const agreement = groundValue(result.agreement, ...p);
  const source = groundValue(e.cover.classes, ...p);
  const soil = e.soils.units.find((unit) => contains(p, unit.rings));
  const patch = edits.patches
    .slice()
    .reverse()
    .find((a) => inRing(p, a.ring));
  const path = water.links.some(({ a, b }) => {
    const dx = b[0] - a[0],
      dy = b[1] - a[1];
    const t = Math.max(
      0,
      Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)),
    );
    return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t) <= water.step;
  });
  const notes: string[] = [];
  if (patch) notes.push("Your outline here may have supplied a training label.");
  if (source && code && source !== code)
    notes.push("Differs from WorldCover. Check the imagery dates and boundary.");
  if (code === 50)
    notes.push(
      "Check for pavement, roofs and connected drains. A built-up pixel may include permeable ground.",
    );
  else if (code === 80) notes.push("Check the water edge and outlet. Shadows can look like water.");
  else if (code) notes.push("Check ground cover and compaction before estimating infiltration.");
  else notes.push("No reliable image class at this point.");
  if (path)
    notes.push(
      "A modeled flow path lies within one drainage cell. Inspect the direction and any culverts.",
    );
  if (soil?.hsg?.includes("/"))
    notes.push("Check artificial drainage before using the drained soil group.");
  else if (soil?.hsg === "C" || soil?.hsg === "D")
    notes.push("The soil group indicates slower water movement when wet. Verify on site.");
  return {
    code,
    agreement,
    name: imageNames[code] || "Unclassified",
    soil: soil?.hsg || "Unknown",
    drainage: soil?.drainage || "Unknown",
    notes,
  };
}

/** Surface agreement is optional display evidence. Never change the elevation mesh
 * or the canopy used for clearance checks. */
const supported = new WeakMap<Grid, WeakMap<Grid, Grid>>();
export function matchingCrowns(heights: Grid, classes: Grid) {
  let index = supported.get(heights);
  if (!index) {
    index = new WeakMap();
    supported.set(heights, index);
  }
  const cached = index.get(classes);
  if (cached) return cached;
  const values = Float32Array.from(heights.values, (h, i) => {
    if (!(h > 0)) return NaN;
    const x = heights.left + (((i % heights.columns) + 0.5) * heights.width) / heights.columns;
    const y = heights.top + ((Math.floor(i / heights.columns) + 0.5) * heights.height) / heights.rows;
    return groundValue(classes, x, y) === 10 ? h : NaN;
  });
  const masked = { ...heights, values };
  index.set(classes, masked);
  return masked;
}

// A completed review can contain field checks without a usable cover map.
// Results are immutable. Avoid rescanning a full grid whenever the probe moves.
const classified = new WeakMap<Grid, boolean>();
export function canScreenRunoff(model: NonNullable<Evidence["inference"]>) {
  if (model.trainedCodes && !model.trainedCodes.includes(50)) return false;
  const grid = model.classes;
  if (!classified.has(grid))
    classified.set(
      grid,
      grid.values.some((v) => v > 0),
    );
  return classified.get(grid)!;
}

export function crossingModel(e: Evidence, mode: string) {
  const online = e.online?.refined;
  if (mode === "online") return online;
  if (mode === "water" && online && (!e.inference || canScreenRunoff(online))) return online;
  return e.inference;
}

/** Prioritize distinct inspection locations. Adjacent path areas can overlap.
 * These are screening points and never inputs to the hydrology model. */
export function imageCrossings(e: Evidence, w: Water, mode = "ai") {
  const model = crossingModel(e, mode);
  if (!model || !canScreenRunoff(model)) return [];
  const points: { point: XY; acres: number; partial: boolean }[] = [];
  const gap = Math.max(
    4 * w.step,
    (model.classes.width / model.classes.columns) * 2,
    (model.classes.height / model.classes.rows) * 2,
  );
  const ranked = w.links
    .filter((l) => groundValue(model.classes, ...l.a) === 50)
    .sort((a, b) => b.acres - a.acres);
  for (const link of ranked) {
    if (points.every((p) => Math.hypot(p.point[0] - link.a[0], p.point[1] - link.a[1]) > gap))
      points.push({ point: link.a, acres: link.acres, partial: link.partial });
    if (points.length >= 5) break;
  }
  return points;
}
