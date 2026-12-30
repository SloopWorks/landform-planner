import { workSlice } from "./cover-work.ts";
import { fusionPhoto, type Photo } from "./fusion-image.ts";
import { centerIndex, training } from "./fusion-labels.ts";
import { knownImageCredit } from "./imagery-credit.ts";
import { guardModelImage } from "./imagery-regions.ts";
import { fitForest } from "./inference-forest.ts";
import { labelMask, modelMask } from "./inference-labels.ts";
import { photoFeatures, type Inference } from "./inference.ts";
import { groundValue, inRing, type Edits, type Evidence, type Site } from "./model.ts";
import type { Grid, XY } from "./types.ts";

export interface FusionLabel {
  id: number;
  code: number;
}
interface Cell {
  id: number;
  heightFt: number | null;
  ndvi: number | null;
  map: number | null;
}
interface Request {
  image: string;
  columns: number;
  rows: number;
  cellFeet: number;
  cells: Cell[];
}
/** Only request is for the online service. The working pixels, spatial reference,
 * outline mask and mapped or user training labels stay in the browser. */
export interface Fusion extends Photo {
  checkImage: (current?: Site) => void;
  request: Request;
  valid: Uint8Array;
  mask: Uint8Array;
  height?: Grid;
  total: number;
}
export function fusionCellCenter(
  { frame, request }: Pick<Fusion, "frame" | "request">,
  id: number,
): XY {
  const { columns, rows } = request;
  if (!Number.isInteger(id) || id < 1 || id > rows * columns) throw new Error("Invalid image cell.");
  return [
    frame.left + ((((id - 1) % columns) + 0.5) * frame.width) / columns,
    frame.top + ((Math.floor((id - 1) / columns) + 0.5) * frame.height) / rows,
  ];
}

// Render a separate, masked JPEG. Markup never enters the training pixels.
// Enlarge small images with nearest-neighbor repetition for readable numbers
// only. Neither sample count nor reported resolution changes.
// Insert a short ASCII credit after the encoder's leading APP headers.
// Do not repaint the numbered grid or copy the source file's metadata.
function reviewImage(image: string, credit?: string) {
  const prefix = "data:image/jpeg;base64,";
  const invalid = () => new Error("Cannot prepare the image. Try a smaller study.");
  if (!image.startsWith(prefix) || image.length > 1_950_000) throw invalid();
  if (!credit) return image;
  if (!knownImageCredit(credit)) throw invalid();
  const raw = atob(image.slice(prefix.length));
  if (!raw.startsWith("\xff\xd8")) throw invalid();
  let at = 2;
  while (raw[at] === "\xff" && (raw.charCodeAt(at + 1) & 0xf0) === 0xe0) {
    const length = raw.charCodeAt(at + 2) * 256 + raw.charCodeAt(at + 3);
    if (!(length >= 2 && at + 2 + length <= raw.length)) throw invalid();
    at += 2 + length;
  }
  const comment = "\xff\xfe\x00" + String.fromCharCode(credit.length + 2) + credit;
  const result = prefix + btoa(raw.slice(0, at) + comment + raw.slice(at));
  if (result.length > 1_950_000) throw invalid();
  return result;
}

function markedImage({ rgba, valid, frame, request, credit }: Fusion): string {
  const canvas = document.createElement("canvas");
  canvas.width = frame.columns;
  canvas.height = frame.rows;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Cannot read image pixels in this browser.");
  const pixels = context.createImageData(frame.columns, frame.rows);
  pixels.data.set(rgba);
  const black = [0, 0, 0, 255];
  for (let i = 0; i < valid.length; i++) {
    if (!valid[i]) pixels.data.set(black, i * 4);
  }
  context.putImageData(pixels, 0, 0);
  const { columns, rows } = request;
  const scale = Math.min(
    1024 / Math.max(canvas.width, canvas.height),
    Math.max(1, (columns * 68) / canvas.width, (rows * 68) / canvas.height),
  );
  const display = document.createElement("canvas");
  display.width = Math.round(canvas.width * scale);
  display.height = Math.round(canvas.height * scale);
  const ctx = display.getContext("2d");
  if (!ctx) throw new Error("Cannot draw an image grid in this browser.");
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(canvas, 0, 0, display.width, display.height);
  const dx = display.width / columns,
    dy = display.height / rows;
  const font = Math.min(16, Math.floor(Math.min(dx, dy) / 4));
  ctx.font = "bold " + font + "px sans-serif";
  ctx.textBaseline = "top";
  ctx.strokeStyle = "rgba(255,255,255,.5)";
  for (const { id } of request.cells) {
    const x = ((id - 1) % columns) * dx,
      y = Math.floor((id - 1) / columns) * dy;
    ctx.strokeRect(x, y, dx, dy);
    ctx.fillStyle = "rgba(0,0,0,.76)";
    ctx.fillRect(x + 1, y + 1, Math.ceil(ctx.measureText(String(id)).width) + 6, font + 4);
    ctx.fillStyle = "#fff";
    ctx.fillText(String(id), x + 4, y + 3);
  }
  return reviewImage(display.toDataURL("image/jpeg", 0.91), credit);
}

export async function prepareFusion(
  site: Site,
  e: Evidence,
  edits: Edits,
  signal: AbortSignal,
  focus?: XY,
  embedded = false,
): Promise<Fusion> {
  const checkImage = guardModelImage(site);
  const photo = await fusionPhoto(site, e.photo, signal, focus, embedded);
  signal.throwIfAborted();
  checkImage();
  const { frame, rgba, bands } = photo;
  const naip = !bands && site.dataset?.aerialType === "Aerial imagery";
  const { valid, total } = modelMask(frame, site.boundary, rgba, naip);
  const pitch = Math.max(8, frame.columns / 12, frame.rows / 12);
  const columns = Math.max(1, Math.round(frame.columns / pitch));
  const rows = Math.max(1, Math.round(frame.rows / pitch));
  const request: Request = {
    image: "",
    columns,
    rows,
    cells: [],
    cellFeet: +Math.max(frame.width / columns, frame.height / rows).toFixed(2),
  };
  const height = e.cover.canopy ?? e.lidar;
  const rounded = (n: number | null, places: number) => (n === null ? null : +n.toFixed(places));
  for (let id = 1; id <= columns * rows; id++) {
    const p = fusionCellCenter({ frame, request }, id);
    const i = centerIndex({ frame, request }, id);
    if (!valid[i] || !inRing(p, site.boundary)) continue;
    request.cells.push({
      id,
      heightFt: rounded(groundValue(height, ...p), 1),
      ndvi: rounded(bands?.[1][i] ?? null, 3),
      map: groundValue(e.cover.classes, ...p) || null,
    });
  }
  if (!request.cells.length)
    throw new Error("No visible image centers in this area. Try another location.");
  const mask = await labelMask(frame, e, edits, signal);
  signal.throwIfAborted();
  checkImage();
  const fusion: Fusion = { ...photo, request, height, valid, mask, total, checkImage };
  if (photo.credit) fusion.source += " · " + photo.credit;
  request.image = markedImage(fusion);
  return fusion;
}

export async function refineFusion(
  fusion: Fusion,
  labels: FusionLabel[],
  signal: AbortSignal,
): Promise<Inference & { source: string }> {
  signal.throwIfAborted();
  fusion.checkImage();
  const { frame, source, rgba, valid, bands, height, mask } = fusion;
  const { groups, accepted } = await training(fusion, labels, signal);
  signal.throwIfAborted();
  fusion.checkImage();
  const codes = new Uint8Array(valid.length);
  const votes = new Float32Array(valid.length).fill(NaN);
  const results = {
    classes: { ...frame, values: codes },
    agreement: { ...frame, values: votes },
    source,
    validation: null,
  };
  const pitch = Math.max(frame.width / frame.columns, frame.height / frame.rows);
  const note =
    `${source} · ${frame.columns} × ${frame.rows} · ${pitch.toFixed(2)} ft/pixel. ` +
    `${accepted}/${labels.length} model centers passed local checks. `;
  if (groups.length < 2)
    return {
      ...results,
      trainedCodes: [],
      trainingPixels: 0,
      summary:
        note + "Too few supported examples for a pixel map. Check the image or mark more examples.",
    };
  const { features, withHeight } = await photoFeatures(frame, rgba, valid, height, signal);
  if (bands) features.push(...bands);
  const predict = await fitForest(features, groups, signal);
  const check = workSlice(signal);
  let proposed = 0;
  for (let row = 0; row < frame.rows; row++) {
    const wait = check();
    if (wait) await wait;
    for (let i = row * frame.columns; i < (row + 1) * frame.columns; i++) {
      if (!valid[i]) continue;
      const code = predict(i, votes);
      if (!code || (mask[i] >= 100 && mask[i] - 100 !== code)) continue;
      codes[i] = code;
      proposed++;
    }
  }
  signal.throwIfAborted();
  fusion.checkImage();
  return {
    ...results,
    trainedCodes: groups.map((g) => g.code),
    trainingPixels: groups.reduce((n, g) => n + g.pixels.length, 0),
    summary:
      note +
      "Local random forest using color, texture" +
      (bands ? ", near infrared and vegetation index" : "") +
      (withHeight ? ", canopy height" : "") +
      ". Suggested cover for " +
      Math.round((proposed * 100) / fusion.total) +
      "% of this study window. No independent accuracy estimate.",
  };
}
