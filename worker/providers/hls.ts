import { z } from "zod";
import clipping from "polygon-clipping";
import proj4 from "proj4";
import { sceneInfo } from "../../shared/evidence/hls.ts";
import { hlsBands, hlsOrigin, hlsProof, hlsSide, type HlsProof } from "../../shared/evidence/hls-grid.ts";

export const hlsUtc = z.iso.datetime().refine((d) => Date.parse(d) <= Date.now());
const point = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const ring = z
  .array(point)
  .min(4)
  .max(1024)
  .refine((r) => r[0][0] === r.at(-1)![0] && r[0][1] === r.at(-1)![1]);
const polygon = z.array(ring).min(1).max(16);
const names = { B04: "red", B8A: "nir08", B11: "swir16", B03: "green", Fmask: undefined };
const grid = z.object({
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
  properties: grid.extend({
    datetime: hlsUtc,
    start_datetime: hlsUtc.optional(),
    end_datetime: hlsUtc.optional(),
    platform: z.string().regex(/^sentinel-2[abc]?$/i),
    instruments: z.tuple([z.string().regex(/^msi$/i)]).optional(),
    version: z.enum(["v2.0", "2.0"]).optional(),
    "sci:doi": z
      .string()
      .regex(/^10\.5067\/HLS\/HLSS30\.002$/i)
      .optional(),
    "eo:cloud_cover": z.number().min(0).max(100).optional(),
  }),
  assets: z.record(z.string(), z.unknown()),
});
const band = z.object({
  name: z.string().optional(),
  common_name: z.string().optional(),
  data_type: z.string().optional(),
  scale: z.number().optional(),
  offset: z.literal(0).optional(),
  spatial_resolution: z.literal(30).optional(),
  nodata: z.number().optional(),
});
const asset = grid.extend({
  href: z.string().max(2048),
  roles: z
    .array(z.string())
    .refine((roles) => roles.includes("data"))
    .optional(),
  type: z
    .string()
    .regex(/^image\/tiff(;|$)/i)
    .optional(),
  "raster:bands": z.tuple([band]).optional(),
  "eo:bands": z.tuple([band]).optional(),
  bands: z.tuple([band]).optional(),
});
function requireMatch(matches: boolean) {
  if (!matches) throw Error("Conflicting S30 metadata.");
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
      Date.parse(p.start_datetime) !== Date.parse(p.datetime) ||
      !p.end_datetime.startsWith(info.date + "T") ||
      Date.parse(p.end_datetime) < Date.parse(p.datetime)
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
  const [w, s, e, n] = bbox.split(",").map(Number);
  requireMatch(
    clipping.intersection(coordinates, [
      [
        [w, s],
        [e, s],
        [e, n],
        [w, n],
        [w, s],
      ],
    ]).length > 0,
  );

  const grids = hlsBands.map((name) => {
    const value = asset.parse(item.assets[name]);
    // A basename is evidence about band identity, never a fetch destination.
    const url = new URL(value.href);
    requireMatch(url.protocol === "https:" && url.pathname.endsWith("/" + scene + "." + name + ".tif"));
    const mask = name === "Fmask";
    for (const b of [value["raster:bands"]?.[0], value["eo:bands"]?.[0], value.bands?.[0]]) {
      if (!b) continue;
      requireMatch(
        (b.name === undefined || b.name === name) &&
          (b.common_name === undefined || b.common_name === names[name]) &&
          (b.data_type === undefined || b.data_type === (mask ? "uint8" : "int16")) &&
          (b.nodata === undefined || b.nodata === (mask ? 255 : -9999)) &&
          (b.scale === undefined || b.scale === (mask ? 1 : 0.0001)),
      );
    }
    return value;
  });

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
  return hlsProof(scene, bbox, epsg, ...origin);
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
