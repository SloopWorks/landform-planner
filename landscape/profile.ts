import { bounds, groundValue, inRing } from "./model.ts";
import { stations } from "./terrain-section.ts";
import { canopy } from "./paint.ts";
import type { ViewState } from "./view.ts";

// A relative crown height can only be drawn above the original ground.
// Absolute return dots remain independent of a proposed grade.
export function sectionCanopy(v: ViewState) {
  const d = v.site.dataset;
  return !d?.proposedGrade && (v.bundledSurvey || d?.source?.class === "bare-earth")
    ? canopy(v.data, v.maps)
    : undefined;
}

export function section(canvas: HTMLCanvasElement, v: ViewState, move: (x: number, y: number) => void) {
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
  const treeLayer = sectionCanopy(v);
  const height = (east: number) => ground(east, y, site.dataset);
  let lo = Infinity,
    hi = -Infinity,
    count = 0,
    missing = 0,
    spans = 0;
  let first = Infinity,
    last = -Infinity,
    west = x,
    east = x;
  // Count and scale in one streaming pass. An elongated import can have
  // many more columns than the browser permits arguments to Math.min.
  for (const station of stations(site, v.probe)) {
    const at = station.east,
      z = height(at);
    count++;
    if (station.start) spans++;
    first = Math.min(at, first);
    last = at;
    if (at < x) west = at;
    if (at > x && east === x) east = at;
    if (!Number.isFinite(z)) {
      missing++;
      continue;
    }
    lo = Math.min(lo, z);
    hi = Math.max(hi, z + Math.max(0, groundValue(treeLayer, at, y) ?? 0));
  }
  const z = height(x);
  const reading = Number.isFinite(z) ? u.format(z, "ft", 2) : "No elevation here";
  const support = canvas.parentElement!.querySelector("#ls-support")!;
  support.textContent =
    (missing === count ? "No elevation along this section. " : "") +
    count +
    " stations · " +
    missing +
    " missing" +
    (spans > 1 ? " · " + spans + " separate spans" : "");
  canvas.setAttribute("aria-valuemin", String(Math.min(first, x)));
  canvas.setAttribute("aria-valuemax", String(Math.max(last, x)));
  canvas.setAttribute("aria-valuenow", String(x));
  canvas.setAttribute(
    "aria-valuetext",
    u.format(x, "ft", 2) + " east · " + (site.dataset?.proposedGrade ? "Proposed grade · " : "") + reading,
  );
  canvas.onkeydown = (event) => {
    const next = new Map([
      ["ArrowLeft", west],
      ["ArrowDown", west],
      ["ArrowRight", east],
      ["ArrowUp", east],
      ["Home", first],
      ["End", last],
    ]).get(event.key);
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (Number.isFinite(next) && next !== x) move(next, y);
  };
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
  if (missing === count) {
    line(X(x), 5, X(x), h - 4, "#16392d", 1.2);
    c.fillText("No elevation along this section", 14, 34);
    return;
  }
  for (let i = 0; i <= 3; i++) {
    const elev = min + (i * (max - min)) / 3;
    line(44, Y(elev), w - 5, Y(elev), "#dfe6dc", 1);
    c.fillStyle = "#51665c";
    c.fillText(Math.round(elev * u.factor("ft")) + " " + u.symbol("ft"), 0, Y(elev), 42);
  }
  let previous = NaN,
    xa = 0;
  for (const { east: at, start } of stations(site, v.probe)) {
    const value = height(at),
      xb = X(at);
    if (start) previous = NaN;
    if (Number.isFinite(value)) {
      const yb = Y(value);
      if (Number.isFinite(previous)) {
        c.fillStyle = "#d5a37680";
        c.beginPath();
        c.moveTo(xa, previous);
        c.lineTo(xb, yb);
        c.lineTo(xb, h - 5);
        c.lineTo(xa, h - 5);
        c.fill();
        line(xa, previous, xb, yb, "#865a32", 1.35);
      } else {
        c.fillStyle = "#865a32";
        c.fillRect(xb - 0.75, yb - 0.75, 1.5, 1.5);
      }
      const t = !e.points && groundValue(treeLayer, at, y);
      if (t && t > 0) line(xb, yb, xb, Y(value + t), "#40755390", Math.max(1, start ? 1 : xb - xa));
    }
    previous = Y(value);
    xa = xb;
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
  if (Number.isFinite(z)) {
    c.fillStyle = "#ffbd49";
    c.beginPath();
    c.arc(X(x), Y(z), 3.8, 0, Math.PI * 2);
    c.fill();
    c.stroke();
  }
}
