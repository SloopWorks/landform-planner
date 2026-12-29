import type { XY } from "./types.ts";

type Ctx = CanvasRenderingContext2D;
export type ToScreen = (point: XY) => XY;
export interface Viewport {
  width: number;
  height: number;
  canvas: HTMLCanvasElement;
  draw: (ctx: Ctx, screen: ToScreen, scale: number) => void;
  choose: (point: XY, tolerance: number) => void;
}

// One uniform scale for both axes. Positions are expressed in original lens
// pixels on the left, or E/S metres on the map. Letterbox space never picks.
export function viewport(options: Viewport) {
  const { canvas } = options;
  const ctx = canvas.getContext("2d")!;
  let zoom = 1,
    offset: XY = [0, 0],
    scale = 1,
    origin: XY = [0, 0];
  const screen: ToScreen = ([x, y]) => [origin[0] + scale * x, origin[1] + scale * y];
  const local = ([x, y]: XY): XY => [(x - origin[0]) / scale, (y - origin[1]) / scale];
  let cursor: XY | undefined;
  function draw() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2, 2048 / Math.max(w, h));
    if (canvas.width !== Math.round(w * ratio)) canvas.width = Math.round(w * ratio);
    if (canvas.height !== Math.round(h * ratio)) canvas.height = Math.round(h * ratio);
    ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
    ctx.clearRect(0, 0, w, h);
    scale = Math.min(w / options.width, h / options.height) * zoom;
    const a = options.width * scale,
      b = options.height * scale;
    const bound = (t: number, span: number) => Math.max(-span, Math.min(span, t));
    offset = [bound(offset[0], Math.max(0, (a - w) / 2)), bound(offset[1], Math.max(0, (b - h) / 2))];
    origin = [(w - a) / 2 + offset[0], (h - b) / 2 + offset[1]];
    ctx.save();
    ctx.beginPath();
    ctx.rect(...origin, a, b);
    ctx.clip();
    ctx.fillStyle = "#1c343b";
    ctx.fillRect(...origin, a, b);
    options.draw(ctx, screen, scale);
    ctx.restore();
    if (cursor) reticle(ctx, cursor, "#fff");
  }
  function resize(factor: number, at: XY = [canvas.clientWidth / 2, canvas.clientHeight / 2]) {
    const next = Math.max(1, Math.min(20, zoom * factor));
    for (const i of [0, 1]) {
      const diff = at[i] - (i ? canvas.clientHeight : canvas.clientWidth) / 2;
      offset[i] = diff + ((offset[i] - diff) * next) / zoom;
    }
    zoom = next;
    draw();
  }
  const position = (e: MouseEvent): XY => {
    const rect = canvas.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  };
  const down = new Map<number, XY>();
  let tap: XY | undefined;
  const pinch = () => {
    const [a, b] = down.values();
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  };
  canvas.onpointerdown = (e) => {
    if (e.button !== 0) return;
    cursor = undefined;
    canvas.setPointerCapture(e.pointerId);
    down.set(e.pointerId, position(e));
    tap = down.size === 1 ? position(e) : undefined;
  };
  canvas.onpointermove = (e) => {
    const prev = down.get(e.pointerId);
    if (!prev) return;
    const next = position(e);
    const d = down.size === 2 ? pinch() : 0;
    down.set(e.pointerId, next);
    if (down.size === 1) {
      if (tap && Math.hypot(next[0] - tap[0], next[1] - tap[1]) < 5) return;
      tap = undefined;
      offset[0] += next[0] - prev[0];
      offset[1] += next[1] - prev[1];
      draw();
    } else if (d > 2) {
      const [a, b] = down.values();
      resize(pinch() / d, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    }
  };
  function choose(pos: XY) {
    const p = local(pos);
    if (p[0] >= 0 && p[0] < options.width && p[1] >= 0 && p[1] < options.height)
      options.choose(p, 10 / scale);
  }
  canvas.onpointerup = (e) => {
    if (!down.delete(e.pointerId)) return;
    if (tap && !down.size && Math.hypot(position(e)[0] - tap[0], position(e)[1] - tap[1]) < 5)
      choose(position(e));
    tap = undefined;
  };
  canvas.onpointercancel = canvas.onlostpointercapture = (e) => {
    if (down.delete(e.pointerId)) tap = undefined;
  };
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      resize(Math.exp(-Math.sign(e.deltaY) * 0.24), position(e));
    },
    { passive: false },
  );
  const reset = () => {
    zoom = 1;
    offset = [0, 0];
    cursor = undefined;
    draw();
  };
  function frame(points: XY[]) {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!points.length || !w || !h) return;
    const x = points.map((p) => p[0]),
      y = points.map((p) => p[1]);
    const left = Math.min(...x),
      right = Math.max(...x),
      top = Math.min(...y),
      bottom = Math.max(...y);
    const unit = Math.min(w / options.width, h / options.height);
    zoom = Math.min(20, Math.max(1, (0.7 * Math.min(w / (right - left), h / (bottom - top))) / unit));
    offset = [
      ((options.width - left - right) * unit * zoom) / 2,
      ((options.height - top - bottom) * unit * zoom) / 2,
    ];
    cursor = undefined;
    draw();
  }
  canvas.onkeydown = (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    const s = e.shiftKey ? 10 : 1;
    const [x, y] = cursor ?? [w / 2, h / 2];
    if (e.key === "Home") reset();
    else if (e.key === "+" || e.key === "=") resize(1.5, [x, y]);
    else if (e.key === "-") resize(1 / 1.5, [x, y]);
    else if (e.key === "Enter") choose([x, y]);
    else if (e.key.startsWith("Arrow")) {
      cursor = [
        Math.max(0, Math.min(w, x + s * (Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft")))),
        Math.max(0, Math.min(h, y + s * (Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp")))),
      ];
      draw();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  canvas.onblur = () => {
    cursor = undefined;
    draw();
  };
  const observer = new ResizeObserver(draw);
  observer.observe(canvas);
  draw();
  return {
    draw,
    reset,
    resize,
    frame,
    dimensions(w: number, h: number) {
      options.width = w;
      options.height = h;
      reset();
    },
    destroy() {
      observer.disconnect();
      down.clear();
    },
  };
}

export function reticle(ctx: Ctx, [x, y]: XY, color: string) {
  ctx.beginPath();
  ctx.arc(x, y, 8, 0, Math.PI * 2);
  for (const [dx, dy] of [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ]) {
    ctx.moveTo(x + dx * 3, y + dy * 3);
    ctx.lineTo(x + dx * 15, y + dy * 15);
  }
  ctx.strokeStyle = "#0e242a";
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.stroke();
}
export function dot(ctx: Ctx, [x, y]: XY, color: string, label?: string) {
  ctx.beginPath();
  ctx.arc(x, y, label ? 10 : 3, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 1.7;
  ctx.strokeStyle = "#10242c";
  ctx.stroke();
  if (label) {
    ctx.fillStyle = "#10242c";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "bold 11px system-ui";
    ctx.fillText(label, x, y + 0.4);
  }
}
