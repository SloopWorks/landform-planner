import { clamp } from "./ar-math.ts";
import { rotation, tableHeading, type XYZ } from "./ar-xr-fit.ts";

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

// This offset belongs only to the current view. Never move the tracked
// anchor itself. Freeze the horizontal axis and distance at each pickup.
interface Axis {
  x: number;
  z: number;
  distance: number;
  offsetX: number;
  offsetZ: number;
  travel: number;
}

// One gesture model in the tabletop's XZ plane or a phone's XY screen.
// Compare to the initial vector, never integrate incremental tracking noise.
export function tableView() {
  let angle = 0,
    zoom = 1;
  let offsetX = 0,
    offsetZ = 0;
  let relative: { x: number; z: number; heading: [number, number] } | undefined;
  let initial:
    | {
        length: number;
        bearing: number;
        angle: number;
        zoom: number;
        x: number;
        y: number;
        axis?: Axis;
        metresPerPixel?: number;
      }
    | undefined;
  function track(anchor: XYZ, viewer: Float32Array, heading: [number, number]) {
    relative = {
      x: anchor[0] - viewer[12],
      z: anchor[2] - viewer[14],
      heading: tableHeading(viewer) ?? heading,
    };
  }
  function depthAxis(): Axis | undefined {
    if (!relative) return;
    const x = relative.x + offsetX,
      z = relative.z + offsetZ;
    const distance = Math.hypot(x, z);
    return {
      x: distance >= 0.001 ? x / distance : relative.heading[1],
      z: distance >= 0.001 ? z / distance : -relative.heading[0],
      distance,
      offsetX,
      offsetZ,
      travel: 0,
    };
  }
  function shift(axis: Axis, delta: number) {
    // An out-of-range placement can move smoothly back into range, but
    // reversing course cannot undo progress toward the nearest limit.
    const min = Math.min(axis.travel, 0.45 - axis.distance);
    const max = Math.max(axis.travel, 3 - axis.distance);
    axis.travel = clamp(delta, min, max);
    offsetX = axis.offsetX + axis.travel * axis.x;
    offsetZ = axis.offsetZ + axis.travel * axis.z;
  }
  const boundedZoom = (value: number) => clamp(value, 0.5, 3);
  function transform(a: Point, b: Point, minimum: number, metresPerPixel?: number) {
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (!Number.isFinite(length) || length < minimum || (metresPerPixel === undefined && length > 1.9))
      return false;
    const bearing = Math.atan2(dy, dx);
    const x = (a.x + b.x) / 2,
      y = (a.y + b.y) / 2;
    initial ??= { length, bearing, angle, zoom, x, y, axis: depthAxis(), metresPerPixel };
    const { axis } = initial;
    if (axis) {
      // Hand positions are world X,Z in metres. Screen Y increases downward,
      // so an upward two-finger drag pushes away regardless of device yaw.
      const displacement =
        initial.metresPerPixel === undefined
          ? (x - initial.x) * axis.x + (y - initial.y) * axis.z
          : (initial.y - y) * initial.metresPerPixel;
      shift(axis, displacement);
    }
    angle = initial.angle + bearing - initial.bearing;
    zoom = boundedZoom((initial.zoom * length) / initial.length);
    return true;
  }
  function matrix(center: XYZ, heading: [number, number]) {
    const yaw = Math.atan2(heading[1], heading[0]) + angle;
    const m = rotation(
      [center[0] + offsetX, center[1], center[2] + offsetZ],
      Math.cos(yaw) * zoom,
      Math.sin(yaw) * zoom,
    );
    m[5] = zoom; // same physical scale for elevation as for east and south
    return m;
  }
  function command(id: string) {
    if (id === "turn-left") angle -= Math.PI / 12;
    if (id === "turn-right") angle += Math.PI / 12;
    if (id === "zoom-in") zoom = boundedZoom(zoom * 1.25);
    if (id === "zoom-out") zoom = boundedZoom(zoom / 1.25);
    if (id === "nearer" || id === "farther") {
      const axis = depthAxis();
      if (axis) shift(axis, id === "nearer" ? -0.15 : 0.15);
    }
    if (id === "fit-table") {
      initial = undefined;
      offsetX = offsetZ = 0;
      angle = 0;
      zoom = 1;
    }
  }
  function label(includeDistance = true) {
    const degrees = ((Math.round((angle * 180) / Math.PI) % 360) + 360) % 360;
    const axis = includeDistance ? depthAxis() : undefined;
    return (
      Math.round(zoom * 100) +
      "% · " +
      degrees +
      "° from start" +
      (axis ? " · " + axis.distance.toFixed(2) + " m away" : "")
    );
  }
  return {
    matrix,
    command,
    track,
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
  function drop(source?: Source) {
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
    if (!view.transform(a, b, 18, 1.5 / Math.max(1, root.clientHeight))) cancel();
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
    end: (event: Event) => drop(input(event)),
    drop,
    cancel,
    get active() {
      return paired;
    },
    destroy() {
      events.abort();
    },
  };
}
