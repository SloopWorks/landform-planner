import type { Fusion } from "./fusion.ts";
import { coverColors } from "./model.ts";
import type { XY } from "./types.ts";
import type { OnlineResult } from "./vision.ts";

// Keep an unmarked, masked copy at analysis spacing. Save it with the local
// study so a field team can compare a focused result even without a network.
export function maskedPixels(fusion: Fusion) {
  const rgba = new Uint8Array(fusion.valid.length * 4);
  for (let i = 0; i < fusion.valid.length; i++)
    if (fusion.valid[i]) {
      const offset = 4 * i;
      rgba[offset] = fusion.rgba[offset];
      rgba[offset + 1] = fusion.rgba[offset + 1];
      rgba[offset + 2] = fusion.rgba[offset + 2];
      rgba[offset + 3] = 255;
    }
  return rgba;
}
const palette = Object.fromEntries(
  Object.entries(coverColors).map(([k, hex]) => [
    k,
    [1, 3, 5].map((j) => parseInt(hex.slice(j, j + 2), 16)),
  ]),
);
export function inspectPixels(canvas: HTMLCanvasElement, review: OnlineResult, probe: XY) {
  const g = review.refined.classes;
  const i = Math.floor(((probe[0] - g.left) * g.columns) / g.width);
  const j = Math.floor(((probe[1] - g.top) * g.rows) / g.height);
  if (i < 0 || j < 0 || i >= g.columns || j >= g.rows) {
    canvas.hidden = true;
    return;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  // One source pixel per canvas pixel, no generated detail. The second panel
  // uses the same source where the local classifier abstained.
  const w = 151,
    h = 101,
    gap = 6;
  canvas.width = w * 2 + gap;
  canvas.height = h;
  const image = ctx.createImageData(canvas.width, h);
  for (let y = 0; y < h; y++) {
    const row = j + y - 50;
    if (row < 0 || row >= g.rows) continue;
    for (let x = 0; x < w; x++) {
      const col = i + x - 75;
      if (col < 0 || col >= g.columns) continue;
      const k = row * g.columns + col;
      if (!review.rgba[4 * k + 3]) continue;
      const start = (y * canvas.width + x) * 4;
      const c = palette[g.values[k]];
      for (let a = 0; a < 3; a++) {
        const s = review.rgba[4 * k + a];
        image.data[start + a] = s;
        image.data[start + 4 * (w + gap) + a] = c ? Math.round(0.76 * c[a] + 0.24 * s) : s;
      }
      image.data[start + 3] = image.data[start + 4 * (w + gap) + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  for (const x of [75.5, 75.5 + w + gap]) {
    ctx.beginPath();
    ctx.arc(x, 50.5, 6, 0, 2 * Math.PI);
    ctx.strokeStyle = "#142e24";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

const textures = new WeakMap<OnlineResult, { raw: boolean; pixels: Uint8Array }>();
// Keep the latest combination only. Categorical colors use nearest-neighbor
// sampling in the terrain shader. Unknown cells show the original source.
export function reviewTexture(result: OnlineResult, raw: boolean, predictions: boolean) {
  const grid = result.refined.classes;
  if (!predictions) return raw ? { grid, pixels: result.rgba } : undefined;
  const cached = textures.get(result);
  if (cached?.raw === raw) return { grid, pixels: cached.pixels };
  const pixels = raw ? result.rgba.slice() : new Uint8Array(grid.values.length * 4);
  for (let i = 0; i < grid.values.length; i++) {
    const c = palette[grid.values[i]];
    if (!c || !result.rgba[i * 4 + 3]) continue;
    for (let a = 0; a < 3; a++)
      pixels[i * 4 + a] = raw ? Math.round(0.76 * c[a] + 0.24 * pixels[i * 4 + a]) : c[a];
    pixels[i * 4 + 3] = raw ? 255 : 208;
  }
  textures.set(result, { raw, pixels });
  return { grid, pixels };
}
