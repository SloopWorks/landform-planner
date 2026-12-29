import clipping from "polygon-clipping";
import { area, bounds, inRing } from "./model.ts";
import { fieldMask } from "./imagery-window.ts";
import { imagerySession } from "./imagery-session.ts";
import type { AtlasGrid } from "../shared/providers/atlas-contract.ts";
import type { AtlasState } from "./atlas.ts";
import type { Ring, XY } from "./types.ts";
import type { ViewState } from "./view.ts";

interface Region {
  box: number[];
  rings: Ring[];
  area: number;
}

interface Selection {
  size: number;
  preview: boolean;
  fixed?: Region;
  draft?: Region;
  center?: XY;
  error?: string;
}

// Like registration proof, an area belongs to the interactive view only.
// A copy sent to print, a project or an offline study gets no such selection.
const selections = new WeakMap<AtlasState, Selection>();

export const resetArea = (a: AtlasState) => selections.delete(a);
export const areaBox = (a: AtlasState) => selections.get(a)?.fixed?.box;
export const areaSelection = (a: AtlasState) => selections.get(a);

export function defaultSize(v: ViewState) {
  const { width, height } = bounds(v.site.boundary);
  const factor = v.u.factor("ft");
  return Math.max(1, Math.round((Math.min(width, height) * factor) / 3)) / factor;
}

export function previewArea(v: ViewState, size = defaultSize(v)) {
  const { atlas: a } = v;
  selections.set(a, { size, preview: true, fixed: selections.get(a)?.fixed });
}

function square(boundary: Ring, [x, y]: XY, size: number): Region | undefined {
  if (!Number.isFinite(size) || size <= 0) return;
  const radius = size / 2;
  const box = [x - radius, y - radius, x + radius, y + radius];
  const [l, t, r, b] = box;
  if (!box.every(Number.isFinite)) return;
  try {
    const parts = clipping.intersection(
      [boundary],
      [
        [
          [l, t],
          [r, t],
          [r, b],
          [l, b],
        ],
      ],
    );
    const sum = parts.reduce(
      (s, [outer, ...holes]) => s + area(outer) - holes.reduce((n, hole) => n + area(hole), 0),
      0,
    );
    if (Number.isFinite(sum) && sum > 0) return { box, rings: parts.flat(), area: sum };
  } catch {
    // An unsupported intersection leaves the previously applied area intact.
  }
  return undefined;
}

export function comparisonArea({ atlas, probe, site }: ViewState) {
  const selection = selections.get(atlas);
  if (!selection?.preview) return selection?.fixed;
  const { size, center } = selection;
  if (center && center[0] === probe[0] && center[1] === probe[1]) return selection.draft;
  selection.center = [...probe];
  selection.error = undefined;
  selection.draft = square(site.boundary, probe, size);
  return selection.draft;
}

// The analytical grids can cover a smaller extent than the aerial dataset.
// Test the same center convention used by compareMaps on their own frame.
function hasCenters(v: ViewState, box: number[], grid?: AtlasGrid) {
  if (!grid) {
    const session = imagerySession(v.site.dataset);
    return !!session && fieldMask(v.site, session.grid, box).includes(1);
  }
  const { columns, rows, width, height, top, left } = grid;
  for (let j = 0; j < rows; j++) {
    const y = top + ((j + 0.5) * height) / rows;
    if (y < box[1] || y >= box[3]) continue;
    for (let i = 0; i < columns; i++) {
      const x = left + ((i + 0.5) * width) / columns;
      if (x >= box[0] && x < box[2] && inRing([x, y], v.site.boundary)) return true;
    }
  }
  return false;
}

export function useArea(v: ViewState, grid?: AtlasGrid) {
  const selection = selections.get(v.atlas);
  if (!selection?.preview) return false;
  const draft = comparisonArea(v);
  if (!draft || !hasCenters(v, draft.box, grid)) {
    selection.error = draft
      ? "No sample centers here. Try a larger area."
      : "Choose a positive size and a point inside the study.";
    return false;
  }
  selection.fixed = draft;
  selection.preview = false;
  selection.error = undefined;
  return true;
}
