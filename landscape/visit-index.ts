import {
  checkPhotoRoles,
  maxPhotoAnchorBytes,
  parsePhotoAnchors,
  type PhotoAnchors,
} from "../shared/photo-anchors.ts";
import { maxGaussianBytes, parseGaussian, type GaussianView } from "../shared/gaussian.ts";
import { maxLandmarkBytes, type Landmarks } from "../shared/landmarks.ts";
import { maxCameraDateBytes, parseCameraDates, type CameraDates } from "../shared/camera-dates.ts";
import { gaussianPlacement, maxPlacementBytes, type Placement } from "../shared/gaussian-placement.ts";
import { toSurvey } from "./gaussian-placement.ts";
import { validateObservations } from "./landmark-editor.ts";
import { fitLandmarks, landmarkSurvey, validateLandmarks, type LandmarkFit } from "./landmark-fit.ts";
import { propertyFrame } from "./property-frame.ts";
import { visitCoverage, type VisitCoverage } from "./visit-coverage.ts";
import type { XY } from "./types.ts";
import type { ViewState } from "./view.ts";

export const maxVisitScenes = 16;
export const maxVisitBytes = 256 * 1024 * 1024;
const elapsedLimit = 120_000;
type Progress = (done: number, total: number) => void;

/** Map positions in study feet, optional horizontal unit direction. Array
 * indices are the original camera numbers even when no alignment exists. */
export interface VisitCamera {
  xy?: XY;
  gaze?: XY;
}
export interface VisitScene {
  file: File;
  label: string;
  sha256: string;
  sourceBytes: number;
  count: number;
  start: number;
  cameras: VisitCamera[];
  dates?: CameraDates;
  anchors?: PhotoAnchors;
  landmarks?: Landmarks;
  placement?: Placement;
  fit?: LandmarkFit;
  coverage?: VisitCoverage;
  warnings: string[];
}

// Bind edits to the exact buffer read and hashed here. The index itself never
// owns decoded geometry. Closing a scene can release every render buffer.
const decoded = new WeakMap<GaussianView, string>();

// File and Web Crypto implementations can finish after cancellation. Reject
// immediately and discard the unfinished read before starting another scene.
async function bounded<T>(signal: AbortSignal, work: (check: () => void) => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const deadline = performance.now() + elapsedLimit;
  const timeout = new DOMException("Reading took too long. Choose fewer local scenes.", "TimeoutError");
  let expired = false;
  function check() {
    signal.throwIfAborted();
    if (expired || performance.now() >= deadline) throw timeout;
  }
  let cancel: () => void;
  let timer: ReturnType<typeof setTimeout>;
  const stop = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    timer = setTimeout(() => {
      expired = true;
      reject(timeout);
    }, elapsedLimit);
  });
  try {
    const result = await Promise.race([work(check), stop]);
    check();
    return result;
  } finally {
    clearTimeout(timer!);
    signal.removeEventListener("abort", cancel!);
  }
}

async function decode(file: File, check: () => void, expected?: string) {
  if (!globalThis.crypto?.subtle)
    throw Error("Use a secure context or a local study to verify private scenes.");
  if (!/\.lfgauss$/i.test(file.name) || !file.size || file.size > maxGaussianBytes)
    throw Error("Choose a bounded .lfgauss file.");
  const buffer = await file.arrayBuffer();
  check();
  if (buffer.byteLength !== file.size) throw Error("The local file changed. Select it again.");
  const hash = await crypto.subtle.digest("SHA-256", buffer);
  check();
  const sha256 = Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, "0")).join("");
  if (expected !== undefined && sha256 !== expected) throw Error("This scene changed. Open the files again.");
  const model = parseGaussian(buffer);
  decoded.set(model, sha256);
  return { model, sha256 };
}

export function openVisit(scene: VisitScene, signal: AbortSignal): Promise<GaussianView> {
  return bounded(signal, async (check) => (await decode(scene.file, check, scene.sha256)).model);
}

type Sidecars = {
  bytes: number;
  anchorText?: string;
  dateText?: string;
  placement?: Placement;
  landmarks?: Landmarks;
};
async function readSidecars(files: File[], frame: string | undefined, check: () => void) {
  const groups = new Map<string, Sidecars>();
  for (const file of files) {
    const bytes = await file.arrayBuffer();
    check();
    let text: string, raw: unknown;
    try {
      if (bytes.byteLength !== file.size) throw Error();
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      raw = JSON.parse(text);
    } catch {
      throw Error("Choose readable private JSON files for each scene.");
    }
    const hash = (raw as { sha256?: unknown } | null)?.sha256;
    if (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash))
      throw Error("A private file is missing its exact scene digest.");
    const group: Sidecars = groups.get(hash) ?? { bytes: 0 };
    if (/\.lfanchors$/i.test(file.name)) {
      if (group.anchorText) throw Error("Choose one photo anchor file per scene.");
      group.anchorText = text;
    } else if (/\.lfdates$/i.test(file.name)) {
      if (group.dateText) throw Error("Choose only one date file per scene.");
      group.dateText = text;
    } else {
      if (!frame) throw Error("Open a referenced study before indexing alignments.");
      if (group.landmarks || group.placement)
        throw Error("Choose only one .lfplace or .lflandmarks per scene.");
      if (/\.lflandmarks$/i.test(file.name)) {
        group.landmarks = validateLandmarks(raw, hash, frame);
      } else {
        const result = gaussianPlacement.safeParse(raw);
        if (!result.success) throw Error("Check the survey reference, fit and independent checks.");
        if (result.data.frame !== frame) throw Error("The placement belongs to a different study reference.");
        group.placement = result.data;
      }
    }
    group.bytes += file.size;
    groups.set(hash, group);
  }
  return groups;
}

/** Recalculate only the edited scene. A draft may have too few observations
 * for a fit. Keep it editable, with a warning and no estimated positions.
 * No placement or comparison is approved here. The UI must gate survey
 * display on a separate terrain check and confirmation for this scene. */
export function updateVisit(
  scene: VisitScene,
  model: GaussianView,
  v: ViewState,
  landmarks: Landmarks | undefined,
): VisitScene {
  const { placement, sha256 } = scene;
  if (!sha256 || decoded.get(model) !== sha256)
    throw Error("Reopen this scene before editing its alignment.");
  const frame = propertyFrame(v.site.dataset);
  if (placement && (placement.frame !== frame?.label || placement.sha256 !== sha256))
    throw Error("The placement belongs to a different scene or study reference.");
  const warnings: string[] = [];
  let fit: LandmarkFit | undefined;
  if (landmarks) {
    landmarks = validateLandmarks(landmarks, sha256, frame?.label ?? "");
    validateObservations(landmarks, model, v);
    checkPhotoRoles(scene.anchors, landmarks);
    try {
      fit = fitLandmarks(landmarks, model);
      warnings.push(...fit.warnings);
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : "Review the landmark observations.");
    }
  }
  const alignment = placement
    ? { kind: "survey" as const, placement }
    : fit
      ? { kind: "estimate" as const, fit }
      : undefined;
  const coverage = alignment && visitCoverage(v.site, model, alignment);
  const cameras = model.stations.map(({ eye, forward }): VisitCamera => {
    const transform = placement ?? fit;
    if (!transform || !frame) return {};
    const [east, , south] = placement ? toSurvey(placement, eye) : landmarkSurvey(fit!, eye);
    const [a, b, c, , , , g, h, i] = transform.displayToEUS;
    const [x, y, z] = forward;
    const dx = a * x + b * y + c * z,
      dy = g * x + h * y + i * z,
      length = Math.hypot(dx, dy);
    return {
      xy: [east / frame.localMetres, south / frame.localMetres],
      gaze: length > 1e-6 ? [dx / length, dy / length] : undefined,
    };
  });
  return { ...scene, landmarks, fit, warnings, coverage, cameras };
}

export function indexVisits(files: File[], v: ViewState, signal: AbortSignal, progress?: Progress) {
  return extendVisits([], files, v, signal, progress);
}

export function extendVisits(
  previous: VisitScene[],
  incoming: File[],
  v: ViewState,
  signal: AbortSignal,
  progress?: Progress,
): Promise<VisitScene[]> {
  return bounded(signal, async (check) => {
    const remaining = maxVisitScenes - previous.length;
    const sizeError =
      "Choose 1 to 16 .lfgauss scenes and at most one alignment, photo anchor file and date file per scene.";
    if (!incoming.length || incoming.length > 4 * remaining) throw Error(sizeError);
    const files: File[] = [],
      sidecars: File[] = [];
    let bytes = previous.reduce((total, scene) => total + scene.sourceBytes, 0);
    for (const file of incoming) {
      const model = /\.lfgauss$/i.test(file.name);
      const limit = model
        ? maxGaussianBytes
        : /\.lfanchors$/i.test(file.name)
          ? maxPhotoAnchorBytes
          : /\.lfdates$/i.test(file.name)
            ? maxCameraDateBytes
            : /\.lflandmarks$/i.test(file.name)
              ? maxLandmarkBytes
              : /\.lfplace$/i.test(file.name)
                ? maxPlacementBytes
                : 0;
      if (!limit || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > limit)
        throw Error("Check local scene file types and sizes.");
      if ((bytes += file.size) > maxVisitBytes) throw Error("Keep the complete visit under 256 MiB.");
      (model ? files : sidecars).push(file);
    }
    if (!files.length || files.length > remaining) throw Error(sizeError);
    const frame = propertyFrame(v.site.dataset)?.label;
    if (
      previous.some(
        (s) => (s.landmarks && s.landmarks.frame !== frame) || (s.placement && s.placement.frame !== frame),
      )
    )
      throw Error("Start a new visit after changing the study reference.");
    const groups = await readSidecars(sidecars, frame, check);
    const scenes = previous.slice();
    // Keep the decoded model local to this call so the next read never
    // depends on a previous payload. Publish only a complete, paired batch.
    async function inspect(file: File) {
      const { model, sha256 } = await decode(file, check);
      if (scenes.some((scene) => scene.sha256 === sha256))
        throw Error("Choose each distinct Gaussian file only once.");
      const group = groups.get(sha256);
      groups.delete(sha256);
      const dates = group?.dateText
        ? parseCameraDates(group.dateText, sha256, model.stations.length)
        : undefined;
      return updateVisit(
        {
          file,
          sha256,
          dates,
          anchors: group?.anchorText
            ? parsePhotoAnchors(group.anchorText, sha256, model.stations.length)
            : undefined,
          placement: group?.placement,
          label: file.name.replace(/\.lfgauss$/i, "").slice(0, 160) || "Scene " + (scenes.length + 1),
          sourceBytes: file.size + (group?.bytes ?? 0),
          count: model.count,
          start: model.start,
          cameras: [],
          warnings: [],
        },
        model,
        v,
        group?.landmarks,
      );
    }
    for (const [i, file] of files.entries()) {
      check();
      scenes.push(await inspect(file));
      check();
      progress?.(i + 1, files.length);
      if (i + 1 < files.length) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (groups.size) throw Error("A private file has no matching .lfgauss in this selection.");
    return scenes;
  });
}
