import { imageryStopped } from "../shared/evidence/imagery-access.ts";
import { originalCredit, sentinelCredit, validSentinelDay } from "./imagery-credit.ts";
import { overviewDate } from "./imagery-date.ts";
import { modelExclusionSignal, originalSatellite, satelliteLimit } from "./imagery-model.ts";
import { surveyDataset } from "./grade.ts";
import { overview } from "./inference.ts";
import type { Dataset, Site } from "./model.ts";
import { analysisPhoto, type Multispectral } from "./spectral.ts";
import { guardModelImage, imagerySources, maxSide, windowArea } from "./imagery-regions.ts";
import type { Frame } from "./inference-labels.ts";
import type { XY } from "./types.ts";

type Area = ReturnType<typeof windowArea>;
type Aerial = Dataset & {
  aerialType?: string;
  aerialDate?: string;
  aerialNativeSpacing?: number; // metres
};
type Detail = {
  bounds: number[];
  image?: HTMLCanvasElement | ImageBitmap;
  contributingDates?: string[];
  deliveredSpacingFt?: number;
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
  checkImage: (current?: Site) => void;
  frame: Frame;
  rgba: Uint8ClampedArray;
  bands?: Float32Array<ArrayBuffer>[];
  source: string;
  credit?: string;
}

// The packaged example never requests live imagery, including when opened
// online. Keep a focused window on the embedded image's own pixel edges.
function embeddedCrop(photo: Multispectral, area: Area): Multispectral {
  if (photo.columns > maxSide || photo.rows > maxSide || photo.rgbn.length !== photo.columns * photo.rows * 4)
    throw new Error("The embedded image does not match this study.");
  const dx = photo.width / photo.columns,
    dy = photo.height / photo.rows;
  const x = Math.max(0, Math.ceil((area.left - photo.left) / dx - 1e-8));
  const y = Math.max(0, Math.ceil((area.top - photo.top) / dy - 1e-8));
  const columns = Math.min(photo.columns, Math.floor((area.left + area.width - photo.left) / dx + 1e-8)) - x;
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
  checkImage: () => void,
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
    checkImage();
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
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(detail.image, 0, 0);
    const days = detail.contributingDates;
    const dates = dataset.aerialType === "Satellite imagery" && days?.length && days.every(validSentinelDay)
      ? [...new Set(days)].sort() : undefined;
    const native = detail.deliveredSpacingFt != null && detail.deliveredSpacingFt <= pitch + 1e-6;
    return { frame: { ...area, columns, rows }, rgba: ctx.getImageData(0, 0, columns, rows).data, dates, native };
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
  const checkOriginal = guardModelImage(site, { acquiringDetail: true });
  checkOriginal();
  const host = globalThis as unknown as Host;
  if (surveyDataset(dataset) === host.LandformTransou || embedded) {
    if (!photo || dataset.crs !== "EPSG:6543" || !dataset.extent)
      throw new Error("Four-band analysis imagery is unavailable for this study.");
    const area = windowArea(site, focus, 0.5);
    return {
      ...analysisPhoto(embeddedCrop(photo, area)),
      checkImage: checkOriginal,
      source: "NC OneMap · 2026 · flight day unknown · embedded four-band overview · uncalibrated greenness",
    };
  }
  // Use registered live studies only. Never render arbitrary reference tiles.
  const { display } = imagerySources(site);
  if (
    !display ||
    !(dataset.aerial.startsWith("data:image/") || dataset.aerial.startsWith("blob:" + location.origin + "/"))
  )
    throw new Error("Use the planner’s registered NAIP or Sentinel imagery.");
  const detail = dataset.detailSource,
    native = detail?.imagerySpacing ?? (dataset.aerialNativeSpacing ?? Infinity) / 0.3048;
  const area = windowArea(site, focus, native);
  const source = display.label;
  const date = dataset.aerialDate ? " · " + overviewDate(dataset) : "";
  if (
    host.LandformDetail &&
    detail?.imagerySpacing &&
    detail.overviewImagerySpacing &&
    Math.max(area.width, area.height) / maxSide < 0.99 * detail.overviewImagerySpacing
  ) {
    const exclusions = modelExclusionSignal(originalSatellite(dataset));
    const result = await liveDetail(dataset, area, host.LandformDetail, signal, checkOriginal).catch((error) => {
      // A provider outage can leave the registered overview usable. A
      // refusal invalidates this request even if its blob still decodes.
      if (imageryStopped(error)) throw error;
      return null;
    });
    signal.throwIfAborted();
    checkOriginal();
    // A native read already excludes the gaps it just discovered. If a
    // coarser crop raced a new exclusion, resample the updated mask below.
    if (result && (result.native || !exclusions?.aborted)) {
      const { dates, frame, rgba } = result;
      const when = dates ? " · " + dates[0] + (dates.length > 1 ? " to " + dates.at(-1) : "") + " UTC" : date;
      const credit = dates ? sentinelCredit(dates) : originalCredit(dataset);
      return { frame, rgba, checkImage: guardModelImage(site), source: source + " · detail" + when, credit };
    }
  }
  const checkImage = guardModelImage(site);
  const fallback = await overview(site, signal, area, maxSide);
  signal.throwIfAborted();
  checkImage();
  const limit = satelliteLimit(dataset);
  return { ...fallback, checkImage, source: source + " · overview" + date + (limit ? " · " + limit : ""),
    credit: originalCredit(dataset) };
}
