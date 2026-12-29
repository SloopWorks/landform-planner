import type { Annotation, Point, Profile, ProjectLayer, ProjectSummary, Room } from "../shared/project.ts";
import type { WorkspaceBridge } from "./workspace-client.ts";
import type { XY } from "./types.ts";
import { coveredStroke } from "./workspace-paint.ts";
import { editTools, hitMark, layerKey, visibleMarks, type EditTool } from "./edit-tools.ts";
import { applyDraft, canEdit, commandRequest, drafts, localRoom, type EditCommand } from "./edit-store.ts";
import * as ui from "./edit-view.ts";
import { escape as e } from "./markup.ts";
import { filesIn } from "../shared/mark-media.ts";
import { captureField } from "./field-camera.ts";
import { fieldDetails } from "./field-observation.ts";
import { createModelBatch } from "./field-model-batch.ts";
import { captureButton, loadExternal, markAttachments, mediaField } from "./mark-attachments.ts";

type Context = {
  user: Profile;
  project: ProjectSummary;
  room: Room | null;
  offline: boolean;
  send: (
    request: ReturnType<typeof commandRequest>,
    upload?: { files: Record<string, Blob>; signal: AbortSignal; progress: (text: string) => void },
  ) => Promise<void>;
};
type Screen = "home" | "inspect" | "layer" | "mark" | "grade" | "drawing";
type Confirm = (title: string, detail: string, label: string, destructive?: boolean) => Promise<boolean>;
const here = { id: "local", name: "You", color: "#095ac6" };
const xy = ([x, y]: Point): XY => [x, y];

export function mountEditPanel(bridge: WorkspaceBridge, confirm: Confirm) {
  const root = document.getElementById("edit-tools")!;
  const map = document.getElementById("map")! as unknown as SVGSVGElement;
  const tab = document.getElementById("atlas-edit-tab")!;
  const menu = document.getElementById("edit-layer-list")!;
  root.innerHTML =
    '<div data-editor></div><p role="status" hidden></p><button type="button" class="button quiet" data-edit="stop-upload" hidden>Cancel upload</button>';
  const body = root.querySelector<HTMLElement>("[data-editor]")!;
  const status = root.querySelector<HTMLElement>("[role=status]")!;
  const stop = root.querySelector<HTMLButtonElement>("[data-edit=stop-upload]")!;
  let upload: AbortController | undefined;
  let inspection = "";
  function endUpload() {
    upload?.abort();
    upload = undefined;
    stop.hidden = true;
  }
  let context: Context | undefined;
  let room = localRoom(),
    hidden = new Set<string>(),
    includeOffline = false;
  let screen: Screen = "home",
    target = "",
    tool: EditTool = "pin";
  let spot: XY | undefined, selected: Annotation | undefined, layer: ProjectLayer | undefined;
  const attachments = markAttachments(
    body,
    () => room.annotations,
    () => selected,
  );
  let camera: AbortController | undefined;
  const batch = createModelBatch(syncBatch);
  function syncBatch() {
    for (const open of body.querySelectorAll<HTMLButtonElement>("[data-edit=model-batch]")) {
      open.hidden = !batch.size();
      open.textContent = "Model batch · " + batch.size();
    }
    for (const add of body.querySelectorAll<HTMLButtonElement>("[data-edit=model-add]")) {
      const file = attachments.capturedFile(add.dataset.id!);
      const has = !!file && batch.has(file);
      add.textContent = has ? "Remove from model batch" : "Add to model batch";
      add.setAttribute("aria-pressed", String(has));
    }
  }
  const batchButton = '<button type="button" class="button quiet" data-edit="model-batch" hidden></button>';
  let path: Point[] = [],
    radius = 50,
    delta = 0.5;
  let drawing: AbortController | undefined;
  let epoch = 0,
    sending = false,
    last = "",
    draftId = "";
  let menuKey = "";
  const user = () => context?.user ?? here;
  const blocked = () =>
    !context
      ? ""
      : context.offline
        ? "Connection interrupted. Editing paused."
        : !context.room
          ? "Loading project layers…"
          : context.room.revision !== context.project.revision
            ? "The property changed. Reopen the latest version to edit."
            : "";
  const editable = () =>
    !blocked() && room.role !== "viewer" && (!context || room.role === context.project.role);
  const visible = () => visibleMarks(room, hidden);
  const staleMark = () =>
    selected &&
    context?.room &&
    (screen === "drawing" || screen === "mark") &&
    !room.annotations.some((mark) => mark.id === selected?.id && mark.version === selected.version);
  function guardForm() {
    const stale = staleMark();
    if (stale) {
      endUpload();
      attachments.reset();
      body.querySelector("[data-media-list]")?.replaceChildren();
    } else if (screen === "mark") attachments.limits();
    for (const button of body.querySelectorAll<HTMLButtonElement>(
      "button:not([data-edit=back]):not([data-edit=model-batch])",
    ))
      button.disabled = !editable() || !!stale;
    notice(stale ? "This mark changed. Copy your notes, then cancel and open it again." : blocked());
  }
  const layerName = (id: string) => ui.layers(room).find((l) => l.id === id)?.name ?? "Unavailable";
  function notice(text = "") {
    status.textContent = text;
    status.hidden = !text;
    if (text && !root.hidden) status.scrollIntoView({ block: "nearest" });
  }
  function preview() {
    map.querySelector("[data-edit-preview]")?.remove();
    if (root.hidden || screen === "drawing") return;
    const points = path.length ? path.map(xy) : spot ? [spot] : [];
    if (!points.length) return;
    const ns = "http://www.w3.org/2000/svg";
    const group = document.createElementNS(ns, "g");
    group.setAttribute("data-edit-preview", "");
    group.setAttribute("pointer-events", "none");
    const paint = screen === "grade";
    const color = paint ? (delta < 0 ? "#b34d1b" : "#096e82") : (selected?.color ?? user().color);
    const [x, y] = points[0];
    const scale = map.viewBox.baseVal.width / Math.max(1, map.clientWidth);
    for (const halo of [true, false]) {
      const line = document.createElementNS(ns, "path");
      const r = scale * 10;
      line.setAttribute(
        "d",
        points.length === 1
          ? `M${x - r} ${y}a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0M${x - 2 * scale} ${y}h${4 * scale}`
          : "M" + points.join("L"),
      );
      line.setAttribute("fill", "none");
      line.setAttribute("stroke", halo && !paint ? "white" : color);
      line.setAttribute("stroke-linecap", "round");
      line.setAttribute("stroke-linejoin", "round");
      line.setAttribute("stroke-width", String(halo && paint ? radius * 2 : (halo ? 7 : 3) * scale));
      if (paint && halo) line.setAttribute("opacity", ".4");
      if (points.length > 1 && !halo && !paint)
        line.setAttribute("stroke-dasharray", `${6 * scale} ${4 * scale}`);
      group.append(line);
    }
    // Show the first available sight direction only for the reviewed camera
    // flag. A file attached to a path has no inferred viewing origin.
    if (points.length === 1 && (screen === "inspect" || screen === "mark") && !staleMark()) {
      const direction =
        screen === "mark"
          ? attachments.bearing(selected)
          : selected?.media?.flatMap((item) =>
              "fileId" in item && item.field?.placement !== "mark" && item.field?.bearing
                ? [item.field.bearing]
                : [],
            )[0];
      const point = screen === "mark" ? path[0] : selected?.points[0];
      const angle = direction && point ? bridge.gridBearing(point, direction.degrees) : undefined;
      if (angle !== undefined && point) {
        const arrow = document.createElementNS(ns, "path");
        arrow.setAttribute("d", "M-8 -19L0 -35L8 -19L0 -22Z");
        arrow.setAttribute(
          "transform",
          `translate(${point[0]} ${point[1]}) rotate(${angle}) scale(${scale})`,
        );
        arrow.setAttribute("fill", color);
        arrow.setAttribute("stroke", "white");
        arrow.setAttribute("stroke-width", "2");
        arrow.setAttribute("data-camera-direction", "");
        group.append(arrow);
      }
    }
    map.append(group);
  }
  function display() {
    const annotations = visible();
    bridge.showRoom(context || annotations.length ? { ...room, annotations } : null, !context);
    const controls = ui
      .layers(room)
      .map((l) => ui.layerCheck(l.id, l.name, hidden))
      .join("");
    if (menuKey !== controls) {
      menu.innerHTML = "<strong>Project layers</strong>" + controls;
      menuKey = controls;
    }
    menu.hidden = !context && !room.annotations.length && !room.layers?.length;
    preview();
  }
  function resetScreen() {
    camera?.abort();
    camera = undefined;
    endUpload();
    attachments.reset(context ? [] : room.annotations);
    inspection = "";
    screen = "home";
    selected = layer = spot = undefined;
    draftId = "";
    path = [];
    drawing?.abort();
    drawing = undefined;
    notice();
  }
  function render(top = false, keep?: HTMLFormElement) {
    const info = bridge.gradeInfo();
    const reading = spot ? ui.ground(bridge, spot, !!info.count) : "";
    const owner = room.role === "owner" && editable();
    let html = "";
    switch (screen) {
      case "home":
        html = `<div class="ed-head"><h2>${e(context?.project.name ?? "Edit map")}</h2>
          <small>${context ? e(room.role) : "Local"}</small></div>
          ${reading || "<p>Select a map point for ground data or a mark for details.</p>"}
          ${editable() ? '<div class="ed-camera-actions">' + captureButton("Capture") + batchButton + "</div>" + ui.palette(info) : "<p>" + e(blocked() || "View access · Select a mark to inspect it.") + "</p>" + batchButton}
          <div>${ui.layerList(room, hidden, owner)}</div>
          ${
            !context && (room.annotations.length || room.layers?.length)
              ? `<label class="ed-offline"><input type="checkbox" data-include-offline ${includeOffline ? "checked" : ""}>Include drawings, links and original files in Landscape → Save offline</label>`
              : ""
          }
          ${!context ? "<small>Unsaved drawings last until you switch studies or close this tab." + (bridge.hosted ? " Include them when saving a new property." : "") + "</small>" : ""}
          ${bridge.hosted ? ui.button("projects", context ? "Property & sharing" : "Save or open a property", "quiet") : ""}`;
        break;
      case "inspect":
        html =
          ui.inspect(
            selected!,
            layerName(layerKey(selected!)),
            editable() && canEdit(room, user(), selected!),
            bridge.hosted,
          ) +
          reading +
          ui.geometry(bridge, selected!.points) +
          (editable()
            ? '<div class="ed-camera-actions">' + captureButton("New capture") + batchButton + "</div>"
            : batchButton);
        break;
      case "layer":
        html = ui.layerForm(layer);
        break;
      case "drawing":
        html = `<h3>${editTools[tool].title}</h3><p>${editTools[tool].hint}</p><p>Use Finish to review. Escape cancels the drawing.</p>`;
        break;
      case "grade":
        html =
          ui.gradeForm(bridge, info, radius, delta, !!path.length) +
          (info.count && bridge.hosted ? ui.button("projects", "Save property…", "quiet") : "");
        break;
      case "mark":
        html =
          `<div class="ed-row"><h3>${selected ? "Edit mark" : "Review " + editTools[tool].title.toLowerCase()}</h3>
          ${ui.button("redraw", path.length === 1 ? "Move" : "Redraw", "quiet")}</div>` +
          (path.length === 1 ? ui.ground(bridge, xy(path[0]), !!info.count) : ui.geometry(bridge, path)) +
          ui.markForm(room, target, !context, selected) +
          batchButton;
    }
    // An unrelated collaborator update must not restart a playing clip.
    if (screen === "inspect" && inspection === html) {
      preview();
      return;
    }
    inspection = screen === "inspect" && !root.hidden ? html : "";
    attachments.clearPlayers();
    body.innerHTML = html;
    if (keep) body.querySelector("form")?.replaceWith(keep);
    if (screen === "mark" && staleMark()) guardForm();
    else if (!root.hidden && (screen === "mark" || screen === "inspect"))
      attachments.render(selected, context?.project.id);
    syncBatch();
    if (top) root.parentElement!.scrollTop = 0;
    preview();
  }
  function redraw() {
    resetScreen();
    display();
    render(true);
  }
  function reset(keepBatch = false) {
    ++epoch;
    if (!keepBatch) batch.clear();
    sending = false;
    body.removeAttribute("inert");
    context = undefined;
    last = target = "";
    room = localRoom();
    hidden = new Set();
    includeOffline = false;
    redraw();
  }
  function update(next: Context) {
    // An initial save changes local marks to shared ones in this study.
    // The workspace clears the batch before any actual study/account switch.
    if (next.project.id !== context?.project.id || next.user.id !== context?.user.id) reset(!context);
    context = next;
    room = next.room ?? { ...localRoom(), role: next.project.role };
    const key = JSON.stringify([next.project, blocked(), room.role, room.roomVersion ?? [room.layers, room.annotations]]);
    display();
    if (last === key) return;
    last = key;
    if (!editable()) endUpload();
    if (!editable() || staleMark()) camera?.abort();
    if (room.role === "viewer") batch.clear();
    const ids = new Set(ui.layers(room).map((l) => l.id));
    if (!ids.has(target)) target = "";
    for (const id of hidden) if (!ids.has(id)) hidden.delete(id);
    if (
      (room.role === "viewer" && screen !== "inspect" && screen !== "home") ||
      (screen === "mark" && selected && !canEdit(room, user(), selected)) ||
      (screen === "drawing" && !editable()) ||
      (room.role !== "owner" && screen === "layer")
    )
      resetScreen();
    if (screen === "drawing" && staleMark()) drawing?.abort();
    // A network interruption or newer shared map may arrive while a note is
    // being written. Keep the form copyable until the user leaves or loses access.
    if (screen === "mark" || screen === "layer" || screen === "grade") {
      guardForm();
    }
    if (screen === "inspect") {
      const previous = selected;
      selected = visible().find((m) => m.id === previous?.id);
      if (!selected) resetScreen();
      else if (selected.version !== previous?.version) spot = xy(selected.points[0]);
    }
    if (screen === "home" || screen === "inspect") render();
  }
  function toggle(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.hasAttribute("data-mark-files") && input.files && input.form) {
      const picked = Array.from(input.files);
      input.value = "";
      addFiles(input.form, picked);
      return;
    }
    if (input.hasAttribute("data-field-include")) {
      const summary = input.closest(".ed-field-meta")?.querySelector<HTMLElement>("[data-field-summary]");
      if (summary) summary.hidden = !input.checked;
      preview();
      return;
    }
    if (input.hasAttribute("data-include-offline")) includeOffline = input.checked;
    const id = input.dataset.layerToggle;
    if (id == null) return;
    if (input.checked) hidden.delete(id);
    else hidden.add(id);
    if (screen === "inspect" && selected && hidden.has(layerKey(selected))) resetScreen();
    display();
    if (screen === "home") render();
  }
  root.onchange = menu.onchange = toggle;
  function addFiles(form: HTMLFormElement, files: File[]) {
    if (!sending && editable() && screen === "mark" && !staleMark() && body.contains(form))
      run(() => attachments.choose(form, files, selected, context?.project.id));
  }
  root.ondragover = (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    if (screen === "mark") root.classList.add("ed-drag");
  };
  root.ondragleave = (event) => {
    if (!root.contains(event.relatedTarget as Node | null)) root.classList.remove("ed-drag");
  };
  root.ondrop = (event) => {
    root.classList.remove("ed-drag");
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    const form = body.querySelector<HTMLFormElement>("[data-edit-form=mark]");
    if (form) addFiles(form, Array.from(event.dataTransfer.files));
  };
  document.getElementById("hide-all-layers")!.addEventListener("click", () => {
    hidden = new Set(ui.layers(room).map((l) => l.id));
    if (screen === "inspect") resetScreen();
    display();
    if (screen === "home") render();
  });
  function inspect(mark: Annotation, location = xy(mark.points[0])) {
    resetScreen();
    selected = mark;
    spot = location;
    screen = "inspect";
    render(true);
  }
  function pick(location: XY, tolerance: number, allowSpot: boolean, id?: string) {
    if (sending || !["home", "inspect"].includes(screen)) return false;
    const mark = id ? visible().find((a) => a.id === id) : hitMark(visible(), location, tolerance);
    if (!mark && !allowSpot) return false;
    tab.click();
    if (mark)
      inspect(
        mark,
        mark.points.length === 1 || (id && !hitMark([mark], location, tolerance))
          ? xy(mark.points[0])
          : location,
      );
    else {
      resetScreen();
      spot = location;
      render(true);
    }
    return true;
  }
  async function draw(kind: EditTool, replace = false, manualOnly = false) {
    if (drawing || !editable()) return;
    const start = !replace && spot && bridge.checkPoint(spot) ? spot : undefined;
    tool = kind;
    const previous = screen;
    const controller = (drawing = new AbortController());
    const form = body.querySelector("form");
    // Keep typed notes during redraw, including when the gesture is cancelled.
    const fields = form && previous === "mark" ? form : undefined;
    screen = "drawing";
    render(true);
    let points: Point[] = [];
    try {
      points =
        kind === "pin" && start
          ? [bridge.checkPoint(start)!]
          : await bridge.draw(kind, {
              signal: controller.signal,
              coveredStroke,
              review: true,
              manualOnly: manualOnly || !!fields?.querySelector("[data-field-include]"),
              start,
              color:
                kind === "grade" ? (delta < 0 ? "#b34d1b" : "#096e82") : (selected?.color ?? user().color),
              radius: kind === "grade" ? radius : undefined,
            });
    } finally {
      if (drawing === controller) {
        drawing = undefined;
        screen = previous;
        if (points.length && !controller.signal.aborted) {
          spot = undefined;
          path = points;
          screen = kind === "grade" ? "grade" : "mark";
        }
        render(!root.hidden, fields);
        if (replace && fields && points.length === 1 && !controller.signal.aborted && !staleMark())
          attachments.movePin(selected);
        if (!root.hidden && screen === "mark")
          body.querySelector<HTMLElement>('[name="label"]')?.focus({ preventScroll: true });
      }
    }
  }
  async function takePhoto() {
    if (camera || drawing || sending || !editable() || staleMark()) return;
    const existing = screen === "mark";
    const current = epoch;
    const controller = (camera = new AbortController());
    try {
      const shot = await captureField({
        existing,
        signal: controller.signal,
        project: bridge.positionFix,
        availableBytes: attachments.availableBytes,
        addToBatch(file) {
          if (controller.signal.aborted || current !== epoch || !editable()) return;
          batch.add(file);
          syncBatch();
        },
      });
      if (!shot || controller.signal.aborted || current !== epoch || !editable() || staleMark()) return;
      if (!existing) {
        resetScreen();
        tool = "pin";
        if (shot.point) {
          const point = bridge.checkPoint(xy(shot.point));
          if (!point) throw Error("The map changed. Capture again or choose a point on the map.");
          path = [point];
          screen = "mark";
          bridge.focus(point, true);
          render(true);
        } else {
          await draw("pin", false, true);
        }
      }
      const form = body.querySelector<HTMLFormElement>('[data-edit-form="mark"]');
      if (!form || current !== epoch || !editable() || staleMark()) return;
      await attachments.choose(
        form,
        [shot.file],
        selected,
        context?.project.id,
        fieldDetails(shot, existing),
      );
      if (current !== epoch || !body.contains(form)) return;
      syncBatch();
      preview();
      if (!existing) {
        const title = form.querySelector<HTMLInputElement>('[name="label"]')!;
        title.value = shot.file.type.startsWith("video/") ? "Field video" : "Field photo";
        // Keep the photo and placement visible without opening a phone keyboard.
        title.addEventListener("focus", () => title.select(), { once: true });
        root.parentElement!.scrollTop = 0;
      } else form.querySelector(".ed-file-field:last-child")?.scrollIntoView({ block: "nearest" });
    } finally {
      if (controller === camera) camera = undefined;
    }
  }
  async function write(command: EditCommand) {
    if (sending || !editable()) return;
    const current = epoch;
    const request = commandRequest(room, user(), command);
    sending = true;
    body.setAttribute("inert", "");
    try {
      if (context) {
        const files = attachments.pendingFiles();
        if (Object.keys(files).length) {
          const controller = (upload = new AbortController());
          stop.hidden = false;
          await context.send(request, {
            files,
            signal: controller.signal,
            progress: (message) => {
              if (controller === upload) {
                notice(message || "Saving mark…");
                stop.hidden = !message;
              }
            },
          });
        } else await context.send(request);
      } else {
        const next = applyDraft(room, user(), command);
        attachments.filesFor(filesIn(next.annotations));
        room = next;
      }
      if (epoch !== current) return;
      if (command.kind === "layer") {
        target = room.layers?.find((l) => l.name === command.name)?.id ?? "";
        hidden.delete(target);
      }
      if (command.kind === "mark") {
        target = command.mark.layerId ?? "";
        hidden.delete(target);
      }
      redraw();
      if (command.kind === "mark") {
        const saved = visible().find((m) => m.id === command.mark.id);
        if (saved) inspect(saved);
      }
    } finally {
      if (current === epoch) {
        endUpload();
        sending = false;
        body.removeAttribute("inert");
      }
    }
  }
  function readBrush(form: HTMLFormElement) {
    const f = Number(form.dataset.factor);
    // Convert units once, suppressing binary roundoff at the exact limits.
    const feet = (selector: string) =>
      Number((form.querySelector<HTMLInputElement>(selector)!.valueAsNumber / f).toFixed(9));
    const size = feet("#edit-radius");
    const change = feet("#edit-delta");
    if (
      !Number.isFinite(size) ||
      !Number.isFinite(change) ||
      Math.abs(change) < 0.05 ||
      Math.abs(change) > 5 ||
      size < bridge.gradeInfo().minRadius ||
      size > 200
    )
      throw Error(
        "Check the radius and use a change of at least " +
          bridge.measure.format(0.05, "ft", 5) +
          " in either direction.",
      );
    radius = size;
    delta = change;
    form.querySelector(".ed-brush")!.innerHTML = ui.brushProfile(bridge, radius, delta);
  }
  async function submit(form: HTMLFormElement) {
    if (!editable()) return notice(blocked());
    const data = new FormData(form);
    const get = (key: string) => String(data.get(key) ?? "").trim();
    switch (form.dataset.editForm) {
      case "layer":
        return write({ kind: "layer", previous: layer, name: get("name") });
      case "grade":
        readBrush(form);
        return draw("grade");
      case "mark": {
        // The outline may have changed in a different tab during review.
        // Keep the original geometry for a metadata-only update.
        const points = path === selected?.points ? path : bridge.reviewPath(path);
        if (!points) throw Error("The outline or terrain changed. Redraw on covered ground.");
        const media = attachments.read(form, selected);
        return write({
          kind: "mark",
          previous: selected,
          mark: {
            id: selected?.id ?? (draftId ||= crypto.randomUUID()),
            points,
            color: selected?.color ?? user().color,
            label: get("label"),
            note: get("note") || undefined,
            layerId: get("layer") || undefined,
            media: media.length ? media : undefined,
          },
        });
      }
    }
  }
  async function click(node: HTMLButtonElement) {
    const { edit, id, tool: choice } = node.dataset;
    if (edit === "stop-upload") return endUpload();
    if (sending) return;
    if (choice && editable()) {
      if (choice !== "grade") return draw(choice as EditTool);
      screen = "grade";
      spot = undefined;
      radius = Math.max(50, bridge.gradeInfo().minRadius);
      delta = 0.5;
      render(true);
      return;
    }
    switch (edit) {
      case "back":
        resetScreen();
        render(true);
        return;
      case "projects":
        document.getElementById("project-workspace")?.click();
        return;
      case "show-all":
        hidden.clear();
        display();
        render();
        return;
      case "inspect": {
        const mark = visible().find((a) => a.id === id);
        if (mark) inspect(mark);
        return;
      }
      case "locate":
        if (selected) bridge.focus(selected.points[0]);
        return;
      case "load":
        if (selected && bridge.hosted) loadExternal(node, selected.media![Number(id)]);
        return;
      case "model-batch":
        // Local export remains available when writes pause for a newer map.
        if (batch.size()) batch.open();
        return;
      case "expand":
        attachments.expand(node, selected?.label ?? "Attachment");
        return;
    }
    if (!editable()) return;
    switch (edit) {
      case "camera":
        return takePhoto();
      case "model-add": {
        const file = attachments.capturedFile(id!);
        if (!file) return;
        if (batch.has(file)) batch.remove(file);
        else batch.add(file);
        syncBatch();
        return;
      }
      case "manage":
      case "new-layer":
        if (room.role !== "owner") return;
        screen = "layer";
        spot = undefined;
        layer = room.layers?.find((l) => l.id === id);
        render(true);
        body.querySelector("input")?.focus();
        return;
      case "edit-mark":
        if (!selected || !canEdit(room, user(), selected)) return;
        target = layerKey(selected);
        path = selected.points;
        tool = path.length === 1 ? "pin" : "line";
        screen = "mark";
        return render(true);
      case "redraw":
        return draw(tool, true);
      case "remove-mark": {
        const previous = selected,
          current = epoch;
        if (
          previous &&
          (await confirm(
            "Delete mark?",
            "Remove “" + previous.label + "” from the property?",
            "Delete mark",
            true,
          )) &&
          current === epoch
        )
          await write({ kind: "removeMark", previous });
        return;
      }
      case "remove-layer": {
        const previous = layer,
          current = epoch;
        if (
          previous &&
          (await confirm(
            "Delete layer?",
            "Remove “" + previous.name + "” from the property?",
            "Delete layer",
            true,
          )) &&
          current === epoch
        )
          await write({ kind: "removeLayer", previous });
        return;
      }
      case "choose-files":
        body.querySelector<HTMLInputElement>("[data-mark-files]")!.click();
        return;
      case "add-media":
        body.querySelector("[data-media-list]")!.insertAdjacentHTML("beforeend", mediaField());
        attachments.limits();
        body.querySelector<HTMLInputElement>(".ed-media-field:last-child input")?.focus();
        return;
      case "remove-media":
        attachments.removeField(node);
        preview();
        return;
      case "apply-grade":
      case "undo-grade":
      case "clear-grade": {
        if (
          edit === "clear-grade" &&
          !(await confirm(
            "Reset proposed terrain?",
            "Remove all grade strokes and return to the original survey?",
            "Reset terrain",
            true,
          ))
        )
          return;
        if (!editable() || screen !== "grade") return;
        if (edit === "apply-grade") readBrush(body.querySelector("form")!);
        const result = bridge.grade(
          edit === "apply-grade"
            ? { points: path.map(xy), radius, delta }
            : edit === "clear-grade"
              ? "clear"
              : "undo",
        );
        path = [];
        render(true);
        notice(
          result.count ? "Proposal applied locally. Save to keep changes." : "Original survey restored.",
        );
        return;
      }
    }
  }
  function run(job: () => Promise<void>) {
    const current = epoch;
    notice();
    void job().catch((error) => {
      if (epoch === current)
        notice(
          error instanceof Error && !(error instanceof TypeError)
            ? error.message
            : "Connection interrupted. Check the layer before retrying.",
        );
    });
  }
  root.onclick = (event) => {
    const thumbnail = (event.target as Element).closest<HTMLElement>(
      "[data-file-preview] img,.ed-file-field [data-file-preview] video",
    );
    if (thumbnail) {
      attachments.expand(thumbnail, selected?.label ?? "Attachment");
      return;
    }
    const button = (event.target as Element).closest<HTMLButtonElement>("button[type=button]");
    if (button) run(() => click(button));
  };
  root.oninput = (event) => {
    const form = (event.target as HTMLInputElement).form;
    if (form?.dataset.editForm === "grade") {
      try {
        readBrush(form);
        preview();
      } catch {
        /* report invalid input on submit */
      }
    }
  };
  bridge.measure.subscribe(() => {
    if (screen === "home" || screen === "grade" || screen === "inspect") render();
  });
  root.onsubmit = (event) => {
    event.preventDefault();
    run(() => submit(event.target as HTMLFormElement));
  };
  new MutationObserver(() => {
    // Switching tabs cancels only the active gesture. A previous review
    // (including its typed notes) survives until an explicit discard.
    if (root.hidden) {
      camera?.abort();
      drawing?.abort();
      attachments.clearPlayers();
      inspection = "";
    } else if (screen === "mark" && !staleMark()) attachments.render(selected, context?.project.id);
    else if (screen === "home" || screen === "inspect") render();
    preview();
  }).observe(root, { attributes: true, attributeFilter: ["hidden"] });
  if (!bridge.hosted && bridge.localDrawings) {
    const author = { author: here.name, authorId: here.id, version: 1 };
    room.layers = bridge.localDrawings.layers.map((l) => ({ ...l, ...author }));
    room.annotations = bridge.localDrawings.annotations.map((a) => ({ ...a, ...author }));
    if (bridge.localDrawingFiles) attachments.restore(room.annotations, bridge.localDrawingFiles);
    includeOffline = true;
    display();
  }
  const localDraft = () =>
    !context && (room.annotations.length || room.layers?.length) ? drafts(room) : undefined;
  render();
  return {
    hidden:()=>[...hidden],
    setHidden(ids:string[]){
      const allowed=new Set(ui.layers(room).map(l=>l.id));
      hidden=new Set(ids.filter(id=>allowed.has(id)));
      if(screen==="inspect" && selected && hidden.has(layerKey(selected))) resetScreen();
      display();
      if(screen==="home"||screen==="inspect")render();
    },
    motion(participants:Room["participants"]){
      if(context)bridge.showRoom({...room,participants,annotations:visible()});
    },
    reset: () => reset(),
    update,
    preview,
    pick,
    hasBatch: () => batch.size() > 0,
    pending: () =>
      !!camera ||
      sending ||
      screen === "drawing" ||
      screen === "mark" ||
      screen === "layer" ||
      (screen === "grade" && !!path.length),
    drafts: localDraft,
    draftFiles: () => attachments.filesFor(filesIn(room.annotations)),
    offlineDrawingFiles: () =>
      includeOffline && !context ? attachments.filesFor(filesIn(room.annotations)) : undefined,
    offlineDrawings: () => (includeOffline ? localDraft() : undefined),
  };
}
