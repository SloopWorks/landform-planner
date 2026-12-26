import type { Dataset } from "./model.ts";

type StudyImage = Dataset & {
  detailSource?: {
    imagerySpacing?: number | null;
    overviewImagerySpacing?: number | null;
  };
};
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
const cache = new WeakMap<Dataset, { source: string; url: string }>();
function provider() {
  return (globalThis as { LandformDetail?: Provider }).LandformDetail;
}

// A focused crop can never stand in for the entire project. Give the user
// this option only when the full frame can improve on the current overview.
export function canRefine(dataset?: StudyImage): boolean {
  if (dataset?.aerial && cache.get(dataset)?.source === dataset.aerial) return false;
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
}

async function refined(dataset: StudyImage, source: string) {
  const bounds = [0, 0, dataset.width, dataset.height];
  const signal = AbortSignal.timeout(7000);
  const detail = await provider()?.request(
    dataset,
    { bounds: bounds.slice(), pixels: limit, imagery: true, elevation: false },
    signal,
  );
  if (!detail) return;
  try {
    signal.throwIfAborted();
    const image = detail.image;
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
    const url = encode(image, true);
    if (url) cache.set(dataset, { source, url });
    return url;
  } finally {
    detail.close?.();
  }
}

export async function projectImage(dataset?: StudyImage, requestDetail = false) {
  const source = dataset?.aerial;
  if (!source || !dataset) return { image: undefined, refined: false };
  const stored = cache.get(dataset);
  if (stored?.source === source) return { image: stored.url, refined: true };
  if (requestDetail && canRefine(dataset)) {
    const image = await refined(dataset, source).catch(() => undefined);
    if (image) return { image, refined: true };
  }
  try {
    const photo = new Image();
    photo.crossOrigin = "anonymous";
    photo.src = source;
    await photo.decode();
    return { image: encode(photo, false), refined: false };
  } catch {
    return { image: undefined, refined: false };
  }
}
