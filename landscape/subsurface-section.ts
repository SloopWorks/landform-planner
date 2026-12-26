import { bounds, inRing } from "./model.ts";
import { geologyAt } from "./geology.ts";
import { sampler, shallowRock, interpolate, nearest, unknown, textureColor } from "./subsurface.ts";
import type { ViewState } from "./view.ts";
import type { SlicePainter } from "./paint.ts";
import type { XY } from "./types.ts";

type C = CanvasRenderingContext2D;
function track(c: C, section: XY[], color: string, width: number) {
  c.beginPath();
  c.moveTo(...section[0]);
  for (const xy of section.slice(1)) c.lineTo(...xy);
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke();
}
export function slicePainter(v: ViewState): SlicePainter {
  const src = sampler(v),
    { site, sub } = v;
  const { depthCm, mode, levelFt, section, logs } = sub;
  return (c, flat, step) => {
    if (flat) {
      if (mode === "level" || src.contact) {
        const frame = bounds(site.boundary),
          size = Math.max(frame.width, frame.height) / 192;
        for (let j = 0; j < Math.ceil(frame.height / size); j++)
          for (let i = 0; i < Math.ceil(frame.width / size); i++) {
            const x = frame.left + (i + 0.5) * size,
              y = frame.top + (j + 0.5) * size;
            const d = mode === "level" ? (v.ground(x, y, site.dataset) - levelFt) * 30.48 : depthCm;
            if (d < 0 || d > sub.maxDepthCm || !Number.isFinite(d)) continue;
            c.fillStyle =
              ((src.contact && mode !== "level" ? src.contactColor(x, y) : src.sample(x, y, d)) ?? unknown) +
              "dd";
            c.fillRect(x - size * 0.5, y - size * 0.5, size * 1.02, size * 1.02);
          }
      } else {
        for (const unit of [...v.data.soils.units].reverse()) {
          c.beginPath();
          for (const r of unit.rings) {
            c.moveTo(...r[0]);
            for (let i = 1; i < r.length; i++) c.lineTo(...r[i]);
            c.closePath();
          }
          c.fillStyle = (src.planColor(unit, depthCm) ?? unknown) + "d5";
          c.fill("evenodd");
          c.lineWidth = 1.5 * step;
          c.strokeStyle = "#19393399";
          c.stroke();
        }
      }
    }
    track(c, section, "#103438", step * 6);
    c.setLineDash([step * 15, step * 7]);
    track(c, section, "#fbf9d8", step * 3);
    c.setLineDash([]);
    for (const r of logs) {
      c.beginPath();
      c.arc(...r.xy, 10 * step, 0, Math.PI * 2);
      c.fillStyle = "#ffda57";
      c.fill();
      c.strokeStyle = "#263d37";
      c.lineWidth = 3 * step;
      c.stroke();
    }
    if (flat) {
      // Keep endpoint labels visible at the study edge.
      for (const [i, letter] of ["A", "B"].entries()) {
        const t = Array.from({ length: 45 }, (_, k) => 0.035 + k * 0.01).find((t) =>
          inRing(interpolate(section, i ? 1 - t : t), site.boundary),
        );
        if (t == null) continue;
        const p = interpolate(section, i ? 1 - t : t);
        c.fillStyle = "#103438";
        c.beginPath();
        c.arc(...p, 21 * step, 0, Math.PI * 2);
        c.fill();
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.fillStyle = "#fff";
        c.font = "bold " + step * 26 + "px system-ui";
        c.fillText(letter, ...p);
      }
    }
  };
}
const left = 34,
  top = 63,
  h = 104,
  right = 9,
  total = 179;
export function sectionPick(
  rect: { left: number; top: number; width: number; height: number },
  x: number,
  y: number,
  v: ViewState,
) {
  const t = (x - rect.left - left) / (rect.width - left - right);
  const n = (((y - rect.top) * total) / rect.height - top) / h;
  if (t < 0 || t > 1) return;
  const point = interpolate(v.sub.section, t);
  if (!inRing(point, v.site.boundary)) return;
  return { point, depth: n >= 0 && n <= 1 ? Math.round(n * v.sub.maxDepthCm) : v.sub.depthCm };
}
export function drawSection(canvas: HTMLCanvasElement, v: ViewState) {
  const width = canvas.clientWidth;
  if (width < 100) return;
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(total * ratio);
  const c = canvas.getContext("2d")!;
  c.scale(ratio, ratio);
  const { section, maxDepthCm, depthCm, levelFt, mode, logs } = v.sub,
    src = sampler(v),
    w = width - left - right;
  const y = (cm: number) => top + (h * cm) / maxDepthCm;
  const columns = Math.min(480, Math.round(w));
  const line = Array.from({ length: columns }, (_, i) => {
    const p = interpolate(section, (i + 0.5) / columns);
    if (!inRing(p, v.site.boundary)) return;
    const z = v.ground(...p, v.site.dataset);
    return { p, z, s: src.find(...p), geo: v.data.geology && geologyAt(v.data.geology, p) };
  });
  const zs = line.flatMap((b) => (b && Number.isFinite(b.z) ? [b.z] : []));
  const low = Math.min(...zs),
    high = Math.max(...zs);
  const sy = (z: number) => 44 - (25 * (z - low)) / Math.max(high - low, 0.1);
  c.fillStyle = "#eef2ec";
  c.fillRect(left, 15, w, 32);
  c.fillStyle = "#e6ebeb";
  c.fillRect(left, top, w, h);
  const dx = w / columns;
  for (const [i, col] of line.entries()) {
    if (!col) continue;
    const x = left + i * dx;
    if (Number.isFinite(col.z)) {
      const z = sy(col.z);
      c.fillStyle = "#a4bf9c";
      c.fillRect(x, z, dx + 0.4, 47 - z);
      c.fillStyle = "#345442";
      c.fillRect(x, z, dx + 0.4, 1.5);
    }
    c.fillStyle = col.geo?.color ?? unknown;
    c.fillRect(x, 49, dx + 0.4, 8);
    for (let row = 0; row < h; row++) {
      const z = ((row + 0.5) * maxDepthCm) / h;
      const color = src.contact ? src.sample(...col.p, z) : src.color(col.s, z);
      c.fillStyle = color ?? ((row + i) % 7 < 2 ? "#b3bec1" : "#d8dfe1");
      c.fillRect(x, top + row, dx + 0.5, 1.15);
    }
    if (src.contact || src.layer === "seasonal" || src.layer === "rock") {
      const at = src.contact
        ? src.contact.estimate(...col.p)
        : src.layer === "seasonal"
          ? col.s?.waterTableCm
          : shallowRock(col.s)?.layer.depthCm;
      if (at != null && at >= 0 && at <= maxDepthCm) {
        c.fillStyle = src.samplePlan(...col.p, at) ?? unknown;
        c.fillRect(x, y(at) - 1.5, dx + 0.5, 3);
      }
    }
    if (mode === "level") {
      const d = (col.z - levelFt) * 30.48;
      if (d >= 0 && d <= maxDepthCm) {
        c.fillStyle = "#141b2b";
        c.fillRect(x, y(d) - 1, dx + 0.6, 2.4);
      }
    }
  }
  for (const log of logs) {
    const hit = nearest(section, log.xy);
    if (hit.distance > 1 || log.topCm >= maxDepthCm) continue;
    const x = left + hit.t * w,
      ht = y(Math.min(maxDepthCm, log.bottomCm)) - y(log.topCm);
    c.fillStyle = "#ffdc59";
    c.fillRect(x - 4, y(log.topCm), 8, ht);
    c.fillStyle = textureColor(log.material) ?? unknown;
    c.fillRect(x - 2, y(log.topCm), 4, ht);
  }
  c.font = "11px system-ui";
  c.fillStyle = "#475f56";
  c.textAlign = "right";
  c.fillText("cm", left - 6, 14);
  c.fillText("Geo", left - 6, 57);
  for (const n of [0, 0.25, 0.5, 0.75, 1])
    c.fillText(String(Math.round(n * maxDepthCm)), left - 6, top + h * n + 4);
  c.textAlign = "left";
  c.fillText("A", left, 12);
  c.textAlign = "right";
  c.fillText("B", left + w, 12);
  c.textAlign = "center";
  if (zs.length) c.fillText(v.u.format(low, "ft", 0) + " – " + v.u.format(high, "ft", 0), left + w / 2, 12);
  const dY = y(depthCm);
  const pos = nearest(section, v.probe),
    px = left + pos.t * w;
  const trace: XY[] = [
    [left, dY],
    [left + w, dY],
  ];
  track(c, trace, "#182a32", 3);
  track(c, trace, "#fff8c4", 1.4);
  if (pos.distance <= 1) {
    track(
      c,
      [
        [px, 15],
        [px, top + h],
      ],
      "#112f36",
      2,
    );
    c.fillStyle = "#ffec72";
    c.beginPath();
    c.arc(px, dY, 4.5, 0, Math.PI * 2);
    c.fill();
    c.stroke();
  }
}
