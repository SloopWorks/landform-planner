import { imageryStopped } from "../shared/evidence/imagery-access.ts";
import { imagerySession, type ImagerySession } from "./imagery-session.ts";
import type { Dataset } from "./model.ts";

type Detail = {
  bounds: number[];
  image?: ImageBitmap | HTMLCanvasElement;
  degraded?: boolean;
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
const cache = new WeakMap<Dataset | ImagerySession, { source: string; url: string; refined: boolean }>();
function provider() {
  return (globalThis as { LandformDetail?: Provider }).LandformDetail;
}

// A prepared JPEG can outlive its source while a project stages attachments.
// A new save without an overview can still include the terrain and drawings.
export function guardProjectImage(dataset?: Dataset) {
  const source = dataset?.aerial;
  const session = imagerySession(dataset);
  return () => {
    if (
      dataset?.aerial !== source ||
      (source && (session !== imagerySession(dataset) || session?.context.denied || session?.context.signal.aborted))
    )
      throw Error("Map imagery changed. Review it and save again.");
  };
}

// First save closes the live session. Keep exactly the JPEG accepted by the
// server for subsequent saves, provided its original grant still holds.
export function retainProjectImage(
  dataset: Dataset | undefined,
  image: string | undefined,
  refined: boolean,
  checkImage: () => void,
) {
  if (!dataset?.live || !dataset.aerial || !image) return false;
  try {
    checkImage();
  } catch {
    return false;
  }
  cache.set(dataset, { source: dataset.aerial, url: image, refined });
  return true;
}

// A focused crop can never stand in for the entire project. Give the user
// this option only when the full frame can improve on the current overview.
export function canRefine(dataset?: Dataset): boolean {
  const session = imagerySession(dataset);
  if (session?.context.denied || session?.context.signal.aborted) return false;
  if (dataset?.aerial && cache.get(session ?? dataset)?.source === dataset.aerial) return false;
  const native = dataset?.detailSource?.imagerySpacing;
  const overview = dataset?.detailSource?.overviewImagerySpacing;
  if (!dataset?.live || !dataset.aerial || !native || !overview || !(native > 0 && overview > 0))
    return false;
  const spacing = Math.max(native, dataset.width / limit, dataset.height / limit);
  return spacing < overview * 0.99 && Math.min(dataset.width, dataset.height) >= spacing * 2;
}

function encode(image: HTMLImageElement | ImageBitmap | HTMLCanvasElement, checkAlpha: boolean) {
  const ratio = Math.min(1, 1536 / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * ratio));
  canvas.height = Math.max(1, Math.round(image.height * ratio));
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  // A JPEG cannot retain the provider's gap mask. Keep the existing overview
  // rather than flatten a partly transparent replacement into black patches.
  if (checkAlpha) {
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return;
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
    const pitch = Math.max(dataset.width / width, dataset.height / height);
    if (
      Math.min(width, height) < 2 ||
      Math.max(width, height) > limit ||
      Math.min(dataset.width / width, dataset.height / height) < sourcePitch - 1e-6 ||
      Math.abs(dataset.width / pitch - width) > 1 ||
      Math.abs(dataset.height / pitch - height) > 1 ||
      !(pitch < dataset.detailSource!.overviewImagerySpacing! * 0.99)
    )
      return;
    return encode(image, true);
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
  const owner = imagerySession(dataset) ?? dataset;
  const stored = cache.get(owner);
  if (stored?.source === source) return { image: stored.url, refined: stored.refined };
  if (requestDetail && canRefine(dataset)) {
    const image = await refined(dataset, assertCurrent).catch((error) => {
      if (imageryStopped(error)) throw error;
    });
    assertCurrent();
    if (image) {
      cache.set(owner, { source, url: image, refined: true });
      return { image, refined: true };
    }
  }
  let image;
  try {
    const photo = new Image();
    photo.crossOrigin = "anonymous";
    photo.src = source;
    await photo.decode();
    assertCurrent();
    image = encode(photo, false);
  } catch (error) {
    if (imageryStopped(error)) throw error;
  }
  assertCurrent();
  return { image, refined: false };
}
