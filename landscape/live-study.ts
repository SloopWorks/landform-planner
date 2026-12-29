import { liveTable, type VisualPeer } from "./live-table.ts";
import {
  applyStudyFocus,
  hitStudy,
  lerpView,
  projectStudy,
  readStudyView,
  setStudyView,
} from "./live-study-frame.ts";
import type { LiveView } from "../shared/live.ts";
import type { Point } from "../shared/project.ts";
import { delta, type Sample } from "./ar-math.ts";
import type { Orbit } from "./capture-view.ts";
import type { StudyFrame } from "./study-table.ts";
import type { XY } from "./types.ts";

interface Screen {
  canvas: HTMLCanvasElement;
  orbit: Orbit;
  fit: number;
  frame: StudyFrame;
  points: Float32Array;
  redraw(): void;
}

// One attachment per open study, including through surface and layer
// repaints. No reference to a capture, eye transform or physical placement.
export function liveStudy(panel: HTMLElement, sample: Sample, stopPreview: () => void) {
  const block = document.createElement("section");
  block.className = "sm-live";
  block.hidden = true;
  block.innerHTML = `<div></div><div class="sm-table-tools">
    <button type="button" class="button" aria-pressed="false">Focus</button>
    <button type="button" class="button" aria-pressed="false">Point</button>
    <label>Relief <select aria-label="Tabletop relief">${[0.5, 1, 1.5, 2, 3, 4, 5].map((v) => '<option value="' + v + '">' + v + "×</option>").join("")}</select></label>
  </div><p role="status"></p>`;
  panel.before(block);
  const slot = block.querySelector("div")!;
  const [focus, point] = block.querySelectorAll("button");
  const help = block.querySelector("p")!;
  const relief = block.querySelector("select")!;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const ns = "http://www.w3.org/2000/svg";
  const overlay = document.createElementNS(ns, "svg");
  overlay.setAttribute("class", "sm-peers");
  overlay.setAttribute("aria-hidden", "true");
  let current: Screen | undefined, clip: Float32Array | undefined;
  let peers: VisualPeer[] = [];
  let local: Point | null = null;
  let tool: HTMLButtonElement | undefined;
  let aim: XY | undefined;
  let detach: (() => void) | undefined;
  let anim = 0,
    nextPick = 0;
  let enabled = true;
  let cached: ReturnType<typeof readStudyView> | undefined;
  const read = () => readStudyView(current!.orbit, current!.frame, current!.fit);

  function paint() {
    overlay.replaceChildren();
    if (!current || !clip || !detach) return;
    const { canvas, frame } = current,
      w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    const at = (p: Point) => projectStudy(clip!, frame, p, w, h);
    function draw(tag: string, attrs: Record<string, string | number>) {
      const el = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
      overlay.append(el);
      return el;
    }
    const labels: { left: number; top: number; width: number }[] = [];
    const anchors: { x: number; y: number; r: number; name: string; color: string }[] = [];
    function ring([x, y]: XY, name: string, color: string) {
      const overlap = anchors.filter(({ x: a, y: b }) => Math.hypot(x - a, y - b) < 6).length;
      const r = 10 + 5 * Math.min(4, overlap);
      anchors.push({ x, y, r, name, color });
      draw("circle", {
        cx: x,
        cy: y,
        r,
        stroke: "#fff",
        "stroke-width": 5,
        fill: "none",
      });
      draw("circle", {
        cx: x,
        cy: y,
        r,
        stroke: color,
        "stroke-width": 3,
        fill: "none",
      });
      draw("circle", { cx: x, cy: y, r: 3, fill: color, stroke: "#fff" });
    }
    function nameplate({ x, y, r, name, color }: (typeof anchors)[number]) {
      if (!name) return;
      const label = name.length > 28 ? name.slice(0, 16) + "…" + name.slice(-11) : name;
      const width = Math.min(w, 21 + label.length * 8.5);
      const left = Math.min(w - width, Math.max(0, x + r + 5));
      const top = [-40, 16, -68, 44, -96, 72, -124, 100]
        .map((offset) => y + offset)
        .find(
          (v) =>
            v >= 0 &&
            v + 23 <= h &&
            !anchors.some(
              (a) =>
                a.x + a.r + 3 > left &&
                a.x - a.r - 3 < left + width &&
                a.y + a.r + 3 > v &&
                a.y - a.r - 3 < v + 23,
            ) &&
            !labels.some((b) => Math.abs(b.top - v) < 25 && b.left < left + width && b.left + b.width > left),
        );
      if (top == null) return;
      labels.push({ left, top, width });
      const edge = Math.max(left, Math.min(x, left + width));
      const leader = draw("line", { x1: x, y1: y, x2: edge, y2: top + 12, stroke: color, "stroke-width": 2 });
      overlay.prepend(leader);
      draw("rect", {
        x: left,
        y: top,
        width,
        height: 23,
        rx: 5,
        fill: "#0e2a32",
        "fill-opacity": 0.94,
      });
      draw("circle", { cx: left + 10, cy: top + 11.5, r: 4, fill: color, stroke: "white" });
      draw("text", { x: left + 19, y: top + 16, fill: "white" }).textContent = label;
    }
    for (const peer of peers) {
      let path = "",
        last: XY | undefined,
        tip: XY | undefined;
      for (const p of peer.sketch ?? []) {
        const xy = at(p);
        if (xy) {
          path += (last ? "L" : "M") + xy.join(" ");
          tip = xy;
        }
        last = xy;
      }
      if (tip) {
        draw("path", {
          d: path,
          fill: "none",
          stroke: "white",
          "stroke-width": 5,
          "stroke-opacity": 0.7,
        });
        draw("path", {
          d: path,
          fill: "none",
          stroke: peer.color,
          "stroke-width": 3,
          "stroke-dasharray": "7 5",
        });
        ring(tip, "Preview · " + peer.name, peer.color);
      }
      const xy = peer.point && at(peer.point);
      if (xy) ring(xy, peer.name, peer.color);
    }
    const here = local && at(local);
    if (here) ring(here, "You", "#166c57");
    if (aim) ring(aim, "", "#ea9828");
    // Reserve every ring before placing labels, regardless of roster order.
    anchors.forEach(nameplate);
  }
  let target: LiveView | undefined,
    previousFrame = 0;
  function cancel() {
    target = undefined;
    cancelAnimationFrame(anim);
    anim = 0;
  }
  function explore() {
    cancel();
    if (detach) liveTable.explore();
  }
  // Preserve a scheduled frame when a newer update arrives. Restarting
  // the animation for each packet can starve slower phones on a busy link.
  function advance(now: number) {
    anim = 0;
    if (!current || !target) return;
    const t = reduce.matches ? 1 : Math.min(1, Math.max(0, (now - previousFrame) / 80));
    previousFrame = now;
    const start = read();
    const end = target;
    const done =
      t === 1 ||
      (Math.abs(start.x - end.x) + Math.abs(start.y - end.y) < 0.01 &&
        Math.abs(delta(start.yaw - end.yaw)) < 0.01 &&
        Math.abs(start.zoom - end.zoom) + Math.abs(start.relief - end.relief) < 0.001);
    setStudyView(current.orbit, done ? end : lerpView(start, end, t), current.fit);
    cached = read();
    current.redraw();
    if (!done && target) anim = requestAnimationFrame(advance);
  }
  function apply(view: LiveView | null) {
    if (!current || !view) return cancel();
    target = view;
    if (!anim) {
      previousFrame = performance.now();
      if (reduce.matches) advance(previousFrame);
      else anim = requestAnimationFrame(advance);
    }
  }
  function select(next?: HTMLButtonElement) {
    if (tool === point) {
      liveTable.point(null);
      local = null;
    }
    aim = undefined;
    tool = next;
    for (const b of [focus, point]) b.setAttribute("aria-pressed", String(tool === b));
    help.textContent =
      tool === point
        ? "Everyone here can see your pointer. Tap or drag on terrain. Select Point again to stop."
        : tool
          ? "Tap terrain to center the table. Use arrows and Enter on the view for keyboard control."
          : "";
    if (current) {
      current.canvas.style.cursor = tool ? "crosshair" : "";
      if (tool) current.canvas.focus({ preventScroll: true });
    }
    paint();
  }
  for (const b of [focus, point]) b.onclick = () => select(b === tool ? undefined : b);
  relief.onchange = () => {
    if (!current) return;
    current.orbit.relief = Number(relief.value);
    current.redraw();
    explore();
  };

  function suspend() {
    if (detach) stopPreview();
    cancel();
    if (tool) select();
    current = clip = cached = undefined;
    peers = [];
    overlay.remove();
    block.hidden = true;
    const finish = detach;
    detach = undefined;
    finish?.();
  }
  function prepare(screen: Screen) {
    if (!enabled) return;
    if (current !== screen) {
      if (cached) setStudyView(screen.orbit, cached, screen.fit);
      current = screen;
      screen.canvas.after(overlay);
      screen.canvas.style.cursor = tool ? "crosshair" : "";
      block.hidden = false;
      detach ??= liveTable.attach({
        slot,
        read,
        apply,
        paint(next: VisualPeer[]) {
          peers = next;
          point.disabled = !liveTable.connected();
          if (point.disabled && tool === point) select();
          paint();
        },
      });
    }
  }
  function frame(screen: Screen, m: Float32Array) {
    if (!enabled || current !== screen) return;
    cached = read();
    clip = m;
    applyStudyFocus(m, screen.frame, screen.orbit, sample);
    const value = String(Math.round(cached.relief * 10) / 10);
    if (value !== relief.value) {
      if (![...relief.options].some((o) => o.value === value)) {
        relief.querySelector("[data-extra]")?.remove();
        const o = new Option(value + "×", value);
        o.dataset.extra = "";
        relief.add(o);
      }
      relief.value = value;
    }
    if (peers.length || local || aim) paint();
  }

  function pick(x: number, y: number) {
    if (!current || !clip || !tool) return;
    const { canvas, points, frame, orbit } = current;
    const xy = hitStudy(clip, frame, points, x, y, canvas.clientWidth, canvas.clientHeight);
    const p = xy && sample(...xy);
    if (tool === point) {
      local = p ?? null;
      liveTable.point(local);
      paint();
    } else if (p) {
      orbit.focus = [p[0], p[1]];
      current.redraw();
      select();
      explore();
    } else help.textContent = "Choose covered terrain inside the study.";
  }
  return {
    prepare,
    frame,
    explore,
    suspend,
    enable(on: boolean) {
      enabled = on;
      if (!on) suspend();
    },
    armed: () => !!tool,
    cancel() {
      if (tool) select();
    },
    pointer(e: PointerEvent, drag: boolean) {
      if (!tool || !current) return false;
      if (drag && tool !== point) return false;
      if (!drag || performance.now() >= nextPick) {
        nextPick = performance.now() + 50;
        aim = undefined;
        const b = current.canvas.getBoundingClientRect();
        pick(e.clientX - b.left, e.clientY - b.top);
      }
      return true;
    },
    keyboard(key: string) {
      if (!tool || !current) return false;
      if (key === "Escape") {
        select();
        return true;
      }
      if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter"].includes(key)) return false;
      const { clientWidth: w, clientHeight: h } = current.canvas;
      aim ??= [w / 2, h / 2];
      if (key === "Enter") {
        pick(...aim);
        return true;
      }
      const i = key === "ArrowLeft" || key === "ArrowRight" ? 0 : 1;
      const step = key === "ArrowUp" || key === "ArrowLeft" ? -8 : 8;
      aim[i] = Math.max(0, Math.min(i ? h : w, aim[i] + step));
      paint();
      return true;
    },
  };
}
