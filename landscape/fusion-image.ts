import { fromArrayBuffer } from "geotiff";
import { boundedRasterWindow } from "../global-terrain.mjs";
import { surveyDataset } from "./grade.ts";
import { overview } from "./inference.ts";
import { bounds, inRing, type Dataset, type Site } from "./model.ts";
import { analysisPhoto, type Multispectral } from "./spectral.ts";
import { analysisServer, ncWindow } from "./nc-imagery.ts";
import type { Frame } from "./inference-labels.ts";
import type { XY } from "./types.ts";

const maxSide = 1024;
type Area = ReturnType<typeof bounds>;
type Aerial = Dataset & {
  aerialType?: string;
  aerialDate?: string;
  aerialNativeSpacing?: number; // metres
  detailSource?: { imagerySpacing?: number | null; overviewImagerySpacing?: number | null }; // feet
};
type Detail = {
  bounds: number[];
  image?: HTMLCanvasElement | ImageBitmap;
  close?(): void;
};
interface Host {
  LandformTransou?: Dataset;
  LandformDetail?: {
    request(
      dataset: Dataset,
      options: { bounds: number[]; pixels: number; imagery: true; elevation: false },
      signal: AbortSignal,
    ): Promise<Detail | null>;
  };
}
export interface Photo {
  frame: Frame;
  rgba: Uint8ClampedArray;
  bands?: Float32Array<ArrayBuffer>[];
  source: string;
}

// Clip the native-resolution window at the study bounds. The actual outline,
// including concavities, is scan-converted before any pixels leave the browser.
function windowArea(site: Site, focus: XY | undefined, spacing: number): Area {
  const area = bounds(site.boundary);
  if (
    ![area.left, area.top, area.width, area.height].every(Number.isFinite) ||
    area.width <= 0 ||
    area.height <= 0 ||
    area.left < 0 ||
    area.top < 0 ||
    area.left + area.width > site.dataset!.width ||
    area.top + area.height > site.dataset!.height
  )
    throw new Error("The outline falls outside the registered image.");
  if (!focus) return area;
  if (!inRing(focus, site.boundary)) throw new Error("Place the probe inside the study first.");
  const width = Math.min(area.width, spacing * maxSide);
  const height = Math.min(area.height, spacing * maxSide);
  const left = Math.max(area.left, Math.min(focus[0] - width / 2, area.left + area.width - width));
  const top = Math.max(area.top, Math.min(focus[1] - height / 2, area.top + area.height - height));
  return { left, top, width, height };
}

// NC OneMap's display JPEGs are for visual reference only. Use the analysis
// service with the four bands and acquisition IDs recorded in assets/credits.json.
async function northCarolina(
  frame: Frame,
  box: number[],
  signal: AbortSignal,
  sr = 6543,
  lockRasterIds = [696441, 697540],
): Promise<Multispectral | null> {
  const { columns, rows } = frame;
  const query = new URLSearchParams({
    bbox: box.join(","),
    bboxSR: String(sr),
    imageSR: String(sr),
    size: columns + "," + rows,
    format: "tiff",
    f: "image",
    adjustAspectRatio: "false",
    interpolation: "RSP_NearestNeighbor",
    mosaicRule: JSON.stringify({
      mosaicMethod: "esriMosaicLockRaster",
      lockRasterIds,
    }),
    bandIds: "0,1,2,3",
    compression: "LZ77",
    renderingRule: JSON.stringify({ rasterFunction: "None" }),
  });
  const response = await fetch(analysisServer + "/exportImage?" + query, {
    signal,
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
  });
  const limit = 5 * 1024 * 1024;
  if (
    !response.ok ||
    !response.body ||
    !response.headers.get("content-type")?.startsWith("image/tiff") ||
    Number(response.headers.get("content-length")) > limit
  ) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader(),
    bytes = new Uint8Array(limit);
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > limit) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, size);
    size += value.byteLength;
  }
  signal.throwIfAborted();
  const image = await (await fromArrayBuffer(bytes.buffer.slice(0, size))).getImage();
  const keys = image.getGeoKeys();
  const [dx, dy] = image.getResolution();
  if (
    keys?.ProjectedCSTypeGeoKey !== sr ||
    keys.GTRasterTypeGeoKey !== 1 ||
    !(dx > 0 && dy < 0) ||
    image.fileDirectory.getValue("ModelTransformation") ||
    !image.getBoundingBox().every((v, i) => Math.abs(v - box[i]) < 0.001) ||
    image.getWidth() !== columns ||
    image.getHeight() !== rows ||
    image.getSamplesPerPixel() !== 4 ||
    image.getBytesPerPixel() !== 4 ||
    !boundedRasterWindow(image, [0, 0, columns, rows])
  )
    return null;
  const rgbn = await image.readRasters({ interleave: true, signal });
  signal.throwIfAborted();
  if (!(rgbn instanceof Uint8Array) || rgbn.length !== columns * rows * 4) return null;
  const missing = image.getGDALNoData();
  if (missing !== null) {
    for (let i = 0; i < rgbn.length; i += 4) {
      if (
        rgbn[i] === missing &&
        rgbn[i + 1] === missing &&
        rgbn[i + 2] === missing &&
        rgbn[i + 3] === missing
      )
        rgbn.fill(0, i, i + 4);
    }
  }
  return { ...frame, rgbn };
}

async function liveNorthCarolina(site: Site, focus: XY | undefined, signal: AbortSignal) {
  const area = windowArea(site, focus, 0.5);
  const step = Math.max(0.5, area.width / maxSide, area.height / maxSide);
  const frame = {
    ...area,
    columns: Math.floor(area.width / step),
    rows: Math.floor(area.height / step),
  };
  const pin = await ncWindow(site, frame, signal);
  if (!pin) return null;
  const photo = await northCarolina(frame, pin.box, signal, pin.sr, pin.ids);
  if (!photo) return null;
  // Require coverage across the whole window. The provider uses positive
  // digital numbers. A missing red/NIR pair would leave the index undefined.
  for (let i = 0; i < photo.rgbn.length; i += 4) {
    if (!photo.rgbn[i] && !photo.rgbn[i + 3]) return null;
  }
  return { ...analysisPhoto(photo), source: pin.source };
}

// If the analysis service is down, crop the embedded bands on their own pixel
// edges. In particular, a focused run must not silently send the full study.
function embeddedCrop(photo: Multispectral, area: Area): Multispectral {
  if (
    photo.columns > maxSide ||
    photo.rows > maxSide ||
    photo.rgbn.length !== photo.columns * photo.rows * 4
  )
    throw new Error("The embedded image does not match this study.");
  const dx = photo.width / photo.columns,
    dy = photo.height / photo.rows;
  const x = Math.max(0, Math.ceil((area.left - photo.left) / dx - 1e-8));
  const y = Math.max(0, Math.ceil((area.top - photo.top) / dy - 1e-8));
  const columns =
    Math.min(photo.columns, Math.floor((area.left + area.width - photo.left) / dx + 1e-8)) - x;
  const rows = Math.min(photo.rows, Math.floor((area.top + area.height - photo.top) / dy + 1e-8)) - y;
  if (Math.min(columns, rows) < 8) throw new Error("Too few embedded pixels at this location.");
  const rgbn = new Uint8Array(columns * rows * 4);
  for (let j = 0; j < rows; j++) {
    const start = ((y + j) * photo.columns + x) * 4;
    rgbn.set(photo.rgbn.subarray(start, start + columns * 4), j * columns * 4);
  }
  return {
    left: photo.left + x * dx,
    top: photo.top + y * dy,
    width: columns * dx,
    height: rows * dy,
    columns,
    rows,
    rgbn,
  };
}

async function liveDetail(
  dataset: Aerial,
  area: Area,
  provider: NonNullable<Host["LandformDetail"]>,
  signal: AbortSignal,
) {
  const { left, top, width, height } = area;
  const requested = [left, top, left + width, top + height];
  const detail = await provider.request(
    dataset,
    {
      bounds: requested,
      pixels: maxSide,
      imagery: true,
      elevation: false,
    },
    signal,
  );
  try {
    signal.throwIfAborted();
    if (!detail?.image || !requested.every((v, i) => detail.bounds[i] === v)) return null;
    const { width: columns, height: rows } = detail.image;
    const pitch = dataset.detailSource!.imagerySpacing!;
    if (
      Math.min(columns, rows) < 8 ||
      Math.max(columns, rows) > maxSide ||
      Math.min(width / columns, height / rows) < pitch - 1e-6
    )
      return null;
    const canvas = document.createElement("canvas");
    canvas.width = columns;
    canvas.height = rows;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(detail.image, 0, 0);
    return { frame: { ...area, columns, rows }, rgba: ctx.getImageData(0, 0, columns, rows).data };
  } finally {
    detail?.close?.();
  }
}

export async function fusionPhoto(
  site: Site,
  photo: Multispectral | undefined,
  signal: AbortSignal,
  focus?: XY,
  embedded = false,
): Promise<Photo> {
  signal.throwIfAborted();
  const dataset = site.dataset as Aerial | undefined;
  if (!dataset?.aerial || dataset.localImport)
    throw new Error("Load a study with registered aerial imagery.");
  const host = globalThis as unknown as Host;
  if (surveyDataset(dataset) === host.LandformTransou || embedded) {
    if (!photo || dataset.crs !== "EPSG:6543" || !dataset.extent)
      throw new Error("Four-band analysis imagery is unavailable for this study.");
    const area = windowArea(site, focus, 0.5);
    const spacing = Math.max(0.5, area.width / maxSide, area.height / maxSide);
    const columns = Math.floor(area.width / spacing),
      rows = Math.floor(area.height / spacing);
    const source = "NC OneMap · 28 Feb 2026";
    if (!embedded && location.protocol !== "file:" && Math.min(columns, rows) >= 8) {
      const west = dataset.extent[0] + area.left,
        north = dataset.extent[3] - area.top;
      const detail = await northCarolina(
        { ...area, columns, rows },
        [west, north - area.height, west + area.width, north],
        AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      ).catch(() => null);
      signal.throwIfAborted();
      if (detail) return { ...analysisPhoto(detail), source: source + " · four-band detail" };
    }
    return {
      ...analysisPhoto(embeddedCrop(photo, area)),
      source: source + " · embedded four-band overview",
    };
  }
  // Use registered live studies only. Never render arbitrary reference tiles.
  const satellite = dataset.aerialType === "Satellite imagery";
  if (
    !dataset.live ||
    !(satellite || dataset.aerialType === "Aerial imagery") ||
    !(
      dataset.aerial.startsWith("data:image/") || dataset.aerial.startsWith("blob:" + location.origin + "/")
    )
  )
    throw new Error("Use the planner’s registered NAIP or Sentinel imagery.");
  if (location.protocol !== "file:" && dataset.referenceFrame) {
    const nc = await liveNorthCarolina(
      site,
      focus,
      AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    ).catch(() => null);
    signal.throwIfAborted();
    if (nc) return nc;
  }
  const detail = dataset.detailSource,
    native = detail?.imagerySpacing ?? (dataset.aerialNativeSpacing ?? Infinity) / 0.3048;
  const area = windowArea(site, focus, native);
  const source = satellite ? "Copernicus Sentinel-2" : "USDA NAIP";
  const date = dataset.aerialDate ? " · " + dataset.aerialDate : "";
  if (
    host.LandformDetail &&
    detail?.imagerySpacing &&
    detail.overviewImagerySpacing &&
    Math.max(area.width, area.height) / maxSide < 0.99 * detail.overviewImagerySpacing
  ) {
    const result = await liveDetail(dataset, area, host.LandformDetail, signal).catch(() => null);
    signal.throwIfAborted();
    if (result) return { ...result, source: source + " · detail" + date };
  }
  return { ...(await overview(site, signal, area, maxSide)), source: source + " · overview" + date };
}
