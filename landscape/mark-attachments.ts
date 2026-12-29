import {
  filesIn,
  MEDIA_MAX_FILE,
  MEDIA_MAX_ITEMS,
  MEDIA_MAX_TOTAL,
  MEDIA_TYPES,
  matchesMedia,
  mediaKind,
  type MediaFile,
  type FieldDetails,
} from "../shared/mark-media.ts";
import type { Annotation, MarkMedia, MediaLink } from "../shared/project.ts";
import { mediaUrlSchema } from "../shared/schema.ts";
import { escape as e } from "./markup.ts";

import { fieldSummary } from "./field-observation.ts";
import { canModel } from "./field-model-batch.ts";

function fieldLabel(item: MediaFile) {
  return item.field ? `<small data-field-summary>${e(fieldSummary(item.field))}</small>` : "";
}

export const captureButton = (title: string) =>
  `<button type="button" class="button ed-camera" data-edit="camera"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 6h4l2-3h6l2 3h4a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="4"/></svg>${e(title)}</button>`;

const format = (mime: string) => mime.split("/")[1].toUpperCase();
export const fileSize = (bytes: number) =>
  bytes < 1024 * 1024 ? Math.ceil(bytes / 1024) + " KiB" : Number((bytes / 1048576).toFixed(1)) + " MiB";
const remove = (what: string) =>
  `<button type="button" class="button quiet" data-edit="remove-media" aria-label="Remove ${what}">×</button>`;

export function mediaField(item?: MarkMedia) {
  if (item && "fileId" in item)
    return `<div class="ed-file-field" data-file-id="${e(item.fileId)}">
    <button type="button" data-edit="expand" data-file-preview aria-label="Preview ${item.kind}"></button><div><b>${item.kind === "image" ? "Photo" : "Video"}</b><small>${e(format(item.mime))} · ${fileSize(item.bytes)}</small></div>${remove(item.kind)}
    ${item.field ? `<div class="ed-field-meta"><label><input type="checkbox" data-field-include checked>Include field details</label>${fieldLabel(item)}</div>` : ""}</div>`;
  const options = { image: "Image", video: "Video", link: "Website" };
  return `<div class="ed-media-field">
    <select name="kind" aria-label="Link type">${Object.entries(options)
      .map(
        ([key, label]) => `<option value="${key}" ${item?.kind === key ? "selected" : ""}>${label}</option>`,
      )
      .join("")}</select>
    <input type="url" name="url" aria-label="Media URL" value="${e(item?.url)}" maxlength="1024" placeholder="https://…" required>
    ${remove("link")}</div>`;
}

export function attachmentFields(local: boolean, items: MarkMedia[] = []) {
  return `<section class="ed-files" aria-label="Attachments">
    <div class="ed-row"><b>Photos &amp; video</b><small data-file-count></small></div>
    <div data-media-list>${items.map(mediaField).join("")}</div>
    <div data-add-files>
      ${captureButton("Camera")}
      <input hidden type="file" multiple accept="${MEDIA_TYPES.join(",")}" data-mark-files aria-label="Choose photos and videos">
      <button type="button" class="ed-drop" data-edit="choose-files">
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M3 6h12v14H3zM3 16l4-4 4 4 2-2 2 2M19 2v9m-4-4.5h8"/><circle cx="11" cy="10" r="1"/></svg>
        <span>Choose files<span class="ed-desktop-drop"> or drop here</span></span>
      </button>
      <small>JPEG, PNG, WebP, MP4 or WebM · up to ${fileSize(MEDIA_MAX_FILE)} each</small>
      <button type="button" data-edit="add-media" class="button quiet">+ Add a link</button>
    </div>
    <small data-file-space></small>
    <small data-file-info>${local ? "Files stay in this tab until you include them in a property or offline study." : "Saving shares the original files and links with all property members."} Files may contain location data.</small>
  </section>`;
}
export function attachment(item: MarkMedia, i: number, online: boolean) {
  if ("fileId" in item)
    return `<div class="ed-attachment" data-file-id="${e(item.fileId)}">
    <div data-file-preview></div><div class="ed-row"><small>${e(format(item.mime))} · ${fileSize(item.bytes)}</small>
    <button type="button" data-edit="expand" class="button quiet">Expand ${item.kind}</button></div>${fieldLabel(item)}</div>`;
  const { url, kind } = item;
  if (!mediaUrlSchema.safeParse(url).success) return "<p>Unsupported link</p>";
  const link = `<a href="${e(url)}" title="${e(url)}" target="_blank" rel="noopener noreferrer">${e(new URL(url).hostname)} ↗</a>`;
  return `<div class="ed-attachment">${kind !== "link" && online ? `<button type="button" class="button" data-edit="load" data-id="${i}">Load ${kind}</button>` : ""} ${link}</div>`;
}

export async function prepareFile(file: Blob) {
  if (!file.size || file.size > MEDIA_MAX_FILE)
    throw Error("Choose a nonempty file up to " + fileSize(MEDIA_MAX_FILE) + ".");
  const header = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const mime = MEDIA_TYPES.find((t) => matchesMedia(t, header));
  if (!mime || (file.type && file.type !== "application/octet-stream" && file.type !== mime))
    throw Error("Choose a JPEG, PNG, WebP, MP4 or WebM file with a matching format.");
  const item: MediaFile = { kind: mediaKind(mime)!, fileId: crypto.randomUUID(), mime, bytes: file.size };
  return { item, blob: file.type === mime ? file : file.slice(0, file.size, mime) };
}

function player(kind: "image" | "video", title: string) {
  const el = document.createElement(kind === "image" ? "img" : "video");
  if (el instanceof HTMLVideoElement) {
    el.controls = true;
    el.playsInline = true;
    el.preload = "metadata";
    el.setAttribute("aria-label", title);
  } else {
    el.alt = title;
    el.referrerPolicy = "no-referrer";
  }
  return el;
}
function dispose(el: HTMLImageElement | HTMLVideoElement) {
  el.onerror = null;
  if (el instanceof HTMLVideoElement) el.pause();
  if (el.src.startsWith("blob:")) URL.revokeObjectURL(el.src);
  el.removeAttribute("src");
  if (el instanceof HTMLVideoElement) el.load();
  el.remove();
}

// Only the panel holds file bytes. A draft or a room response carries opaque
// references, never object URLs, local names or an embedded copy of a file.
export function markAttachments(
  body: HTMLElement,
  marks: () => Annotation[],
  selected: () => Annotation | undefined,
) {
  const local = new Map<string, Blob>();
  const pending = new Map<string, MediaFile>();
  let dismiss: (() => void) | undefined;
  let selecting: HTMLFormElement | undefined;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden)
      document
        .querySelectorAll<HTMLVideoElement>("#edit-tools video, .ed-viewer video")
        .forEach((v) => v.pause());
  });
  function clearPlayers(root: HTMLElement = body) {
    dismiss?.();
    root
      .querySelectorAll<HTMLImageElement | HTMLVideoElement>(
        "[data-file-preview] img,[data-file-preview] video,.ed-attachment img,.ed-attachment video",
      )
      .forEach(dispose);
  }
  function reset(localAnnotations: Annotation[] = []) {
    selecting = undefined;
    clearPlayers();
    pending.clear();
    moved.clear();
    const used = new Set(filesIn(localAnnotations).map((f) => f.fileId));
    for (const id of local.keys()) if (!used.has(id)) local.delete(id);
  }
  function restore(annotations: Annotation[], encoded: Record<string, string>) {
    for (const file of filesIn(annotations)) {
      const raw = atob(encoded[file.fileId]);
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      local.set(file.fileId, new Blob([bytes], { type: file.mime }));
      delete encoded[file.fileId];
    }
  }
  function usedBytes() {
    const previous = body.querySelector("[data-edit-form=mark]") ? selected() : undefined;
    const saved = filesIn(marks().filter((m) => m.id !== previous?.id));
    const draft = Array.from(body.querySelectorAll<HTMLElement>(".ed-file-field"), (row) =>
      resolve(row.dataset.fileId!, previous),
    );
    return [...saved, ...draft].reduce((total, f) => total + f.bytes, 0);
  }
  function checkSpace(extra = 0) {
    if (usedBytes() + extra > MEDIA_MAX_TOTAL)
      throw Error(
        "This would exceed " +
          fileSize(MEDIA_MAX_TOTAL) +
          " for the property. Remove a file or choose a smaller one.",
      );
  }
  function limits() {
    const add = body.querySelector<HTMLElement>("[data-add-files]");
    if (!add) return;
    const count = body.querySelectorAll("[data-media-list] > div").length;
    add.hidden = count >= MEDIA_MAX_ITEMS;
    body.querySelector("[data-file-count]")!.textContent = count + " of " + MEDIA_MAX_ITEMS;
    const used = usedBytes();
    body.querySelector("[data-file-space]")!.textContent = used
      ? "After save · " + fileSize(used) + " of " + fileSize(MEDIA_MAX_TOTAL) + " on this property"
      : "";
  }
  function resolve(id: string, mark?: Annotation) {
    const found = pending.get(id) ?? mark?.media?.find((m) => "fileId" in m && m.fileId === id);
    if (!found || !("fileId" in found)) throw Error("Choose the file again.");
    return found;
  }
  function render(mark?: Annotation, project?: string) {
    limits();
    for (const row of body.querySelectorAll<HTMLElement>("[data-file-id]")) {
      const slot = row.querySelector<HTMLElement>("[data-file-preview]")!;
      if (slot.querySelector("img,video")) continue;
      const file = resolve(row.dataset.fileId!, mark);
      const blob = local.get(file.fileId);
      const url = blob
        ? URL.createObjectURL(blob)
        : project
          ? "/api/v1/projects/" + encodeURIComponent(project) + "/media/" + encodeURIComponent(file.fileId)
          : undefined;
      if (!url) {
        slot.textContent = "File unavailable.";
        continue;
      }
      const el = player(file.kind, mark?.label || "Attachment preview");
      if (row.classList.contains("ed-file-field") && el instanceof HTMLVideoElement) el.controls = false;
      el.onerror = () => {
        if (el.closest(".ed-viewer")) dismiss?.();
        dispose(el);
        slot.textContent = "Preview unavailable. Check access, connection or file format.";
      };
      slot.replaceChildren(el);
      el.src = url;
    }
  }
  // A moved pin no longer represents a GPS fix. Preserve the time and
  // direction, never the original accuracy or source of placement.
  const moved = new Set<string>();
  function movePin(mark?: Annotation) {
    for (const row of body.querySelectorAll<HTMLElement>(".ed-file-field")) {
      const id = row.dataset.fileId!;
      const file = resolve(id, mark);
      if (file.field?.placement !== "gps") continue;
      moved.add(id);
      row.querySelector("[data-field-summary]")!.textContent = fieldSummary({
        ...file.field,
        placement: "map",
      });
    }
  }
  function fieldFile(row: HTMLElement, mark?: Annotation): MediaFile {
    const id = row.dataset.fileId!;
    const { field, ...file } = resolve(id, mark);
    if (!field || !row.querySelector<HTMLInputElement>("[data-field-include]")?.checked) return file;
    if (moved.has(id) && field.placement === "gps") {
      const { accuracyM, ...rest } = field;
      return { ...file, field: { ...rest, placement: "map" } };
    }
    return { ...file, field };
  }
  async function choose(
    form: HTMLFormElement,
    files: File[],
    mark?: Annotation,
    project?: string,
    field?: FieldDetails,
  ) {
    const list = form.querySelector<HTMLElement>("[data-media-list]")!;
    if (!files.length || selecting) return;
    if (list.childElementCount + files.length > MEDIA_MAX_ITEMS)
      throw Error("Use up to three files and links per mark.");
    selecting = form;
    try {
      const entries = await Promise.all(files.map(prepareFile));
      if (selecting !== form || !body.contains(form)) return;
      if (list.childElementCount + entries.length > MEDIA_MAX_ITEMS)
        throw Error("Use up to three files and links per mark.");
      checkSpace(entries.reduce((total, entry) => total + entry.blob.size, 0));
      for (const { item, blob } of entries) {
        if (field) item.field = field;
        local.set(item.fileId, blob);
        pending.set(item.fileId, item);
        list.insertAdjacentHTML("beforeend", mediaField(item));
        if (field && canModel(blob))
          list
            .lastElementChild!.querySelector(".ed-field-meta")!
            .insertAdjacentHTML(
              "beforeend",
              `<button type="button" class="button quiet" data-edit="model-add" data-id="${item.fileId}">Add to model batch</button><small>Private to this tab · separate from this mark</small>`,
            );
      }
      render(mark, project);
    } finally {
      if (selecting === form) selecting = undefined;
    }
  }
  function removeField(button: HTMLElement) {
    const row = button.closest<HTMLElement>(".ed-media-field,.ed-file-field")!;
    clearPlayers(row);
    const id = row.dataset.fileId;
    if (id && pending.delete(id)) local.delete(id);
    row.remove();
    limits();
  }
  function read(form: HTMLFormElement, mark?: Annotation) {
    if (selecting) throw Error("Wait for the file preview, then save.");
    checkSpace();
    return Array.from(form.querySelectorAll<HTMLElement>("[data-media-list] > div"), (row): MarkMedia => {
      if (row.dataset.fileId) return fieldFile(row, mark);
      return {
        kind: row.querySelector("select")!.value as MediaLink["kind"],
        url: row.querySelector("input")!.value.trim(),
      };
    });
  }
  function filesFor(items: MediaFile[]) {
    const result: Record<string, Blob> = {};
    let total = 0;
    for (const item of items) {
      const blob = local.get(item.fileId);
      if (!blob || blob.size !== item.bytes)
        throw Error("Remove the missing attachment and choose its file again.");
      total += blob.size;
      if (total > MEDIA_MAX_TOTAL)
        throw Error("Use up to " + fileSize(MEDIA_MAX_TOTAL) + " of files per property.");
      result[item.fileId] = blob;
    }
    return result;
  }
  // Move the same player into the dialog. There is no second download or
  // second audio stream, and closing returns to the original playback time.
  function expand(target: HTMLElement, title: string) {
    const slot = target.closest("[data-file-id]")?.querySelector<HTMLElement>("[data-file-preview]");
    const media = slot?.querySelector<HTMLImageElement | HTMLVideoElement>("img, video");
    if (!media || !slot || dismiss) return;
    const dialog = document.createElement("dialog");
    dialog.className = "ed-viewer";
    dialog.setAttribute("aria-label", title);
    const heading = document.createElement("strong");
    heading.textContent = title;
    const close = document.createElement("button");
    close.textContent = "Close";
    close.type = "button";
    const originalControls = media instanceof HTMLVideoElement && media.controls;
    if (media instanceof HTMLVideoElement) media.controls = true;
    const restore = () => {
      if (dismiss !== restore) return;
      dismiss = undefined;
      dialog.close();
      if (media instanceof HTMLVideoElement) {
        media.pause();
        media.controls = originalControls;
      }
      if (media.parentNode === dialog) slot.append(media);
      dialog.remove();
    };
    dismiss = restore;
    dialog.onclose = restore;
    dialog.addEventListener("click", (ev) => {
      if (ev.target === dialog) restore();
    });
    const header = document.createElement("header");
    header.append(heading, close);
    dialog.append(header);
    document.body.append(dialog);
    dialog.append(media);
    dialog.showModal();
    // Native close events are queued. Synchronously tear down private pixels
    // before changing properties or losing authorization.
    dialog.addEventListener("cancel", restore);
    close.onclick = restore;
  }
  return {
    reset,
    restore,
    render,
    clearPlayers,
    choose,
    limits,
    removeField,
    read,
    filesFor,
    expand,
    availableBytes: () => Math.max(0, MEDIA_MAX_TOTAL - usedBytes()),
    movePin,
    bearing(mark?: Annotation) {
      for (const row of body.querySelectorAll<HTMLElement>(".ed-file-field")) {
        const details = fieldFile(row, mark).field;
        if (details?.placement !== "mark" && details?.bearing) return details.bearing;
      }
      return undefined;
    },
    capturedFile(id: string) {
      return pending.get(id)?.field ? local.get(id) : undefined;
    },
    pendingFiles: () => filesFor([...pending.values()]),
  };
}

export function loadExternal(trigger: HTMLElement, item: MarkMedia) {
  if (!item || !("url" in item) || item.kind === "link" || !mediaUrlSchema.safeParse(item.url).success)
    return;
  const media = player(item.kind, "Attached " + item.kind);
  media.onerror = () => media.replaceWith("Preview unavailable. Try the original link. ");
  trigger.replaceWith(media);
  media.src = item.url;
}
