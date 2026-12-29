import { legendSample, type LegendItem, type LegendSection } from "./legend.ts";
import { legendRows } from "./ar-legend.ts";
import {
  detailPages,
  legendMenu,
  xrMenu,
  backdrops,
  type Backdrop,
  type Menu,
  type XRButton,
} from "./ar-xr-menu.ts";
import type { PickResult } from "./ar-xr-pick.ts";
import { tableGestures } from "./ar-xr-table.ts";
import { headsetPanels } from "./ar-xr-panels.ts";
import type { ARLayer, ARPath, ARPoint } from "../shared/ar-contract.ts";
import { depthFar, type Eye, type SceneSpec, type Surface, xrRenderer } from "./ar-xr-gl.ts";
import { featuredReach, flowClock, runoff, type FlowClock } from "./ar-flow.ts";
import {
  baseline,
  finite,
  intersectPlane,
  lowTable,
  position,
  registerFlags,
  tableHeading,
  type Plane,
  type XYZ,
} from "./ar-xr-fit.ts";

export interface XRConfig extends SceneSpec {
  b: ARPoint;
  root: HTMLElement;
  surfacePlacement?: boolean;
  layoutScope?: string;
  credit?: string;
  signal?: AbortSignal;
  available?: ARLayer[];
  legend?: LegendSection[];
  designKey?: readonly LegendItem[];
  onLayers?: (shown: Set<string>) => void;
  onReach?: (id: string) => void;
  flowClock?: FlowClock;
  formatDistance?: (ft: number) => string;
  report: (message: string) => void;
  end: () => void;
}
interface XRControls {
  stop: () => void;
  reset: () => void;
  updateSharedLayer: (layer: ARLayer | undefined, enabled: boolean) => void;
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
  return undefined;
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
    optionalFeatures: [
      ...(low ? [] : ["hit-test", "plane-detection", "anchors"]),
      ...(config.tabletop ? ["hand-tracking"] : []),
      "dom-overlay",
    ],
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
  let choices = config.available ?? config.layers;
  const shown = new Set(config.layers.map((l) => l.id));
  // Derive the key only at session entry and after layer toggles. Both
  // menu renderers consume the same four rows and navigation commands.
  const visible = () => choices.filter((l) => shown.has(l.id));
  let entries: ReturnType<typeof legendRows> = [];
  let legendPage = -1,
    pinPage = 0;
  let pinned: Menu | undefined;
  const pinKey = "landform.xr.pin.1." + (config.layoutScope ?? "guest");
  let pinEnabled = false;
  try {
    pinEnabled = localStorage.getItem(pinKey) === "1";
  } catch {
    // Storage is optional. Keep the pin available for this session.
  }
  const clock =
    config.flowClock ?? flowClock(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  const reaches = choices.find((l) => l.id === "flow")?.paths ?? [];
  const fmt = config.formatDistance ?? ((x: number) => x.toFixed(1) + " ft");
  let focus = reaches.find((p) => p.id === config.focusFlow);
  function summary(path: ARPath) {
    const meta = runoff(path);
    return (
      (path.label || "Modeled runoff") +
      (meta
        ? " · " + fmt(meta.length) + " · " + fmt(Math.abs(meta.drop)) + (meta.drop < 0 ? " rise" : " fall")
        : "")
    );
  }
  let reachSummary = focus ? summary(focus) : "";
  let displayed: PickResult | undefined;
  let selected: { feature?: PickResult } | undefined;
  let details: { feature: PickResult; pages: Menu[]; page: number } | undefined;
  let placed = false,
    expanded = false,
    turning = false;
  // The detail card remains open as the wearer explores. Only tools and
  // panel hits take priority over the model, including non-interactive rows.
  const mapAvailable = () => placed && (!!details || (!menu && !expanded)) && !panels?.inUse;
  const table = config.tabletop ? tableGestures(config.root, mapAvailable) : undefined;
  const legendTools = dom ? config.root.querySelector?.<HTMLElement>("#far-xr-legend") : null;
  const pinnedPanel = legendTools?.closest<HTMLElement>(".far-xr-panel");
  const side = () => (placed && !menu && !expanded ? pinned : undefined);
  const panelFrame = (matrix: Float32Array) => panels?.frame(matrix, menu, side(), !!details);
  function refreshLegend(draw: ReturnType<typeof xrRenderer>) {
    entries = legendRows(draw.hasTint ? (config.legend ?? []) : [], draw.retained, config.designKey);
    pinPage = Math.max(0, Math.min(pinPage, Math.ceil(entries.length / 4) - 1));
    pinned = pinEnabled && entries.length ? legendMenu(entries, pinPage) : undefined;
  }
  function model() {
    return (
      details?.pages[details.page] ??
      xrMenu(
        choices,
        shown,
        canHide ? backdrop : undefined,
        page,
        entries,
        legendPage,
        {
          tabletop: config.tabletop,
          turning,
          pinned: !!pinned,
        },
        reaches.length ? { clock, focused: !!focus } : undefined,
      )
    );
  }
  function buttonsFor(container: HTMLElement, buttons: XRButton[], shortcuts?: XRButton[]) {
    const focus = container.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.command
      : null;
    container.replaceChildren(
      ...buttons.map((button) => {
        const { id, label, pressed, sample } = button;
        if (sample) {
          const row = document.createElement("div");
          row.className = "far-key-row layer-key";
          if (sample.color) row.append(legendSample({ ...sample, color: sample.color }));
          row.append(sample.title === label ? label : sample.title + " · " + label);
          return row;
        }
        const btn = document.createElement("button");
        btn.dataset.command = id;
        if (shortcuts?.includes(button)) btn.className = "far-xr-shortcut";
        btn.textContent = label;
        if (pressed !== undefined) btn.setAttribute("aria-pressed", String(pressed));
        btn.onclick = () => command(id, container === legendTools);
        return btn;
      }),
    );
    if (focus) {
      const button =
        Array.from(container.querySelectorAll("button")).find((el) => el.dataset.command === focus) ??
        container.querySelector("button");
      button?.focus({ preventScroll: true });
      button?.scrollIntoView({ block: "nearest" });
    }
  }
  function renderTools(scrollToTop = false) {
    if (!tools) return;
    tools.hidden = !placed;
    const { rows, controls, actions, nav } = model();
    const showToolsFirst = !turning && !details && legendPage < 0;
    const content = showToolsFirst ? [...nav, ...controls] : [...controls, ...nav];
    const buttons = expanded ? [...rows.slice(3), ...content, ...actions] : [];
    buttons.unshift({
      id: "menu",
      label: expanded ? "Back to model" : table ? "Layers & tabletop" : "Layers",
    });
    buttonsFor(tools, buttons, details ? actions : undefined);
    if (scrollToTop && tools.parentElement) tools.parentElement.scrollTop = 0;
    if (pinnedPanel && legendTools) {
      const key = side();
      pinnedPanel.hidden = !key;
      if (key) buttonsFor(legendTools, [...key.controls, ...key.nav]);
    }
  }
  function layersPage() {
    details = undefined;
    turning = false;
    legendPage = -1;
  }
  function updateSharedLayer(layer: ARLayer | undefined, enabled: boolean) {
    if (closed || !renderer) return;
    choices = choices.filter((l) => l.id !== "shared-marks");
    if (layer) choices.push(layer);
    if (layer && enabled) shown.add("shared-marks");
    else shown.delete("shared-marks");
    // Packed ranges and hit indices can change after a mark is deleted.
    selected = displayed = details = undefined;
    renderer.setLayers(visible(), focus?.id);
    refreshLegend(renderer);
    page = Math.max(0, Math.min(page, Math.ceil(choices.length / 4) - 1));
    legendPage = Math.min(legendPage, Math.ceil(entries.length / 4) - 1);
    if (menu) menu = model();
    renderTools();
  }
  function command(id: string, floating = false) {
    if (!placed || closed || !id) return;
    if (id === "reset") return reset();
    if (id === "exit") return stop();
    selected = displayed = undefined;
    table?.cancel();
    if (id === "pin") {
      pinPage = Math.max(0, legendPage);
      pinEnabled = !pinEnabled;
      try {
        if (pinEnabled) localStorage.setItem(pinKey, "1");
        else localStorage.removeItem(pinKey);
      } catch {
        // Session-only preference.
      }
      pinned = pinEnabled && entries.length ? legendMenu(entries, pinPage) : undefined;
      id = "close";
    }
    if (id === "close" || id === "menu") {
      menu = undefined;
      expanded = id === "menu" && !expanded;
      layersPage();
    }
    if (id === "layers") layersPage();
    if (id === "legend") legendPage = 0;
    if (id === "turn" && table) turning = true;
    if (turning || details) table?.view.command(id);
    if (details && id === "more-detail") details.page = (details.page + 1) % details.pages.length;
    if (id === "prior-key" || id === "next-key") {
      const total = Math.ceil(entries.length / 4);
      const next = ((floating ? pinPage : legendPage) + (id === "next-key" ? 1 : -1) + total) % total;
      if (floating) {
        pinPage = next;
        pinned = legendMenu(entries, pinPage);
      } else legendPage = next;
    }
    if (id === "next") page = (page + 1) % Math.max(1, Math.ceil(choices.length / 4));
    if (canHide && backdrops.includes(id as Backdrop)) backdrop = id as Backdrop;
    const hadWater = shown.has("flow");
    if (id.startsWith("flow-") && reaches.length) {
      shown.add("flow");
      if (id === "flow-play" && (hadWater || !clock.playing)) clock.toggle();
      if (id === "flow-speed") clock.faster();
      if (id === "flow-inspect") {
        focus = focus
          ? reaches[(reaches.indexOf(focus) + 1) % reaches.length]
          : (featuredReach(reaches) ?? reaches[0]);
        reachSummary = summary(focus);
        config.onReach?.(focus.id);
        menu = undefined;
        expanded = false;
      }
    }
    if (id.startsWith("layer-")) {
      const key = id.slice(6);
      if (shown.has(key)) shown.delete(key);
      else shown.add(key);
    }
    if (id.startsWith("layer-") || id === "flow-inspect" || hadWater !== shown.has("flow")) {
      if (renderer) {
        renderer.setLayers(visible(), focus?.id);
        refreshLegend(renderer);
      }
      if (id.startsWith("layer-") || hadWater !== shown.has("flow")) config.onLayers?.(new Set(shown));
    }
    if (menu) menu = model();
    renderTools(id === "more-detail");
  }
  function releaseView() {
    selected = displayed = undefined;
    panels?.recenter();
    table?.cancel();
    menu = undefined;
    clock.tick(0, false);
    backdrop = "Room";
    layersPage();
    placed = expanded = false;
    if (tools) tools.hidden = true;
    if (pinnedPanel) pinnedPanel.hidden = true;
  }
  const marks: Mark[] = [];
  let previous: XYZ | undefined,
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
    table?.view.command("fit-table");
    for (const m of marks.splice(0)) dispose(m.anchor);
    previous = undefined;
    heading = null;
    lost = undefined;
    problem = "";
  }
  function begin(event: Event) {
    selected = undefined;
    panels?.begin(event);
    table?.begin(event);
  }
  function select(event: Event) {
    if (panels?.select(event) || table?.select(event)) return;
    // Lock the exact feature highlighted when select completed. The next
    // headset pose may be aimed at another line or already looking up.
    if (displayed && panels && !panels.acceptsSelect()) return;
    if (placed || previous || panels) selected = { feature: displayed };
  }
  function endSelect(event: Event) {
    panels?.end(event);
    table?.end(event);
  }
  function sourcesChanged(event: Event) {
    // A disconnected input cannot send another selectend. Release only
    // that source so the other hand still needs to let go before re-grip.
    for (const source of (event as Event & { removed: object[] }).removed) {
      table?.drop(source);
      panels?.drop(source);
    }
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
    session.removeEventListener("selectstart", begin);
    session.removeEventListener("selectend", endSelect);
    session.removeEventListener("inputsourceschange", sourcesChanged);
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
    table?.destroy();
    tools?.replaceChildren();
    legendTools?.replaceChildren();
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
    session.updateRenderState({
      baseLayer: surface,
      depthNear: 0.05,
      depthFar: depthFar(config.tabletop),
    });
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
          previous = undefined;
          lost ??= t;
          if (t - lost > 1200) reset();
          report("Tracking lost. Hold still and scan the surface again.");
          next();
          return;
        }
        lost = undefined;
        const matrix = viewer.transform.matrix;
        let panel = panelFrame(matrix);
        const hover = panel?.legend?.hover ?? panel?.hover;
        if (selected && table?.active) selected = undefined;
        if (selected && !selected.feature && panels && !panels.acceptsSelect()) selected = undefined;
        if (selected && !selected.feature && hover === "reset-layout") {
          panels?.reset();
          panel = panelFrame(matrix);
          selected = undefined;
        }
        if (!selected?.feature && ((!placed && hover !== undefined) || hover === "move" || hover === "size"))
          selected = undefined;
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
        const interact = placed && selected;
        selected = undefined;
        previous = target?.point;
        let overlay: Float32Array | undefined, message: string;
        if (marks.length === need) {
          if (heading && table) {
            table.view.track(marks[0].at, matrix, heading);
            table.update(frame, space);
          }
          const match =
            heading && table
              ? { matrix: table.view.matrix(marks[0].at, heading) }
              : registerFlags(config.a, config.b, marks[0].at, marks[1].at);
          if ("problem" in match) {
            problem = "Flags moved. Reset and align again.";
            message = problem;
          } else {
            overlay = match.matrix;
            const method = marks.every((m) => m.anchor) ? "XR anchors" : "Local tracking";
            message =
              (table
                ? "Tabletop · " + table.view.label(dom || table.active)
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
        if (interact && placed) {
          if (interact.feature) {
            const { feature } = interact;
            details = { feature, pages: detailPages(feature, config.credit, config.tabletop), page: 0 };
            if (dom) expanded = true;
            else menu = model();
            renderTools(true);
          } else if (panel?.legend?.hover !== undefined) command(panel.legend.hover, true);
          else if (hover !== undefined) command(hover);
          else if (panels && !details) {
            // Clear space recalls the controls unless a selection is pinned.
            panels.recenter();
            menu = model();
          }
          if (closed) return;
          if (!placed) {
            draw.clear(surface);
            next();
            return;
          }
          panel = panelFrame(matrix);
        }
        displayed = overlay && mapAvailable() && !table?.active ? draw.pick(matrix, overlay) : undefined;
        const feature = details?.feature ?? displayed;
        if (feature) {
          message = feature.title + " · " + feature.summary;
          if (!table) message += " · Verify flags";
          else if (table.active) message += " · " + table.view.label();
          if (dom && !expanded) message += " · Tap for details";
        }
        if (overlay && backdrop !== "Room") message += " · " + backdrop + " VR";
        const visibleFlow = !!overlay && shown.has("flow");
        const inspection = visibleFlow && focus ? reachSummary : "";
        report(inspection ? message + " · " + inspection : message);
        draw.draw(surface, viewer.views, {
          panel,
          flags: config.tabletop ? [] : marks.map((m) => m.at),
          hit: marks.length < need ? target?.point : undefined,
          overlay,
          backdrop,
          menu,
          phase: clock.tick(t, visibleFlow),
          // Preview the next target without changing the selected card.
          feature: displayed ?? feature,
          legend: side(),
          hint: feature
            ? "Select for details"
            : inspection || (placed ? "Select clear space for controls   •   Squeeze to reset" : undefined),
          message,
        });
        next();
      } catch {
        failed();
      }
    }
    local.addEventListener("reset", reset);
    session.addEventListener("select", select);
    session.addEventListener("selectstart", begin);
    session.addEventListener("selectend", endSelect);
    session.addEventListener("inputsourceschange", sourcesChanged);
    session.addEventListener("squeeze", reset);
    session.addEventListener("visibilitychange", onVisibility);
    config.root.addEventListener("beforexrselect", before);
    canvas.addEventListener("webglcontextlost", failed);
    next();
    started = true;
    return { reset, stop, updateSharedLayer };
  } catch (error) {
    stop();
    throw error;
  }
}
