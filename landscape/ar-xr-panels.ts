import { clamp } from "./ar-math.ts";
import { position, rotation, tableHeading } from "./ar-xr-fit.ts";
import { hitMenu, type Menu } from "./ar-xr-menu.ts";

// Metres on a vertical plane relative to the wearer when the panel opens.
// Only these four offsets and dimensions survive the session.
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
const defaults = {
  controls: { x: 0, y: 0, width: 1.12, height: 0.72 },
  status: { x: 0, y: 0.16, width: 1, height: 0.26 },
  legend: { x: 0.9, y: 0.15, width: 0.74, height: 0.6 },
};
type Kind = keyof typeof defaults;
type Point = { x: number; y: number };
type Handle = "move" | "size";
export const panelDepth = 1.4;
export interface HeadsetPanel {
  pose: Float32Array;
  width: number;
  height: number;
  hover?: string;
  dragging?: Handle;
  legend?: HeadsetPanel;
}

function bounded(kind: Kind, rect: Rect): Rect {
  const width = clamp(rect.width, kind === "legend" ? 0.68 : 0.9, 1.45);
  const height =
    kind === "status"
      ? clamp(rect.height, 0.23, 0.4)
      : clamp(rect.height, kind === "legend" ? 0.55 : 0.62, 0.94);
  // Keep the entire header within about 42° horizontally and 32° vertically.
  const right = (kind === "legend" ? 1.3 : 1.25) - width / 2;
  const top = 0.86 - height / 2;
  return { x: clamp(rect.x, -right, right), y: clamp(rect.y, -top, top), width, height };
}

function restore(key: string) {
  const layout = { ...defaults };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    for (const kind of ["controls", "status", "legend"] as const) {
      const rect = saved?.[kind];
      if (rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite))
        layout[kind] = bounded(kind, rect);
    }
  } catch {
    // Storage may be unavailable in private or file sessions.
  }
  return layout;
}

// Project the centre of the current view onto the fixed, yaw-only plane.
// Keep projecting past the edges so a drag never gets stuck at a border.
function aim(pose: Float32Array, viewer: Float32Array): Point | undefined {
  const along = (i: number, offset: boolean) => {
    let dot = 0;
    for (let a = 0; a < 3; a++)
      dot += pose[i + a] * (offset ? viewer[12 + a] - pose[12 + a] : -viewer[8 + a]);
    return dot;
  };
  const dz = along(8, false);
  if (dz > -0.1) return;
  const distance = (-panelDepth - along(8, true)) / dz;
  if (distance <= 0.15 || distance > 4) return;
  return { x: along(0, true) + distance * along(0, false), y: along(4, true) + distance * along(4, false) };
}

function adjust(kind: Kind, rect: Rect, handle: Handle, dx: number, dy: number) {
  if (handle === "move") return bounded(kind, { ...rect, x: rect.x + dx, y: rect.y + dy });
  // Match Quest. Looking right widens the panel and down makes it taller.
  return bounded(kind, { ...rect, width: rect.width + dx, height: rect.height - dy });
}

interface Grab {
  kind: Kind;
  source?: object;
  handle: Handle;
  start: Point;
  preview: Rect;
}
const input = (event: Event) => (event as Event & { inputSource?: object }).inputSource;

export function headsetPanels(scope: string) {
  const key = "landform.xr.headset.1." + scope;
  const layout = restore(key);
  let basis: Float32Array | undefined;
  let kind: Kind = "status";
  let target: Kind = kind;
  let point: Point | undefined;
  let hover: string | undefined;
  let grab: Grab | undefined;
  const held = new Set<object | undefined>();
  let pressed: { target: Kind; hover?: string } | undefined;
  let pending: typeof pressed;

  function recenter() {
    basis = point = hover = grab = pressed = pending = undefined;
  }

  function reset() {
    recenter();
    Object.assign(layout, defaults);
    try {
      localStorage.removeItem(key);
    } catch {
      // Continue with session-only defaults.
    }
  }

  function project(viewer: Float32Array, id: Kind, menu?: Menu): HeadsetPanel {
    const active = grab?.kind === id ? grab : undefined;
    const { x, y, width, height } = active?.preview ?? layout[id];
    const hover = point
      ? hitMenu(menu, 0.5 + (point.x - x) / width, 0.5 - (point.y - y) / height)
      : undefined;
    const pose = basis?.slice() ?? rotation(position(viewer));
    pose[12] += x * pose[0];
    pose[13] += y;
    pose[14] += x * pose[2];
    return { pose, width, height, hover, dragging: active?.handle };
  }

  function frame(viewer: Float32Array, menu?: Menu, legend?: Menu, inspecting = false): HeadsetPanel {
    const active = menu ? "controls" : "status";
    if (active !== kind || (grab?.kind === "legend" && !legend)) recenter();
    kind = active;
    const heading = tableHeading(viewer);
    // Keep status and the inspector reachable as the wearer walks or turns.
    // Never chase a deliberate gaze adjustment or latch a vertical start pose.
    if (basis && heading && (!menu || inspecting) && !grab) {
      const facing = basis[0] * heading[0] + basis[2] * heading[1];
      const travel = Math.hypot(viewer[12] - basis[12], viewer[13] - basis[13], viewer[14] - basis[14]);
      if (facing < 0.5 || travel > 0.65) basis = undefined;
    }
    if (!basis && heading) basis = rotation(position(viewer), ...heading);
    point = basis ? aim(basis, viewer) : undefined;
    if (grab && point)
      grab.preview = adjust(
        grab.kind,
        layout[grab.kind],
        grab.handle,
        point.x - grab.start.x,
        point.y - grab.start.y,
      );
    const panel = project(viewer, kind, menu);
    // The side legend is on top. A captured grip, even outside its panel,
    // still belongs exclusively to the hand that started the drag.
    if (legend && !menu) panel.legend = project(viewer, "legend", legend);
    target = grab?.kind ?? (panel.legend?.hover !== undefined ? "legend" : kind);
    if (target === "legend") panel.hover = undefined;
    else if (panel.legend) panel.legend.hover = undefined;
    hover = panel.legend?.hover ?? panel.hover;
    return panel;
  }

  function begin(event: Event) {
    const source = input(event);
    held.add(source);
    pending = undefined;
    // A second hand can join a tabletop gesture, never acquire a grip or
    // activate a button reached by the first hand while it was held.
    if (held.size > 1) {
      pressed = undefined;
      return;
    }
    pressed = { target, hover };
    if ((hover === "move" || hover === "size") && point) {
      grab = { source, kind: target, handle: hover, start: point, preview: layout[target] };
    }
  }
  // A completed WebXR gesture emits select then selectend. Interrupted
  // gestures emit selectend alone. Never save an interrupted preview or
  // let a release after tracking loss place a flag or activate a button.
  function select(event: Event) {
    const source = input(event);
    if (!held.has(source)) return !!held.size;
    if (!grab) {
      pending = pressed;
      return !pending;
    }
    if (grab.source === source && point) {
      layout[grab.kind] = grab.preview;
      try {
        localStorage.setItem(key, JSON.stringify(layout));
      } catch {
        // Keep the adjusted panel for this session.
      }
    }
    return true;
  }
  function acceptsSelect() {
    const same = !pending || (pending.target === target && pending.hover === hover);
    pending = undefined;
    return same;
  }
  function drop(source?: object) {
    held.delete(source);
    if (grab?.source === source) grab = undefined;
  }
  return {
    frame,
    begin,
    select,
    acceptsSelect,
    end: (event: Event) => drop(input(event)),
    drop,
    recenter,
    reset,
    get inUse() {
      return !!grab || hover !== undefined;
    },
  };
}
