import { productionOrigin } from "./vision-contract.ts";
import { studyView } from "../shared/study-view.ts";
import { parseCapture } from "./capture-model.ts";
import type { LocalView } from "./study-table.ts";

export const captureOrigin = "http://127.0.0.1:8846";
export function canConnect() {
  return [productionOrigin, "http://127.0.0.1:8789", "http://localhost:8789"].includes(location.origin);
}
export function batchSize(files: File[]) {
  const media = files.filter((f) => !/\.json$/i.test(f.name));
  const bytes = files.reduce((n, f) => n + f.size, 0);
  if (
    !media.length ||
    media.length > 48 ||
    files.length - media.length > 1 ||
    !media.every((f) => /\.(zip|jpe?g|png|heic|heif|mp4|mov|m4v)$/i.test(f.name)) ||
    bytes >= 384 * 1024 ** 2 ||
    !files.every((f) => f.size > 0)
  )
    throw Error("Use 1–48 photos, clips or Quest ZIPs under 384 MiB with at most one target JSON.");
  return bytes;
}
export async function readView(file: File): Promise<LocalView> {
  if (file.size > 6_000_000) throw Error("Open a private 3D view JSON up to 6 MB.");
  let raw: unknown;
  try {
    raw = JSON.parse(await file.text());
  } catch {
    throw Error("Choose a readable 3D view JSON saved in Site capture.");
  }
  if (raw && typeof raw === "object" && "format" in raw) {
    const result = studyView.safeParse(raw);
    if (!result.success)
      throw Error("Choose a private study view. Target files belong with photos and clips.");
    const { view, ...origin } = result.data;
    return { model: parseCapture(view), origin };
  }
  return { model: parseCapture(raw) };
}

// Direct, user-initiated transfer to the local lab. No CORS endpoint,
// polling for local services, project identifiers or location in the URL.
export async function buildCapture(
  files: File[],
  signal: AbortSignal,
  ready: () => void,
): Promise<LocalView> {
  signal.throwIfAborted();
  if (!canConnect()) throw Error("Open Site capture directly and save a private 3D view.");
  if (files.length) batchSize(files);
  const popup = window.open(
    captureOrigin + "/#" + encodeURIComponent(location.origin),
    "_blank",
    "popup,width=1180,height=860",
  );
  if (!popup) throw Error("Allow the Site capture window or open a saved view.");
  return new Promise((resolve, reject) => {
    let sent = false;
    const clean = () => {
      clearInterval(poll);
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      window.removeEventListener("message", receive);
      if (sent && !popup.closed) popup.postMessage({ type: "landform-detach" }, captureOrigin);
    };
    const abort = () => {
      clean();
      reject(signal.reason);
    };
    const receive = (e: MessageEvent) => {
      if (e.origin !== captureOrigin || e.source !== popup) return;
      if (e.data?.type === "landform-lab-exit" || (sent && e.data?.type === "landform-capture-ready")) {
        clean();
        reject(Error("Site capture reset. Reconnect to prepare a new batch."));
      } else if (!sent && e.data?.type === "landform-capture-ready") {
        sent = true;
        clearTimeout(timeout);
        popup.postMessage({ type: "landform-batch", files }, captureOrigin);
        ready();
      } else if (sent && e.data?.type === "landform-view") {
        clean();
        try {
          resolve({ model: parseCapture(e.data.view) });
        } catch (e) {
          reject(e);
        }
      }
    };
    const poll = setInterval(() => {
      if (popup.closed) {
        clean();
        reject(Error("Site capture closed. Open a saved view or reconnect."));
      }
    }, 500);
    const timeout = setTimeout(() => {
      clean();
      reject(Error("No connection. Start the current Site capture on this computer, then try again."));
    }, 8000);
    window.addEventListener("message", receive);
    signal.addEventListener("abort", abort, { once: true });
  });
}
