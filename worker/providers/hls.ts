import { z } from "zod";
import clipping, { type MultiPolygon, type Ring } from "polygon-clipping";
import proj4 from "proj4";
import { sceneInfo } from "../../shared/evidence/hls.ts";
import {
  hlsBands, hlsLevels, hlsOrigin, hlsProof, hlsSide, hlsSoftwareField, hlsSoftwareLimit, hlsToken,
  type HlsProcessing, type HlsProof,
} from "../../shared/evidence/hls-grid.ts";

export const hlsUtc = z.iso.datetime().refine((d) => Date.parse(d) <= Date.now());
const point = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const ring = z
  .array(point)
  .min(4)
  .max(1024)
  .refine((r) => r[0][0] === r.at(-1)![0] && r[0][1] === r.at(-1)![1]);
const polygon = z.array(ring).min(1).max(16);
// STAC EO common names and approximate band ranges in micrometres.
const spectra = {
  B04: ["red", 0.62, 0.69],
  B8A: ["nir08", 0.8, 0.9],
  B11: ["swir16", 1.55, 1.75],
  B03: ["green", 0.51, 0.6],
  Fmask: undefined,
} as const;
const band = z.record(z.string(), z.unknown()).refine((b) => Object.keys(b).length > 0);
const softwareField = z.string().regex(hlsSoftwareField);
const software = z.record(softwareField, softwareField)
  .refine(value => Object.keys(value).length > 0 && Object.keys(value).length <= hlsSoftwareLimit)
  .transform(value => Object.keys(value).sort().map(key => key + "=" + value[key]).join("+"));
// Preserve extension fields until checkBand has checked each declaration.
const observation = z.looseObject({
  datetime: hlsUtc,
  start_datetime: hlsUtc.optional(),
  end_datetime: hlsUtc.optional(),
  platform: z.string().regex(/^sentinel-2[abc]?$/i),
  instruments: z.tuple([z.string().regex(/^msi$/i)]).optional(),
  version: z.enum(["v2.0", "2.0"]).optional(),
  "sci:doi": z.string().regex(/^10\.5067\/HLS\/HLSS30\.002$/i).optional(),
  "processing:level": z.enum(hlsLevels).optional(),
  "processing:version": z.string().regex(hlsToken).optional(),
  "processing:software": software.optional(),
  bands: z.tuple([band]).optional(),
  "raster:bands": z.tuple([band]).optional(),
  gsd: z.literal(30).optional(),
  "proj:shape": z.tuple([z.literal(hlsSide), z.literal(hlsSide)]).optional(),
  "proj:epsg": z.int().optional(),
  "proj:code": z
    .string()
    .regex(/^EPSG:32[67]\d\d$/)
    .optional(),
  "proj:transform": z.array(z.number()).min(6).max(9).optional(),
  "proj:bbox": z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
  // No WKT, custom datum or alternative CRS interpretation on this route.
  "proj:wkt2": z.never().optional(),
  "proj:epoch": z.never().optional(),
  "proj:projjson": z.never().optional(),
  "proj:geometry": z.never().optional(),
  "proj:centroid": z.never().optional(),
});
const metadata = z.object({
  type: z.literal("Feature"),
  stac_version: z.enum(["1.0.0", "1.1.0"]),
  id: z.string(),
  collection: z.literal("hls2-s30"),
  geometry: z.discriminatedUnion("type", [
    z.object({ type: z.literal("Polygon"), coordinates: polygon }),
    z.object({ type: z.literal("MultiPolygon"), coordinates: z.array(polygon).min(1).max(16) }),
  ]),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  properties: observation.extend({
    "eo:bands": z.array(band).min(1).max(32).optional(),
    "eo:cloud_cover": z.number().min(0).max(100).optional(),
  }),
  assets: z.record(z.string(), z.unknown()),
});
const asset = observation.partial({ datetime: true, platform: true }).extend({
  href: z.string().max(2048),
  roles: z
    .array(z.string())
    .refine((roles) => roles.includes("data"))
    .optional(),
  type: z
    .string()
    .regex(/^image\/tiff(;|$)/i)
    .optional(),
  "eo:bands": z.tuple([band]).optional(),
});
function requireMatch(matches: boolean) {
  if (!matches) throw Error("Conflicting S30 metadata.");
}

// Date.parse truncates sub-millisecond digits. Equal UTC instants can have
// different precision, but even a small contradiction invalidates the pair.
function instant(utc: string) {
  const [seconds, fraction = ""] = utc.slice(0, -1).split(".");
  let digits = fraction.length;
  while (digits && fraction[digits - 1] === "0") digits--;
  return seconds.padEnd(19, ":00") + "." + fraction.slice(0, digits);
}

function checkBand(name: keyof typeof spectra, ...sources: (Record<string, unknown> | undefined)[]) {
  const spectrum = spectra[name];
  // A preferred alias or a more specific declaration cannot hide a conflict.
  function read(key: string, prefix: string) {
    let declared: unknown;
    for (const fields of sources) {
      if (!fields) continue;
      for (const value of [fields[key], fields[prefix + ":" + key]]) {
        if (value === undefined) continue;
        requireMatch(declared === undefined || declared === value);
        declared = value;
      }
    }
    return declared;
  }
  function check(key: string, expected: unknown, prefix = "raster") {
    const value = read(key, prefix);
    requireMatch(value === undefined || value === expected);
  }
  check("name", name, "eo");
  check("common_name", spectrum?.[0], "eo");
  check("gsd", 30);
  check("sampling", "area");
  check("spatial_resolution", 30);
  check("data_type", spectrum ? "int16" : "uint8");
  check("bits_per_sample", spectrum ? 16 : 8);
  check("nodata", spectrum ? -9999 : 255);
  check("scale", spectrum ? 0.0001 : 1);
  check("offset", 0);
  const unit = read("unit", "raster");
  requireMatch(unit === undefined || unit === "1" || unit === "unitless" || unit === "dimensionless");
  for (const key of ["center_wavelength", "full_width_half_max", "solar_illumination"]) {
    const value = read(key, "eo");
    if (value === undefined) continue;
    requireMatch(
      !!spectrum &&
        typeof value === "number" &&
        Number.isFinite(value) &&
        value > 0 &&
        (key !== "center_wavelength" || (value >= spectrum[1] && value <= spectrum[2])),
    );
  }
}

// polygon-clipping will repair crossing rings, discard outlying holes and
// merge overlaps. Never let a repaired boundary authorize a measurement.
// Compare each ring's undirected edges irrespective of start point or winding.
function boundary(parts: MultiPolygon) {
  function edges(ring: Ring) {
    return ring
      .slice(1)
      .map((point, i) => [String(ring[i]), String(point)].sort().join("/"))
      .sort()
      .join(";");
  }
  return parts
    .map(([shell, ...holes]) => [edges(shell), ...holes.map(edges).sort()].join("|"))
    .sort()
    .join(":");
}

function covers(parts: MultiPolygon, w: number, s: number, e: number, n: number) {
  return !clipping.difference(
    [
      [
        [w, s],
        [e, s],
        [e, n],
        [w, n],
        [w, s],
      ],
    ],
    parts,
  ).length;
}

// UTM pixel edges curve in WGS84. Bound the entire snapped grid, including
// the latitude extremum on the central meridian, as in coversImageryRegion.
function coversNativeGrid(parts: MultiPolygon, { frame }: HlsProof) {
  const { west, south, east, north, epsg } = frame;
  const crs = proj4("EPSG:4326", "EPSG:" + epsg);
  const xs = [west, east];
  if (west < 500000 && east > 500000) xs.push(500000);
  const points = xs.flatMap((x) =>
    [south, north].map((y) => {
      const point = crs.inverse<[number, number]>([x, y]);
      const [u, v] = crs.forward(point);
      requireMatch(Math.hypot(x - u, y - v) <= 0.01);
      return point;
    }),
  );
  const lons = points.map(([x]) => x),
    lats = points.map(([, y]) => y);
  const margin = 1e-6;
  return covers(
    parts,
    Math.min(...lons) - margin,
    Math.min(...lats) - margin,
    Math.max(...lons) + margin,
    Math.max(...lats) + margin,
  );
}

// Fields on the Item are defaults for every asset. Each requested asset needs
// a complete effective grid, and even partial declarations must agree.
export function nativeHlsItem(data: unknown, scene: string, bbox: string): HlsProof | undefined {
  const item = metadata.parse(data);
  const info = sceneInfo(scene);
  const p = item.properties;
  if (!info || item.id !== scene || !p.datetime.startsWith(info.date + "T"))
    throw Error("Unexpected S30 identity.");
  if (p.start_datetime !== undefined || p.end_datetime !== undefined) {
    if (
      !p.start_datetime ||
      !p.end_datetime ||
      instant(p.start_datetime) !== instant(p.datetime) ||
      !p.end_datetime.startsWith(info.date + "T") ||
      instant(p.end_datetime) < instant(p.datetime)
    )
      throw Error("Unexpected S30 interval.");
  }
  const coordinates =
    item.geometry.type === "Polygon" ? [item.geometry.coordinates] : item.geometry.coordinates;
  const vertices = coordinates.flat(2);
  requireMatch(vertices.length <= 256);
  const xs = vertices.map(([x]) => x),
    ys = vertices.map(([, y]) => y);
  const bounds = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  requireMatch(bounds.every((n, i) => Math.abs(n - item.bbox[i]) <= 1e-6));
  requireMatch(bounds[2] - bounds[0] < 180);
  requireMatch(boundary(coordinates) === boundary(clipping.union(coordinates)));
  const [w, s, e, n] = bbox.split(",").map(Number);
  // The legacy geographic preview has no way to mask a declared gap either.
  requireMatch(covers(coordinates, w, s, e, n));

  // Legacy Item eo:bands is a named summary, unlike the inherited bands array.
  const summaries = p["eo:bands"] ?? [];
  for (const { name } of summaries)
    requireMatch(typeof name === "string" && Object.hasOwn(item.assets, name));
  const grids = hlsBands.map((name) => {
    const value = asset.parse(item.assets[name]);
    requireMatch(!value.platform || value.platform.toLowerCase() === p.platform.toLowerCase());
    for (const key of ["datetime", "start_datetime", "end_datetime"] as const)
      if (value[key]) requireMatch(instant(value[key]) === instant(p[key] ?? p.datetime));
    // A basename is evidence about band identity, never a fetch destination.
    const url = new URL(value.href);
    requireMatch(url.protocol === "https:" && url.pathname.endsWith("/" + scene + "." + name + ".tif"));
    checkBand(
      name,
      p,
      p.bands?.[0],
      p["raster:bands"]?.[0],
      ...summaries.filter((b) => b.name === name),
      value,
      value.bands?.[0],
      value["raster:bands"]?.[0],
      value["eo:bands"]?.[0],
    );
    return value;
  });

  // All five assets inherit item declarations. A partial record can
  // accompany a single observation but cannot verify change across dates.
  const processing: HlsProcessing = {};
  for (const field of ["level", "version", "software"] as const) {
    const key = `processing:${field}` as const;
    const declared = new Set([p, ...grids].map(value => value[key]).filter(value => value !== undefined));
    requireMatch(declared.size <= 1);
    if (!declared.size) continue;
    processing[field] = [...declared][0];
    if (!p[key] && grids.some(value => !value[key])) processing.partial = true;
  }

  const epsg = (info.tile[3] >= "N" ? 32600 : 32700) + Number(info.tile.slice(1, 3));
  let origin: [number, number] | undefined;
  const extents = [];
  for (const value of [p, ...grids]) {
    requireMatch(
      (value["proj:epsg"] ?? epsg) === epsg && (value["proj:code"] ?? "EPSG:" + epsg) === "EPSG:" + epsg,
    );
    const extent = value["proj:bbox"];
    if (extent) extents.push(extent);
    const t = value["proj:transform"];
    if (!t) continue;
    const [dx, a, x, b, dy, y] = t;
    requireMatch(
      dx === 30 &&
        dy === -30 &&
        a === 0 &&
        b === 0 &&
        (t.length === 6 || (t.length === 9 && t[6] === 0 && t[7] === 0 && t[8] === 1)),
    );
    if (!origin) {
      requireMatch(hlsOrigin(info.tile, epsg, x, y));
      origin = [x, y];
    } else requireMatch(origin[0] === x && origin[1] === y);
  }
  for (const [left, bottom, right, top] of extents) {
    requireMatch(
      right - left === 30 * hlsSide &&
        top - bottom === 30 * hlsSide &&
        hlsOrigin(info.tile, epsg, left, top) &&
        (!origin || (origin[0] === left && origin[1] === top)),
    );
  }
  if (origin) {
    // CMR may describe a partial footprint. Its vertices must still lie on
    // the same tile, allowing one cell for footprint coordinate rounding.
    const [left, top] = origin,
      side = 30 * hlsSide;
    const crs = proj4("EPSG:4326", "EPSG:" + epsg);
    for (const point of vertices) {
      const [x, y] = crs.forward(point);
      requireMatch(x >= left - 30 && x <= left + side + 30 && y <= top + 30 && y >= top - side - 30);
    }
  }
  if (
    !origin ||
    grids.some(
      (value) =>
        !(value["proj:transform"] ?? p["proj:transform"]) ||
        !(value["proj:shape"] ?? p["proj:shape"]) ||
        !(value["proj:epsg"] ?? value["proj:code"] ?? p["proj:epsg"] ?? p["proj:code"]),
    )
  )
    return;
  const proof = hlsProof(scene, bbox, epsg, ...origin);
  if (proof && Object.keys(processing).length) proof.processing = processing;
  return proof && coversNativeGrid(coordinates, proof) ? proof : undefined;
}

export function nativeHlsPath({ scene, frame }: HlsProof) {
  const { epsg, west, south, east, north, columns, rows } = frame;
  const params = new URLSearchParams({
    collection: "hls2-s30",
    item: scene,
    coord_crs: "EPSG:" + epsg,
    dst_crs: "EPSG:" + epsg,
    resampling: "nearest",
    reproject: "nearest",
    unscale: "false",
    return_mask: "true",
  });
  for (const band of hlsBands) params.append("assets", band);
  return (
    "/data/v1/item/bbox/" +
    [west, south, east, north].join(",") +
    "/" +
    columns +
    "x" +
    rows +
    ".tif?" +
    params
  );
}
