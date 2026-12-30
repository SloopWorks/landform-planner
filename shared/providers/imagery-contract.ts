import { z } from "zod";
import { imagerySource, type ImageryDelivery } from "../sources/imagery.ts";
import {
  coversImageryRegion,
  intersectsImagery,
  type ImageryFrame,
} from "../evidence/imagery-grid.ts";

const fields = [
  "epsg",
  "west",
  "south",
  "east",
  "north",
  "columns",
  "rows",
] as const;
const frameSchema = z.strictObject({
  epsg: z.int().min(32601).max(32660),
  west: z.number().min(0),
  south: z.number().min(0),
  east: z.number().max(1_000_000),
  north: z.number().max(10_000_000),
  columns: z.int().min(2).max(1024),
  rows: z.int().min(2).max(1024),
});
const point = z.tuple([
  z.number().min(-200_000).max(1_200_000),
  z.number().min(-100_000).max(10_100_000),
]);
const ring = z
  .array(point)
  .min(4)
  .max(2048)
  .refine((a) => a[0][0] === a.at(-1)![0] && a[0][1] === a.at(-1)![1]);
const rings = z.array(ring).min(1).max(32);
const identity = z.strictObject({
  id: z.int().positive().max(2147483647),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
});
const item = identity.extend({
  native: z.number().min(0.05).max(10),
  date: z.iso.date().nullable(),
  year: z.int().min(1990).max(2100).nullable(),
  rings,
});
const catalog = z.strictObject({
  version: z.literal(1),
  delivery: z.string().max(40),
  frame: frameSchema,
  items: z.array(item).max(12),
  exposures: z.array(z.strictObject({ date: z.iso.date(), rings })).max(64),
  limited: z.boolean(),
});

export type ImageryItem = z.infer<typeof item>;
export type ImageryCatalog = z.infer<typeof catalog>;
export type ImageryPin = z.infer<typeof identity>;
export type { ImageryFrame };

// Some catalogs carry the native spacing per tile. Their request floor is
// a service limit and cannot establish the resolution of a returned image.
export function minimumRequestSpacingM(source: ImageryDelivery) {
  return source.native ??
    (source.id === "fpac-naip" ? 0.3 : source.region === "in" ? 0.0762 : 0.15);
}

export function validImageryFrame(
  source: ImageryDelivery,
  frame: ImageryFrame,
) {
  if (!frameSchema.safeParse(frame).success) return false;
  const { west, south, east, north, columns, rows } = frame;
  const width = east - west,
    height = north - south;
  const floor = minimumRequestSpacingM(source);
  const max = source.operation === "analysis" ? 3657.6 : 100_000;
  return (
    Math.min(width / columns, height / rows) >= floor - 0.000001 &&
    Math.max(width, height) <= max &&
    Math.max(width / columns, height / rows) <= 1000 &&
    coversImageryRegion(source.region, frame)
  );
}

// Only a positive service-local ID and the source record's fingerprint
// go back over the wire. A catalog is never authorization to use a pin.
export function imagePins(items: readonly ImageryPin[]) {
  if (
    !items.length ||
    items.length > 12 ||
    new Set(items.map((item) => item.id)).size !== items.length
  )
    throw Error("Invalid image pins.");
  return items
    .map(({ id, revision }) => {
      identity.parse({ id, revision });
      return id + "." + revision;
    })
    .join(",");
}
export function parseImagePins(value: string): ImageryPin[] | undefined {
  if (!value || value.length > 920) return;
  const pins: ImageryPin[] = [];
  for (const pair of value.split(",")) {
    const match = /^([1-9]\d{0,9})\.([a-f0-9]{64})$/.exec(pair);
    if (
      !match ||
      +match[1] > 2147483647 ||
      pins.some((p) => p.id === +match[1]) ||
      pins.length >= 12
    )
      return;
    pins.push({ id: +match[1], revision: match[2] });
  }
  return pins;
}
export function parseImageryRequest(url: URL) {
  const match = /^\/api\/imagery\/([a-z0-9-]{1,40})\/(catalog|image)$/.exec(
    url.pathname,
  );
  const delivery = match && imagerySource(match[1]);
  if (!delivery) return;
  const params = url.searchParams;
  const read = match[2] === "image";
  if (params.get("v") !== "1" || params.size !== fields.length + (read ? 2 : 1))
    return;
  const entries = fields.map((k) => [k, params.get(k)]);
  if (!entries.every(([, v]) => v && /^\d{1,8}(?:\.\d{1,15})?$/.test(v)))
    return;
  const frame = Object.fromEntries(
    entries.map(([k, v]) => [k, Number(v)]),
  ) as ImageryFrame;
  if (!validImageryFrame(delivery, frame)) return;
  const pins = params.get("pins") ?? undefined;
  if (read) {
    const parsed = pins && parseImagePins(pins);
    if (!parsed || (delivery.operation !== "analysis" && parsed.length !== 1))
      return;
  }
  return { delivery, frame, pins };
}

export function imageryPath(
  id: string,
  frame: ImageryFrame,
  items?: readonly ImageryPin[],
) {
  const params = new URLSearchParams({ v: "1" });
  for (const k of fields) params.set(k, String(frame[k]));
  if (items) params.set("pins", imagePins(items));
  const path =
    "/api/imagery/" + id + (items ? "/image?" : "/catalog?") + params;
  if (
    !/^[a-z0-9-]+$/.test(id) ||
    !parseImageryRequest(new URL(path, "https://planner.invalid"))
  )
    throw Error("Image window unavailable for this delivery.");
  return path;
}

function withinRelease(source: ImageryDelivery, date: string) {
  return (
    date <= new Date().toISOString().slice(0, 10) &&
    (!source.start || date >= source.start) &&
    (!source.end || date <= source.end)
  );
}

// Reject changes to the reference, product and source support even on
// successful same-origin responses. Never infer a day from the release year.
export function readImageryCatalog(
  raw: unknown,
  id: string,
  frame: ImageryFrame,
): ImageryCatalog {
  const value = catalog.parse(raw);
  const d = imagerySource(id);
  if (
    !d ||
    value.delivery !== d.id ||
    !validImageryFrame(d, value.frame) ||
    fields.some((k) => value.frame[k] !== frame[k]) ||
    new Set(value.items.map((i) => i.id)).size !== value.items.length ||
    (d.region !== "nc" && value.exposures.length)
  )
    throw Error("Unexpected imagery catalog.");
  let vertices = 0;
  for (const entry of [...value.items, ...value.exposures]) {
    vertices += entry.rings.reduce((n, r) => n + r.length, 0);
    if (
      vertices > 12000 ||
      !intersectsImagery(frame, entry.rings) ||
      (entry.date && !withinRelease(d, entry.date))
    )
      throw Error("Invalid image extent or date.");
    if ("native" in entry) {
      const { date, year, native } = entry;
      if (
        (d.native !== null && native !== d.native) ||
        (d.product === "usda-naip" &&
          (native < (d.id === "fpac-naip" ? 0.3 : 0.15) || !date)) ||
        (d.region === "in" &&
          (!year ||
            ![2022, 2023, 2024, 2026].includes(year) ||
            (year === 2026 && native !== 0.0762) ||
            ![0.0762, 0.1524].includes(native))) ||
        ((d.region === "nc" || d.product === "geonb-ortho") && year === null) ||
        (date && +date.slice(0, 4) !== year) ||
        (d.start &&
          d.end &&
          (d.start === d.end ? date !== d.start : date !== null)) ||
        (year !== null &&
          (year > new Date().getUTCFullYear() ||
            (d.start && year < +d.start.slice(0, 4)) ||
            (d.end && year > +d.end.slice(0, 4))))
      )
        throw Error("Unexpected image support or release.");
    } else if (!value.items.some((i) => i.year === +entry.date.slice(0, 4)))
      throw Error("Unexpected exposure year.");
  }
  return value;
}

// A v1 body can only say that some part of the catalog is incomplete.
// New NC responses distinguish the tile cap from each missing flight map.
// A year with a complete, empty response can still withdraw an earlier day.
export function readImageryLimits(header: string | null, catalog: ImageryCatalog) {
  if (header === null) return;
  const source = imagerySource(catalog.delivery);
  const fail = () => { throw Error("Unexpected imagery limits."); };
  if (!catalog.limited || source?.region !== "nc" || source.operation !== "display" ||
      !header || header.length > 25) fail();
  const tokens = header.split(",");
  const tiles = tokens[0] === "tiles";
  if (tiles) {
    if (catalog.items.length !== 12) fail();
    tokens.shift();
  }
  const missing = new Set<number>();
  let previous = 0;
  for (const token of tokens) {
    const year = Number(token);
    if (!/^\d{4}$/.test(token) || year <= previous ||
        !catalog.items.some(item => item.year === year) ||
        catalog.exposures.some(entry => entry.date.startsWith(token))) fail();
    missing.add(year);
    previous = year;
  }
  return { tiles, missing };
}

// A capped list can omit a previously saved pin. Only a separately verified
// contradiction can withdraw it. Older Workers supply no such evidence.
export function readImageryConflicts(header: string | null, catalog: ImageryCatalog) {
  if (header === null) return;
  const fail = () => { throw Error("Unexpected imagery conflicts."); };
  if (catalog.delivery !== "in-current" || !header || header.length > 549 ||
      (catalog.limited && catalog.items.length !== 12)) fail();
  const tokens = header.split(",");
  // At least one eligible item was omitted if this catalog hit the cap.
  if (tokens.length + catalog.items.length + Number(catalog.limited) > 50) fail();
  const conflicts = new Set<number>();
  let previous = 0;
  for (const token of tokens) {
    const id = Number(token);
    if (!/^[1-9]\d{0,9}$/.test(token) || id > 2147483647 || id <= previous ||
        catalog.items.some(item => item.id === id)) fail();
    conflicts.add(id);
    previous = id;
  }
  return conflicts;
}
