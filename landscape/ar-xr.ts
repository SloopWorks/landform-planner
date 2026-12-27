import { legendSample, type LegendItem, type LegendSection } from "./legend.ts";
import { legendRows } from "./ar-legend.ts";
import { xrMenu, backdrops, type Backdrop, type Menu } from "./ar-xr-menu.ts";
import { headsetPanels } from "./ar-xr-panels.ts";
import type { ARLayer, ARPoint } from "./ar-contract.ts";
import { type Eye, type SceneSpec, type Surface, xrRenderer } from "./ar-xr-gl.ts";
import {
  baseline,
  finite,
  intersectPlane,
  lowTable,
  position,
  registerFlags,
  rotation,
  tableHeading,
  type Plane,
  type XYZ,
} from "./ar-xr-fit.ts";

export interface XRConfig extends SceneSpec {
  b: ARPoint;
  root: HTMLElement;
  surfacePlacement?: boolean;
  layoutScope?: string;
  signal?: AbortSignal;
  available?: ARLayer[];
  legend?: LegendSection[];
  designKey?: readonly LegendItem[];
  onLayers?: (shown: Set<string>) => void;
  report: (message: string) => void;
  end: () => void;
}
interface XRControls {
  stop: () => void;
  reset: () => void;
}
// WebXR is feature-detected. Use only the small API subset needed here.
type Space = object;
interface Pose {
  transform: { matrix: Float32Array };
  emulatedPosition?: boolean;
}
interface Viewer extends Pose {
  views: Eye[];
}
interface Anchor {
  anchorSpace: Space;
  delete(): void;
}
interface Hit {
  getPose(space: Space): Pose | null;
  createAnchor?(): Promise<Anchor>;
}
interface Source {
  cancel(): void;
}
interface Frame {
  getViewerPose(space: Space): Viewer | null;
  getPose(space: Space, base: Space): Pose | null;
  getHitTestResults?(src: Source): Hit[];
  detectedPlanes?: Set<Plane>;
  createAnchor?(transform: object, space: Space): Promise<Anchor>;
}
interface Session extends EventTarget {
  visibilityState: string;
  enabledFeatures?: readonly string[];
  domOverlayState?: object | null;
  environmentBlendMode: string;
  requestReferenceSpace(kind: string): Promise<EventTarget>;
  requestHitTestSource?(opts: { space: Space }): Promise<Source>;
  updateRenderState(opts: { baseLayer: Surface; depthNear: number; depthFar: number }): void;
  requestAnimationFrame(cb: (t: number, f: Frame) => void): number;
  cancelAnimationFrame(id: number): void;
  end(): Promise<void>;
}
interface XR {
  isSessionSupported(mode: string): Promise<boolean>;
  requestSession(
    mode: string,
    opts: { optionalFeatures: string[]; domOverlay: { root: HTMLElement } },
  ): Promise<Session>;
}
interface XRHost {
  navigator?: { xr?: XR };
  XRWebGLLayer?: new (
    session: Session,
    gl: WebGLRenderingContext,
    init: { alpha: boolean; antialias: boolean },
  ) => Surface;
  XRRigidTransform?: new (pos: { x: number; y: number; z: number }) => object;
}
const host = globalThis as XRHost;
const mode = "immersive-ar";
export async function xrAvailable() {
  try {
    const xr = host.navigator?.xr;
    return !!(globalThis.isSecureContext && host.XRWebGLLayer && xr && (await xr.isSessionSupported(mode)));
  } catch {
    return false;
  }
}

interface Mark {
  at: XYZ;
  anchor?: Anchor;
}
interface Target {
  point: XYZ;
  hit?: Hit;
}
const distance = (a: XYZ, b: XYZ) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const validPose = (p?: Pose | null): p is Pose =>
  !!p && !p.emulatedPosition && p.transform.matrix.every(Number.isFinite);

function ground(frame: Frame, view: Float32Array, local: Space, source?: Source) {
  const origin = position(view);
  let result: Target | undefined;
  function consider(point: XYZ, hit?: Hit) {
    const d = distance(origin, point);
    if (
      finite(point) &&
      d >= 0.2 &&
      d <= 8 &&
      point[1] < origin[1] - 0.06 &&
      (!result || d < distance(origin, result.point))
    )
      result = { point, hit };
  }
  if (source) {
    for (const hit of frame.getHitTestResults?.(source) ?? []) {
      const pose = hit.getPose(local);
      if (validPose(pose) && pose.transform.matrix[5] >= 0.84) consider(position(pose.transform.matrix), hit);
    }
    if (result) return result;
  }
  // Quest can expose the user's room setup as bounded planes even without a hit-test source.
  let planes: Set<Plane> | undefined;
  try {
    planes = frame.detectedPlanes;
  } catch {
    return;
  }
  if (planes) {
    for (const plane of planes) {
      if (plane.orientation === "vertical") continue;
      const pose = frame.getPose(plane.planeSpace, local);
      if (!validPose(pose)) continue;
      const at = intersectPlane(view, pose.transform.matrix, plane.polygon);
      if (at) consider(at);
    }
  }
  return result;
}

function create(frame: Frame, target: Target, local: Space) {
  try {
    if (target.hit?.createAnchor) return target.hit.createAnchor();
    if (frame.createAnchor && host.XRRigidTransform) {
      const [x, y, z] = target.point;
      return frame.createAnchor(new host.XRRigidTransform({ x, y, z }), local);
    }
  } catch {
    /* Native anchors are optional. Static hits are valid only until tracking resets. */
  }
}
function dispose(anchor?: Anchor) {
  try {
    anchor?.delete();
  } catch {
    /* The system may have already removed the anchor. */
  }
}

export function startXR(config: XRConfig): Promise<XRControls> {
  const { signal } = config;
  if (!signal) return openXR(config);
  // Browser permission prompts and reference-space requests cannot themselves
  // be cancelled. Release the caller now and let openXR discard late grants.
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    openXR(config)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", cancel));
  });
}

async function openXR(config: XRConfig): Promise<XRControls> {
  const { signal } = config;
  const xr = host.navigator?.xr,
    Layer = host.XRWebGLLayer;
  if (!globalThis.isSecureContext || !xr || !Layer)
    throw Error("Spatial AR needs HTTPS and a compatible WebXR browser. Use Camera instead.");
  if (config.tabletop) {
    if (!Number.isFinite(config.spanFt) || config.spanFt <= 0 || !finite(config.center))
      throw Error("A tabletop model needs a valid study outline.");
  } else if (!finite(config.a) || !finite(config.b) || baseline(config.a, config.b) < 3)
    throw Error("Choose two ground flags at least 3 m apart.");
  const low = config.tabletop && !config.surfacePlacement;
  // Do not await a capability query here. requestSession must consume the button's activation.
  const session = await xr.requestSession(mode, {
    optionalFeatures: low ? ["dom-overlay"] : ["hit-test", "plane-detection", "anchors", "dom-overlay"],
    domOverlay: { root: config.root },
  });
  if (signal?.aborted) {
    void session.end().catch(() => {});
    throw signal.reason;
  }
  let closed = false,
    started = false,
    request: number | undefined,
    source: Source | undefined,
    local: EventTarget | undefined;
  let gl: WebGLRenderingContext | undefined, renderer: ReturnType<typeof xrRenderer> | undefined;
  const canvas = document.createElement("canvas");
  let backdrop: Backdrop = "Room",
    page = 0;
  let menu: Menu | undefined;
  const dom = !!session.domOverlayState;
  const panels = dom ? undefined : headsetPanels(config.layoutScope ?? "guest");
  const tools = dom ? config.root.querySelector?.<HTMLElement>("#far-xr-tools") : null;
  const canHide = config.tabletop && session.environmentBlendMode === "alpha-blend";
  const choices = config.available ?? config.layers;
  const shown = new Set(config.layers.map((l) => l.id));
  // Derive the key only at session entry and after layer toggles. Both
  // menu renderers consume the same four rows and navigation commands.
  const visible = () => choices.filter((l) => shown.has(l.id));
  let entries: ReturnType<typeof legendRows> = [];
  function refreshLegend(draw: ReturnType<typeof xrRenderer>) {
    entries = legendRows(draw.hasTint ? (config.legend ?? []) : [], draw.retained, config.designKey);
  }
  let legendPage = -1;
  let placed = false,
    expanded = false;
  function model() {
    return xrMenu(choices, shown, canHide ? backdrop : undefined, page, entries, legendPage);
  }
  function renderTools() {
    if (!tools) return;
    tools.hidden = !placed;
    const { rows, controls, nav } = model();
    const buttons = expanded ? [...rows.slice(3), ...controls, ...nav] : [];
    buttons.unshift({
      id: "menu",
      label: expanded ? "Hide controls" : canHide ? "Layers & background" : "Layers",
    });
    const focus = tools.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.command
      : null;
    tools.replaceChildren(
      ...buttons.map(({ id, label, pressed, sample }) => {
        if (sample) {
          const row = document.createElement("div");
          row.className = "far-key-row layer-key";
          if (sample.color) row.append(legendSample({ ...sample, color: sample.color }));
          row.append(sample.title === label ? label : sample.title + " · " + label);
          return row;
        }
        const btn = document.createElement("button");
        btn.dataset.command = id;
        btn.textContent = label;
        if (pressed !== undefined) btn.setAttribute("aria-pressed", String(pressed));
        btn.onclick = () => command(id);
        return btn;
      }),
    );
    if (focus) {
      const button =
        Array.from(tools.querySelectorAll("button")).find((el) => el.dataset.command === focus) ??
        tools.querySelector("button");
      button?.focus({ preventScroll: true });
      button?.scrollIntoView({ block: "nearest" });
    }
  }
  function command(id: string) {
    if (!placed || closed) return;
    if (id === "reset") return reset();
    if (id === "exit") return stop();
    if (id === "close") {
      menu = undefined;
      return;
    }
    if (id === "menu") expanded = !expanded;
    if (id === "legend") legendPage = 0;
    if (id === "layers") legendPage = -1;
    if (id === "prior-key" || id === "next-key") {
      const total = Math.ceil(entries.length / 4);
      if (total) legendPage = (legendPage + (id === "next-key" ? 1 : -1) + total) % total;
    }
    if (id === "next") page = (page + 1) % Math.max(1, Math.ceil(choices.length / 4));
    if (canHide && backdrops.includes(id as Backdrop)) backdrop = id as Backdrop;
    if (id.startsWith("layer-")) {
      const key = id.slice(6);
      if (shown.has(key)) shown.delete(key);
      else shown.add(key);
      if (renderer) {
        renderer.setLayers(visible());
        refreshLegend(renderer);
      }
      config.onLayers?.(new Set(shown));
    }
    if (menu) menu = model();
    renderTools();
  }
  function releaseView() {
    panels?.recenter();
    menu = undefined;
    backdrop = "Room";
    legendPage = -1;
    placed = expanded = false;
    if (tools) tools.hidden = true;
  }
  const marks: Mark[] = [];
  let selected = false,
    previous: XYZ | undefined,
    heading: [number, number] | null = null,
    last = "",
    problem = "",
    lost: number | undefined;
  const report = (text: string) => {
    if (last !== text && !closed) {
      last = text;
      config.report(text);
    }
  };
  function reset() {
    releaseView();
    for (const m of marks.splice(0)) dispose(m.anchor);
    selected = false;
    previous = undefined;
    heading = null;
    lost = undefined;
    problem = "";
  }
  function select(event: Event) {
    if (panels?.select(event)) return;
    if (previous || panels) selected = true;
  }
  function before(event: Event) {
    if (
      event.target instanceof Element &&
      event.target.closest("#far-immersive .far-xr-panel,#far-xr-tools,button,input,a,select,[role=button]")
    )
      event.preventDefault();
  }
  function onVisibility() {
    if (session.visibilityState !== "visible") {
      reset();
      report("Session paused. Recheck alignment when you return.");
    }
  }
  function cleanup() {
    if (closed) return false;
    closed = true;
    signal?.removeEventListener("abort", stop);
    session.removeEventListener("end", cleanup);
    session.removeEventListener("select", select);
    if (panels) {
      session.removeEventListener("selectstart", panels.begin);
      session.removeEventListener("selectend", panels.end);
    }
    session.removeEventListener("squeeze", reset);
    session.removeEventListener("visibilitychange", onVisibility);
    local?.removeEventListener("reset", reset);
    config.root.removeEventListener("beforexrselect", before);
    canvas.removeEventListener("webglcontextlost", failed);
    window.removeEventListener("pagehide", stop);
    if (request !== undefined) session.cancelAnimationFrame(request);
    try {
      source?.cancel();
    } catch {
      /* ended */
    }
    reset();
    tools?.replaceChildren();
    renderer?.destroy();
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    if (started) config.end();
    return true;
  }
  function stop() {
    if (cleanup()) void session.end().catch(() => {});
  }
  function failed() {
    report("Spatial tracking ended. Restart AR or use Camera.");
    stop();
  }
  session.addEventListener("end", cleanup);
  signal?.addEventListener("abort", stop, { once: true });
  window.addEventListener("pagehide", stop);
  const check = () => {
    if (closed) throw Error("Spatial AR closed before alignment.");
  };
  try {
    if (session.environmentBlendMode === "opaque")
      throw Error("Passthrough is unavailable. Use Camera instead.");
    gl =
      canvas.getContext("webgl", {
        alpha: true,
        antialias: true,
        xrCompatible: true,
      } as WebGLContextAttributes) ?? undefined;
    if (!gl) throw Error("WebGL is unavailable for spatial AR.");
    await (gl as WebGLRenderingContext & { makeXRCompatible?: () => Promise<void> }).makeXRCompatible?.();
    check();
    const surface = new Layer(session, gl, { alpha: true, antialias: true });
    session.updateRenderState({ baseLayer: surface, depthNear: 0.05, depthFar: config.tabletop ? 30 : 350 });
    const space = (local = await session.requestReferenceSpace("local"));
    check();
    if (!low && session.requestHitTestSource) {
      try {
        const viewer = await session.requestReferenceSpace("viewer");
        check();
        source = await session.requestHitTestSource({ space: viewer });
        if (closed) source.cancel();
      } catch {
        /* Fall back to detected planes. */
      }
    }
    check();
    if (!low && !source && session.enabledFeatures && !session.enabledFeatures.includes("plane-detection"))
      throw Error("Spatial AR needs surface detection. Check permissions or use Camera.");
    const draw = (renderer = xrRenderer(gl, config, !!session.domOverlayState));
    refreshLegend(draw);
    function place(frame: Frame, target: Target) {
      const mark: Mark = { at: target.point };
      marks.push(mark);
      const pending = create(frame, target, space);
      pending?.then(
        (anchor) => {
          if (closed || !marks.includes(mark)) dispose(anchor);
          else mark.anchor = anchor;
        },
        () => {
          /* Keep this session-local point, explicitly labelled as such. */
        },
      );
    }
    function next() {
      if (!closed) request = session.requestAnimationFrame(tick);
    }
    function tick(t: number, frame: Frame) {
      request = undefined;
      if (closed) return;
      try {
        if (session.visibilityState !== "visible") {
          draw.clear(surface);
          reset();
          next();
          return;
        }
        const viewer = frame.getViewerPose(space);
        let tracked = validPose(viewer);
        for (const m of marks) {
          if (!m.anchor) continue;
          const pose = frame.getPose(m.anchor.anchorSpace, space);
          if (!validPose(pose)) tracked = false;
          else m.at = position(pose.transform.matrix);
        }
        if (!tracked || !viewer) {
          releaseView();
          draw.clear(surface);
          selected = false;
          previous = undefined;
          lost ??= t;
          if (t - lost > 1200) reset();
          report("Tracking lost. Hold still and scan the surface again.");
          next();
          return;
        }
        lost = undefined;
        const matrix = viewer.transform.matrix;
        let panel = panels?.frame(matrix, menu);
        if (selected && panel?.hover === "reset-layout") {
          panels?.reset();
          panel = panels?.frame(matrix, menu);
          selected = false;
        }
        if ((!placed && panel?.hover !== undefined) || panel?.hover === "move" || panel?.hover === "size")
          selected = false;
        const need = config.tabletop ? 1 : 2;
        if (low && !marks.length) {
          const start = lowTable(matrix);
          if (start) {
            heading = start.heading;
            marks.push({ at: start.point });
          } else problem = "Tilt up a little so the model has a clear heading.";
        }
        const target = !low && marks.length < need ? ground(frame, matrix, space, source) : undefined;
        const stable = !!(target && previous && distance(target.point, previous) < 0.1);
        if (target && stable && selected) {
          problem = "";
          if (config.tabletop) {
            heading = tableHeading(matrix);
            if (heading) place(frame, target);
            else problem = "Tilt up a little so the model has a clear heading.";
          } else if (!marks.length) place(frame, target);
          else {
            const match = registerFlags(config.a, config.b, marks[0].at, target.point);
            if ("problem" in match) problem = match.problem;
            else place(frame, target);
          }
        }
        const interact = placed && selected && !dom;
        selected = false;
        previous = target?.point;
        let overlay: Float32Array | undefined, message: string;
        if (marks.length === need) {
          const match = heading
            ? { matrix: rotation(marks[0].at, ...heading) }
            : registerFlags(config.a, config.b, marks[0].at, marks[1].at);
          if ("problem" in match) {
            problem = "Flags moved. Reset and align again.";
            message = problem;
          } else {
            overlay = match.matrix;
            const method = marks.every((m) => m.anchor) ? "XR anchors" : "Local tracking";
            message =
              (config.tabletop
                ? "Tabletop · north faces away at placement"
                : "Field preview · verify flags") +
              " · " +
              method +
              (draw.truncated ? " · Some features omitted" : "");
          }
        } else {
          const action = config.tabletop ? "model center" : marks.length ? "flag B base" : "flag A base";
          message =
            problem ||
            (stable
              ? "Tap or select at the center ring · " + action
              : "Aim down at " + action + ". Scan slowly for a flat surface.");
          if (!source && !target && !problem)
            message = "Scan a mapped surface for " + action + ". Check room setup or use Camera.";
        }
        if (!overlay && placed) releaseView();
        if (overlay && !placed) {
          placed = true;
          renderTools();
        }
        if (interact && placed && panels) {
          if (!menu || panel?.hover === undefined) {
            // Selecting outside recalls the controls with their saved offsets.
            panels.recenter();
            menu = model();
          } else if (panel.hover) command(panel.hover);
          if (closed) return;
          panel = panels.frame(matrix, menu);
          if (!placed) {
            draw.clear(surface);
            next();
            return;
          }
        }
        if (overlay && backdrop !== "Room") message += " · " + backdrop + " VR";
        report(message);
        draw.draw(surface, viewer.views, {
          panel,
          flags: config.tabletop ? [] : marks.map((m) => m.at),
          hit: marks.length < need ? target?.point : undefined,
          overlay,
          backdrop,
          menu,
          hint: placed ? "Look + select for controls   •   Squeeze to reset" : undefined,
          message,
        });
        next();
      } catch {
        failed();
      }
    }
    local.addEventListener("reset", reset);
    session.addEventListener("select", select);
    if (panels) {
      session.addEventListener("selectstart", panels.begin);
      session.addEventListener("selectend", panels.end);
    }
    session.addEventListener("squeeze", reset);
    session.addEventListener("visibilitychange", onVisibility);
    config.root.addEventListener("beforexrselect", before);
    canvas.addEventListener("webglcontextlost", failed);
    next();
    started = true;
    return { reset, stop };
  } catch (error) {
    stop();
    throw error;
  }
}
