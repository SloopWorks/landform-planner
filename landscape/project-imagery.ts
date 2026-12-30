import { imageryStopped } from "../shared/evidence/imagery-access.ts";
import { originalDays } from "./imagery-credit.ts";
import { originalSatellite } from "./imagery-model.ts";
import { imagerySession } from "./imagery-session.ts";
import { validAerialSample } from "./imagery-sampling.ts";
import { visualOnlyAerial, type Dataset } from "./model.ts";

type Detail = {
  bounds: number[];
  image?: ImageBitmap | HTMLCanvasElement;
  degraded?: boolean;
  contributingDates?: string[];
  deliveredSpacingFt?: number;
  close?(): void;
};
type Provider = {
  request(
    dataset: Dataset,
    options: {
      bounds: number[];
      pixels: number;
      imagery: true;
      elevation: false;
    },
    signal: AbortSignal,
  ): Promise<Detail | null>;
};
const limit = 1024;
const acceptedImages = new WeakMap<Dataset, { source: string; url?: string; refined: boolean }>();
function provider() {
  return (globalThis as { LandformDetail?: Provider }).LandformDetail;
}

// A prepared JPEG can outlive its source while a project stages attachments.
// A new save without an overview can still include the terrain and drawings.
export function guardProjectImage(dataset?: Dataset) {
  const source = dataset?.aerial;
  const session = imagerySession(dataset);
  const clipped = visualOnlyAerial(dataset);
  return () => {
    if (
      dataset?.aerial !== source || visualOnlyAerial(dataset) !== clipped ||
      (source && (session !== imagerySession(dataset) || session?.context.denied || session?.context.signal.aborted))
    )
      throw Error("Map imagery changed. Review it and save again.");
  };
}

// First save closes the live session. Keep exactly the JPEG or omission
// accepted by the server. The authorized original stays local to this tab.
// Clearing its coverage metadata here would invalidate subsequent saves.
export function retainProjectImage(
  dataset: Dataset | undefined,
  image: string | undefined,
  refined: boolean,
  checkImage: () => void,
) {
  if (!dataset?.live || !dataset.aerial) return false;
  try {
    checkImage();
  } catch {
    return false;
  }
  acceptedImages.set(dataset, { source: dataset.aerial, url: image, refined });
  return true;
}

// Called only with the result of parsing a saved project grid. Reopening
// creates a new dataset, but a note edit must not recompress its JPEG.
export function restoreProjectImage(dataset: Dataset) {
  const source = dataset.aerial;
  if (source) acceptedImages.set(dataset, { source, url: source, refined: false });
}

// Match projectDetailFrame's two independent floors. Reconstructing the
// long axis from the rounded short one can discard a valid narrow frame.
function refinementGrid(dataset: Dataset) {
  const { width, height } = dataset;
  const step = Math.max(dataset.detailSource!.imagerySpacing!, width / limit, height / limit);
  const axis = (length: number) => Math.min(limit, Math.floor(length / step + 1e-8));
  const columns = axis(width), rows = axis(height);
  return { columns, rows, pitch: Math.max(width / columns, height / rows) };
}

// A focused crop can never stand in for the entire project. Give the user
// this option only when the full frame can improve on the current overview.
export function canRefine(dataset?: Dataset): boolean {
  const session = imagerySession(dataset);
  if (visualOnlyAerial(dataset) || session?.context.denied || session?.context.signal.aborted) return false;
  if (!session && dataset?.aerial && acceptedImages.get(dataset)?.source === dataset.aerial) return false;
  const native = dataset?.detailSource?.imagerySpacing;
  const overview = dataset?.detailSource?.overviewImagerySpacing;
  if (!dataset?.live || !dataset.aerial || !native || !overview || !(native > 0 && overview > 0) ||
      !Number.isFinite(native) || !Number.isFinite(overview))
    return false;
  const { columns, rows, pitch } = refinementGrid(dataset);
  if (!(pitch < overview * 0.99) || Math.min(columns, rows) < 2) return false;
  if (dataset.aerialType !== "Satellite imagery") return true;
  const needed = new Set(originalDays(dataset));
  if (!needed.size) return false;
  // A full-frame reread cannot reach a finer TIFF level simply by asking
  // for more output pixels. A smaller viewport can still reach that level.
  const original = originalSatellite(dataset);
  const pins = original?.originalContributors;
  if (!original || !pins?.length) return true;
  for (const item of original.observations) {
    if (!item.date || !pins.includes(item.id)) continue;
    const color = item.support?.color;
    const step = color ? Math.max(color.dx, color.dy) : item.colorStep && Math.max(...item.colorStep);
    // Older inspections may omit level metadata. A fresh read must
    // still prove its delivered spacing and all contributing days.
    if (step === undefined || step < overview * .3048 * .99) needed.delete(item.date);
  }
  return !needed.size;
}

function encode(image: HTMLImageElement | ImageBitmap | HTMLCanvasElement, aerial: boolean) {
  const ratio = Math.min(1, 1536 / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * ratio));
  canvas.height = Math.max(1, Math.round(image.height * ratio));
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  // JPEG cannot retain transparency. Opaque black is also possible
  // padding on the live aerial service. Satellite masks use alpha.
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < data.length; i += 4) {
    if (aerial ? !validAerialSample(data, i) : data[i+3] !== 255) return;
  }
  for (const quality of [0.91, 0.82, 0.7]) {
    const url = canvas.toDataURL("image/jpeg", quality);
    if (url.startsWith("data:image/jpeg;base64,/9j/") && url.length <= 2400000) return url;
  }
  return undefined;
}

async function refined(dataset: Dataset, assertCurrent: () => void) {
  const bounds = [0, 0, dataset.width, dataset.height];
  const signal = AbortSignal.timeout(7000);
  const detail = await provider()?.request(
    dataset,
    { bounds: bounds.slice(), pixels: limit, imagery: true, elevation: false },
    signal,
  );
  try {
    assertCurrent();
    signal.throwIfAborted();
    const image = detail?.image;
    if (!image || detail.degraded || !bounds.every((v, i) => v === detail.bounds[i])) return;
    const { width, height } = image;
    const sourcePitch = dataset.detailSource!.imagerySpacing!;
    const { columns, rows, pitch } = refinementGrid(dataset);
    if (
      Math.min(width, height) < 2 ||
      Math.max(width, height) > limit ||
      Math.min(dataset.width / width, dataset.height / height) < sourcePitch - 1e-6 ||
      columns !== width ||
      rows !== height ||
      !(pitch < dataset.detailSource!.overviewImagerySpacing! * 0.99)
    )
      return;
    // The v1 grid stores the original overview shares. Different centers
    // can change proportions, but cannot silently substitute or lose a day.
    if (dataset.aerialType === "Satellite imagery") {
      // A decoded overview can be coarser than the requested output grid.
      // Both must improve on the original before it can be replaced.
      const delivered = detail.deliveredSpacingFt;
      if (
        delivered === undefined || !Number.isFinite(delivered) || delivered <= 0 ||
        delivered < Math.max(pitch, sourcePitch) - 1e-6 ||
        delivered >= dataset.detailSource!.overviewImagerySpacing! * 0.99
      )
        return;
      const expected = new Set(originalDays(dataset));
      const actual = new Set(detail.contributingDates);
      if (!expected.size || expected.size !== actual.size || ![...expected].every(day => actual.has(day)))
        return;
    }
    return encode(image, dataset.aerialType === "Aerial imagery");
  } finally {
    if (detail?.close) detail.close();
    else if (detail?.image && "close" in detail.image) detail.image.close();
  }
}

export async function projectImage(
  dataset?: Dataset,
  requestDetail = false,
  assertCurrent = guardProjectImage(dataset),
) {
  assertCurrent();
  const source = dataset?.aerial;
  if (!source || !dataset) return { image: undefined, refined: false };
  if (visualOnlyAerial(dataset)) return { image: undefined, refined: false };
  const stored = imagerySession(dataset) ? undefined : acceptedImages.get(dataset);
  if (stored?.source === source) return { image: stored.url, refined: stored.refined };
  if (requestDetail && canRefine(dataset)) {
    const image = await refined(dataset, assertCurrent).catch((error) => {
      if (imageryStopped(error)) throw error;
    });
    assertCurrent();
    // An attempted save is provisional. Only onSaved retains this JPEG.
    if (image) return { image, refined: true };
  }
  let image;
  try {
    const photo = new Image();
    photo.crossOrigin = "anonymous";
    photo.src = source;
    await photo.decode();
    assertCurrent();
    image = encode(photo, dataset.aerialType === "Aerial imagery" && source.startsWith("blob:"));
  } catch (error) {
    if (imageryStopped(error)) throw error;
  }
  assertCurrent();
  return { image, refined: false };
}
