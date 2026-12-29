import type { ARPath, ARLayer, ARPoint } from "../shared/ar-contract.ts";
import { along, delta, projector, wrap, nearestOnPath, type Camera, type Sample } from "./ar-math.ts";
import { runoff } from "./ar-flow.ts";
import { labelVisible } from "./ar-render.ts";

export function direction(degrees: number) {
  return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(wrap(degrees) / 45) % 8];
}
export function angle(degrees: number) {
  return String(wrap(Math.round(degrees))).padStart(3, "0") + "°";
}
export function compass(c: CanvasRenderingContext2D, cam: Camera, y: number) {
  const center = cam.width / 2,
    span = Math.min(152, center - 32);
  c.save();
  c.translate(center, y);
  c.textAlign = "center";
  c.font = "600 11px system-ui";
  c.lineWidth = 1.5;
  c.shadowBlur = 4;
  c.shadowColor = "#062026";
  c.shadowOffsetY = 1;
  for (let i = 0; i < 360; i += 5) {
    const d = delta(i - cam.heading);
    if (Math.abs(d) > 50) continue;
    const x = (d * span) / 50;
    c.globalAlpha = 1 - (x / span) ** 4;
    c.fillStyle = i === 0 ? "#b5ffde" : "white";
    if (Math.abs(x) > 49 && i % 45 === 0) c.fillText(direction(i), x, 2);
    c.fillRect(x - 0.8, 9, 1.6, i % 15 === 0 ? 9 : 4);
  }
  c.globalAlpha = 1;
  c.fillStyle = "#ffd15a";
  c.fillRect(-1.3, 7, 2.6, 13);
  c.fillStyle = "white";
  c.font = "700 15px system-ui";
  c.fillText(angle(cam.heading) + " " + direction(cam.heading), 0, 1);
  c.restore();
}

export function tags(
  c: CanvasRenderingContext2D,
  cam: Camera,
  sample: Sample,
  layers: ARLayer[],
  line: ARPath | undefined,
  format: (n: number) => string,
  labels: boolean,
) {
  const at = projector(cam),
    { width: w, height: h } = cam;
  const later: Array<() => void> = [];
  const blocked = [{ x: w / 2, y: h / 2, w: 42, h: 42 }];
  const compact = h < 520;
  const lower = h - (compact ? 85 : 162);
  const top = compact ? 58 : 125;
  const budget = w < 600 ? 6 : 13;
  c.save();
  c.font = "650 12px system-ui";
  c.textAlign = "center";
  function tag(point: ARPoint, label: string, color: string, focus = false) {
    const pos = at(point);
    if (
      !pos ||
      pos.y > lower ||
      pos.y < top ||
      pos.x < 6 ||
      pos.x > w - 6 ||
      !labelVisible(cam.eye, point, sample)
    )
      return false;
    const { x, y } = pos;
    c.beginPath();
    c.arc(x, y, focus ? 5 : 3.5, 0, 2 * Math.PI);
    c.strokeStyle = "#143136";
    c.lineWidth = 2.5;
    c.stroke();
    c.fillStyle = color;
    c.fill();
    if (!labels || blocked.length > budget) return false;
    if (label.length > 30) label = label.slice(0, 29) + "…";
    const tw = c.measureText(label).width + 20;
    const tx = Math.max(tw / 2 + 6, Math.min(w - tw / 2 - 6, x));
    for (const dy of [-34, 34, -62, 62]) {
      const ty = y + dy;
      if (
        ty < top ||
        ty > lower ||
        blocked.some(
          (r) => Math.abs(tx - r.x) < (tw + r.w) / 2 + 5 && Math.abs(ty - r.y) < (r.h + 26) / 2 + 5,
        )
      )
        continue;
      blocked.push({ x: tx, y: ty, w: tw, h: 26 });
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(tx, ty);
      c.strokeStyle = color;
      c.lineWidth = 1.5;
      c.stroke();
      later.push(() => {
        c.beginPath();
        c.roundRect(tx - tw / 2, ty - 13, tw, 26, 8);
        c.fillStyle = focus ? "#ffd15a" : "rgba(9,36,39,.92)";
        c.fill();
        c.fillStyle = focus ? "#182927" : color;
        c.fillText(label, tx, ty + 4);
      });
      return true;
    }
    return false;
  }
  if (line && labels) {
    const near = nearestOnPath(cam.eye, line);
    const flow = runoff(line);
    for (const p of [along(line, 0.5), near.point, along(line, 0.28), along(line, 0.72)]) {
      const text = flow
        ? "Max " + flow.area + (flow.partial ? " · edge" : "")
        : (line.label || line.id) + "  ·  " + format(Math.hypot(p[0] - cam.eye[0], p[1] - cam.eye[1]));
      if (tag(p, text, "#ffd15a", true)) break;
    }
  }
  for (const l of layers) for (const p of l.pins) tag(p.point, p.label, p.color || l.color);
  for (const draw of later) draw();
  c.restore();
}
