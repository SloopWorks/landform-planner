import { atlasFor, permitted } from "./evidence.ts";
import { gradeStrokes, replayGrade, surveyDataset } from "./grade.ts";
import { copySurvey, visualOnlyAerial, type Dataset, type Site, type Transform } from "./model.ts";
import type { ViewState } from "./view.ts";
import type { OfflineState } from "./offline-codec.ts";
import { exceedsOfflineLimit } from "./offline-limits.ts";
import {
  base64,
  decodeStudy,
  encodeDrawingFiles,
  restoreProjection,
  prepareStudy,
  validateImage,
} from "./offline-codec.ts";

interface Host {
  LandformTerrain: { ground: ViewState["ground"] };
  LandformTransou?: Dataset;
  LandformAerialTextures?: Record<string, string>;
  LandformFieldUnits: { setMetric(value: boolean, persist: boolean): void };
  LandformIO: {
    transform(site: Site): Transform | null;
    download(name: string, content: Blob, type: string): void;
  };
}

const payloadId = "landform-study-snapshot";
const host = () => window as unknown as Host;
const input = (id: string) => document.getElementById(id) as HTMLInputElement | HTMLSelectElement;
const skip = new Set([
  "assets/atlas-embeddings.js",
  "assets/transou-terrain.js",
  "explorer.js",
  "terrain-detail.js",
]);
const textures = "assets/aerial-textures.js";
const notices = ["assets/vendor-field/NOTICES.txt", "assets/vendor-field/landscape.js.LEGAL.txt"];
const unavailable = () =>
  new Error("Could not package the planner. Check the connection and refresh before saving.");
// Preserve a clean, unmounted copy so a second save from file: includes new
// notes without live form contents, rendered map tiles, or duplicated scripts.
let offlineShell: HTMLElement | undefined;

async function asset(path: string, signal: AbortSignal): Promise<Uint8Array> {
  let response: Response;
  try {
    response = await fetch(new URL(path, location.href), {
      mode: "same-origin",
      redirect: "error",
      signal,
    });
  } catch {
    throw unavailable();
  }
  if (!response.ok || !response.body || exceedsOfflineLimit(path, Number(response.headers.get("content-length"))))
    throw unavailable();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.length;
    if (exceedsOfflineLimit(path, length)) {
      await reader.cancel();
      throw unavailable();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

async function overview(url: string, signal: AbortSignal): Promise<string> {
  if (url === "assets/transou-aerial.jpg") {
    const image = host().LandformAerialTextures?.[url];
    if (image) return validateImage(image);
  } else if (url.startsWith("data:")) {
    return validateImage(url);
  } else if (!url.startsWith("blob:" + location.origin + "/") || location.origin === "null") {
    throw new Error("The aerial image must be loaded in this planner before saving.");
  }
  const bytes = await asset(url, signal);
  const type =
    bytes[0] === 137 && bytes[1] === 80
      ? "png"
      : bytes[0] === 255 && bytes[1] === 216
        ? "jpeg"
        : bytes[0] === 82 && bytes[8] === 87
          ? "webp"
          : "";
  return validateImage("data:image/" + type + ";base64," + base64(bytes));
}

async function planner(synthetic: boolean, signal: AbortSignal): Promise<HTMLElement> {
  if (offlineShell) return offlineShell;
  if (!/^https?:$/.test(location.protocol))
    throw new Error("Open the online planner to create the first offline copy.");
  const decoder = new TextDecoder();
  const doc = new DOMParser().parseFromString(decoder.decode(await asset("./", signal)), "text/html");
  const scripts = [...doc.querySelectorAll("script")];
  const styles = [...doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
  if (
    !doc.querySelector("#atlas-landscape-tab") ||
    !doc.querySelector('script[src="app.js"]') ||
    !doc.querySelector('script[src="assets/vendor-field/landscape.js"]') ||
    !styles.length ||
    styles.length + scripts.length > 50 ||
    doc.querySelector("base,iframe,object")
  )
    throw unavailable();

  const nonce = base64(crypto.getRandomValues(new Uint8Array(18)));
  const policy = doc.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content =
    "default-src 'none'; script-src 'nonce-" +
    nonce +
    "'; style-src 'unsafe-inline'; img-src data: blob:; media-src blob:; base-uri 'none'; form-action 'none'; connect-src 'none'";
  doc.head.prepend(policy);
  const payload = doc.createElement("script");
  payload.type = "application/json";
  payload.id = payloadId;
  doc.head.append(payload);
  doc.title = "Landform Planner · Offline study";
  const brand = doc.querySelector(".brand span:last-child");
  if (brand) brand.textContent = "Landform · Offline";
  const guidance = doc.createElement("p");
  guidance.className = "small muted";
  guidance.textContent =
    "Offline study · Zoom uses the saved terrain and aerial overview. Save offline again to keep new landscape notes and outlines.";
  doc.getElementById("terrain-quality")?.before(guidance);
  const style = doc.createElement("style");
  style.textContent =
    "#explorer-button,#atlas-property-menu,[data-do=address],[data-do=retry]{display:none!important}";
  doc.head.append(style);
  // Only the static first-party scripts and styles in index.html are used.
  // Preserve deferred script order. Data URLs also keep any literal HTML in
  // JS sources completely separate from the containing HTML parser.
  await Promise.all([
    ...scripts.map(async (script) => {
      const path = script.getAttribute("src") || "";
      if (skip.has(path) || (path === textures && !synthetic)) return script.remove();
      if (
        !script.defer ||
        !(path === textures || /^(?:assets\/vendor-field\/)?[a-z][a-z0-9-]*\.js$/.test(path))
      )
        throw unavailable();
      const bytes = await asset(path, signal);
      if (!bytes.length || decoder.decode(bytes.subarray(0, 80)).trimStart().startsWith("<"))
        throw unavailable();
      script.setAttribute("nonce", nonce);
      script.src = "data:text/javascript;charset=utf-8;base64," + base64(bytes);
    }),
    ...styles.map(async (link) => {
      const path = link.getAttribute("href") || "";
      if (!/^[a-z][a-z0-9-]*\.css$/.test(path)) throw unavailable();
      const source = decoder.decode(await asset(path, signal));
      if (!source || /<\/style/i.test(source) || source.trimStart().startsWith("<")) throw unavailable();
      const sheet = doc.createElement("style");
      sheet.textContent = source;
      link.replaceWith(sheet);
    }),
    Promise.all(notices.map((path) => asset(path, signal))).then((files) => {
      const licenses = doc.createElement("pre");
      licenses.hidden = true;
      licenses.id = "third-party-notices";
      licenses.textContent = files.map((bytes) => decoder.decode(bytes)).join("\n\n");
      doc.body.append(licenses);
    }),
  ]);
  return doc.documentElement;
}

export type SavedBase = { terrainSurface: string; aerial: boolean; hillshade: boolean };

export async function saveOffline(
  v: ViewState,
  drawings?: OfflineState["drawings"],
  files?: Record<string, Blob>,
  current: () => boolean = () => true,
  savedBase?: SavedBase,
): Promise<void> {
  if (v.pending || v.atlas?.pending.length) throw new Error("Wait for the site layers to finish loading.");
  const signal = AbortSignal.timeout(30000);
  const base = surveyDataset(v.site.dataset);
  const original = base?.aerial, clipped = visualOnlyAerial(base);
  const dataset = base && copySurvey(base);
  const baseLayers: OfflineState["baseLayers"] = { terrainSurface: input("terrain-surface").value };
  for (const box of document.querySelectorAll<HTMLInputElement>('input[type="checkbox"][id^="layer-"]'))
    baseLayers[box.id.slice(6)] = box.checked;
  // A transient swipe uses a neutral underlay. Persist the user's actual
  // base choice with the permitted overview, even at zero swipe opacity.
  if (savedBase) Object.assign(baseLayers, savedBase);
  if (clipped) {
    if (baseLayers.terrainSurface === "aerial") baseLayers.terrainSurface = "relief";
    if (baseLayers.aerial) Object.assign(baseLayers, { aerial: false, hillshade: true });
  }
  const state: OfflineState = {
    version: 1,
    site: { ...v.site, dataset },
    drawings,
    gradeStrokes: gradeStrokes(v.site.dataset),
    data: { ...v.data, terrain: undefined, terrainError: undefined,
      ...(clipped && { inference: undefined, online: undefined }) },
    edits: v.edits,
    maps: v.maps,
    probe: v.probe,
    rain: v.rain,
    sub: v.sub,
    gw: v.gw?.initialized ? { ...v.gw, offline: true, pending: false } : undefined,
    atlas: v.atlas?.initialized ? atlasFor(v.atlas, "offline") : undefined,
    threshold: v.water.threshold,
    settings: v.plan.settings,
    bundled: !!dataset && base === host().LandformTransou,
    baseLayers,
    metric: v.u.isMetric(),
    terrain: document.getElementById("view-terrain")?.getAttribute("aria-pressed") === "true",
    interval: input("plan-interval").value,
    exaggeration: input("exaggeration").value,
  };
  // A refresh can withdraw or replace a layer in the same Atlas while
  // the shell loads. Keep the original identities before credit rewriting.
  const included = Object.keys(state.atlas?.layers ?? {}).map(id => ({
    id, layer: v.atlas.layers[id], origin: v.atlas.origin[id],
  }));
  const finish = prepareStudy(state);
  const [shell, aerial, drawingFiles] = await Promise.all([
    planner(!dataset, signal),
    dataset?.aerial ? overview(dataset.aerial, signal) : undefined,
    encodeDrawingFiles(drawings, files),
  ]);
  if (
    !current() || base?.aerial !== original || visualOnlyAerial(base) !== clipped || v.atlas?.pending.length ||
    included.some(({ id, layer, origin }) =>
      v.atlas.layers[id] !== layer || v.atlas.origin[id] !== origin || !permitted(v.atlas, id, "offline"))
  )
    throw Error("The active study changed. Review it and save again.");
  // Serialize only the clean shell. Put the inert study parts directly in
  // the download Blob to avoid copying large videos through the HTML parser.
  const payload = shell.querySelector("#" + payloadId)!;
  const marker = crypto.randomUUID();
  payload.textContent = marker;
  const parts = shell.outerHTML.split(marker);
  payload.textContent = "";
  if (parts.length !== 2) throw unavailable();
  const html = new Blob(["<!doctype html>\n", parts[0], ...finish(aerial, drawingFiles), parts[1]]);
  const label = state.site.name.replace(/[^a-z0-9_-]+/gi, "-").slice(0, 64);
  host().LandformIO.download("landform-" + label + "-offline.html", html, "text/html;charset=utf-8");
}

export function readOffline(): OfflineState | null {
  if (typeof document === "undefined" || location.protocol !== "file:") return null;
  const payload = document.getElementById(payloadId);
  if (!payload) return null;
  const state = decodeStudy(payload.textContent || "");
  payload.textContent = "";
  offlineShell = document.documentElement.cloneNode(true) as HTMLElement;
  // Browsers can hide nonce attributes on a connected document.
  const copies = offlineShell.querySelectorAll("script[src]");
  document.querySelectorAll("script[src]").forEach((script, i) => {
    const nonce = (script as HTMLScriptElement).nonce;
    if (nonce) copies[i].setAttribute("nonce", nonce);
  });
  restoreProjection(state.site, host().LandformIO.transform);
  if (state.bundled) host().LandformTransou = state.site.dataset;
  if (state.gradeStrokes?.length)
    state.site.dataset = replayGrade(state.site, state.gradeStrokes, host().LandformTerrain.ground);
  host().LandformFieldUnits.setMetric(state.metric, false);
  const s = state.settings;
  const fields = {
    "plan-bearing": s.bearing,
    "plan-spacing": s.spacing,
    "plan-grade": s.grade,
    "plan-guide-spacing": s.guideSpacing,
    "plan-guide-count": s.guideCount,
    "plan-limit": s.maxCandidates,
    "plan-interval": state.interval,
    exaggeration: state.exaggeration,
  };
  for (const [id, value] of Object.entries(fields)) if (value != null) input(id).value = String(value);
  document.addEventListener(
    "DOMContentLoaded",
    () => {
      document.getElementById("atlas-landscape-tab")?.click();
      if (state.terrain) document.getElementById("view-terrain")?.click();
    },
    { once: true },
  );
  return state;
}
