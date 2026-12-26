import { bounds, groundValue, inRing } from "./model.ts";
import { canopy } from "./paint.ts";
import type { ViewState } from "./view.ts";

export function section(canvas: HTMLCanvasElement, v: ViewState) {
  const {
    site,
    data: e,
    probe: [x, y],
    ground,
    u,
  } = v;
  const frame = bounds(site.boundary);
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  if (!w || !h) return;
  canvas.width = w * 2;
  canvas.height = h * 2;
  const c = canvas.getContext("2d")!;
  c.scale(2, 2);
  const treeLayer = canopy(e, v.maps);
  const samples = Array.from({ length: 257 }, (_, i) => {
    const east = frame.left + (frame.width * i) / 256;
    const z = inRing([east, y], site.boundary) ? ground(east, y, site.dataset) : NaN;
    return { east, z, t: groundValue(treeLayer, east, y) };
  });
  const valid = samples.filter((s) => Number.isFinite(s.z));
  if (!valid.length) {
    c.fillText("No elevation along this section", 14, 34);
    return;
  }
  const lo = Math.min(...valid.map((s) => s.z)),
    hi = Math.max(...valid.map((s) => s.z + (s.t || 0)));
  const margin = Math.max(3, (hi - lo) * 0.14),
    min = lo - margin,
    max = hi + margin;
  const Y = (v: number) => h - 11 - ((v - min) * (h - 21)) / (max - min);
  const X = (v: number) => 44 + ((v - frame.left) * (w - 50)) / frame.width;
  c.font = "10px system-ui";
  c.textBaseline = "middle";
  const line = (x1: number, y1: number, x2: number, y2: number, color: string, thickness: number) => {
    c.beginPath();
    c.moveTo(x1, y1);
    c.lineTo(x2, y2);
    c.lineWidth = thickness;
    c.strokeStyle = color;
    c.stroke();
  };
  for (let i = 0; i <= 3; i++) {
    const elev = min + (i * (max - min)) / 3;
    line(44, Y(elev), w - 5, Y(elev), "#dfe6dc", 1);
    c.fillStyle = "#51665c";
    c.fillText(Math.round(elev * u.factor("ft")) + " " + u.symbol("ft"), 0, Y(elev), 42);
  }
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1],
      b = samples[i];
    if (!Number.isFinite(a.z) || !Number.isFinite(b.z)) continue;
    const xa = X(a.east),
      xb = X(b.east);
    c.fillStyle = "#d5a37680";
    c.beginPath();
    c.moveTo(xa, Y(a.z));
    c.lineTo(xb, Y(b.z));
    c.lineTo(xb, h - 5);
    c.lineTo(xa, h - 5);
    c.fill();
    line(xa, Y(a.z), xb, Y(b.z), "#865a32", 1.35);
    if (b.t && !e.points) line(xb, Y(b.z), xb, Y(b.z + b.t), "#40755390", Math.max(1, xb - xa));
  }
  if (e.points) {
    const pts = e.points;
    for (let i = 0; i < pts.length; i += 4) {
      if (Math.abs(pts[i + 1] - y) > 25 || !inRing([pts[i], pts[i + 1]], site.boundary)) continue;
      const yp = Y(pts[i + 2]);
      if (yp < 0 || yp > h) continue;
      c.fillStyle = pts[i + 3] === 6 ? "#cb8527" : pts[i + 3] === 2 ? "#82523399" : "#38764aab";
      c.fillRect(X(pts[i]), yp, 1.5, 1.5);
    }
  }
  line(X(x), 5, X(x), h - 4, "#16392d", 1.2);
  const z = ground(x, y, site.dataset);
  if (Number.isFinite(z)) {
    c.fillStyle = "#ffbd49";
    c.beginPath();
    c.arc(X(x), Y(z), 3.8, 0, Math.PI * 2);
    c.fill();
    c.stroke();
  }
}
