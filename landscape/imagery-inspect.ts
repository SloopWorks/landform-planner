import { imagerySource, newBrunswickCredit, ontarioCredit } from "../shared/sources/imagery.ts";
import { classificationLabel } from "../global-terrain.mjs";
import { tileDate } from "./imagery-date.ts";
export { tileDate } from "./imagery-date.ts";
import { matchesWindow, observationDay } from "./imagery-choice.ts";
import type {
  ImageryChoice,
  ImageryObservation,
  ImageryPreference,
} from "./imagery-types.ts";

type Filter = Omit<ImageryPreference, "priority">;
export type Acquisition = { key: string; label: string; preference: Filter };

// Links are static and tied to the exact credit strings shared by the Info,
// Study and map readouts. Never interpolate an upstream URL or study position.
const references = [
  {
    credit: imagerySource("es-ib-2023")?.credit,
    name: "Institut Cartogràfic i Geogràfic de les Illes Balears",
    source: "https://ideib.caib.es/geoserveis/rest/services/imatges/GOIB_Ortofoto_2023_IB/ImageServer/info/iteminfo",
    license: "https://creativecommons.org/licenses/by/4.0/",
    title: "CC BY 4.0",
  },
  {
    credit: imagerySource("dc-2025")?.credit,
    name: "DC GIS",
    source: "https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Ortho2025/MapServer/0/iteminfo",
    license: "https://creativecommons.org/licenses/by/4.0/",
    title: "CC BY 4.0",
  },
  {
    credit: newBrunswickCredit,
    name: "Service New Brunswick",
    source: "https://www.gnb.ca/en/campaign/geonb/data-catalogue/orthoimagery.html",
    license: "https://www.gnb.ca/en/campaign/geonb/open-government-license.html",
    title: "Open Government Licence – New Brunswick",
  },
  {
    credit: ontarioCredit,
    name: "Geospatial Ontario",
    source: "https://data.ontario.ca/dataset/open-ontario-imagery",
    license: "https://www.ontario.ca/page/open-government-licence-ontario",
    title: "Open Government Licence – Ontario",
  },
] as const;

export function imageryReferences(credit: string) {
  return references.filter((ref) => ref.credit && credit.includes(ref.credit));
}

// Keep full publisher acknowledgements in Info. A mosaic may contain
// several records from one delivery, including the original overview.
export function imageryAcknowledgements(ids: string[], original?: string) {
  const notices = new Set<string>();
  for (const id of ids) {
    const key = id === "original" ? original : id.split(":", 1)[0];
    const notice = key && imagerySource(key)?.acknowledgement;
    if (notice) notices.add(notice);
  }
  return [...notices];
}

export function metres(spacing?: number | null) {
  return spacing != null && spacing >= 0 && Number.isFinite(spacing)
    ? Number(spacing.toPrecision(4)) + " m"
    : "unknown";
}

export function flight(item: ImageryObservation) {
  if (item.date && !item.days)
    return item.date + (item.product === "satellite" ? " UTC" : "");
  if (item.days?.labels.length)
    return item.days.labels.length + (item.days.labels.length===1 ? " mapped flight day" : " mapped flight days");
  if (item.recordDate) return tileDate(item.recordDate);
  if (item.start && item.end)
    return item.start + " to " + item.end + " · day unknown";
  return "Date unknown";
}
export function describeObservation(item: ImageryObservation) {
  const accuracy =
    item.checkpoints && item.residualM != null
      ? "Residual " +
        metres(item.residualM) +
        " at " +
        item.checkpoints +
        " independent checks"
      : "Local alignment unknown";
  return [
    item.label ?? item.id,
    flight(item),
    metres(item.native) + " at source",
    metres(item.delivered) + " delivered",
    "resolved detail " + metres(item.resolvedM),
    accuracy,
    item.uncertaintyM != null
      ? "Reported uncertainty " + metres(item.uncertaintyM)
      : "",
    item.season,
    item.product === "aerial"
      ? "Clarity unknown"
      : "20 m scene classification · aerosol unknown",
    item.overview ? "Original overview · pixel quality mask unknown" : "",
    ...(item.issues ?? []),
    item.elapsedMs != null ? Math.round(item.elapsedMs) + " ms" : "",
    item.bytes != null ? Math.ceil(item.bytes / 1024) + " KiB" : "",
    item.credit,
  ]
    .filter(Boolean)
    .join(" · ");
}

// Days, program editions and individual acquisitions are different filters.
// A release spanning several weeks does not acquire an invented exact date.
export function exposureOptions(
  items: readonly ImageryObservation[],
  mappedDays: Iterable<string> = [],
): Acquisition[] {
  const days = new Set<string>();
  const groups = new Map<string, string>();
  const choices: Acquisition[] = [];
  for (const item of items) {
    if (item.blocked || item.registration === "failed") continue;
    if (!item.days && item.date) days.add(item.date);
    for (const d of item.days?.labels ?? []) days.add(d);
    if (item.collection && item.product === "aerial")
      groups.set(item.collection, (item.label ?? item.collection) +
        (item.recordDate ? " · " + tileDate(item.recordDate) : ""));
    choices.push({
      key: "item:" + item.id,
      label: (item.label ?? "Image") + " · " + flight(item) + " · " + item.id,
      preference: { acquisition: item.id },
    });
  }
  return [
    ...[...new Set([...days, ...mappedDays])]
      .sort()
      .reverse()
      .map((date) => ({
        key: date, label: days.has(date) ? date : date + " · mapped flight, check on zoom", preference: { date },
      })),
    ...[...groups]
      .sort()
      .map(([collection, label]) => ({
        key: "group:" + collection,
        label: label + " · all loaded tiles",
        preference: { collection },
      })),
    ...choices.sort((a, b) => a.label.localeCompare(b.label)),
  ];
}
// When every image leaves a gap, explain one matching mask. Acquisition
// order is independent of the order in which we scheduled the reads.
export function gapOrder(a: ImageryObservation, b: ImageryObservation) {
  return (b.date ?? "").localeCompare(a.date ?? "") || a.id.localeCompare(b.id);
}

export function gapMask(item: ImageryObservation, size: number, preference: ImageryPreference) {
  if (item.product === "satellite" && item.date && !item.days &&
      item.classes?.length === size && !item.sceneSignal?.aborted && matchesWindow(item, preference))
    return item.classes;
  return undefined;
}

export function gapLabel(item: ImageryObservation, code: number) {
  return "No clear sample · " + flight(item) + " · " + classificationLabel(code) + " · " + item.id;
}

export function imageryProbe(
  items: readonly ImageryObservation[],
  choice: ImageryChoice,
  index: number,
  filter?: Filter,
) {
  if (index < 0 || index >= choice.source.length) return "Outside the image.";
  const item = items[choice.source[index]];
  if (!item) {
    const preference: ImageryPreference = { priority: "detail", ...filter };
    for (const candidate of [...items].sort(gapOrder)) {
      const code = gapMask(candidate, choice.source.length, preference)?.[index];
      if (code !== undefined && code !== 255) return gapLabel(candidate, code);
    }
    return "No eligible sample here.";
  }
  return observationProbe(item, index, !!choice.fallback[index]);
}

// A flight map can leave a center undated even when the tile has a known year.
export function tileYear(item: ImageryObservation) {
  if (!item.days || item.product !== "aerial") return;
  const year = item.start?.match(/^(\d{4})-01-01$/)?.[1];
  return year && item.end === year + "-12-31" ? year : undefined;
}

export function unknownExposure(year?: string) {
  return (year ? year + " tile year · " : "") + "Exposure day unknown";
}

export function observationProbe(item: ImageryObservation, index: number, fallback: boolean) {
  const day = observationDay(item, index);
  const date = day
    ? day + (item.product === "satellite" ? " UTC" : "")
    : item.days
      ? unknownExposure(tileYear(item))
      : flight(item);
  const mask = item.classes
    ? classificationLabel(item.classes[index])
    : "Clarity unknown";
  return [
    item.label,
    date,
    item.id,
    mask,
    fallback
      ? item.overview ? "Overview fallback" : "Fallback"
      : item.overview
        ? "Overview pixel"
        : "",
    metres(item.native) + " at source",
    metres(item.delivered) + " delivered",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function composePixels(
  items: readonly ImageryObservation[],
  choice: ImageryChoice,
) {
  const pixels = new Uint8ClampedArray(choice.source.length * 4);
  const packed = new Uint32Array(pixels.buffer);
  const sources = items.map((item) =>
    item.rgba.byteOffset % 4 === 0
      ? new Uint32Array(
          item.rgba.buffer,
          item.rgba.byteOffset,
          item.rgba.length / 4,
        )
      : new Uint32Array(item.rgba.slice().buffer),
  );
  for (let i = 0; i < packed.length; i++) {
    const id = choice.source[i];
    if (id !== 255) packed[i] = sources[id][i];
  }
  return pixels;
}

export function paintedImage(
  items: readonly ImageryObservation[],
  choice: ImageryChoice,
  columns: number,
  rows: number,
) {
  const canvas = document.createElement("canvas");
  canvas.width = columns;
  canvas.height = rows;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Image drawing is unavailable.");
  ctx.putImageData(
    new ImageData(composePixels(items, choice), columns, rows),
    0,
    0,
  );
  return canvas;
}
