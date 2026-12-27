import { clamp } from "./ar-math.ts";
import { rotation, type XYZ } from "./ar-xr-fit.ts";

interface Source {
  targetRayMode?: string;
  targetRaySpace?: object;
  gripSpace?: object | null;
  hand?: { get(name: string): object | undefined };
}
const input = (event: Event) => (event as Event & { inputSource?: Source }).inputSource;

interface Pose {
  transform: { matrix: Float32Array };
  emulatedPosition?: boolean;
}
interface Frame {
  getPose(space: object, base: object): Pose | null;
  getJointPose?(space: object, base: object): Pose | null;
}
type Point = { x: number; y: number };

function handPoint(source: Source, frame: Frame, base: object): Point | undefined {
  const joint = source.hand?.get("index-finger-tip");
  const grip = source.gripSpace ?? source.targetRaySpace;
  const pose =
    joint && frame.getJointPose ? frame.getJointPose(joint, base) : grip && frame.getPose(grip, base);
  if (!pose || pose.emulatedPosition || !pose.transform.matrix.every(Number.isFinite)) return;
  const matrix = pose.transform.matrix;
  // The tabletop is horizontal. Lifting one hand must not stretch the terrain.
  return { x: matrix[12], y: matrix[14] };
}

// One gesture model in the tabletop's XZ plane or a phone's XY screen.
// Compare to the initial vector, never integrate incremental tracking noise.
export function tableView() {
  let angle = 0,
    zoom = 1;
  let initial: { length: number; bearing: number; angle: number; zoom: number } | undefined;
  const boundedZoom = (value: number) => clamp(value, 0.5, 3);
  function transform(a: Point, b: Point, minimum: number) {
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (!Number.isFinite(length) || length < minimum) return false;
    const bearing = Math.atan2(dy, dx);
    initial ??= { length, bearing, angle, zoom };
    angle = initial.angle + bearing - initial.bearing;
    zoom = boundedZoom((initial.zoom * length) / initial.length);
    return true;
  }
  function matrix(center: XYZ, heading: [number, number]) {
    const yaw = Math.atan2(heading[1], heading[0]) + angle;
    const m = rotation(center, Math.cos(yaw) * zoom, Math.sin(yaw) * zoom);
    m[5] = zoom; // same physical scale for elevation as for east and south
    return m;
  }
  function command(id: string) {
    if (id === "turn-left") angle -= Math.PI / 12;
    if (id === "turn-right") angle += Math.PI / 12;
    if (id === "zoom-in") zoom = boundedZoom(zoom * 1.25);
    if (id === "zoom-out") zoom = boundedZoom(zoom / 1.25);
    if (id === "fit-table") {
      angle = 0;
      zoom = 1;
    }
  }
  function label() {
    const degrees = ((Math.round((angle * 180) / Math.PI) % 360) + 360) % 360;
    return Math.round(zoom * 100) + "% · " + degrees + "° from start";
  }
  return {
    matrix,
    command,
    label,
    transform,
    release() {
      initial = undefined;
    },
  };
}

export function tableGestures(root: HTMLElement, allowed: () => boolean) {
  const view = tableView();
  const hands = new Set<Source>();
  const touches = new Map<number, Point>();
  let paired = false,
    cancelled = false,
    ignoreTapUntil = 0;
  function begin(event: Event) {
    const source = input(event);
    if (!source || (!source.hand && !source.gripSpace && source.targetRayMode !== "tracked-pointer")) return;
    if (!hands.size && (touches.size || !allowed())) return;
    hands.add(source);
    paired ||= hands.size === 2;
    if (hands.size > 2 || !allowed()) cancel();
  }
  function update(frame: Frame, base: object) {
    if (!paired || cancelled || hands.size !== 2) return;
    const [left, right] = hands;
    const a = handPoint(left, frame, base),
      b = handPoint(right, frame, base);
    if (!a || !b || !view.transform(a, b, 0.065)) cancel();
  }
  function select(event: Event) {
    const source = input(event);
    if (source && hands.has(source)) return paired || cancelled;
    return paired || cancelled || performance.now() < ignoreTapUntil;
  }
  function cancel() {
    view.release();
    cancelled = !!(hands.size || touches.size);
  }
  function release() {
    cancel();
    if (!cancelled) paired = false;
  }
  function end(event: Event) {
    const source = input(event);
    if (source && hands.delete(source)) release();
  }

  // Screen-mode browsers expose one transient WebXR source per tap. Use
  // actual touch positions on the transparent space outside the DOM panels.
  function touchStart(event: PointerEvent) {
    if (event.pointerType !== "touch" || hands.size || !allowed()) return;
    if (!(event.target instanceof Element) || event.target.closest(".far-xr-panel")) return;
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    paired ||= touches.size === 2;
    if (touches.size > 2) cancel();
    touchMove(event);
  }
  function touchMove(event: PointerEvent) {
    if (!touches.has(event.pointerId)) return;
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (cancelled || touches.size !== 2) return;
    const [a, b] = touches.values();
    if (!view.transform(a, b, 18)) cancel();
  }
  function touchEnd(event: PointerEvent) {
    if (!touches.delete(event.pointerId)) return;
    // A browser can deliver a screen select just after the last pointerup.
    // Discard it after a paired gesture or an interrupted single contact.
    if (paired || cancelled || event.type === "pointercancel") ignoreTapUntil = performance.now() + 250;
    release();
  }
  const events = new AbortController();
  const options = { signal: events.signal };
  root.addEventListener("pointerdown", touchStart, options);
  root.addEventListener("pointermove", touchMove, options);
  root.addEventListener("pointerup", touchEnd, options);
  root.addEventListener("pointercancel", touchEnd, options);
  return {
    view,
    begin,
    update,
    select,
    end,
    cancel,
    get active() {
      return paired;
    },
    destroy() {
      events.abort();
    },
  };
}
