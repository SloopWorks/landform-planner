import type { ViewState } from "./view.ts";
import { bounds } from "./model.ts";
import type { ARPath, ARLayer } from "../shared/ar-contract.ts";
import { arLayers, sharedLayer, type ARExtras } from "./ar-layers.ts";
import { imageAsset, readImage, chooseLayers } from "./ar-surfaces.ts";
import {
  routes,
  fieldSurvey,
  defaultLayers,
  routePaths,
  initialView,
  bearing,
  clamp,
  corrected,
  delta,
  lens,
  locate,
  look,
  mPerFt,
  nearestOnPath,
  rad,
  raise,
  sight,
  viewpoint,
  wrap,
  type Camera,
  type Pose,
  surveyFrame,
} from "./ar-math.ts";
import { createDrawing, size, fallback, type Drawing } from "./ar-render.ts";
import { compass, tags, direction } from "./ar-hud.ts";
import { fieldDialog, icon } from "./ar-ui.ts";
import { layerPanel } from "./ar-panel.ts";
import { fieldGuide, lineSummary } from "./ar-guide.ts";
import { downstreamView, featuredReach, flowClock, runoff, stopCount } from "./ar-flow.ts";
import { stations } from "./ar-stations.ts";
import { createPhone, type PhoneState } from "./ar-phone.ts";
import { clearLocator, drawLocator } from "./ar-map.ts";
import { startXR, xrAvailable } from "./ar-xr.ts";
import { bindOverlayPanel } from "./ar-overlay-panel.ts";

import type { LegendItem, LegendSection, SlopeBand } from "./legend.ts";
export type ARInputs = ARExtras & {
  designSurface?: HTMLCanvasElement | null;
  designLegend?: LegendSection[];
  designKey?: LegendItem[];
  slopeBands?: SlopeBand[];
};
const panels = {
  guide: "Field guide",
  details: "Line details",
  flags: "Align with flags",
  layers: "Layers",
  view: "View settings",
  spatial: "Spatial AR",
};

export function openAR(
  state: () => ViewState,
  inputs: ARInputs,
  onClose: () => void,
  layoutScope = "guest",
  entry?: { openModel(): void; surface?: string; overlay?: string },
) {
  let v = state();
  const { site, u } = v,
    { dataset } = site;
  const { width, height, sample } = surveyFrame(v, inputs);
  const box = bounds(site.boundary),
    span = Math.max(box.width, box.height);
  const fmt = (n: number) => u.format(n, "ft", 0);
  let layers = arLayers(v, inputs);
  const waterPaths = () => layers.find((l) => l.id === "flow")?.paths ?? [];
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const clock = flowClock(motion.matches);
  let stop = -1;
  let visibleWater = false;
  let dirty = true;
  const enabled = new Set(entry?.overlay === "flow" && waterPaths().length ? ["boundary"] : defaultLayers);
  if (entry?.overlay) enabled.add(entry.overlay);
  else if (inputs.sharedMarks) enabled.add("shared-marks");
  const initial = initialView(layers, inputs.selected, sample, span);
  if (!initial) {
    window.alert(
      "This study has no lines on usable terrain. Check the elevation coverage or open another study.",
    );
    return;
  }
  const { first, a, b } = initial;
  let paths = initial.paths;
  let selected = first,
    active: ARLayer[] = [],
    focus: ARPath | undefined;
  const root = fieldDialog(),
    q = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const get = (s: string) => q("#far-" + s),
    control = (s: string) => q<HTMLInputElement>("#far-" + s);
  const button = (s: string) => q<HTMLButtonElement>(`[data-act="${s}"]`);
  const gl = q<HTMLCanvasElement>(".far-gl"),
    hud = q<HTMLCanvasElement>(".far-hud"),
    ctx = hud.getContext("2d")!;
  const video = q<HTMLVideoElement>("video"),
    mini = q<HTMLCanvasElement>("#far-locator canvas"),
    map = q<HTMLCanvasElement>("#far-map");
  const sheet = q(".far-sheet"),
    shade = q(".far-shade"),
    dock = q(".far-dock"),
    picker = q<HTMLSelectElement>("#far-route");
  const status = get("msg"),
    mode = get("mode"),
    station = get("station"),
    immersive = get("immersive");
  const lensHeight = control("height"),
    range = control("range"),
    fov = control("fov");
  get("site").textContent = site.name + (dataset?.proposedGrade ? " · Proposed grade" : "");
  // Field surfaces use the original study. Map previews carry separate rights.
  const credit = dataset?.aerialCredit;
  get("credit").textContent = dataset?.localImport
    ? "Imported terrain · unverified"
    : !dataset
      ? "Simulated terrain"
      : credit || dataset.source?.name || "";
  const field = fieldSurvey(dataset);
  if (!field) {
    button("camera").disabled = true;
    button("camera").title = dataset?.proposedGrade
      ? "Clear the proposed grade before field alignment."
      : "A fine terrain survey is required";
    button("field").previousElementSibling!.textContent = dataset?.proposedGrade
      ? "Proposed grade. Clear terrain proposals before field alignment."
      : "Overview only. Use fine bare-earth terrain for field alignment.";
  }
  const lineTitle = () => picker.selectedOptions[0]?.textContent || selected.label || selected.id;
  const guide = fieldGuide(root, () => ({
    name: site.name,
    line: lineTitle(),
    count: layers.length,
    reaches: waterPaths().length,
    shared: layers.some((l) => l.id === "shared-marks"),
    field,
    proposedGrade: dataset?.proposedGrade,
    spatial: !get("spatial").hidden,
    credit: get("credit").textContent || "",
  }));
  let returnFocus: HTMLElement | null = null;
  function details() {
    lineSummary(
      root,
      selected,
      lineTitle(),
      layers.find((l) => l.paths.includes(selected)),
      !!focus,
      runoff(selected) ? (value) => u.format(value, "ft", 1) : fmt,
      get("credit").textContent || "",
    );
  }
  let preview = initial.preview;
  let base: HTMLImageElement | undefined, tint: TexImageSource | undefined, drawing: Drawing | undefined;
  let closed = false,
    request = 0,
    pane = "",
    notice = "",
    registration: "aim" | "manual" | "flags" | "gps" = "aim";
  let offset: Pose | undefined, source: boolean | undefined, cam: Camera | undefined;
  let launch: AbortController | undefined;
  let xrSurface: string | undefined;
  let xr: Awaited<ReturnType<typeof startXR>> | undefined;
  let placeAt: ReturnType<typeof drawLocator> | undefined;
  const phone = createPhone(video, update);
  const live = () => phone.state().camera === "live";
  const capturing = () => live() || phone.state().camera === "starting";
  const marks = stations(root, v, sample, a, b, () => {
    if (registration !== "gps") reset();
    invalidate();
  });
  const panel = layerPanel(root, inputs, enabled, configure, invalidate, (img) => {
    tint = img;
    drawing?.texture(img, true);
    invalidate();
  });
  const resize = new ResizeObserver(invalidate);
  resize.observe(root);
  const events = new AbortController();
  const { signal } = events;
  const onExit = () => close();
  window.addEventListener("pagehide", onExit, { signal });
  video.addEventListener("resize", invalidate, { signal });
  motion.addEventListener(
    "change",
    () => {
      if (clock.playing === motion.matches) clock.toggle();
      invalidate();
    },
    { signal },
  );
  document.addEventListener("visibilitychange", invalidate, { signal });
  function invalidate() {
    dirty = true;
    schedule();
  }
  function schedule() {
    if (!closed && !request) request = requestAnimationFrame(render);
  }
  function close() {
    if (closed) return;
    closed = true;
    events.abort();
    resize.disconnect();
    cancelAnimationFrame(request);
    phone.stop();
    launch?.abort();
    xr?.stop();
    panel.dispose();
    drawing?.destroy();
    drawing = base = tint = placeAt = undefined;
    clearLocator(mini);
    clearLocator(map);
    gl.width = gl.height = 0;
    root.close();
    root.remove();
    onClose();
  }
  function reset() {
    registration = "aim";
    offset = undefined;
    source = undefined;
    notice = "";
    if (phone.state().location !== "idle") phone.stopLocation();
  }
  function update(s: PhoneState) {
    if (closed) return;
    if (s.camera !== "live" && s.camera !== "starting") reset();
    if (registration === "flags" && (!s.pose || source !== s.pose.absolute)) {
      reset();
      notice = "Orientation changed. Sight the base of B again.";
    }
    invalidate();
  }
  function open(p?: keyof typeof panels) {
    if (pane === "flags" && marks.dirty) {
      get("problem").scrollIntoView({ block: "nearest" });
      return;
    }
    if (p && !pane)
      returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    pane = p ?? "";
    shade.hidden = sheet.hidden = !p;
    for (const el of [dock, get("locator"), get("intro"), q(".far-title")]) el.inert = !!p;
    if (p) {
      get("heading").textContent = panels[p];
      for (const el of root.querySelectorAll<HTMLElement>("[data-pane]")) el.hidden = el.dataset.pane !== p;
      if (p === "flags") marks.sync();
      if (p === "guide") guide.show();
      if (p === "details") details();
      if (p === "layers") panel.resetFilter();
      q(".far-body").scrollTop = 0;
      button("done").focus({ preventScroll: true });
    } else if (returnFocus) {
      const target = root.contains(returnFocus) && returnFocus.offsetWidth ? returnFocus : button("guide");
      target.focus({ preventScroll: true });
      returnFocus = null;
    }
    invalidate();
  }
  function setupDrawing() {
    try {
      drawing = createDrawing(gl, width, height, sample);
      drawing?.texture(base, false);
      drawing?.texture(tint, true);
    } catch (e) {
      console.warn("Field AR terrain unavailable", e);
      drawing = undefined;
    }
  }
  gl.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    drawing = undefined;
    invalidate();
  }, { signal });
  gl.addEventListener("webglcontextrestored", () => {
    setupDrawing();
    refresh();
  }, { signal });
  async function backdrop() {
    for (const name of ["aerial", "hillshade"] as const) {
      if (closed) return;
      const url = imageAsset(v, name);
      if (!url) continue;
      try {
        const img = await readImage(url);
        if (closed) return;
        drawing?.texture(img, false);
        base = img;
        invalidate();
        return;
      } catch {
        /* Fall through to shaded relief. */
      }
    }
  }
  function configure() {
    active = chooseLayers(layers, enabled, selected.id);
    focus = active.some((l) => l.paths.includes(selected)) ? selected : undefined;
    visibleWater = active.some((l) => l.id === "flow");
    get("water").hidden = !visibleWater;
    get("water-empty").hidden = visibleWater || !enabled.has("flow");
    if (visibleWater) {
      const paths = waterPaths();
      const length = paths.reduce((sum, path) => sum + (runoff(path)?.length ?? 0), 0);
      get("water-count").textContent = "Modeled runoff · " + fmt(length) + " visible";
    }
    drawing?.layers(active, focus);
    panel.sync();
    invalidate();
  }
  function rebuildRoutes() {
    picker.replaceChildren();
    for (const id of routes) {
      const layer = layers.find((l) => l.id === id);
      if (!layer?.paths.length) continue;
      const group = document.createElement("optgroup");
      group.label = layer.title;
      for (const p of layer.paths) {
        const label = p.label && p.label !== p.id ? p.label : p.id;
        const name =
          id === "keylines"
            ? "Keyline " + p.id
            : id === "boundary"
              ? label
              : label === p.id
                ? layer.title + " · " + p.id
                : label;
        // The max area is already shown on the highlighted line. Leave room
        // in the narrow selector for incomplete coverage and fragment IDs.
        const meta = runoff(p);
        group.append(new Option(meta ? name.replace(" · max " + meta.area, "") : name, p.id));
      }
      picker.append(group);
    }
    picker.value = selected.id;
    picker.disabled = button("prev").disabled = button("next").disabled = paths.length < 2;
  }
  function refreshRoutes() {
    paths = routePaths(layers);
    const next = paths.find((p) => p.id === selected.id) ?? paths[0];
    if (!next && selected.id.startsWith("shared-")) return close();
    selected = next ?? selected;
    rebuildRoutes();
    configure();
    if (pane === "guide") guide.update();
    if (pane === "details") details();
  }
  function refresh() {
    if (closed) return;
    v = state();
    layers = arLayers(v, inputs);
    refreshRoutes();
    if (!closed) panel.refresh(v, layers, !!drawing);
  }
  function withdrawAtlas(id: string) {
    // A starting or running spatial session holds its own tint and legend.
    if (panel.selectedSurface() === id || xrSurface === id || layers.some((l) => l.id === "atlas-" + id))
      return close();
    panel.removeSurface(id);
  }
  function updateSharedMarks(sharedMarks: ARInputs["sharedMarks"]) {
    if (closed) return;
    inputs = { ...inputs, sharedMarks };
    const layer = sharedLayer(v, inputs);
    layers = layers.filter((l) => l.id !== "shared-marks");
    if (layer) layers.push(layer);
    refreshRoutes();
    if (closed) return;
    panel.updateGroups(layers);
    xr?.updateSharedLayer(layer, enabled.has("shared-marks"));
  }
  function choose(p: ARPath) {
    if (!p) return;
    stop = -1;
    selected = p;
    picker.value = p.id;
    const layer = layers.find((l) => l.paths.includes(p));
    if (layer) enabled.add(layer.id);
    if (!capturing()) {
      preview = viewpoint(p, sample, span);
      notice = "";
    }
    configure();
  }
  picker.onchange = () => choose(paths.find((p) => p.id === picker.value)!);
  function preset(name: string) {
    enabled.clear();
    const set =
      name === "water"
        ? ["boundary", "flow", "checks", "water", "wells", "flood", "contours", "atlas-usgs3dhp", "atlas-nwi"]
        : name === "plan"
          ? defaultLayers
          : name === "all"
            ? layers.map((l) => l.id)
            : [];
    set.forEach((id) => enabled.add(id));
    panel.select(name === "water" ? "wetness" : "");
    const best =
      name === "water"
        ? featuredReach(waterPaths())
        : name === "plan" && runoff(selected)
          ? paths.find((p) => p.id === first.id)
          : undefined;
    if (best) choose(best);
    else configure();
  }
  function settings() {
    lensHeight.previousElementSibling!.textContent = u.format(+lensHeight.value, "ft", 2);
    fov.previousElementSibling!.textContent = fov.value + "°";
    range.previousElementSibling!.textContent = fmt(+range.value);
    invalidate();
  }
  for (const input of [lensHeight, range, fov, control("labels")])
    input.oninput = () => {
      if (input === lensHeight && registration !== "gps") {
        if (!capturing() && stop >= 0) {
          preview = downstreamView(selected, sample, +lensHeight.value, stop) ?? preview;
        } else reset();
      }
      settings();
    };
  function cameraState(s: PhoneState) {
    if (!live())
      return {
        origin: preview.origin,
        lift: preview.lift,
        pose: preview,
        message: notice || s.message,
      };
    const lift = +lensHeight.value;
    if (registration === "gps") {
      const fix = locate(v.transform, sample, s.fix);
      if (s.location === "denied" || s.location === "unavailable" || s.location === "stale")
        return {
          message: "GPS " + s.location + ". Check permissions or align with flags.",
        };
      if (!fix.ground) return { message: fix.reason };
      if (!s.pose?.absolute)
        return {
          message: "GPS needs an absolute compass. Use flags for relative or manual aim.",
        };
      return {
        origin: fix.ground,
        lift,
        pose: { ...s.pose, heading: wrap(s.pose.heading + fix.correction) },
        message: "GPS ±" + fmt(s.fix!.accuracyM / mPerFt) + " · Approximate compass",
      };
    }
    if (offset)
      return {
        origin: marks.a,
        lift,
        pose: corrected(registration === "manual" ? undefined : s.pose, offset),
        message:
          registration === "manual"
            ? "Manual aim · Hold still or drag to adjust"
            : "Fixed at A · Re-sight after moving",
      };
    return { message: notice };
  }
  function paintWater(time: number) {
    const moving = !!cam && visibleWater && !document.hidden;
    const phase = clock.tick(time, moving);
    if (clock.playing && moving) schedule();
    drawing?.draw(
      cam,
      live(),
      panel.opacity(),
      phase,
      live() || stop >= 0 || preview.lift < 12 ? 23 : Math.max(1, span * 0.1),
    );
    if (cam && !drawing) fallback(ctx, cam, active, focus, phase);
  }
  function render(time: number) {
    request = 0;
    if (closed || !immersive.hidden) return;
    // During playback only the phase changes. Leave labels, the locator, DOM,
    // terrain sampling and projection setup alone while the camera is still.
    if (!dirty && drawing) return paintWater(time);
    dirty = false;
    const s = phone.state(),
      on = live(),
      busy = capturing();
    video.hidden = !on;
    root.classList.toggle("far-live", on);
    root.dataset.camera = s.camera;
    root.dataset.alignment = on ? registration : "preview";
    const { origin, pose, lift, message } = cameraState(s);
    const w = root.clientWidth,
      h = root.clientHeight;
    const dpr = size(hud, w, h);
    size(gl, w, h);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    cam =
      origin && pose && lift
        ? {
            eye: raise(origin, lift),
            ...pose,
            width: w,
            height: h,
            focal: lens(w, h, on ? +fov.value : 76, on ? video : undefined),
            range: on ? +range.value : Math.hypot(width, height) * 2,
          }
        : undefined;
    paintWater(time);
    if (cam) {
      tags(ctx, cam, sample, active, focus, fmt, control("labels").checked);
      if (h > 495) compass(ctx, cam, q(".far-title").offsetHeight + 18);
    }
    const locator = {
      width,
      height,
      sample,
      image: base,
      layers: active,
      selected: focus,
      cam,
      a: marks.a,
      b: marks.b,
      zoom: 1,
      metric: u.isMetric(),
    };
    if (!mini.parentElement!.hidden && mini.clientWidth > 0) drawLocator(mini, locator);
    if (pane === "flags")
      placeAt = drawLocator(map, {
        ...locator,
        edit: marks.edit,
        zoom: marks.zoom,
      });
    const text = (el: HTMLElement, value: string) => {
      if (el.textContent !== value) el.textContent = value;
    };
    const msg =
      message ||
      (dataset?.proposedGrade
        ? "Proposed grade · Preview only"
        : !field
        ? dataset
          ? "Overview only · Field alignment unavailable"
          : "Simulated terrain · Preview only"
        : !drawing
          ? "Vector preview · WebGL terrain unavailable"
          : !active.length && !tint
            ? "No overlays selected"
            : "");
    text(status, msg);
    status.hidden = !msg;
    text(
      mode,
      on
        ? registration === "gps"
          ? "GPS"
          : registration === "aim"
            ? "Camera"
            : registration === "flags"
              ? "At A"
              : "Manual"
        : busy
          ? "Starting"
          : "Preview",
    );
    const btn = button("camera");
    if (btn.dataset.state !== s.camera) {
      btn.dataset.state = s.camera;
      btn.innerHTML = busy ? icon("preview") + (on ? "Preview" : "Cancel") : icon("camera") + "Camera";
    }
    const aim = on && (!cam || registration === "aim");
    q(".far-sight").hidden = !aim;
    q(".far-line").hidden = aim;
    const reach = runoff(focus);
    get("flow").hidden = aim || !visibleWater;
    text(button("play-flow"), clock.playing ? "Pause flow" : "Play flow");
    text(button("speed-flow"), clock.speed + "×");
    button("speed-flow").setAttribute("aria-label", "Flow animation speed " + clock.speed + "×");
    button("walk-flow").hidden = busy;
    text(
      button("walk-flow"),
      !reach
        ? "Inspect flow"
        : stop < 0
          ? "Eye level"
          : stop + 1 === stopCount(reach)
            ? "Overview"
            : "Next stop",
    );
    button("center").hidden = busy;
    button("gps").hidden = !v.transform;
    if (aim) {
      const target = Math.round(look(raise(marks.a, +lensHeight.value), marks.b).pitch);
      const tilt = target === 0 ? "level" : Math.abs(target) + "° " + (target > 0 ? "up" : "down");
      text(
        get("guidance"),
        "Set Flags first. From A, aim at the base of B · " + tilt + (s.pose ? "" : " · Manual aim"),
      );
    }
    if (!focus) text(station, "Line hidden · Open Layers");
    else if (cam) {
      const foot = nearestOnPath(cam.eye, focus),
        dir = bearing(cam.eye, foot.point);
      const turn = delta(dir - cam.heading);
      const hint = on && Math.abs(turn) > 28 ? (turn > 0 ? " · Turn right" : " · Turn left") : "";
      text(station, fmt(foot.distance) + " to line · " + direction(dir) + hint);
    } else text(station, "Waiting for alignment");
  }
  function stand() {
    stop = -1;
    phone.stop();
    open();
    const lift = +lensHeight.value;
    preview = { origin: marks.a, lift, ...look(raise(marks.a, lift), marks.b) };
    notice = "Preview from A · Looking toward B";
    invalidate();
  }
  function confirm() {
    if (!live()) return;
    reset();
    const { pose } = phone.state();
    try {
      offset = sight(marks.a, marks.b, +lensHeight.value, pose);
      source = pose?.absolute;
      registration = pose ? "flags" : "manual";
    } catch (e) {
      notice = (e as Error).message;
    }
    invalidate();
  }
  function xrEnd() {
    const task = launch;
    launch = undefined;
    xrSurface = undefined;
    xr = undefined;
    immersive.hidden = true;
    task?.abort();
    root.classList.remove("far-in-xr");
    invalidate();
  }
  async function spatial(mode: "field" | "table" | "surface") {
    if (!immersive.hidden) return;
    open();
    phone.stop();
    const x = box.left + box.width / 2,
      y = box.top + box.height / 2;
    const task = (launch = new AbortController());
    xrSurface = panel.selectedSurface();
    const origin = sample(x, y) ?? ([x, y, marks.a[2]] as typeof marks.a);
    const report = (m: string) => {
      if (task === launch) q("#far-immersive p").textContent = m;
    };
    report("Starting spatial tracking…");
    immersive.hidden = false;
    root.classList.add("far-in-xr");
    bindOverlayPanel(immersive, layoutScope, task.signal);
    try {
      const initialLayers = layers;
      const session = await startXR({
        signal: task.signal,
        a: marks.a,
        b: marks.b,
        center: origin,
        spanFt: span,
        tabletop: mode !== "field",
        surfacePlacement: mode === "surface",
        layoutScope,
        format: fmt,
        credit: get("credit").textContent ?? "",
        root: immersive,
        report,
        end: () => {
          if (task === launch) xrEnd();
        },
        layers: active,
        available: layers,
        legend: panel.legend(),
        designKey: inputs.designKey,
        focusFlow: runoff(focus) ? focus?.id : undefined,
        flowClock: clock,
        formatDistance: (value) => u.format(value, "ft", 1),
        onReach: (id) => {
          const path = waterPaths().find((path) => path.id === id);
          if (path) choose(path);
        },
        onLayers: (shown) => {
          enabled.clear();
          shown.forEach((id) => enabled.add(id));
          configure();
        },
        terrain: {
          width,
          height,
          sample,
          base,
          tint,
          opacity: panel.opacity(),
        },
      });
      if (closed || task !== launch) session.stop();
      else {
        xr = session;
        if (initialLayers !== layers)
          xr.updateSharedLayer(
            layers.find((l) => l.id === "shared-marks"),
            enabled.has("shared-marks"),
          );
      }
    } catch (e) {
      if (task !== launch) return;
      notice = (e as Error).message || "Spatial AR could not start.";
      xrEnd();
    }
  }
  function action(id: string) {
    guide.dismiss();
    if (id === "dismiss") return button("guide").focus({ preventScroll: true });
    if (id === "tour") return open("guide");
    if (id === "advance" || id === "prior") {
      if (!guide.step(id === "advance" ? 1 : -1)) open();
      return;
    }
    if (id === "reveal") {
      choose(selected);
      return open();
    }
    if (id === "manage") return open("layers");
    if (id.startsWith("visit-")) id = id.slice(6);
    if (!field && (id === "camera" || id === "align" || id === "field")) return;
    if (id === "model" && entry) {
      close();
      return entry.openModel();
    }
    if (id === "close") return close();
    if (Object.hasOwn(panels, id)) return open(id as keyof typeof panels);
    if (id === "done") return open();
    if (id === "camera" || id === "align") {
      open();
      reset();
      if (id === "camera" && capturing()) phone.stop();
      else if (!capturing()) phone.start();
      invalidate();
      return;
    }
    if (id === "downstream") {
      const path = waterPaths().find((p) => p.id === button("downstream").dataset.path);
      if (path) choose(path);
      return open();
    }
    if (id === "play-flow" || id === "speed-flow") {
      if (id === "play-flow") clock.toggle();
      else clock.faster();
      return invalidate();
    }
    if (id === "inspect-flow" || id === "walk-flow") {
      const path = runoff(focus) ? focus : featuredReach(waterPaths());
      if (!path) return;
      if (id === "inspect-flow" || !runoff(focus)) {
        choose(path);
        return open();
      }
      if (capturing()) return;
      const reach = runoff(path)!;
      if (stop + 1 >= stopCount(reach)) return choose(path);
      const next = downstreamView(path, sample, +lensHeight.value, stop + 1);
      if (next) {
        stop++;
        preview = next;
        notice = "Eye level · Looking downstream · " + (stop + 1) + " / " + stopCount(reach);
      } else {
        notice = "No view on covered ground at this stop.";
      }
      return invalidate();
    }
    if (id === "confirm") return confirm();
    if (id === "gps" && live()) {
      reset();
      registration = "gps";
      phone.locate();
      return;
    }
    if (id === "prev" || id === "next") {
      const candidates = runoff(focus) ? waterPaths() : paths;
      const n = candidates.indexOf(selected) + (id === "prev" ? -1 : 1);
      return choose(candidates[(n + candidates.length) % candidates.length]);
    }
    if (id === "overview" || id === "center") {
      phone.stop();
      open();
      stop = -1;
      notice = "";
      preview = viewpoint(selected, sample, span);
      return;
    }
    if (id === "stand") return stand();
    if (["in", "out", "A", "B", "download", "revert"].includes(id)) {
      marks.action(id);
      invalidate();
      return;
    }
    if (["plan", "water", "all", "clear"].includes(id)) return preset(id);
    if (id === "field" || id === "table" || id === "surface") void spatial(id);
    if (id === "end") xrEnd();
    if (id === "reset") xr?.reset();
  }
  root.onclick = (e) => {
    const el = e.target as Element;
    const act = el.closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act) action(act);
    if (el === shade) open();
  };
  map.onclick = (e) => marks.place(placeAt?.(e.clientX, e.clientY));
  root.oncancel = (e) => {
    e.preventDefault();
    if (!immersive.hidden) action("end");
    else if (pane) open();
    else close();
  };
  root.onclose = close;
  function pan(yaw: number, pitch: number) {
    if (pane || !immersive.hidden || (capturing() && registration !== "manual")) return;
    const target = live() ? offset : preview;
    if (!target) return;
    target.heading = wrap(target.heading + yaw);
    target.pitch = clamp(target.pitch + pitch, -87, 87);
    invalidate();
  }
  let drag: { x: number; y: number; id: number } | undefined;
  hud.onpointerdown = (e) => {
    if (pane || drag) return;
    guide.dismiss();
    drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
    hud.setPointerCapture(e.pointerId);
  };
  hud.onlostpointercapture = () => {
    drag = undefined;
  };
  hud.onpointermove = (e) => {
    if (!drag || drag.id !== e.pointerId || !cam) return;
    pan((drag.x - e.clientX) / cam.focal / rad, (e.clientY - drag.y) / cam.focal / rad);
    drag.x = e.clientX;
    drag.y = e.clientY;
  };
  root.onkeydown = (e) => {
    e.stopPropagation();
    if ((e.target as Element).closest("select,input,textarea")) return;
    if (e.key.startsWith("Arrow") && !pane) {
      e.preventDefault();
      pan(
        e.key === "ArrowRight" ? 5 : e.key === "ArrowLeft" ? -5 : 0,
        e.key === "ArrowUp" ? 5 : e.key === "ArrowDown" ? -5 : 0,
      );
    }
  };
  get("spatial").hidden = true;
  get("capability").textContent = "Checking spatial tracking…";
  void xrAvailable().then((ok) => {
    if (closed) return;
    get("xr").hidden = get("spatial").hidden = !ok;
    if (pane === "guide") guide.update();
    get("capability").textContent = ok
      ? "WebXR is available. Surface and flag placement need a mapped surface."
      : "This browser does not offer immersive AR. Try Camera, or open on a compatible Android phone or headset using HTTPS.";
  });
  setupDrawing();
  settings();
  rebuildRoutes();
  choose(entry?.overlay === "flow" ? (featuredReach(waterPaths()) ?? first) : first);
  panel.refresh(v, layers, !!drawing);
  // Only study evidence crosses this boundary. Aerial is the preview base,
  // so it must never become an opaque camera overlay.
  if (entry?.surface && entry.surface !== "aerial" && entry.surface !== "relief") panel.select(entry.surface);
  void backdrop();
  invalidate();
  return { refresh, updateSharedMarks, withdrawAtlas, close };
}
