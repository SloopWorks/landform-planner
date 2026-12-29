import type { GaussianView } from "../shared/gaussian.ts";
import { gaussianRenderer } from "./gaussian-gl.ts";
import { imageAsset, readImage } from "./ar-surfaces.ts";
import type { ViewState } from "./view.ts";
import type { Ring, XY } from "./types.ts";
import { inRing } from "./model.ts";
import { camera, landmarkSurvey, type LandmarkFit } from "./landmark-fit.ts";
import { metresPerFoot } from "./property-frame.ts";
import { corners } from "./landmark-vision.ts";

export type Target = { point: XY; source: string; date: string | null; label: string };
export function vintage(value?: string | null) {
  return value && /^\d{4}(-\d\d(-\d\d)?)?$/.test(value) ? value : null;
}
export function referenceLines(v: ViewState) {
  const unit = metresPerFoot(v.site.dataset);
  const targets: Target[] = [];
  const lines: Ring[] = [];
  const seen = new Set<string>();
  let budget = 4096;
  const add = (r: Ring, label: string, source: string, date?: string) => {
    if (!r.length || r.length > budget) return;
    budget -= r.length;
    const line: Ring = [];
    for (const p of r) {
      if (!p.every(Number.isFinite)) continue;
      const point: XY = [p[0] * unit, p[1] * unit];
      line.push(point);
      const key = point.map((n) => n.toFixed(3)).join("/");
      if (seen.has(key) || !inRing(p, v.site.boundary)) continue;
      seen.add(key);
      targets.push({ point, source: source.slice(0, 240), date: vintage(date), label: label.slice(0, 90) });
    }
    if (line.length >= 3) lines.push(line);
  };
  // Atlas polygons can be clipping boundaries, generalized areas, or
  // administrative regions. Only explicit building outlines offer snap points.
  const providers = v.data.cover.sources.filter((s) => /building|footprint|structure/i.test(s.label));
  const provider = providers.length === 1 ? providers[0] : undefined;
  for (const b of v.data.cover.buildings) {
    if (!budget) break;
    if (!b.estimated && b.rings[0])
      add(b.rings[0], b.name || "Building", provider?.label || "Mapped building", provider?.date);
  }
  return { targets, lines };
}

// Clip from recovered camera axes directly. Use the entire calibrated image,
// independent of the viewer crop, orbit, render resolution and device ratio.
export function cameraClip(c: GaussianView["stations"][number]) {
  const [fx, fy, cx, cy, w, h] = c.lens;
  const { right: r, forward: f, up } = camera({ stations: [c] }, 0);
  const m = new Float64Array(16);
  const far = 192,
    near = 0.0008;
  m[14] = (-2 * far * near) / (far - near);
  for (let i = 0; i < 3; i++) {
    m[4 * i] = ((2 * fx) / w) * r[i] + ((2 * cx) / w - 1) * f[i];
    m[4 * i + 1] = ((2 * fy) / h) * up[i] + (1 - (2 * cy) / h) * f[i];
    m[4 * i + 2] = ((far + near) / (far - near)) * f[i];
    m[4 * i + 3] = f[i];
    for (let j = 0; j < 4; j++) m[12 + j] -= c.eye[i] * m[4 * i + j];
  }
  return new Float32Array(m);
}

export function cameraImages(model: GaussianView) {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false })!;
  if (!gl) throw Error("Camera matching needs WebGL 2. Open a different browser to match these views.");
  const gpu = gaussianRenderer(gl, model, () => false);
  const cache = new Map<number, { image: HTMLCanvasElement; pixels: ImageData }>();
  function frame(station: number) {
    const found = cache.get(station);
    if (found) return found;
    const c = model.stations[station];
    const [, , , , w, h] = c.lens;
    const k = Math.min(1, 1200 / Math.max(w, h));
    const image = document.createElement("canvas");
    image.width = canvas.width = Math.max(1, Math.round(w * k));
    image.height = canvas.height = Math.max(1, Math.round(h * k));
    if (gl.isContextLost()) throw Error("Camera graphics paused. Reopen alignment.");
    gpu.clear(null, false);
    gpu.draw(cameraClip(c), 0, 0, image.width, image.height);
    const ctx = image.getContext("2d")!;
    ctx.drawImage(canvas, 0, 0);
    const frame = { image, pixels: ctx.getImageData(0, 0, image.width, image.height) };
    if (cache.size >= 3) cache.delete(cache.keys().next().value!);
    cache.set(station, frame);
    return frame;
  }
  return {
    frame,
    destroy() {
      cache.clear();
      gpu.destroy();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

export async function planImage(v: ViewState, width: number, height: number, photo?: HTMLCanvasElement) {
  const url = photo ? undefined : imageAsset(v, "aerial");
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  const unit = metresPerFoot(v.site.dataset);
  if (url || photo) {
    try {
      const img = photo ?? (await readImage(url!));
      if (url && url !== imageAsset(v, "aerial")) throw Error("The study image changed.");
      // Full-frame registered color only. Never treat imagery as a height.
      const k = Math.min(1, 1280 / Math.max(img.width, img.height));
      canvas.width = Math.max(1, Math.round(k * img.width));
      canvas.height = Math.max(1, Math.round(k * img.height));
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const hints = corners(ctx.getImageData(0, 0, canvas.width, canvas.height), 56)
        .map(({ x, y }): XY => [(x * width) / canvas.width, (y * height) / canvas.height])
        .filter(([x, y]) => inRing([x / unit, y / unit], v.site.boundary));
      return { canvas: photo ?? canvas, hints, aerial: true };
    } catch {
      /* An unavailable aerial leaves the explicitly labelled ground preview. */
    }
  }
  const scale = 350 / Math.max(width, height);
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const z = new Float32Array(canvas.width * canvas.height);
  let low = Infinity,
    high = -Infinity;
  for (let i = 0; i < z.length; i++) {
    const x = (((i % canvas.width) + 0.5) * width) / canvas.width / unit;
    const y = ((Math.floor(i / canvas.width) + 0.5) * height) / canvas.height / unit;
    const elevation = v.ground(x, y, v.site.dataset);
    if (Number.isFinite(elevation)) {
      low = Math.min(low, elevation);
      high = Math.max(high, elevation);
    }
    z[i] = elevation;
  }
  const pixels = ctx.createImageData(canvas.width, canvas.height);
  z.forEach((n, i) => {
    if (Number.isFinite(n)) {
      const f = (n - low) / Math.max(1, high - low);
      pixels.data.set([41 + 116 * f, 84 + 104 * f, 80 + 77 * f, 255], i * 4);
    }
  });
  ctx.putImageData(pixels, 0, 0);
  return { canvas, hints: [] as XY[], aerial: false };
}

// Transparent, north-up visual footprint. A cell with splats has observed
// appearance near a ray, not necessarily a measured ground surface.
export function planPreview(model: GaussianView, fit: LandmarkFit, width: number, height: number) {
  const canvas = document.createElement("canvas");
  const k = 1024 / Math.max(width, height);
  canvas.width = Math.max(1, Math.ceil(width * k));
  canvas.height = Math.max(1, Math.ceil(height * k));
  const ctx = canvas.getContext("2d")!;
  const image = ctx.createImageData(canvas.width, canvas.height);
  const xyz = new DataView(model.bytes.buffer, model.bytes.byteOffset, model.count * 12);
  const rgb = model.bytes.subarray(model.count * 12);
  const z = new Float32Array(canvas.width * canvas.height).fill(-Infinity);
  const m = fit.displayToEUS;
  for (let i = 0; i < model.count; i++) {
    const x = xyz.getFloat32(i * 12, true),
      y = xyz.getFloat32(i * 12 + 4, true),
      s = xyz.getFloat32(i * 12 + 8, true);
    const [e, , sM] = landmarkSurvey(fit, [x, y, s]);
    if (e < 0 || sM < 0 || e >= width || sM >= height) continue;
    const j =
        Math.floor((e * canvas.width) / width) + canvas.width * Math.floor((sM * canvas.height) / height),
      h = m[3] * x + m[4] * y + m[5] * s;
    if (h <= z[j]) continue;
    z[j] = h;
    image.data.set([rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2], 255], 4 * j);
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}
