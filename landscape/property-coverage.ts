import type { Site } from "./model.ts";
import type { Sample } from "./ar-math.ts";
import type { Placement } from "./gaussian-placement.ts";
import { metresPerFoot } from "./property-frame.ts";
import { coverage, crop } from "./study-table.ts";

// A bounded plan view of elevation support. Ground validity comes from the
// study sampler, never from the splat renderer or an upscaled display texture.
export function groundCoverage(site: Site, sample: Sample) {
  const b = crop(site);
  const step = Math.max(b.width, b.height) / 192;
  const columns = Math.max(1, Math.round(b.width / step));
  const rows = Math.max(1, Math.round(b.height / step));
  const mask = coverage(site, { ...b, columns, rows });
  const pixels = new Uint8Array(columns * rows);
  let known = 0,
    unknown = 0;
  for (let j = 0; j < rows; j++) {
    const y = b.top + (b.height * (j + 0.5)) / rows;
    for (let i = 0; i < columns; i++) {
      const x = b.left + (b.width * (i + 0.5)) / columns;
      if (!mask.contains(x, y)) continue;
      const valid = Number.isFinite(sample(x, y)?.[2]);
      pixels[i + j * columns] = valid ? 1 : 2;
      if (valid) known++;
      else unknown++;
    }
  }
  return { ...b, columns, rows, pixels, known, unknown };
}

export function showGroundCoverage(host: HTMLElement, site: Site, sample: Sample, placement?: Placement) {
  if (host.childElementCount || !site.dataset || site.boundary.length < 3) return;
  const g = groundCoverage(site, sample);
  if (!g.known && !g.unknown) return;
  const canvas = document.createElement("canvas");
  canvas.width = g.columns;
  canvas.height = g.rows;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const image = ctx.createImageData(g.columns, g.rows);
  const colors = [
    [0, 0, 0, 0],
    [34, 99, 89, 255],
    [239, 194, 122, 255],
  ];
  for (let i = 0; i < g.pixels.length; i++) image.data.set(colors[g.pixels[i]], 4 * i);
  ctx.putImageData(image, 0, 0);
  if (placement) {
    const k = metresPerFoot(site.dataset);
    ctx.beginPath();
    for (const [e, s] of placement.hullESm)
      ctx.lineTo(((e / k - g.left) / g.width) * g.columns, ((s / k - g.top) / g.height) * g.rows);
    ctx.closePath();
    ctx.strokeStyle = "white";
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  const label = document.createElement("figcaption");
  const missing = g.unknown
    ? g.unknown.toLocaleString() +
      " of " +
      (g.known + g.unknown).toLocaleString() +
      " samples lack elevation."
    : "No gaps at this preview resolution.";
  label.textContent =
    "Grid north up. Green shows sampled terrain and amber shows gaps. " +
    missing +
    (placement ? " White outlines survey control. Camera coverage can be smaller." : "");
  canvas.setAttribute("aria-label", "Terrain coverage preview");
  host.append(canvas, label);
}
