import type { Point } from "../shared/project.ts";
import { clipSeconds, photo, recordClip } from "./field-recording.ts";
import { canModel } from "./field-model-batch.ts";
import { degrees, fieldSensors, type ProjectFix } from "./field-sensors.ts";
import { fileSize, prepareFile } from "./mark-attachments.ts";

export interface FieldShot {
  file: File;
  point?: Point;
  bearing?: number;
  source?: "compass" | "manual";
  accuracyM?: number;
  capturedAt?: number;
}
interface CameraOptions {
  signal: AbortSignal;
  existing: boolean;
  project: ProjectFix;
  availableBytes?: () => number;
  addToBatch?: (file: File) => void;
}
type Measurements = ReturnType<ReturnType<typeof fieldSensors>>;

const view = `
  <header><h2 id="field-camera-title" tabindex="-1">Field camera</h2>
    <button type="button" data-camera="cancel">Cancel</button></header>
  <div class="fc-stage">
    <video data-camera-live muted playsinline aria-label="Live preview"></video>
    <div data-camera-preview></div>
    <div class="fc-fallback" hidden>
      <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M3 9h7l2-4h8l2 4h7v17H3Z"/><circle cx="16" cy="17" r="6"/></svg>
      <p role="alert"></p>
      <button type="button" data-camera="retry">Restart camera</button>
    </div>
    <span class="fc-counter" hidden></span>
  </div>
  <div class="fc-controls">
    <div class="fc-live">
      <div class="fc-sensors" hidden>
        <button type="button" data-camera="gps" aria-pressed="false">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 1v5M1 12h5m12 0h5M12 18v5"/></svg>
          <span>Use GPS<small>Off</small></span></button>
        <button type="button" data-camera="direction" aria-pressed="false">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 4 21l8-4 8 4Z"/></svg>
          <span>Direction<small>Off</small></span></button>
      </div>
      <div class="fc-modes" role="group" aria-label="Capture mode">
        <button type="button" data-camera="photo" aria-pressed="true">Photo</button>
        <button type="button" data-camera="video" aria-pressed="false">Video</button>
      </div>
      <p role="status">Opening camera…</p>
      <button type="button" disabled data-camera="shutter" aria-label="Take photo"></button>
      <button type="button" data-camera="native">Use device camera or files</button>
      <input type="file" hidden data-camera-file capture="environment" accept="image/jpeg,image/png,image/webp">
    </div>
    <div class="fc-review" hidden>
      <p class="fc-details"></p>
      <label for="fc-angle">Camera direction <small>(optional)</small></label>
      <div class="fc-bearing">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 4 21l8-4 8 4Z"/></svg>
        <input id="fc-angle" data-camera-bearing type="number" min="0" max="359" step="1" inputmode="numeric" placeholder="0–359" aria-describedby="fc-reference">
        <span>° from north</span>
      </div>
      <small id="fc-reference"></small>
      <p class="fc-placement"></p>
      <p class="fc-full" role="alert" hidden></p>
      <div class="fc-actions">
        <button type="button" data-camera="use">Use GPS</button>
        <button type="button" data-camera="pick">Pick on map</button>
        <button type="button" data-camera="retake">Retake</button>
      </div>
      <div class="fc-local">
        <a data-camera="download" download>Download file</a>
        <button type="button" data-camera="batch">Add to model batch</button>
      </div>
      <small class="fc-batch-note" role="status"></small>
    </div>
  </div>`;

// The dialog owns one camera session at a time. Neither file selection nor
// capture writes a mark. Only a reviewed file can leave this dialog.
export function captureField(options: CameraOptions): Promise<FieldShot | undefined> {
  if (options.signal.aborted || document.hidden) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "field-camera";
    dialog.setAttribute("aria-labelledby", "field-camera-title");
    dialog.innerHTML = view;
    const get = <T extends Element = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
    const button = (action: string) => get<HTMLButtonElement>('[data-camera="' + action + '"]');
    const shutter = button("shutter");
    const live = get<HTMLVideoElement>("[data-camera-live]");
    const picker = get<HTMLInputElement>("[data-camera-file]");
    const preview = get("[data-camera-preview]");
    const modes = get(".fc-modes");
    const sensors = get(".fc-sensors");
    const status = get('[role="status"]');
    const counter = get(".fc-counter");
    const fallback = get(".fc-fallback");
    const review = get(".fc-review");
    const angle = get<HTMLInputElement>("[data-camera-bearing]");
    const title = get("h2");
    let session: AbortController;
    let watching: AbortController | undefined;
    let read: ReturnType<typeof fieldSensors> | undefined;
    let videoMode = false;
    let stopRecording: (() => void) | undefined;
    const life = new AbortController();
    const { signal } = life;

    function finish(shot?: FieldShot) {
      if (signal.aborted) return;
      life.abort();
      session.abort();
      dialog.close();
      dialog.remove();
      resolve(shot);
    }
    function reset() {
      session?.abort();
      session = new AbortController();
      stopRecording = read = undefined;
      title.textContent = "Field camera";
      get(".fc-live").hidden = false;
      counter.hidden = review.hidden = sensors.hidden = fallback.hidden = true;
      modes.hidden = button("native").hidden = live.hidden = false;
      shutter.hidden = false;
      shutter.disabled = true;
      delete dialog.dataset.recording;
      return session.signal;
    }
    function message(text: string) {
      reset();
      live.hidden = shutter.hidden = true;
      fallback.hidden = false;
      get(".fc-fallback p").textContent = text;
      status.textContent = "Selected files can include location data and sound.";
    }
    function mode(video: boolean) {
      videoMode = video;
      dialog.dataset.mode = video ? "video" : "photo";
      button("photo").setAttribute("aria-pressed", String(!video));
      button("video").setAttribute("aria-pressed", String(video));
      shutter.setAttribute("aria-label", video ? "Record video" : "Take photo");
      picker.accept = video ? "video/mp4,video/webm" : "image/jpeg,image/png,image/webp";
      if (!shutter.disabled)
        status.textContent = video
          ? `Up to ${clipSeconds} seconds without sound.`
          : "Review before adding to a mark.";
    }
    async function start() {
      const attempt = reset();
      status.textContent = "Opening camera…";
      mode(videoMode);
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || document.hidden) {
        message("Live preview is unavailable. Use your device camera or select a file.");
        return;
      }
      const timeout = window.setTimeout(
        () => message("Camera took too long. Check site permissions."),
        30000,
      );
      attempt.addEventListener("abort", () => window.clearTimeout(timeout), { once: true });
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        const release = () => {
          for (const track of stream.getTracks()) track.stop();
          if (live.srcObject === stream) {
            live.pause();
            live.srcObject = null;
          }
        };
        if (attempt.aborted) return release();
        attempt.addEventListener("abort", release, { once: true });
        const track = stream.getVideoTracks()[0];
        if (!track || track.readyState === "ended") return message("Camera unavailable. Try another camera.");
        const interrupted = () => {
          if (!attempt.aborted) message("Camera interrupted. Restart to take a new shot.");
        };
        track.addEventListener("ended", interrupted, { signal: attempt });
        track.addEventListener("mute", interrupted, { signal: attempt });
        live.addEventListener("error", interrupted, { signal: attempt });
        live.srcObject = stream;
        live.muted = live.playsInline = true;
        await live.play();
        if (attempt.aborted) return;
        window.clearTimeout(timeout);
        if (track.muted || live.paused) return interrupted();
        watching = new AbortController();
        const reader = watching;
        attempt.addEventListener("abort", () => reader.abort(), { once: true });
        read = fieldSensors(
          dialog,
          live,
          options.project,
          options.existing,
          track.getSettings?.().facingMode === "environment",
          reader.signal,
        );
        sensors.hidden = false;
        shutter.disabled = false;
        mode(videoMode);
      } catch (error) {
        if (!attempt.aborted)
          message(
            (error as Error).name === "NotAllowedError"
              ? "Camera access is off. Allow it in site settings or select a file."
              : "Camera unavailable. Close other camera apps or select a file.",
          );
      }
    }
    function reviewShot(file: File, readings?: Measurements) {
      const current = reset();
      const isClip = file.type.startsWith("video/");
      const media = document.createElement(isClip ? "video" : "img");
      const url = URL.createObjectURL(file);
      const download = get<HTMLAnchorElement>('[data-camera="download"]');
      download.href = url;
      download.download = "field-" + (isClip ? "video." : "photo.") + file.type.split("/")[1];
      const batch = button("batch");
      const note = get(".fc-batch-note");
      note.textContent = "";
      batch.hidden = !options.addToBatch || !canModel(file);
      batch.disabled = false;
      batch.textContent = "Add to model batch";
      batch.addEventListener(
        "click",
        () => {
          if (!options.addToBatch || batch.hidden || batch.disabled) return;
          batch.disabled = true;
          try {
            options.addToBatch(file);
            batch.textContent = "Added to batch";
            note.textContent = "Added to the local batch in this tab. Nothing was uploaded.";
          } catch (error) {
            batch.disabled = false;
            note.textContent =
              error instanceof Error ? error.message : "Could not add this photo to the batch.";
          }
        },
        { signal: current },
      );
      if (media instanceof HTMLVideoElement) {
        media.controls = media.playsInline = true;
        media.setAttribute("aria-label", "Recorded video");
      } else media.alt = "Captured photo";
      current.addEventListener(
        "abort",
        () => {
          if (media instanceof HTMLVideoElement) media.pause();
          media.remove();
          media.removeAttribute("src");
          download.removeAttribute("href");
          URL.revokeObjectURL(url);
        },
        { once: true },
      );
      media.addEventListener("error", () => message("Cannot display this file. Try a different format."), {
        signal: current,
      });
      preview.replaceChildren(media);
      media.src = url;
      get(".fc-live").hidden = live.hidden = true;
      review.hidden = false;
      title.textContent = isClip ? "Review video" : "Review photo";
      title.focus();
      get(".fc-details").textContent =
        file.type.split("/")[1].toUpperCase() +
        " · " +
        fileSize(file.size) +
        (readings ? (isClip ? " · Silent" : "") : " · Original may include location or sound");
      const position = readings?.position;
      get(".fc-placement").textContent = options.existing
        ? "This keeps the mark in place."
        : position
          ? `GPS ±${position.accuracyM} m. The flag marks where you stood${isClip ? " at the start" : ""}.`
          : "Choose where to place the flag on the map.";
      const use = button("use");
      const pick = button("pick");
      use.hidden = !options.existing && !position;
      use.textContent = options.existing ? (isClip ? "Use video" : "Use photo") : "Use GPS";
      pick.hidden = options.existing;
      pick.classList.toggle("fc-primary", use.hidden);
      const checkCapacity = () => {
        const enough = !options.availableBytes || options.availableBytes() >= file.size;
        const full = get(".fc-full");
        full.hidden = enough;
        full.textContent = enough
          ? ""
          : "This file exceeds the space left on the property. Download it or retake a smaller shot.";
        get(".fc-placement").hidden = !enough;
        use.disabled = pick.disabled = !enough;
        return enough;
      };
      checkCapacity();
      window.addEventListener("focus", checkCapacity, { signal: current });
      angle.value = String(readings?.bearing ?? "");
      let manual = false;
      function showAngle() {
        const value = angle.valueAsNumber;
        const valid = angle.validity.valid && Number.isFinite(value);
        const arrow = get<SVGElement>(".fc-bearing svg");
        arrow.style.visibility = valid ? "visible" : "hidden";
        arrow.style.transform = valid ? "rotate(" + value + "deg)" : "";
        const ref = valid
          ? !manual && readings?.bearing === value
            ? "Compass estimate"
            : "Manual direction"
          : "Enter degrees clockwise from north or leave blank.";
        get("#fc-reference").textContent =
          ref +
          (valid && position && Number.isFinite(position.correction)
            ? " · " + degrees(value + position.correction) + "° on grid"
            : "");
      }
      showAngle();
      angle.addEventListener(
        "input",
        () => {
          manual = true;
          showAngle();
        },
        { signal: current },
      );
      const choose = (gps: boolean) => {
        if (current.aborted || !checkCapacity() || !angle.reportValidity()) return;
        const accepted: FieldShot = { file };
        if (readings) accepted.capturedAt = readings.capturedAt;
        if (gps && position) {
          accepted.point = position.point;
          accepted.accuracyM = position.accuracyM;
        }
        if (angle.value) {
          accepted.bearing = angle.valueAsNumber;
          accepted.source = manual ? "manual" : "compass";
        }
        finish(accepted);
      };
      use.addEventListener("click", () => choose(true), { signal: current });
      pick.addEventListener("click", () => choose(false), { signal: current });
    }
    async function prepare(file: File, readings?: Measurements) {
      const current = session.signal;
      try {
        const { item } = await prepareFile(file);
        if (current.aborted) return;
        if (item.kind !== (videoMode ? "video" : "image"))
          return message("Select a file matching the chosen mode.");
        reviewShot(
          file.type === item.mime ? file : new File([file], "capture", { type: item.mime }),
          readings,
        );
      } catch (error) {
        if (!current.aborted) message((error as Error).message);
      }
    }
    async function capture() {
      if (stopRecording) {
        shutter.disabled = true;
        stopRecording();
        return;
      }
      if (shutter.disabled || !read || !live.srcObject) return;
      const current = session.signal;
      const readings = read();
      watching?.abort();
      modes.hidden = sensors.hidden = button("native").hidden = true;
      try {
        if (videoMode) {
          const count = (seconds: number) => {
            counter.textContent = seconds + " s left";
          };
          stopRecording = recordClip(live.srcObject as MediaStream, current, count, (file) => {
            if (current.aborted) return;
            shutter.disabled = true;
            if (!file) message("Video unavailable or too large. Try a shorter clip.");
            else void prepare(file, readings);
          });
          counter.hidden = false;
          count(clipSeconds);
          dialog.dataset.recording = "true";
          shutter.setAttribute("aria-label", "Stop recording");
          status.textContent = "Recording without sound";
        } else {
          shutter.disabled = true;
          status.textContent = "Preparing photo…";
          const file = await photo(live);
          if (!current.aborted) await prepare(file, readings);
        }
      } catch (error) {
        if (!current.aborted) message((error as Error).message);
      }
    }
    button("native").onclick = () => {
      message("Select a file or restart the camera.");
      const attempt = session.signal;
      picker.value = "";
      picker.onchange = () => {
        const selected = picker.files?.[0];
        picker.value = "";
        if (selected && !attempt.aborted) void prepare(selected);
      };
      picker.click();
    };
    button("photo").onclick = () => mode(false);
    button("video").onclick = () => mode(true);
    button("retry").onclick = button("retake").onclick = start;
    shutter.onclick = capture;
    button("cancel").onclick = () => finish();
    dialog.addEventListener("cancel", (e) => {
      // Dismissing the native file picker can bubble its own cancel event.
      if (e.target !== dialog) return;
      e.preventDefault();
      finish();
    });
    dialog.addEventListener("close", () => finish());
    dialog.addEventListener("keydown", (e) => e.stopPropagation());
    options.signal.addEventListener("abort", () => finish(), { signal });
    window.addEventListener("pagehide", () => finish(), { signal });
    document.addEventListener(
      "visibilitychange",
      () => {
        if (!document.hidden) return;
        preview.querySelector("video")?.pause();
        if (review.hidden && fallback.hidden) message("Camera paused. Restart when you are ready.");
      },
      { signal },
    );
    document.body.append(dialog);
    dialog.showModal();
    void start();
  });
}
