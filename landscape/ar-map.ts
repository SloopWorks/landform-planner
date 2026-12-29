import type { ARLayer, ARPath, ARPoint } from "../shared/ar-contract.ts";
import { clamp, mPerFt, rad, type Camera, type Sample } from "./ar-math.ts";
import { size } from "./ar-render.ts";

interface Locator {
  width: number;
  height: number;
  sample: Sample;
  image?: HTMLImageElement;
  layers: ARLayer[];
  selected?: ARPath;
  cam?: Camera;
  a: ARPoint;
  b: ARPoint;
  edit?: "A" | "B";
  zoom: number;
  metric?: boolean;
}

const ink = "#102f31",
  cloud = "#f7faf6",
  gold = "#ffd15a",
  water = "#54d9ff";
type Pen = CanvasRenderingContext2D;

// Cache only the stationary survey. Moving the phone should cost one blit and a
// bearing indicator, with no elevation lookups or re-tessellation of the lines.
const maps = new WeakMap<HTMLCanvasElement, { key: unknown[]; sheet: HTMLCanvasElement }>();

export function clearLocator(canvas: HTMLCanvasElement) {
  const cached = maps.get(canvas);
  if (cached) {
    cached.sheet.width = cached.sheet.height = 0;
    maps.delete(canvas);
  }
  canvas.width = canvas.height = 0;
}

function terrain(g: Pen, p: Locator, w: number, h: number, x: number, y: number, k: number) {
  const left = Math.max(x, 0),
    top = Math.max(y, 0);
  const width = Math.min(w, x + p.width * k) - left,
    height = Math.min(h, y + p.height * k) - top;
  if (width <= 0 || height <= 0) return;
  const raster = g.canvas.ownerDocument.createElement("canvas");
  const step = Math.max(1, Math.max(width, height) / (p.edit ? 300 : 140));
  const nx = (raster.width = Math.ceil(width / step)),
    ny = (raster.height = Math.ceil(height / step));
  const ctx = raster.getContext("2d");
  if (!ctx) return;
  const pixels = ctx.createImageData(nx, ny);
  const dx = width / nx / k,
    dy = height / ny / k,
    prev = new Float64Array(nx).fill(NaN);
  for (let j = 0; j < ny; j++) {
    let west = NaN;
    for (let i = 0; i < nx; i++) {
      const a = (left - x) / k + (i + 0.5) * dx,
        b = (top - y) / k + (j + 0.5) * dy;
      const z = p.sample(a, b)?.[2] ?? NaN;
      const east = Number.isFinite(west) ? (z - west) / dx : 0;
      const south = Number.isFinite(prev[i]) ? (z - prev[i]) / dy : 0;
      west = prev[i] = z;
      if (!Number.isFinite(z)) continue;
      const shade = clamp((east * 0.72 + south * 0.48) * 120, -46, 56),
        n = (i + j * nx) * 4;
      pixels.data[n] = 69 + shade;
      pixels.data[n + 1] = 102 + shade;
      pixels.data[n + 2] = 83 + shade;
      pixels.data[n + 3] = 255;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  g.save();
  g.drawImage(raster, left, top, width, height);
  // Preserve the no-data mask even when a photograph spans the whole DEM.
  if (p.image?.complete && p.image.naturalWidth) {
    g.globalCompositeOperation = "source-atop";
    g.globalAlpha = p.edit ? 0.83 : 0.69;
    g.drawImage(p.image, x, y, p.width * k, p.height * k);
  }
  g.restore();
}

function lines(g: Pen, p: Locator, x: number, y: number, k: number) {
  const order = (l: ARLayer) => (l.id === "boundary" ? 2 : l.id === "keylines" ? 1 : 0);
  g.lineCap = g.lineJoin = "round";
  const draw = (path: ARPath, layer: ARLayer, focus: boolean) => {
    const outline = layer.id === "boundary",
      faint = layer.id === "contours" || layer.id === "guides";
    const weight = focus ? (p.edit ? 3 : 2) : outline ? 1.55 : faint ? 0.75 : p.edit ? 1.4 : 1;
    g.beginPath();
    for (const [a, b] of path.points) g.lineTo(x + a * k, y + b * k);
    if (focus || outline) {
      g.strokeStyle = "rgba(0,24,27,.76)";
      g.lineWidth = weight + 2;
      g.stroke();
    }
    g.globalAlpha = focus || outline ? 1 : faint ? 0.42 : 0.85;
    g.strokeStyle = focus ? gold : path.color || layer.color;
    g.lineWidth = weight;
    g.stroke();
    g.globalAlpha = 1;
  };
  let active: ARLayer | undefined;
  for (const layer of [...p.layers].sort((a, b) => order(a) - order(b))) {
    for (const path of layer.paths) {
      if (path === p.selected) active = layer;
      else draw(path, layer, false);
    }
    for (const pin of layer.pins) {
      const [a, b] = pin.point;
      g.fillStyle = pin.color || layer.color;
      circle(g, x + a * k, y + b * k, p.edit ? 2.4 : 1.4);
    }
  }
  if (p.selected && active) draw(p.selected, active, true);
}

function circle(g: Pen, x: number, y: number, r: number) {
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
}

function wedge(g: Pen, c: Camera, x: number, y: number, k: number, side: number) {
  const h = c.heading * rad - Math.PI * 0.5,
    f = Math.atan2(c.width, 2 * c.focal);
  const reach = Math.min(side * 0.38, c.range * k);
  if (reach > 0) {
    const fade = g.createRadialGradient(x, y, 0, x, y, reach);
    fade.addColorStop(0, "rgba(133,227,255,.85)");
    fade.addColorStop(1, "rgba(133,227,255,.16)");
    g.beginPath();
    g.moveTo(x, y);
    g.arc(x, y, reach, h - f, h + f);
    g.closePath();
    g.fillStyle = fade;
    g.fill();
    g.strokeStyle = "#c8f4ff";
    g.lineWidth = 1;
    g.stroke();
  }
  g.fillStyle = ink;
  circle(g, x, y, 6);
  g.fillStyle = cloud;
  circle(g, x, y, 5);
  g.fillStyle = "#079dca";
  circle(g, x, y, 3.5);
}

function guide(g: Pen, w: number, h: number, k: number, metric: boolean) {
  g.fillStyle = "rgba(7,31,34,.82)";
  circle(g, w - 16, 16, 12);
  g.fillStyle = cloud;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = "bold 10px system-ui,sans-serif";
  g.fillText("N", w - 16, 20);
  g.beginPath();
  g.moveTo(w - 20, 14);
  g.lineTo(w - 16, 7);
  g.lineTo(w - 12, 14);
  g.fill();
  const perPixel = (metric ? mPerFt : 1) / k,
    max = Math.min(w * 0.33, 80) * perPixel;
  const power = 10 ** Math.floor(Math.log10(max));
  const n = (max >= 5 * power ? 5 : max >= 2 * power ? 2 : 1) * power;
  const length = n / perPixel,
    label = Number(n.toPrecision(2)) + (metric ? " m" : " ft");
  const cx = 10 + Math.max(g.measureText(label).width, length) * 0.5;
  g.fillStyle = "rgba(7,31,34,.82)";
  g.fillRect(4, h - 25, cx * 2 - 8, 21);
  g.fillStyle = cloud;
  g.fillText(label, cx, h - 18);
  g.strokeStyle = cloud;
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(cx - length / 2, h - 11);
  g.lineTo(cx - length / 2, h - 8);
  g.lineTo(cx + length / 2, h - 8);
  g.lineTo(cx + length / 2, h - 11);
  g.stroke();
}

function flags(g: Pen, p: Locator, x: number, y: number, k: number, w: number, h: number) {
  const ax = x + p.a[0] * k,
    ay = y + p.a[1] * k,
    bx = x + p.b[0] * k,
    by = y + p.b[1] * k;
  g.beginPath();
  g.moveTo(ax, ay);
  g.lineTo(bx, by);
  g.strokeStyle = ink;
  g.lineWidth = 3;
  g.stroke();
  g.setLineDash([5, 4]);
  g.strokeStyle = cloud;
  g.lineWidth = 1.5;
  g.stroke();
  g.setLineDash([]);
  // Opposite stems keep both letters readable when flags are close together.
  const flag = (a: number, b: number, id: "A" | "B") => {
    if (a < 0 || b < 0 || a > w || b > h) return;
    const active = p.edit === id,
      accent = id === "A" ? gold : water;
    const above = id === "A" ? ay <= by : ay > by;
    const dy = b < 37 ? 25 : b > h - 37 ? -25 : above ? -25 : 25;
    const px = clamp(a + (id === "A" ? (ax <= bx ? -14 : 14) : ax <= bx ? 14 : -14), 13, w - 13);
    const py = b + dy;
    g.beginPath();
    g.moveTo(a, b);
    g.lineTo(px, py);
    g.lineWidth = 4;
    g.strokeStyle = ink;
    g.stroke();
    g.lineWidth = 2;
    g.strokeStyle = accent;
    g.stroke();
    g.fillStyle = ink;
    circle(g, a, b, 5);
    circle(g, px, py, 12);
    g.fillStyle = accent;
    circle(g, a, b, 3);
    circle(g, px, py, 10);
    if (active) {
      g.beginPath();
      g.arc(a, b, 8, 0, Math.PI * 2);
      g.strokeStyle = ink;
      g.lineWidth = 3;
      g.stroke();
      g.strokeStyle = cloud;
      g.lineWidth = 1.5;
      g.stroke();
    }
    g.fillStyle = ink;
    g.font = "bold 13px system-ui,sans-serif";
    g.fillText(id, px, py);
  };
  flag(ax, ay, "A");
  flag(bx, by, "B");
}

/** Grid north is up. The returned hit test accepts viewport coordinates and
 * queries the original surface, independent of display resolution and shading. */
export function drawLocator(
  canvas: HTMLCanvasElement,
  p: Locator,
): (clientX: number, clientY: number) => ARPoint | undefined {
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  const g = canvas.getContext("2d");
  if (!g || w <= 0 || h <= 0 || !(p.width > 0 && p.height > 0)) return () => undefined;
  const dpr = size(canvas, w, h),
    side = Math.min(w, h),
    pad = Math.min(side * 0.12, p.edit ? 16 : 7);
  const zoom = p.edit ? clamp(p.zoom || 1, 1, 16) : 1;
  const k = Math.min((w - 2 * pad) / p.width, (h - 2 * pad) / p.height) * zoom;
  const f = p.edit === "A" ? p.a : p.b;
  const x = w / 2 - (zoom > 1 ? f[0] : p.width / 2) * k,
    y = h / 2 - (zoom > 1 ? f[1] : p.height / 2) * k;

  const key = [
    w,
    h,
    dpr,
    x,
    y,
    k,
    p.width,
    p.height,
    p.sample,
    p.image,
    p.image?.complete,
    p.image?.currentSrc,
    !!p.edit,
    p.selected,
    ...p.layers,
  ];
  let cached = maps.get(canvas);
  if (!cached || cached.key.length !== key.length || key.some((value, i) => value !== cached!.key[i])) {
    const sheet = cached?.sheet ?? canvas.ownerDocument.createElement("canvas");
    size(sheet, w, h, dpr);
    const bg = sheet.getContext("2d");
    if (!bg) return () => undefined;
    bg.setTransform(dpr, 0, 0, dpr, 0, 0);
    bg.clearRect(0, 0, w, h);
    terrain(bg, p, w, h, x, y, k);
    bg.globalCompositeOperation = "destination-over";
    bg.fillStyle = "#173739";
    bg.fillRect(0, 0, w, h);
    bg.globalCompositeOperation = "source-over";
    lines(bg, p, x, y, k);
    cached = { key, sheet };
    maps.set(canvas, cached);
  }

  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.drawImage(cached.sheet, 0, 0);
  g.scale(dpr, dpr);
  if (p.cam) wedge(g, p.cam, x + p.cam.eye[0] * k, y + p.cam.eye[1] * k, k, side);
  guide(g, w, h, k, !!p.metric);
  if (p.edit) flags(g, p, x, y, k, w, h);
  g.restore();

  return (clientX, clientY) => {
    const r = canvas.getBoundingClientRect();
    const sx = ((clientX - r.left) * w) / r.width,
      sy = ((clientY - r.top) * h) / r.height;
    const a = (sx - x) / k,
      b = (sy - y) / k;
    if (!(sx >= 0 && sx <= w && sy >= 0 && sy <= h && a >= 0 && b >= 0 && a <= p.width && b <= p.height))
      return;
    return p.sample(a, b);
  };
}
