import { paintedImage } from "./imagery-inspect.ts";
import { imagePasses, imageReview, type ImagePane, type ImageryReview } from "./atlas-imagery.ts";
import { areaSelection, comparisonArea } from "./atlas-imagery-area.ts";
import type { ViewState } from "./view.ts";

type Canvas = CanvasRenderingContext2D;
export const photoInk = {
  gap: "#cbb4ff",
  fallback: "#ffcc58",
  footprint: "#4af5df",
  area: "#fff166",
};

function pattern(c: Canvas, gap: boolean) {
  const tile = document.createElement("canvas");
  tile.width = tile.height = 18;
  const ink = tile.getContext("2d")!;
  if (gap) {
    ink.beginPath();
    ink.moveTo(-3, 3);
    ink.lineTo(3, -3);
    ink.moveTo(-3, 21);
    ink.lineTo(21, -3);
    ink.moveTo(15, 21);
    ink.lineTo(21, 15);
    ink.strokeStyle = "#0e203f";
    ink.lineWidth = 5;
    ink.stroke();
    ink.strokeStyle = photoInk.gap;
    ink.lineWidth = 3;
    ink.stroke();
  } else {
    ink.beginPath();
    ink.arc(9, 9, 4, 0, 2 * Math.PI);
    ink.fillStyle = "#493313";
    ink.fill();
    ink.beginPath();
    ink.arc(9, 9, 3, 0, 2 * Math.PI);
    ink.fillStyle = photoInk.fallback;
    ink.fill();
  }
  return c.createPattern(tile, "repeat")!;
}

// Use the same pixel edges as the registered image. Coalesce horizontal runs.
// No location mask, geometries or extra image planes leave this drawing pass.
function overlays(c: Canvas, state: ImageryReview, { choice }: ImagePane, k: number) {
  const {
    grid: { columns, rows },
    context: { dataset },
  } = state.session;
  const { source, fallback } = choice;
  const dx = dataset.width / columns / k,
    dy = dataset.height / rows / k;
  c.scale(k, k);
  const gap = state.quality && pattern(c, true);
  const substitute = state.quality && pattern(c, false);
  if (gap && substitute) {
    for (let y = 0; y < rows; y++) {
      const offset = y * columns;
      for (let x = 0; x < columns;) {
        const i = offset + x;
        if (source[i] !== 255 && !fallback[i]) {
          x++;
          continue;
        }
        const missing = source[i] === 255;
        const start = x++;
        while (x < columns && (missing ? source[offset + x] === 255 : fallback[offset + x])) x++;
        c.fillStyle = missing ? gap : substitute;
        c.fillRect(start * dx, y * dy, (x - start) * dx, dy);
      }
    }
  }
  if (!state.footprints) return;
  // Bound the path even for a checkerboard of rejected samples.
  let edges = 0;
  c.beginPath();
  function flush() {
    c.strokeStyle = "#113937";
    c.lineWidth = 6;
    c.stroke();
    c.strokeStyle = photoInk.footprint;
    c.lineWidth = 3;
    c.stroke();
    edges = 0;
    c.beginPath();
  }
  const sourceAt = (i: number) => (state.display.visible[i] ? source[i] : 255);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const i = y * columns + x,
        id = sourceAt(i);
      if (id !== (x ? sourceAt(i - 1) : 255)) {
        c.moveTo(x * dx, y * dy);
        c.lineTo(x * dx, (y + 1) * dy);
        edges++;
      }
      if (id !== (y ? sourceAt(i - columns) : 255)) {
        c.moveTo(x * dx, y * dy);
        c.lineTo((x + 1) * dx, y * dy);
        edges++;
      }
      if (id !== 255 && x === columns - 1) {
        c.moveTo((x + 1) * dx, y * dy);
        c.lineTo((x + 1) * dx, (y + 1) * dy);
        edges++;
      }
      if (id !== 255 && y === rows - 1) {
        c.moveTo(x * dx, (y + 1) * dy);
        c.lineTo((x + 1) * dx, (y + 1) * dy);
        edges++;
      }
      if (edges >= 4096) flush();
    }
  }
  if (edges) flush();
}

export function paintImagery(c: Canvas, v: ViewState, k: number) {
  const state = imageReview(v.atlas);
  if (!state?.opacity) return;
  const {
    items,
    grid: { columns, rows },
    context: {
      dataset: { width, height },
    },
  } = state.session;
  for (const { pane, side, split } of imagePasses(v.atlas)) {
    c.save();
    if (side) {
      c.beginPath();
      if (side === "Left") c.rect(0, 0, split, height);
      else c.rect(split, 0, width - split, height);
      c.clip();
    }
    c.imageSmoothingEnabled = false;
    c.globalAlpha = state.opacity / 100;
    pane.canvas ??= paintedImage(items, pane.choice, columns, rows);
    c.drawImage(pane.canvas, 0, 0, width, height);
    if (state.footprints || state.quality) overlays(c, state, pane, k);
    c.restore();
  }
}

export function paintArea(c: Canvas, v: ViewState, k: number) {
  const region = comparisonArea(v);
  if (!region) return;
  c.save();
  if (areaSelection(v.atlas)?.preview) c.setLineDash([20 * k, 14 * k]);
  c.beginPath();
  for (const ring of region.rings) {
    c.moveTo(...ring[0]);
    for (let i = 1; i < ring.length; i++) c.lineTo(...ring[i]);
    c.closePath();
  }
  c.lineWidth = 9 * k;
  c.strokeStyle = "#172a33";
  c.stroke();
  c.lineWidth = 4 * k;
  c.strokeStyle = photoInk.area;
  c.stroke();
  c.restore();
}
