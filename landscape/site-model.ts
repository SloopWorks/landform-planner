import {
  checkPhotoRoles,
  maxPhotoAnchorBytes,
  parsePhotoAnchors,
  type PhotoAnchors,
  type PhotoAnchor,
} from "../shared/photo-anchors.ts";
import { photoReview } from "./photo-review.ts";
import {
  maxCameraDateBytes,
  parseCameraDates,
  sourceTime,
  sourceSummary,
  type CameraDates,
} from "../shared/camera-dates.ts";
import { openPlot } from "./plot-preview.ts";
import {
  matchedPhotoIndex,
  modelDigest,
  openLandmarkEditor,
  validateObservations,
} from "./landmark-editor.ts";
import { openOrtho, orthoLayer, orthoKey, type Orthophoto } from "./ortho-panel.ts";
import { maxLandmarkBytes, type Landmarks } from "../shared/landmarks.ts";
import { validateLandmarks } from "./landmark-fit.ts";
import { readGaussian, maxGaussianBytes, type GaussianView } from "./gaussian.ts";
import {
  extendVisits,
  indexVisits,
  maxVisitScenes,
  openVisit,
  updateVisit,
  type VisitScene,
} from "./visit-index.ts";
import { openVisitMap } from "./visit-map.ts";
import { opacityColumn, comparePointFields, compareGaussianFields, statistics } from "./property-fields.ts";
import { readPlacement, verifyPlacement, type Placement } from "./gaussian-placement.ts";
import { gaussianMarks } from "./gaussian-marks.ts";
import { metresPerFoot } from "./property-frame.ts";
import { showGroundCoverage } from "./property-coverage.ts";
import { propertyCatalog, evidenceDetails } from "./property-catalog.ts";
import { renderLegend } from "./legend.ts";
import { rows } from "./markup.ts";
import { attachFlowPlayback, flowInspector, type TraceStart, type FlowActions } from "./flow-inspector.ts";
import { flowClock } from "./ar-flow.ts";
import { arLayers, sharedMarkId } from "./ar-layers.ts";
import { liveStudy } from "./live-study.ts";
import { liveTable } from "./live-table.ts";
import { markdown } from "./edit-view.ts";
import { dispose, fileSize, player } from "./mark-attachments.ts";
import { paintStudyLayer } from "./study-layers.ts";
import {
  modelShell,
  layerControls,
  studyPanel,
  capturePanel,
  guidePanel,
  comparisonReport,
} from "./site-model-panel.ts";
import { surveyFrame } from "./ar-math.ts";
import { imageAsset, readImage, surfaceChoices, type Surface } from "./ar-surfaces.ts";
import { batchSize, buildCapture, canConnect, readView } from "./capture-bridge.ts";
import { askCaptureGuide, type GuideStep } from "./capture-guide.ts";
import { mountCaptureView } from "./capture-view.ts";
import {
  comparisonFlow,
  gaussianFlow,
  crop,
  studyTable,
  surveyLabel,
  verifiedCenter,
  type LocalView,
} from "./study-table.ts";
import type { ViewState } from "./view.ts";
import type { ARInputs } from "./ar.ts";

type Panel = "study" | "capture" | "guide";
type Display = "study" | "capture" | "compare";
type Destination = "land" | "atlas" | "field" | "review" | "dem" | "outline" | "notes";
interface Options {
  state: () => ViewState;
  inputs: () => ARInputs;
  flowActions?: FlowActions;
  setThreshold: (n: number) => void;
  offline: boolean;
  visit: (to: Destination, surface: string, overlay: string) => void;
}
// Private models live only in this closure. Neither Site, ViewState, arLayers
// nor the editable/project snapshot may own an import or an active connection.
export function siteModel(options: Options) {
  let local: LocalView | undefined;
  let gaussian: GaussianView | undefined;
  let placement: Placement | undefined;
  let landmarks: Landmarks | undefined;
  let dates: CameraDates | undefined;
  let anchors: PhotoAnchors | undefined;
  let endAlignment: (() => void) | undefined;
  let orthophoto: Orthophoto | undefined;
  let endPlot: (() => void) | undefined;
  let endOrtho: (() => void) | undefined;
  let showFlow = true;
  // File handles are private, transient and never serialized. Decode a single
  // selection, keeping the last good view until its replacement passes validation.
  let scenes: File[] = [];
  let visits: VisitScene[] = [];
  const drafts = new Map<File, Landmarks>();
  let endVisit: (() => void) | undefined;
  function forgetScenes() {
    anchors = undefined;
    scenes = [];
    visits = [];
    drafts.clear();
  }
  let sceneIndex = 0;
  let guide: GuideStep[] | undefined;
  let dialog: HTMLDialogElement | undefined;
  let release: (() => void) | undefined;
  let withdrawAtlas: ((id: string) => void) | undefined;
  let selected = "",
    overlay = "";
  let display: Display = "study";
  let refresh: (marks?: boolean) => void = () => {};
  function reset() {
    release?.();
    local = gaussian = placement = landmarks = dates = guide = undefined;
    orthophoto = undefined;
    forgetScenes();
    display = "study";
    selected = overlay = "";
  }
  window.addEventListener("pagehide", reset);
  function open(start?: TraceStart, forceStudy = false) {
    if (dialog) return;
    if (forceStudy) display = "study";
    if (start) {
      display = "study";
      selected = "relief";
      overlay = "flow";
    }
    const v = options.state(),
      { site } = v;
    const { dataset } = site;
    let inputs = options.inputs();
    const { sample, width, height } = surveyFrame(v, inputs);
    const label = surveyLabel(dataset);
    let vectors = arLayers(v, inputs);
    const joined = liveTable.active();
    if (joined && !overlay) overlay = "shared-marks";
    // Picker indices are local. A selected Study mark can remap its index
    // on a room refresh without detaching a playing clip or resetting focus.
    let markChoice = "";
    let refreshMark: (() => boolean) | undefined;
    const direct = !options.offline && canConnect();
    const aerial = imageAsset(v, "aerial");
    const root = document.createElement("dialog");
    dialog = root;
    root.className = "site-model";
    root.setAttribute("aria-labelledby", "sm-title");
    root.innerHTML = modelShell(site.name, direct);
    const q = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
    const panel = q(".sm-panel"),
      stage = q(".sm-stage"),
      caption = q(".sm-caption"),
      message = q(".sm-message");
    let dismissFile: ((focus?: boolean) => void) | undefined;
    let pendingLayers = false;
    const live = joined ? liveStudy(panel, sample, () => dismissFile?.()) : undefined;
    let file = q<HTMLInputElement>('input[type="file"]');
    let pickerGeneration = 0;
    let tab: Panel = display === "study" ? "study" : "capture";
    let viewer: ReturnType<typeof mountCaptureView> | undefined;
    function makeReview() {
      if (!anchors || !gaussian) return;
      return photoReview(anchors, gaussian.start, {
        jump: (station, point) => viewer?.stationView(station, point),
        redraw: () => viewer?.screen(),
        matched: (point) =>
          !!anchors && !!landmarks && matchedPhotoIndex(point, landmarks.marks, anchors.marks) >= 0,
        associate: label ? (point) => void align(point) : undefined,
      });
    }
    let inspection = makeReview();
    let task: AbortController | undefined;
    let paint = 0,
      visible = true;
    let files: File[] = [];
    let layers: Surface[] = [];
    let catalog: ReturnType<typeof propertyCatalog> | undefined;
    const status = (s = "") => {
      message.textContent = s;
      if (s) {
        q(".sm-tools").scrollTop = 0;
        message.scrollIntoView({ block: "nearest" });
      }
    };
    const water = flowInspector(
      options.state,
      sample,
      panel,
      stage,
      redrawWater,
      (n) => {
        options.setThreshold(n);
        vectors = arLayers(options.state(), inputs);
        redrawWater();
      },
      start,
      options.flowActions && {
        ...options.flowActions,
        showOnMap(point) {
          close();
          options.flowActions!.showOnMap(point);
        },
      },
    );
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");
    const clock = flowClock(reduce.matches);
    let playback: (() => void) | undefined;
    function motion() {
      if (clock.playing === reduce.matches) clock.toggle();
      if (!playback) return;
      playback();
      viewer?.screen();
    }
    reduce.addEventListener("change", motion);
    function redrawWater() {
      const focused = document.activeElement;
      const key = focused instanceof HTMLElement ? focused.dataset.flowView : undefined;
      const id = focused?.id;
      // Rebinding the controls must not copy a previous route's cursor
      // into the selection that draw() is about to mount.
      water.detach();
      render();
      if (key)
        panel.querySelector<HTMLElement>('[data-flow-view="' + key + '"]')?.focus({ preventScroll: true });
      if (id === "wf-threshold") q("#wf-threshold").focus({ preventScroll: true });
      void draw(true);
    }
    function cancel() {
      task?.abort();
      task = undefined;
    }
    function close() {
      if (dialog !== root) return;
      dismissFile?.();
      endPlot?.();
      endPlot = undefined;
      endOrtho?.();
      endOrtho = undefined;
      endAlignment?.();
      endAlignment = undefined;
      endVisit?.();
      endVisit = undefined;
      pickerGeneration++;
      file.onchange = null;
      dialog = release = undefined;
      withdrawAtlas = undefined;
      if (display === "compare") display = "capture";
      refresh = () => {};
      paint++;
      live?.enable(false);
      cancel();
      viewer?.destroy();
      viewer = undefined;
      water.destroy();
      reduce.removeEventListener("change", motion);
      root.close();
      root.remove();
    }
    release = close;
    withdrawAtlas = (id) => {
      const line = "atlas-" + id;
      if (!catalog?.surfaces.has(id) && !vectors.some((l) => l.id === line)) return;
      // A tabletop or point comparison has already copied the surface into
      // vertex colors. End that viewer, retaining the tab's private imports.
      if ((display === "study" || (display === "compare" && local)) && (selected === id || overlay === line))
        return close();
      // Discard inactive choices without interrupting a capture or a clip.
      vectors = vectors.filter((l) => l.id !== line);
      layerOptions();
      for (const option of panel.querySelectorAll<HTMLOptionElement>("#sm-layer option,#sm-overlay option"))
        if (option.value === id || option.value === line) option.remove();
    };
    // Repeated native dialog cancellations can be non-cancelable. When a
    // file is open, Escape belongs to its inspector before the study itself.
    root.onkeydown = (event) => {
      if (dismissFile && event.key === "Escape" && !event.defaultPrevented && !document.fullscreenElement) {
        event.preventDefault();
        dismissFile(true);
      }
    };
    root.oncancel = (e) => {
      e.preventDefault();
      if (dismissFile) return dismissFile(true);
      if (!viewer?.returnToCamera()) close();
    };
    root.onclose = close;
    function layerOptions() {
      const state = options.state();
      const list = surfaceChoices(state, inputs.designSurface, inputs.designLegend);
      catalog = propertyCatalog(state, !!aerial, list, vectors);
      if (orthophoto && catalog.reference) {
        const layer = orthoLayer(orthophoto);
        catalog.surfaces.set(orthoKey, layer);
        catalog.entries.set(orthoKey, {
          key: orthoKey,
          title: layer.title,
          evidence: orthophoto.kind === "relief" ? "Derived" : "Mapped",
          inputs: [],
          dates: [{ role: "Source date", value: orthophoto.date ?? "Unknown" }],
          credits: [
            orthophoto.source,
            orthophoto.kind === "relief"
              ? "Private relief image. Study heights remain unchanged. Gaps show the study terrain."
              : "Private color layer. The terrain surface shows through missing pixels.",
          ],
        });
      }
      if (!selected) selected = aerial ? "aerial" : "relief";
      layers = [...catalog.surfaces.values()];
      const pairs = [
        ["relief", "Shaded terrain"],
        ...(aerial ? [["aerial", "Aerial imagery"]] : []),
        ...layers.map((l) => [l.id, l.title]),
      ];
      if (!pairs.some(([key]) => key === selected)) selected = "relief";
      const layer = layers.find((l) => l.id === selected);
      const listVectors =
        overlay === "flow" && !vectors.some((l) => l.id === "flow")
          ? [
              ...vectors,
              {
                id: "flow",
                title: "Drainage",
                paths: [],
                pins: [],
                color: "#54d9ff",
                note: "",
              },
            ]
          : vectors;
      const vector = listVectors.find((l) => l.id === overlay);
      // Keep the chosen overlay while every project layer is hidden.
      // Showing a layer again must restore its marks without a second action.
      if (!vector && !(joined && overlay === "shared-marks")) overlay = "";
      return layerControls(
        state,
        dataset?.aerialCredit,
        pairs,
        selected,
        layer,
        listVectors,
        vector,
      );
    }
    function chosenMarks(choice: string) {
      const shared = vectors.find((l) => l.id === "shared-marks");
      if (!choice || !shared) return;
      return {
        ...shared,
        paths: shared.paths.filter((_, i) => choice === "all" || choice === "line-" + i),
        pins: shared.pins.filter((_, i) => choice === "all" || choice === "pin-" + i),
      };
    }
    async function draw(keepView = false) {
      const pose = keepView ? viewer?.pose() : undefined;
      const ticket = ++paint;
      viewer?.destroy();
      viewer = undefined;
      playback = undefined;
      water.detach();
      stage.replaceChildren();
      if (display !== "study" && gaussian) {
        const comparison = display === "compare" && placement;
        const reaches = vectors.find((l) => l.id === "flow")?.paths;
        const vertices = comparison && showFlow && reaches && gaussianFlow(site, comparison, reaches, sample);
        const flow =
          comparison && vertices && vertices.length
            ? {
                vertices,
                spacing: (gaussian.span * comparison.metresPerUnit * 0.105) / metresPerFoot(dataset),
                clock,
              }
            : undefined;
        caption.textContent = comparison
          ? "Local comparison · " +
            (!showFlow
              ? "Runoff hidden"
              : flow
                ? "Modeled runoff visible through scene"
                : !reaches?.length
                  ? "No runoff network at this threshold"
                  : "No modeled channels within survey marks")
          : "Gaussian scene · Private · Unplaced · Illustrative scale";
        const layer = chosenMarks(markChoice);
        const marks = comparison && layer ? gaussianMarks(site, comparison, layer, sample) : undefined;
        const counts = panel.querySelector<HTMLElement>("[data-site-counts]");
        if (counts)
          counts.textContent = !markChoice
            ? ""
            : marks
              ? marks.pins +
                " pins · " +
                marks.segments +
                " line segments inside the survey area. Visible through the scene."
              : "No visible marks within the survey area.";
        const credit = document.createElement("span");
        const catalogDates = dates;
        if (catalogDates) caption.append(credit);
        viewer = mountCaptureView(stage, gaussian, {
          pose,
          flow,
          marks,
          inspection: comparison ? undefined : inspection,
          onStation: catalogDates
            ? (index) => {
                credit.textContent = index === undefined ? "" : " · " + sourceTime(catalogDates, index);
              }
            : undefined,
        });
        if (flow) playback = attachFlowPlayback(stage, clock, viewer);
        return;
      }
      if (display === "capture" && local) {
        caption.textContent =
          (local.model.demo ? "Synthetic" : "Local") + " capture · Unplaced · Visual estimate";
        viewer = mountCaptureView(stage, local.model);
        return;
      }
      const comparison = display === "compare" ? local : undefined;
      caption.textContent = "Preparing terrain…";
      try {
        const box = crop(site, comparison);
        const canvas = document.createElement("canvas");
        canvas.width = box.columns;
        canvas.height = box.rows;
        const ctx = canvas.getContext("2d");
        let fallback = false;
        if (ctx && selected !== "relief") {
          const layer = layers.find((l) => l.id === selected);
          try {
            const img = layer ? layer.draw() : aerial ? await readImage(aerial) : undefined;
            if (ticket !== paint) return;
            if (img) {
              if (selected === orthoKey) ctx.imageSmoothingEnabled = false;
              ctx.scale(canvas.width / box.width, canvas.height / box.height);
              ctx.drawImage(img, -box.left, -box.top, width, height);
            }
          } catch {
            fallback = true;
          }
        }
        if (ticket !== paint) return;
        const vector = vectors.find((l) => l.id === overlay);
        const drainage = overlay === "flow";
        const shared = chosenMarks(markChoice || "all");
        const drawMarks = overlay === "shared-marks" || (display === "study" && drainage && !!markChoice);
        if (ctx && shared && drawMarks) {
          paintStudyLayer(ctx, box, shared);
        } else if (ctx && vector && !drainage) paintStudyLayer(ctx, box, vector);
        let pixels: Uint8ClampedArray | undefined;
        try {
          pixels = ctx?.getImageData(0, 0, box.columns, box.rows).data;
        } catch {
          fallback = true;
        }
        const model = studyTable(site, sample, box, pixels, comparison, visible);
        const layer =
          drainage && !comparison ? water.prepare(model, selected === "relief" || fallback) : undefined;
        const vertices =
          drainage && comparison && vector ? comparisonFlow(model.frame, vector.paths, sample) : undefined;
        const flow = vertices?.length
          ? { vertices, spacing: (model.span * 0.105) / model.frame.k, clock }
          : undefined;
        viewer = mountCaptureView(stage, model, {
          study: true,
          live:
            live && display === "study" && !comparison ? { controls: live, frame: model.frame } : undefined,
          pose,
          layer,
          flow,
          recovered: !!comparison,
        });
        if (layer) water.connect(viewer);
        if (flow) playback = attachFlowPlayback(stage, clock, viewer);
        const surface =
          layers.find((l) => l.id === selected)?.title ?? (selected === "aerial" ? "Aerial" : "Terrain");
        caption.textContent = [
          comparison
            ? visible
              ? "Local comparison · Visual estimate"
              : "Terrain only · Capture hidden"
            : dataset
              ? "Study"
              : "Simulated study",
          fallback ? "Using relief" : surface,
          vector?.title,
          drainage && drawMarks && shared ? shared.title : "",
          layer ? "Modeled flow · depth and velocity unknown" : model.count.toLocaleString() + " points",
          comparison && drainage
            ? flow
              ? "Study runoff · visible through points"
              : "No modeled channels in this view"
            : "",
        ]
          .filter(Boolean)
          .join(" · ");
      } catch (error) {
        if (ticket === paint) {
          live?.suspend();
          caption.textContent = (error as Error).message;
        }
      }
    }
    function fileActions(
      text: HTMLElement,
      id: string,
      mark: NonNullable<ReturnType<typeof liveTable.detail>>,
    ) {
      if (!mark.files.length || options.offline) return;
      const buttons = document.createElement("div");
      buttons.className = "sm-file-actions";
      text.append(buttons);
      mark.files.forEach(({ kind, bytes }, index) => {
        const matches = mark.files.slice(0, index + 1).filter((f) => f.kind === kind).length;
        const name = (kind === "image" ? "photo" : "video") + (matches > 1 ? " " + matches : "");
        const open = document.createElement("button");
        open.type = "button";
        open.className = "button";
        open.dataset.studyFile = kind;
        open.textContent = "View " + name;
        const size = document.createElement("small");
        size.textContent = fileSize(bytes);
        open.append(size);
        buttons.append(open);
        open.onclick = async () => {
          if (!text.isConnected || document.hidden) return;
          const selected = liveTable.detail(id);
          if (!selected) return;
          dismissFile?.();
          const preview = document.createElement("div");
          preview.className = "sm-resource";
          preview.innerHTML =
            '<div><span role="status"></span><button class="button" type="button" data-study-close>Close</button></div><div></div>';
          const status = preview.querySelector("span")!;
          const close = preview.querySelector("button")!;
          const slot = preview.lastElementChild!;
          const media = player(kind, text.querySelector("strong")!.textContent || name);
          const request = new AbortController();
          // First person detaches the tabletop renderer. The inspector still
          // needs to stop a pending read or playback if its connection ends.
          const offDisconnect = liveTable.onDisconnect(() => clear());
          const unwatch = options.flowActions?.checks?.()?.onCheckAccess(() => {
            if (!selected.current()) clear();
          });
          function clear(focus = false) {
            if (dismissFile !== clear) return;
            dismissFile = undefined;
            offDisconnect();
            unwatch?.();
            document.removeEventListener("visibilitychange", hidden);
            request.abort();
            dispose(media);
            preview.remove();
            open.removeAttribute("aria-pressed");
            if (focus) open.focus();
            if (pendingLayers)
              queueMicrotask(() => {
                if (dialog !== root || !pendingLayers || dismissFile) return;
                refresh();
                if (focus)
                  panel.querySelectorAll<HTMLButtonElement>("[data-study-file]")[index]?.focus();
              });
          }
          function hidden() {
            if (document.hidden) clear();
          }
          function failed() {
            if (dismissFile !== clear) return;
            dispose(media);
            status.textContent = "Preview unavailable. Choose View " + name + " to try again.";
          }
          dismissFile = clear;
          document.addEventListener("visibilitychange", hidden);
          open.setAttribute("aria-pressed", "true");
          status.textContent = "Loading " + name + "…";
          buttons.after(preview);
          close.onclick = () => clear(true);
          close.focus({ preventScroll: true });
          preview.scrollIntoView({ block: "nearest" });
          try {
            const timeout = AbortSignal.timeout(25000);
            const blob = await selected.readFile(
              index,
              AbortSignal.any ? AbortSignal.any([request.signal, timeout]) : request.signal,
            );
            if (request.signal.aborted) return;
            if (!blob) return failed();
            const ready = () => {
              if (dismissFile === clear) status.textContent = "Private " + name;
            };
            if (media instanceof HTMLVideoElement) media.onloadedmetadata = ready;
            else media.onload = ready;
            media.onerror = failed;
            slot.append(media);
            media.src = URL.createObjectURL(blob);
          } catch {
            failed();
          }
        };
      });
    }
    function render() {
      pendingLayers = false;
      dismissFile?.();
      refreshMark = undefined;
      live?.enable(display === "study" && tab === "study");
      q("header p").textContent = display === "capture" ? "Private view · No map placement" : site.name;
      const expanded = panel.querySelector<HTMLDetailsElement>(".sm-source")?.open;
      const changeOpen = panel.querySelector<HTMLDetailsElement>(".sm-change")?.open;
      const keyOpen = panel.querySelector<HTMLDetailsElement>(".sm-legend")?.open;
      for (const node of root.querySelectorAll<HTMLElement>("nav button"))
        node.setAttribute("aria-pressed", String(node.dataset.site === tab));
      root.classList.toggle("sm-water", display === "study" && overlay === "flow");
      const field =
        vectors.some((layer) => layer.paths.length > 0) &&
        !document.querySelector<HTMLButtonElement>("#view-ar")?.disabled;
      if (tab === "study")
        panel.innerHTML = studyPanel(
          options.state(),
          (overlay === "flow"
            ? water.controls()
            : '<button type="button" class="button" data-site="flow">Explore water flow</button>') +
            layerOptions() +
            (label
              ? '<button type="button" class="button" data-site="layout">Preview a patio</button><button type="button" class="button" data-site="ortho">' +
                (orthophoto ? "Compare or remove local image" : "Compare orthophoto or relief") +
                "</button>"
              : ""),
          direct,
          options.offline,
          !!(local || gaussian),
          field,
        );
      if (tab === "capture")
        panel.innerHTML = capturePanel(
          local,
          label,
          display === "compare" && local ? layerOptions() : undefined,
          direct,
          files,
          !!task,
          visible,
          gaussian,
          placement && {
            placement,
            comparison: display === "compare",
            showFlow,
            ground: dataset?.source?.name || (dataset?.localImport ? "Imported elevation" : "Elevation grid"),
            date: dataset?.source?.date || "Unknown",
            drainage: vectors.find((l) => l.id === "flow")?.note,
          },
          sourceSummary(dates),
        );
      if (tab === "capture" && display === "capture" && inspection && !task) {
        inspection.describe();
        panel.prepend(inspection.card);
      }
      const change = panel.querySelector<HTMLDetailsElement>(".sm-change");
      if (change && changeOpen) change.open = true;
      const canMap = gaussian && !task && label && scenes.length <= maxVisitScenes;
      if (canMap && tab === "study") {
        panel
          .querySelector("[data-site=ortho]")
          ?.insertAdjacentHTML(
            "afterend",
            '<button type="button" class="button" data-site="visits">Visit map</button>',
          );
      }
      if (tab === "capture" && display === "capture" && gaussian && !task && label) {
        const action = document.createElement("button");
        action.type = "button";
        action.className = "button primary";
        action.dataset.site = "landmarks";
        action.textContent = landmarks
          ? "Review alignment · " + landmarks.marks.length + " points"
          : "Align with landmarks";
        panel.querySelector(".sm-fields")?.before(action);
        if (canMap)
          action.insertAdjacentHTML(
            "afterend",
            '<div class="sm-actions"><button type="button" class="button" data-site="visits">Visit map</button>' +
              (scenes.length < maxVisitScenes
                ? '<button type="button" class="button" data-site="append-visit">Add visit</button>'
                : "") +
              "</div>",
          );
      }
      if (tab === "guide")
        panel.innerHTML = guidePanel(
          local,
          guide,
          direct && !v.demo && !local?.model.demo && !gaussian,
          !!task,
          gaussian,
          !!label,
          anchors?.marks.length,
        );
      const legend = panel.querySelector<HTMLDetailsElement>(".sm-legend");
      if (legend && catalog) {
        const sections = catalog.surfaces.get(selected)?.legend() ?? [];
        if (!sections.length) legend.remove();
        else {
          renderLegend(legend.querySelector("div")!, sections, true);
          legend.open = !!keyOpen;
        }
      }
      const info = panel.querySelector<HTMLElement>("[data-site-evidence]");
      if (info && catalog) {
        info.innerHTML = evidenceDetails(options.state(), catalog, selected, overlay, display === "compare");
      }
      const details = panel.querySelector<HTMLDetailsElement>(".sm-source");
      if (details) {
        details.ontoggle = () => {
          if (details.open && details.isConnected)
            showGroundCoverage(
              details.querySelector(".sm-coverage")!,
              site,
              sample,
              display === "compare" ? placement : undefined,
            );
        };
        details.open = !!expanded;
      }
      if (tab === "capture" && gaussian && scenes.length > 1) {
        const label = document.createElement("label");
        label.className = "sm-gallery";
        label.textContent = "Local scene";
        const picker = document.createElement("select");
        picker.id = "sm-scene";
        picker.disabled = !!task;
        scenes.forEach((f, i) => picker.add(new Option(f.name.replace(/\.lfgauss$/i, ""), String(i))));
        picker.selectedIndex = sceneIndex;
        picker.onchange = () =>
          void (
            visits.length ? selectVisit(picker.selectedIndex) : loadScene(scenes, picker.selectedIndex)
          ).then(() => {
            if (dialog === root)
              panel.querySelector<HTMLElement>("#sm-scene")?.focus({ preventScroll: true });
          });
        label.append(picker);
        panel.prepend(label);
      }
      const fields = panel.querySelector<HTMLDetailsElement>(".sm-fields");
      if (fields)
        fields.ontoggle = () => {
          if (!fields.open || !gaussian || !fields.isConnected) return;
          const summary = statistics(opacityColumn(gaussian));
          fields.querySelector("div")!.innerHTML =
            rows([
              ["Mean opacity", summary.mean == null ? "Unknown" : (summary.mean * 100).toFixed(1) + "%"],
              ["Valid samples", summary.valid.toLocaleString()],
            ]) +
            "<p>Opacity is a rendering property. It cannot establish physical coverage or water depth.</p>";
        };
      const runoff = panel.querySelector<HTMLInputElement>("#sm-runoff");
      if (runoff)
        runoff.onchange = () => {
          showFlow = runoff.checked;
          void draw(true);
        };
      const toggle = panel.querySelector<HTMLInputElement>("#sm-visible");
      if (toggle)
        toggle.onchange = () => {
          visible = toggle.checked;
          void draw(true);
        };
      if (tab === "study" && overlay === "flow") water.bind();
      const shared = vectors.find((l) => l.id === "shared-marks");
      const group = panel.querySelector<HTMLSelectElement>("#sm-overlay");
      const sceneControls = panel.querySelector<HTMLElement>("[data-site-shared]");
      if (
        shared &&
        (sceneControls ||
          (group && (overlay === "shared-marks" || (overlay === "flow" && display === "study"))))
      ) {
        const label = document.createElement("label");
        label.textContent = "Shared marks";
        const picker = document.createElement("select");
        picker.id = "sm-mark";
        const setChoices = (layer: typeof shared) => {
          picker.replaceChildren();
          if (sceneControls || overlay === "flow") picker.add(new Option("Hide marks", ""));
          picker.add(new Option("All pins and paths", "all"));
          layer.pins.forEach((p, i) => picker.add(new Option("Pin · " + p.label, "pin-" + i)));
          layer.paths.forEach((p, i) =>
            picker.add(new Option("Path · " + (p.label || "Untitled"), "line-" + i)),
          );
          picker.value = markChoice || (sceneControls || overlay === "flow" ? "" : "all");
        };
        setChoices(shared);
        const text = document.createElement("div");
        text.className = "sm-mark-summary";
        text.setAttribute("role", "status");
        const describe = () => {
          dismissFile?.();
          refreshMark = undefined;
          text.textContent =
            picker.value && picker.value !== "all" ? picker.selectedOptions[0]?.textContent : "";
          if (!text.textContent || tab !== "study" || display !== "study") return;
          const chosen = chosenMarks(picker.value);
          const feature = chosen?.pins[0] ?? chosen?.paths[0];
          const id = feature && sharedMarkId(feature);
          const mark = id && liveTable.detail(id);
          if (!mark || !id) return;
          const title = document.createElement("strong"),
            source = document.createElement("p");
          title.textContent = text.textContent;
          source.textContent = mark.layer + " · " + mark.author;
          text.replaceChildren(title, source);
          refreshMark = () => {
            const layer = vectors.find((l) => l.id === "shared-marks");
            if (!layer || !mark.current()) return false;
            // A saved path may have several clipped pieces. Retain the
            // selected piece as well as the annotation that owns it.
            const pin = "point" in feature;
            const index = pin
              ? layer.pins.findIndex((p) => sharedMarkId(p) === id)
              : layer.paths.findIndex((p) => sharedMarkId(p) === id && p.id === feature.id);
            if (index < 0) return false;
            markChoice = (pin ? "pin-" : "line-") + index;
            setChoices(layer);
            const next = liveTable.detail(id);
            if (next) source.textContent = next.layer + " · " + next.author;
            return true;
          };
          if (mark.note) {
            const note = document.createElement("div");
            note.className = "sm-note";
            note.innerHTML = markdown(mark.note);
            text.append(note);
          }
          if (mark.resources) {
            const media = document.createElement("p");
            media.textContent = mark.resources;
            text.append(media);
            fileActions(text, id, mark);
          }
          const inspect = document.createElement("button");
          inspect.type = "button";
          inspect.className = "button";
          inspect.textContent = mark.resources ? "Open resources in Edit" : "Open mark in Edit";
          inspect.onclick = () => {
            if (!liveTable.detail(id)) return;
            close();
            liveTable.inspect(id);
          };
          text.append(inspect);
        };
        picker.onchange = () => {
          markChoice = picker.value;
          describe();
          void draw(true);
        };
        describe();
        label.append(picker);
        if (sceneControls) sceneControls.append(label, text);
        else group?.closest("label")?.after(label, text);
      }
      for (const select of panel.querySelectorAll<HTMLSelectElement>("#sm-layer,#sm-overlay"))
        select.onchange = () => {
          if (select.id === "sm-layer") selected = select.value;
          else {
            overlay = select.value;
            markChoice = "";
          }
          render();
          q("#" + select.id).focus({ preventScroll: true });
          void draw(true);
        };
      const comparison = panel.querySelector<HTMLButtonElement>('[data-site="compare"]');
      if (comparison) {
        comparison.disabled = true;
        const confirm = q<HTMLInputElement>("#sm-confirm");
        confirm.onchange = () => {
          comparison.disabled = !confirm.checked;
        };
      }
    }
    function switchTab(next: Panel) {
      if (task) cancel();
      status();
      tab = next;
      const last = display;
      if (last === "compare" && gaussian) markChoice = "";
      if (tab === "study") display = "study";
      if (tab !== "study" && (local || gaussian)) display = "capture";
      render();
      if (last !== display) void draw();
      else if (tab === "study") viewer?.screen();
      q(".sm-tools").scrollTop = 0;
      const body = q(".sm-body");
      body.scrollTop =
        tab === "guide" || (tab === "capture" && !local && !gaussian)
          ? Math.max(0, q(".sm-preview").offsetHeight - 74)
          : 0;
    }
    refresh = (marks) => {
      // Terrain analysis may finish while a file is loading or playing.
      // Defer rebuilding the controls, never a mark or permission update.
      if (!marks && dismissFile) {
        pendingLayers = true;
        return;
      }
      inputs = options.inputs();
      const comparingScene = !!(display === "compare" && gaussian);
      const update =
        marks &&
        (comparingScene || overlay === "shared-marks" || (overlay === "flow" && display === "study")) &&
        display !== "capture";
      const hadMarks = vectors.some((l) => l.id === "shared-marks");
      vectors = arLayers(options.state(), inputs);
      if (marks) {
        if (update && refreshMark?.()) return;
        if (comparingScene && markChoice) viewer?.clearMarks();
        markChoice = "";
      }
      if (
        marks &&
        (display === "capture" || (!update && hadMarks === vectors.some((l) => l.id === "shared-marks")))
      )
        return;
      if (tab === "study" || display === "compare") {
        const active = document.activeElement;
        const id = active && panel.contains(active) ? active.id : "";
        render();
        if (id) panel.querySelector<HTMLElement>("#" + CSS.escape(id))?.focus({ preventScroll: true });
      }
      if (update) {
        if (!joined && overlay === "shared-marks" && !vectors.some((l) => l.id === "shared-marks"))
          overlay = "";
        void draw(true);
      }
    };
    async function run(action: (signal: AbortSignal) => Promise<void>) {
      cancel();
      const request = (task = new AbortController());
      try {
        await action(request.signal);
      } catch (e) {
        if (!request.signal.aborted) status((e as Error).message);
      } finally {
        if (task === request) {
          task = undefined;
          render();
        }
      }
    }
    function adopt(
      result: LocalView | GaussianView,
      position?: Placement,
      points?: Landmarks,
      sourceDates?: CameraDates,
      observations?: PhotoAnchors,
    ) {
      dates = sourceDates;
      markChoice = "";
      landmarks = points;
      placement = position;
      local = "model" in result ? result : undefined;
      if (local) forgetScenes();
      gaussian = "gaussian" in result ? result : undefined;
      anchors = observations;
      inspection = makeReview();
      files = [];
      guide = undefined;
      display = tab = "capture";
      status();
      q(".sm-body").scrollTop = 0;
      void draw();
    }
    async function align(anchor?: PhotoAnchor) {
      if (!gaussian || task || !label || endAlignment) return;
      viewer?.returnToCamera();
      const model = gaussian,
        source = scenes[sceneIndex];
      await run(async (signal) => {
        const hash = landmarks?.sha256 ?? visits[sceneIndex]?.sha256 ?? (await modelDigest(source));
        signal.throwIfAborted();
        endAlignment = openLandmarkEditor({
          v: options.state(),
          model,
          hash,
          initial: landmarks && structuredClone(landmarks),
          anchor,
          photoPoints: anchors?.marks,
          references: visits.flatMap((s, i) => (i !== sceneIndex && s.landmarks ? [s.landmarks] : [])),
          dates,
          photo: selected === orthoKey ? orthophoto : undefined,
          station: viewer?.pose().station ?? model.start,
          done(points, station) {
            endAlignment = undefined;
            landmarks = points;
            if (visits.length)
              visits[sceneIndex] = updateVisit(visits[sceneIndex], model, options.state(), points);
            else if (points) drafts.set(source, points);
            else drafts.delete(source);
            viewer?.stationView(station);
            render();
            panel.querySelector<HTMLElement>("[data-site=landmarks]")?.focus({ preventScroll: true });
          },
        });
      });
    }
    function showVisitMap() {
      if (dialog !== root || !visits.length || endVisit || task) return;
      endVisit = openVisitMap({
        v: options.state(),
        sample,
        visits,
        index: sceneIndex,
        station:
          display === "capture"
            ? (viewer?.pose().station ?? visits[sceneIndex].start)
            : visits[sceneIndex].start,
        photo: selected === orthoKey ? orthophoto : undefined,
        done(pick) {
          endVisit = undefined;
          if (pick) void selectVisit(pick.index, pick.station, pick.table);
          else panel.querySelector<HTMLElement>("[data-site=visits]")?.focus({ preventScroll: true });
        },
      });
    }
    async function selectVisit(index: number, station?: number, table = false) {
      const entry = visits[index];
      if (!entry || task) return;
      status("Opening local camera…");
      await run(async (signal) => {
        render();
        const result = await openVisit(entry, signal);
        signal.throwIfAborted();
        sceneIndex = index;
        adopt(result, entry.placement, entry.landmarks, entry.dates, entry.anchors);
        if (station !== undefined) viewer?.stationView(station);
        if (table) viewer?.mode("table");
      });
    }
    // An ordinary file gallery stays lazy. Build a spatial index only on
    // request or on selection of a batch with private reference files.
    function galleryFiles() {
      const files = scenes.slice();
      function sidecar(value: unknown, ext: string) {
        files.push(new File([JSON.stringify(value)], "draft." + ext));
      }
      if (dates) sidecar(dates, "lfdates");
      if (anchors) sidecar(anchors, "lfanchors");
      if (placement) sidecar(placement, "lfplace");
      for (const [file, draft] of drafts)
        if (file !== scenes[sceneIndex] || !placement) sidecar(draft, "lflandmarks");
      return files;
    }
    async function assemble(incoming: File[], replace = false) {
      if (!label || endVisit || task) return;
      if (!incoming.length && visits.length) return showVisitMap();
      const active = replace ? 0 : incoming.length ? scenes.length : sceneIndex;
      const previousStation = display === "capture" && !incoming.length ? viewer?.pose().station : undefined;
      let ready = false;
      status("Checking local visit files…");
      await run(async (signal) => {
        render();
        const progress = (n: number, total: number) =>
          status("Indexed " + n + " of " + total + " local scenes");
        const state = options.state();
        const next =
          visits.length && !replace
            ? await extendVisits(visits, incoming, state, signal, progress)
            : await indexVisits(
                replace ? incoming : [...galleryFiles(), ...incoming],
                state,
                signal,
                progress,
              );
        signal.throwIfAborted();
        const entry = next[active];
        if (!entry) throw Error("Choose a new .lfgauss scene with its optional location and date files.");
        const result = await openVisit(entry, signal);
        signal.throwIfAborted();
        // A surveyed scene may also have local edits. They never replace
        // its placement or change the survey gate in the visit map.
        if (!replace && !visits.length && placement && landmarks && next[sceneIndex]?.placement)
          next[sceneIndex] = { ...next[sceneIndex], landmarks };
        drafts.clear();
        visits = next;
        scenes = visits.map((s) => s.file);
        sceneIndex = active;
        const current = visits[active];
        if (!incoming.length && display === "study") {
          gaussian = result;
          status();
        } else {
          adopt(result, current.placement, current.landmarks, current.dates, current.anchors);
          if (previousStation !== undefined) viewer?.stationView(previousStation);
        }
        ready = true;
      });
      if (ready) showVisitMap();
    }
    function appendVisit() {
      renewPicker();
      const generation = pickerGeneration;
      const picker = document.createElement("input");
      picker.type = "file";
      picker.multiple = true;
      picker.accept = ".lfgauss,.lflandmarks,.lfplace,.lfdates,.lfanchors";
      picker.onchange = () => {
        if (generation === pickerGeneration && dialog === root && picker.files?.length)
          void assemble(Array.from(picker.files));
      };
      picker.click();
    }
    async function loadScene(
      batch: File[],
      index: number,
      locationFile?: File,
      landmarkFile?: File,
      dateFile?: File,
      anchorFile?: File,
    ) {
      status("Reading one local scene…");
      await run(async (signal) => {
        render();
        const result = await readGaussian(batch[index]);
        const position = locationFile && (await readPlacement(locationFile, batch[index]));
        if (dateFile && (!dateFile.size || dateFile.size > maxCameraDateBytes))
          throw Error("Choose one private camera date file up to 16 KiB.");
        const draft = batch === scenes ? drafts.get(batch[index]) : undefined;
        if (anchorFile && (!anchorFile.size || anchorFile.size > maxPhotoAnchorBytes))
          throw Error("Choose a private photo anchor file up to 64 KiB.");
        const digest =
          dateFile || landmarkFile || draft || anchorFile ? await modelDigest(batch[index]) : undefined;
        const sourceDates = dateFile
          ? parseCameraDates(await dateFile.text(), digest!, result.stations.length)
          : undefined;
        const photoPoints = anchorFile
          ? parsePhotoAnchors(
              new TextDecoder("utf-8", { fatal: true }).decode(await anchorFile.arrayBuffer()),
              digest!,
              result.stations.length,
            )
          : undefined;
        let points: Landmarks | undefined;
        if (draft && label) points = validateLandmarks(draft, digest!, label);
        if (landmarkFile) {
          if (!label || !landmarkFile.size || landmarkFile.size > maxLandmarkBytes)
            throw Error("Open a referenced study and select a landmark file up to 64 KiB.");
          points = validateLandmarks(await landmarkFile.text(), digest!, label);
          validateObservations(points, result, v);
        }
        signal.throwIfAborted();
        checkPhotoRoles(photoPoints, points);
        if (batch !== scenes) forgetScenes();
        scenes = batch;
        sceneIndex = index;
        if (points) drafts.set(batch[index], points);
        adopt(result, position, points, sourceDates, photoPoints);
        if (landmarkFile && points)
          requestAnimationFrame(() => {
            if (dialog === root && landmarks === points && tab === "capture") void align();
          });
      });
    }
    function accept(incoming: File[]) {
      if (dialog !== root || !incoming.length || task) return;
      pickerGeneration++;
      // A failed replacement must never leave an earlier batch queued to send.
      if (files.length) {
        files = [];
        render();
      }
      const locationFile = incoming.find((f) => /\.lfplace$/i.test(f.name));
      const landmarkFile = incoming.find((f) => /\.lflandmarks$/i.test(f.name));
      const dateFile = incoming.find((f) => /\.lfdates$/i.test(f.name));
      const anchorFile = incoming.find((f) => /\.lfanchors$/i.test(f.name));
      if (locationFile || landmarkFile || dateFile || anchorFile) {
        if (incoming.filter((f) => /\.lfgauss$/i.test(f.name)).length > 1) {
          if (!label) return status("Open a referenced study to map several visits.");
          return void assemble(incoming, true);
        }
        const scene = incoming.find((f) => /\.lfgauss$/i.test(f.name));
        if (
          !scene ||
          (locationFile && landmarkFile) ||
          incoming.length !==
            1 + Number(!!(locationFile || landmarkFile)) + Number(!!dateFile) + Number(!!anchorFile)
        )
          return status(
            "Choose one .lfgauss, optionally with .lfdates, .lfanchors and either .lfplace or .lflandmarks.",
          );
        void loadScene([scene], 0, locationFile, landmarkFile, dateFile, anchorFile);
        return;
      }
      if (incoming.some((f) => /\.lfgauss$/i.test(f.name))) {
        if (
          incoming.length > 64 ||
          incoming.some((f) => !/\.lfgauss$/i.test(f.name) || !f.size || f.size > maxGaussianBytes)
        )
          return status("Choose up to 64 .lfgauss files, each under 18 MiB. Open other media separately.");
        void loadScene(incoming, 0);
        return;
      }
      if (incoming.length === 1 && /\.json$/i.test(incoming[0].name)) {
        status("Checking private view…");
        void run(async (signal) => {
          const result = await readView(incoming[0]);
          signal.throwIfAborted();
          adopt(result);
        });
        return;
      }
      try {
        if (!direct) throw Error("Prepare media in the local lab first. Open the saved 3D view JSON here.");
        batchSize(incoming);
        files = incoming;
        switchTab("capture");
        q('[data-site="connect"]').scrollIntoView({ block: "nearest" });
      } catch (e) {
        status((e as Error).message);
      }
    }
    // A system file chooser can finish after Remove, a profile change, or a
    // new selection. Detach old inputs so their picks cannot restore a scene.
    function renewPicker() {
      file.onchange = null;
      const next = file.cloneNode(false) as HTMLInputElement;
      next.value = "";
      file.replaceWith(next);
      file = next;
      const generation = ++pickerGeneration;
      next.onchange = () => {
        const incoming = Array.from(next.files ?? []);
        next.value = "";
        if (dialog !== root || generation !== pickerGeneration) return;
        accept(incoming);
        renewPicker();
      };
    }
    renewPicker();
    root.ondragover = (e) => {
      e.preventDefault();
      root.classList.add("sm-drag");
    };
    root.ondragleave = (e) => {
      if (!(e.relatedTarget instanceof Node) || !root.contains(e.relatedTarget))
        root.classList.remove("sm-drag");
    };
    root.ondrop = (e) => {
      e.preventDefault();
      root.classList.remove("sm-drag");
      accept(Array.from(e.dataTransfer?.files ?? []));
      renewPicker();
    };
    root.onclick = (e) => {
      const key = (e.target as Element).closest<HTMLElement>("[data-site]")?.dataset.site;
      if (!key) return;
      if (key === "close") return close();
      if (key === tab) return;
      status();
      if (key === "guide" || key === "capture" || key === "study") {
        switchTab(key);
        q('nav [data-site="' + key + '"]').focus({ preventScroll: true });
        return;
      }
      if (key === "flow") {
        overlay = "flow";
        render();
        void draw(true);
        return;
      }
      if (key === "landmarks") return void align();
      if (key === "visits") return void assemble([]);
      if (key === "append-visit") return appendVisit();
      if (key === "layout" && label && !endPlot && display === "study") {
        endPlot = openPlot(
          options.state(),
          sample,
          selected === orthoKey ? orthophoto : undefined,
          vectors.find((l) => l.id === "flow")?.paths,
          options.flowActions?.checks?.(),
          () => {
            endPlot = undefined;
          },
        );
        return;
      }
      if (key === "ortho" && label && !endOrtho && display === "study") {
        endOrtho = openOrtho(site, aerial, orthophoto, (choice) => {
          endOrtho = undefined;
          if (choice === undefined) return;
          orthophoto = choice ?? undefined;
          selected = choice ? orthoKey : aerial ? "aerial" : "relief";
          render();
          void draw(true);
          q("#sm-layer").focus({ preventScroll: true });
        });
        return;
      }
      if (key === "pick") {
        renewPicker();
        return file.click();
      }
      if (key === "connect")
        return void run(async (signal) => {
          status("Connecting to Site capture…");
          const result = buildCapture(files, signal, () =>
            status("Finish checks in Site capture, then choose Open in planner. Keep this dialog open."),
          );
          render();
          const view = await result;
          signal.throwIfAborted();
          adopt(view);
        });
      if (key === "ask" && !gaussian)
        return void run(async (signal) => {
          status("Review the summary in the local guide.");
          const result = askCaptureGuide(local?.model, { demo: !!v.demo, offline: options.offline }, signal);
          render();
          const steps = await result;
          signal.throwIfAborted();
          guide = steps;
          status();
        });
      if (key === "cancel") {
        cancel();
        return render();
      }
      if (key === "discard") {
        files = [];
        return render();
      }
      if (key === "replay") {
        guide = undefined;
        return render();
      }
      if (key === "remove") {
        renewPicker();
        cancel();
        local = gaussian = placement = landmarks = dates = guide = undefined;
        forgetScenes();
        inspection = undefined;
        display = "study";
        layerOptions();
        render();
        return void draw();
      }
      if (key === "compare-fields" && display === "compare") {
        const { cover, terrain } = options.state().data;
        const fields = local
          ? comparePointFields(site, sample, local, terrain?.slopePct, cover)
          : gaussian &&
            placement &&
            compareGaussianFields(site, sample, gaussian, placement, terrain?.slopePct, cover);
        if (!fields) return;
        q(".sm-join").innerHTML = comparisonReport(fields);
        return;
      }
      if (key === "compare" && (local || (gaussian && placement))) {
        if (!q<HTMLInputElement>("#sm-confirm").checked) return;
        try {
          if (local) verifiedCenter(site, sample, local);
          else if (placement) verifyPlacement(site, sample, placement);
        } catch (e) {
          return status((e as Error).message);
        }
        visible = showFlow = true;
        markChoice = "";
        display = "compare";
        q(".sm-body").scrollTop = 0;
        q(".sm-tools").scrollTop = 0;
        render();
        return void draw(!!gaussian);
      }
      if (key === "separate" || key.startsWith("show-")) {
        if ((local || gaussian) && display !== "capture") {
          markChoice = "";
          display = "capture";
          render();
          void draw(!!gaussian);
        }
        if (!gaussian || key !== "separate") viewer?.mode(key === "show-cameras" ? "camera" : "table");
        stage.scrollIntoView({ block: "nearest" });
        stage.querySelector("canvas")?.focus({ preventScroll: true });
        return;
      }
      if (["land", "atlas", "field", "review", "dem", "outline", "notes"].includes(key)) {
        close();
        options.visit(
          key as Destination,
          selected === orthoKey ? (aerial ? "aerial" : "relief") : selected,
          overlay,
        );
      }
    };
    document.body.append(root);
    root.showModal();
    render();
    void draw();
  }
  return {
    open,
    close: () => release?.(),
    withdrawAtlas: (id: string) => withdrawAtlas?.(id),
    reset,
    isOpen: () => !!dialog,
    refresh: (marks?: boolean) => refresh(marks),
  };
}
