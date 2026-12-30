import { analysisPhoto } from "./spectral.ts";
import { workSlice } from "./cover-work.ts";
import { originalCredit } from "./imagery-credit.ts";
import { guardModelImage } from "./imagery-regions.ts";
import { originalSatellite, satelliteLimit, satelliteModelPixels } from "./imagery-model.ts";
import { sampleAxis, sampleRgba } from "./imagery-sampling.ts";
import { fitForest, type Samples } from "./inference-forest.ts";
import { samples, type Frame } from "./inference-labels.ts";
import { bounds, coverNames, groundValue, type Edits, type Evidence, type Site } from "./model.ts";
import { validateImage } from "./offline-codec.ts";
import type { Grid } from "./types.ts";

export interface Inference {
  /** Model suggestions only. Zero marks a gap or an abstention. */
  classes: Grid;
  /** Fraction of all trees voting for the leading class, even on abstention.
   * NaN outside the study and on image gaps. This is not a probability. */
  agreement: Grid;
  trainedCodes: number[];
  trainingPixels: number;
  validation: { samples: number; matches: number; abstained: number } | null;
  summary: string;
}

function localPhoto(path: string) {
  if (path === "assets/transou-aerial.jpg") {
    const host = window as unknown as { LandformAerialTextures?: Record<string, string> };
    path = host.LandformAerialTextures?.[path] ?? "";
  }
  if (path.startsWith("data:")) return validateImage(path);
  if (path.startsWith("blob:" + location.origin + "/") && location.origin !== "null") return path;
  throw new Error("Load a site with a registered aerial image before running the model.");
}

// The overview already covers the dataset edge to edge. Work on a bounded
// crop in local feet, without opening detail tiles or upsampling the photo.
export async function overview(
  site: Site,
  signal: AbortSignal,
  area = bounds(site.boundary),
  maxSide = 384,
) {
  signal.throwIfAborted();
  const dataset = site.dataset;
  if (!dataset?.aerial) throw new Error("This site has no registered aerial image.");
  const checkImage = guardModelImage(site);
  checkImage();
  const path = localPhoto(dataset.aerial);
  const image = new Image();
  const cancel = () => image.removeAttribute("src");
  signal.addEventListener("abort", cancel, { once: true });
  try {
    image.src = path;
    await image.decode();
  } catch {
    signal.throwIfAborted();
    throw new Error("Could not open the site's aerial image.");
  } finally {
    signal.removeEventListener("abort", cancel);
  }
  signal.throwIfAborted();
  checkImage();
  const { width, height } = dataset;
  const sourceWidth = image.naturalWidth / width;
  const sourceHeight = image.naturalHeight / height;
  const native = (dataset as { aerialNativeSpacing?: number }).aerialNativeSpacing;
  const pitch = Math.max(
    1 / sourceWidth,
    1 / sourceHeight,
    (native ?? 0) / 0.3048,
    area.width / maxSide,
    area.height / maxSide,
  );
  const columns = Math.floor(area.width / pitch);
  const rows = Math.floor(area.height / pitch);
  if (!Number.isFinite(columns + rows) || Math.min(columns, rows) < 8)
    throw new Error("Too few aerial pixels for this outline. Try a larger area.");
  const frame = { ...area, columns, rows };
  const inspection = originalSatellite(dataset);
  if (inspection) {
    if (inspection.columns !== image.naturalWidth || inspection.rows !== image.naturalHeight)
      throw Error("The satellite overview does not match its original grid.");
    const rgba = await satelliteModelPixels(dataset, inspection, frame, signal);
    checkImage();
    return { frame, rgba };
  }
  const exact = dataset.aerialType === "Aerial imagery" || dataset.aerialType === "Satellite imagery";
  const left = area.left * sourceWidth,
    top = area.top * sourceHeight;
  const dx = area.width * sourceWidth,
    dy = area.height * sourceHeight;
  // Read registered photos at integer edges. Even with smoothing off, browsers
  // can round a center on a source edge to the preceding cell.
  const x = exact ? Math.floor(left) : left,
    y = exact ? Math.floor(top) : top;
  const w = exact ? Math.ceil(left + dx) - x : dx,
    h = exact ? Math.ceil(top + dy) - y : dy;
  // A live US crop is bounded at 1,400 per axis. The saved project
  // encoder permits up to 1,536. Never size a canvas from arbitrary input.
  if (exact && Math.max(w, h) > 1536)
    throw new Error("The aerial image exceeds the review limit. Try a smaller area.");
  const canvas = document.createElement("canvas");
  canvas.width = exact ? w : columns;
  canvas.height = exact ? h : rows;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Cannot read image pixels in this browser.");
  try {
    if (exact) context.imageSmoothingEnabled = false;
    context.drawImage(image, x, y, w, h, 0, 0, canvas.width, canvas.height);
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const rgba =
      exact && (w !== columns || h !== rows || left !== x || top !== y)
        ? sampleRgba(data, w, sampleAxis(w, columns, left - x, dx), sampleAxis(h, rows, top - y, dy))
        : data;
    return { frame, rgba };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export async function photoFeatures(
  frame: Frame,
  rgba: Uint8ClampedArray,
  valid: Uint8Array,
  height: Grid | undefined,
  signal: AbortSignal,
) {
  const check = workSlice(signal);
  const { columns, rows } = frame;
  const features = Array.from({ length: 9 }, () => new Float32Array(valid.length));
  const [red, green, blue, light, vegetation, chroma, fine, wide, mean] = features;
  let canopy = height && new Float32Array(valid.length);
  for (let i = 0; i < valid.length; i++) {
    if (!valid[i]) continue;
    const r = (red[i] = rgba[4 * i]);
    const g = (green[i] = rgba[4 * i + 1]);
    const b = (blue[i] = rgba[4 * i + 2]);
    light[i] = (r + g + b) / 3;
    vegetation[i] = (2 * g - r - b) / (1 + r + g + b);
    chroma[i] = Math.max(r, g, b) - Math.min(r, g, b);
    if (canopy) {
      const h = groundValue(
        height,
        frame.left + (((i % columns) + 0.5) * frame.width) / columns,
        frame.top + ((Math.floor(i / columns) + 0.5) * frame.height) / rows,
      );
      // Never let a gap masquerade as a zero height.
      if (h === null) canopy = undefined;
      else canopy[i] = h;
    }
  }
  if (canopy) features.push(canopy);

  // Standard deviation at two scales, using only observed study pixels.
  for (let y = 0; y < rows; y++) {
    const wait = check();
    if (wait) await wait;
    for (let x = 0; x < columns; x++) {
      const i = y * columns + x;
      if (!valid[i]) continue;
      for (const radius of [1, 3]) {
        let sum = 0,
          square = 0,
          n = 0;
        for (let row = Math.max(0, y - radius); row <= Math.min(rows - 1, y + radius); row++) {
          for (let col = Math.max(0, x - radius); col <= Math.min(columns - 1, x + radius); col++) {
            const k = row * columns + col;
            if (!valid[k]) continue;
            sum += light[k];
            square += light[k] * light[k];
            n++;
          }
        }
        const deviation = Math.sqrt(Math.max(0, square / n - (sum / n) ** 2));
        if (radius === 1) fine[i] = deviation;
        else {
          wide[i] = deviation;
          mean[i] = sum / n;
        }
      }
    }
  }
  return { features, withHeight: !!canopy };
}

function compare(train: Samples[], test: Samples[], codes: Uint8Array) {
  if (!test.length) return { validation: null, note: "Too few separate areas for a comparison." };
  const validation = { samples: 0, matches: 0, abstained: 0 };
  const offered = new Map<number, number>();
  const matched = new Map<number, number>();
  for (const group of test) {
    for (const i of group.pixels) {
      validation.samples++;
      const code = codes[i];
      if (!code) {
        validation.abstained++;
        continue;
      }
      offered.set(code, (offered.get(code) ?? 0) + 1);
      if (code === group.code) {
        matched.set(code, (matched.get(code) ?? 0) + 1);
        validation.matches++;
      }
    }
  }
  const { samples, matches, abstained } = validation;
  let note =
    samples === abstained
      ? "No suggestions at the " + samples + " held-out points."
      : matches +
        "/" +
        (samples - abstained) +
        " suggestions matched held-out map or drawn labels. " +
        abstained +
        "/" +
        samples +
        " points had no suggestion.";
  // Aggregate agreement can hide poor performance for a single class.
  const weak: string[] = [],
    sparse: string[] = [];
  for (const { code } of train) {
    const n = offered.get(code) ?? 0,
      hits = matched.get(code) ?? 0;
    const name = coverNames[code].toLowerCase();
    if (n < 5) sparse.push(name);
    else if (hits / n < 2 / 3) weak.push(name + " (" + hits + "/" + n + ")");
  }
  if (weak.length) note += " Low agreement for " + weak.join(", ") + ".";
  if (sparse.length) note += " Limited comparison for " + sparse.join(", ") + ".";
  return { validation, note };
}

/** Fit and evaluate on this site's aligned overview only. The output is
 * intentionally separate from observations, route masks and soil evidence. */
export async function infer(
  site: Site,
  e: Evidence,
  edits: Edits,
  signal: AbortSignal,
): Promise<Inference> {
  signal.throwIfAborted();
  const checkImage = e.photo ? undefined : guardModelImage(site);
  const { frame, rgba, bands } = e.photo
    ? analysisPhoto(e.photo)
    : { ...(await overview(site, signal)), bands: undefined };
  checkImage?.();
  const naip = !bands && site.dataset?.aerialType === "Aerial imagery";
  const { valid, total, train, test } = await samples(frame, site.boundary, rgba, e, edits, signal, naip);
  const { features, withHeight } = await photoFeatures(
    frame,
    rgba,
    valid,
    e.cover.canopy ?? e.lidar,
    signal,
  );
  if (bands) features.push(...bands);
  const predict = await fitForest(features, train, signal);
  const votes = new Float32Array(valid.length).fill(NaN);
  const codes = new Uint8Array(valid.length);
  const check = workSlice(signal);
  let proposed = 0;
  for (let i = 0; i < valid.length; i++) {
    if (i % frame.columns === 0) {
      const wait = check();
      if (wait) await wait;
    }
    if (valid[i]) {
      codes[i] = predict(i, votes);
      if (codes[i]) proposed++;
    }
  }
  signal.throwIfAborted();
  checkImage?.();
  const { validation, note } = compare(train, test, codes);
  const sparse = train.some((g) => g.pixels.length < 32);
  const limit = !bands && satelliteLimit(site.dataset);
  const credit = !bands && originalCredit(site.dataset);
  return {
    classes: { ...frame, values: codes },
    agreement: { ...frame, values: votes },
    trainedCodes: train.map((g) => g.code),
    trainingPixels: train.reduce((n, g) => n + g.pixels.length, 0),
    validation,
    summary:
      "Local random forest · RGB, texture" +
      (bands ? ", near infrared, vegetation index" : "") +
      (withHeight ? " and canopy height" : "") +
      ". Suggested cover for " +
      Math.round((100 * proposed) / total) +
      "% of study cells. " +
      note +
      (limit ? " " + limit : "") +
      (sparse ? " Few training pixels for some classes. Draw more examples." : "") +
      (credit ? " " + credit : ""),
  };
}
