import type { FlowFrame } from "./flow-gl.ts";
import type { FlowNetwork } from "./flow-network.ts";

import type { XY } from "./types.ts";

export type FlowMarks = { points: XY[]; color: string; width: number }[];

type Segment = {
  x: number;
  y: number;
  dx: number;
  dy: number;
  distance: number;
  length: number;
};

// Distance increases toward the outlet. Use the same phase on every tributary,
// including when a pan has clipped some of the upstream links.
export function nextCrest(distance: number, spacing: number, seconds: number) {
  const cycles = seconds * 0.52 - distance / spacing;
  return (cycles - Math.floor(cycles)) * spacing;
}

function project(network: FlowNetwork, view: DOMRect, width: number, height: number) {
  const scale = width / view.width;
  const bands = Array.from({ length: 12 }, () => new Path2D());
  const segments: Segment[] = [];
  for (const path of network.paths) {
    const band = bands[(path.partial ? 6 : 0) + Math.round(path.width * 5)];
    let distance = path.start * scale;
    let x = (path.points[0][0] - view.x) * scale,
      y = (path.points[0][1] - view.y) * scale;
    band.moveTo(x, y);
    for (let i = 1; i < path.points.length; i++) {
      const nextX = (path.points[i][0] - view.x) * scale;
      const nextY = (path.points[i][1] - view.y) * scale;
      const length = Math.hypot(nextX - x, nextY - y);
      band.lineTo(nextX, nextY);
      if (
        length &&
        Math.max(x, nextX) > -24 &&
        Math.min(x, nextX) < width + 24 &&
        Math.max(y, nextY) > -24 &&
        Math.min(y, nextY) < height + 24
      ) {
        segments.push({ x, y, dx: (nextX - x) / length, dy: (nextY - y) / length, distance, length });
      }
      x = nextX;
      y = nextY;
      distance += length;
    }
  }
  return { bands, segments, scale };
}

// Draw the banks once per view. Animation only repaints the moving crests.
function banks(ctx: CanvasRenderingContext2D, paths: Path2D[], weight: number) {
  ctx.lineJoin = ctx.lineCap = "round";
  for (const [margin, color] of [
    [2.2, "#032643"],
    [0, "#008ce2"],
    [-1.5, "#19cbff"],
  ] as const) {
    paths.forEach((p, i) => {
      ctx.strokeStyle = i < 6 || margin > 0 ? color : margin === 0 ? "#64baff" : "#a5deff";
      ctx.lineWidth = weight * (2.7 + (2.45 * (i % 6)) / 5 + margin);
      ctx.stroke(p);
    });
  }
}

function pulses(ctx: CanvasRenderingContext2D, segments: Segment[], spacing: number, time: number) {
  ctx.beginPath();
  for (const { x, y, dx, dy, distance, length } of segments) {
    for (let s = nextCrest(distance, spacing, time); s < length; s += spacing) {
      const a = x + dx * s,
        b = y + dy * s;
      // V-shaped bow and a narrow wake. All dimensions are CSS pixels.
      ctx.moveTo(a + dx * 3, b + dy * 3);
      ctx.lineTo(a - dx * 5 - dy * 4, b - dy * 5 + dx * 4);
      ctx.lineTo(a - dx * 3 - dy, b - dy * 3 + dx);
      ctx.lineTo(a - dx * 11, b - dy * 11);
      ctx.lineTo(a - dx * 3 + dy, b - dy * 3 - dx);
      ctx.lineTo(a - dx * 5 + dy * 4, b - dy * 5 - dx * 4);
      ctx.closePath();
    }
  }
  ctx.strokeStyle = "#006295";
  ctx.lineWidth = 1.4;
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.fillStyle = "#fff";
  ctx.fill();
}

export function mapRenderer(svg: SVGSVGElement, canvas: HTMLCanvasElement, seconds: () => number) {
  const ctx = canvas.getContext("2d")!;
  const base = document.createElement("canvas");
  const ink = base.getContext("2d")!;
  let previous: FlowNetwork | undefined,
    camera = "",
    raf = 0;
  let lines: ReturnType<typeof project>;
  return (frame: FlowFrame | null, crossings: FlowMarks) => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (!frame) {
      canvas.hidden = true;
      if (previous) {
        previous = undefined;
        canvas.width = base.width = 0;
        lines = { bands: [], segments: [], scale: 1 };
      }
      return;
    }
    const { width, height } = svg.getBoundingClientRect();
    const view = svg.viewBox.baseVal;
    if (!width || !height || !view.width) return;
    const dpr = Math.min(devicePixelRatio || 1, 2, Math.sqrt(8_388_608 / (width * height)));
    const key = [view.x, view.y, view.width, view.height, width, height, dpr].join();
    const weight = Math.min(1, Math.max(0.72, width / 680));
    if (frame.network !== previous || key !== camera) {
      camera = key;
      previous = frame.network;
      canvas.width = base.width = Math.ceil(width * dpr);
      canvas.height = base.height = Math.ceil(height * dpr);
      lines = project(previous, view, width, height);
      ink.scale(dpr, dpr);
      banks(ink, lines.bands, weight);
    }
    canvas.hidden = false;
    const spacing = Math.min(135, Math.max(38, frame.spacing * lines.scale));
    let last = -Infinity;
    function draw(now: number) {
      if (now - last >= 31) {
        last = now;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(base, 0, 0);
        ctx.scale(dpr, dpr);
        pulses(ctx, lines.segments, spacing, seconds());
        ctx.lineWidth = 1;
        ctx.strokeStyle = "#17392b";
        for (const mark of crossings) {
          ctx.fillStyle = mark.color;
          for (const [x, y] of mark.points) {
            ctx.beginPath();
            ctx.arc(
              (x - view.x) * lines.scale,
              (y - view.y) * lines.scale,
              (mark.width * weight) / 2,
              0,
              Math.PI * 2,
            );
            ctx.fill();
            ctx.stroke();
          }
        }
      }
      if (frame?.playing && !document.hidden) raf = requestAnimationFrame(draw);
    }
    draw(performance.now());
  };
}
