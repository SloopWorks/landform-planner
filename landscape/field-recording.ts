import { MEDIA_MAX_FILE } from "../shared/mark-media.ts";

export const clipSeconds = 22;

export function photo(video: HTMLVideoElement) {
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const context = canvas.getContext("2d");
  if (!context || !canvas.width || !canvas.height) throw Error("Wait for a camera frame and try again.");
  context.drawImage(video, 0, 0);
  return new Promise<File>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(new File([blob], "photo.jpg", { type: "image/jpeg" }));
        else reject(Error("Could not save a photo. Try again."));
      },
      "image/jpeg",
      0.94,
    );
  });
}

export function recordClip(
  stream: MediaStream,
  signal: AbortSignal,
  progress: (remaining: number) => void,
  done: (video?: File) => void,
) {
  const mimeType = ["video/mp4", "video/webm;codecs=vp8", "video/webm"].find((t) =>
    window.MediaRecorder?.isTypeSupported(t),
  );
  if (!mimeType) throw Error("This browser cannot record video. Use your device camera.");
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4500000 });
  const started = performance.now();
  let size = 0;
  const parts: Blob[] = [];
  const cancel = () => {
    window.clearInterval(timer);
    window.clearTimeout(limit);
    recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
    if (recorder.state !== "inactive") recorder.stop();
  };
  const stop = () => {
    if (recorder.state !== "inactive") recorder.stop();
  };
  recorder.ondataavailable = ({ data }) => {
    size += data.size;
    if (size <= MEDIA_MAX_FILE) parts.push(data);
    else stop();
  };
  recorder.onerror = () => {
    cancel();
    done();
  };
  recorder.onstop = () => {
    cancel();
    const type = mimeType.split(";")[0];
    const file =
      size > 0 && size <= MEDIA_MAX_FILE
        ? new File(parts, type === "video/mp4" ? "clip.mp4" : "clip.webm", { type })
        : undefined;
    done(file);
  };
  recorder.start(500);
  const limit = window.setTimeout(stop, clipSeconds * 1000);
  const timer = window.setInterval(() => {
    const remaining = clipSeconds - (performance.now() - started) / 1000;
    progress(Math.max(0, Math.ceil(remaining)));
  }, 250);
  signal.addEventListener("abort", cancel, { once: true });
  return stop;
}
