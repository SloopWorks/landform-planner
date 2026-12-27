import { Zip, ZipPassThrough } from "fflate";
import { matchesMedia, MEDIA_MAX_FILE, MEDIA_MAX_TOTAL } from "../shared/mark-media.ts";

const MAX_VIEWS = 48;
export const canModel = (file: Blob) =>
  file.type === "image/jpeg" && file.size > 0 && file.size <= MEDIA_MAX_FILE;

function checkBatch(files: readonly Blob[]) {
  if (files.length > MAX_VIEWS || files.reduce((sum, file) => sum + file.size, 0) > MEDIA_MAX_TOTAL)
    throw Error("Download and clear this batch before adding more. Each batch holds 48 photos or 96 MiB.");
  if (!files.length || !files.every(canModel)) throw Error("Choose JPEG photos up to 24 MiB each.");
}

// The lab recognizes the versioned marker and a sequence of generic JPEG names.
// No project identifiers, coordinates, orientations or filenames are added.
// Use stored ZIP entries and read one JPEG at a time for smaller phones.
export async function modelArchive(files: readonly Blob[], signal: AbortSignal) {
  checkBatch(files);
  const parts: Blob[] = [];
  const zip = new Zip((error, data) => {
    if (error) throw error;
    parts.push(new Blob([data as Uint8Array<ArrayBuffer>]));
  });
  function write(name: string, bytes: Uint8Array) {
    const entry = new ZipPassThrough(name);
    entry.mtime = new Date(2000, 0, 1);
    zip.add(entry);
    entry.push(bytes, true);
  }
  write("landform-field-v1.txt", new TextEncoder().encode("Landform field photos 1\n"));
  for (const [index, photo] of files.entries()) {
    signal.throwIfAborted();
    const bytes = new Uint8Array(await photo.arrayBuffer());
    signal.throwIfAborted();
    if (!matchesMedia(photo.type, bytes)) throw Error(`Remove photo ${index + 1} and choose a JPEG.`);
    write(`views/${String(index + 1).padStart(3, "0")}.jpg`, bytes);
  }
  zip.end();
  return new Blob(parts, { type: "application/zip" });
}

// Only retain files explicitly selected for this private batch. There is no
// storage, fetch, scene import or shared mark lookup here.
export function createModelBatch(changed?: () => void) {
  const photos = new Set<Blob>();
  let close: (() => void) | undefined;
  let archive: string | undefined;
  function releaseArchive() {
    if (archive) URL.revokeObjectURL(archive);
    archive = undefined;
  }
  function removePhoto(photo: Blob) {
    releaseArchive();
    photos.delete(photo);
  }

  function open() {
    if (close) return;
    const dialog = document.createElement("dialog");
    dialog.className = "field-batch";
    dialog.setAttribute("aria-labelledby", "field-batch-title");
    dialog.innerHTML = `
      <div class="dialog-head">
        <h2 id="field-batch-title">Model batch</h2>
        <button type="button" class="button" data-batch="close" autofocus>Close</button>
      </div>
      <div class="batch-info">
        <strong></strong>
        <span></span>
        <p></p>
      </div>
      <ol aria-label="Selected photos"></ol>
      <div class="batch-tools">
        <details>
          <summary>How to build a model</summary>
          <p>Download before leaving this study. On your computer, open the ZIP in the local Site capture lab. Use measured targets to align the model before training a Gaussian splat.</p>
        </details>
        <p role="status"></p>
        <button type="button" class="button" data-batch="clear">Clear batch</button>
        <button type="button" class="button" data-batch="cancel" hidden>Keep photos</button>
        <button type="button" class="button" data-batch="download">Download ZIP</button>
      </div>`;
    const button = (action: string) => dialog.querySelector<HTMLButtonElement>(`[data-batch="${action}"]`)!;
    const status = dialog.querySelector<HTMLElement>('[role="status"]')!;
    const list = dialog.querySelector("ol")!;
    const exportButton = button("download"),
      clearButton = button("clear"),
      cancel = button("cancel");
    const urls = new Map<Blob, string>();
    const controller = new AbortController();
    const finish = (notify: boolean) => {
      if (controller.signal.aborted) return;
      controller.abort();
      for (const url of urls.values()) URL.revokeObjectURL(url);
      dialog.close();
      dialog.remove();
      close = undefined;
      if (notify) changed?.();
    };
    close = () => finish(false);
    dialog.addEventListener("close", () => finish(true));
    button("close").onclick = () => finish(true);
    function confirmClear(value: boolean) {
      clearButton.textContent = value ? "Clear all photos" : "Clear batch";
      exportButton.hidden = value;
      cancel.hidden = !value;
      status.textContent = value
        ? "Clearing removes these photos from this batch only."
        : "This batch stays in this tab. Original photos may include location tags.";
    }
    function render() {
      confirmClear(false);
      const n = photos.size;
      const size = [...photos].reduce((sum, file) => sum + file.size, 0);
      dialog.querySelector("strong")!.textContent = `${n} of ${MAX_VIEWS} photos`;
      dialog.querySelector(".batch-info span")!.textContent = `${(size / 1048576).toFixed(1)} of 96 MiB`;
      dialog.querySelector(".batch-info p")!.textContent =
        n === 0
          ? "Capture a JPEG and add it to the batch. Take at least five overlapping photos as you move sideways."
          : n < 5
            ? `Take at least ${5 - n} more overlapping ${n === 4 ? "photo" : "photos"}. Move sideways and keep the same lens.`
            : "Check that at least five distinct views overlap. Keep the same lens and zoom.";
      exportButton.disabled = clearButton.disabled = !n;
      list.replaceChildren();
      for (const [index, photo] of [...photos].entries()) {
        const row = document.createElement("li");
        const img = document.createElement("img");
        const remove = document.createElement("button");
        const pos = index + 1;
        if (!urls.has(photo)) urls.set(photo, URL.createObjectURL(photo));
        img.alt = "Photo " + pos;
        img.loading = "lazy";
        img.src = urls.get(photo)!;
        remove.type = "button";
        remove.textContent = "Remove";
        remove.setAttribute("aria-label", "Remove photo " + pos);
        remove.onclick = () => {
          URL.revokeObjectURL(urls.get(photo)!);
          urls.delete(photo);
          removePhoto(photo);
          render();
          const items = list.querySelectorAll("button");
          (items[Math.min(index, items.length - 1)] ?? button("close")).focus();
        };
        row.append(img, String(pos), remove);
        list.append(row);
      }
    }
    clearButton.onclick = () => {
      if (cancel.hidden) {
        dialog.querySelector("details")!.open = false;
        confirmClear(true);
        cancel.focus();
      } else {
        releaseArchive();
        photos.clear();
        finish(true);
      }
    };
    cancel.onclick = () => confirmClear(false);
    exportButton.onclick = async () => {
      dialog.querySelector("details")!.open = false;
      exportButton.disabled = clearButton.disabled = list.inert = true;
      status.textContent = "Preparing photos…";
      try {
        const zip = await modelArchive([...photos], controller.signal);
        if (controller.signal.aborted || !dialog.open) return;
        const link = document.createElement("a");
        releaseArchive();
        const url = (archive = URL.createObjectURL(zip));
        link.href = url;
        link.download = "landform-field.zip";
        link.click();
        setTimeout(() => {
          if (archive === url) releaseArchive();
        }, 30000);
        status.textContent = "Download requested. Check your files before clearing the batch.";
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : "Could not prepare photos. Try again.";
      } finally {
        exportButton.disabled = clearButton.disabled = list.inert = false;
      }
    };
    render();
    document.body.append(dialog);
    dialog.showModal();
  }

  return {
    size: () => photos.size,
    has: (photo: Blob) => photos.has(photo),
    add(photo: Blob) {
      if (photos.has(photo)) return;
      checkBatch([...photos, photo]);
      photos.add(photo);
    },
    remove: removePhoto,
    open,
    clear() {
      close?.();
      releaseArchive();
      photos.clear();
    },
  };
}
