import { fromArrayBuffer } from "geotiff";
import proj4 from "proj4";
import { boundedRasterWindow } from "../global-terrain.mjs";
import { layout } from "./atlas-crops-raster.ts";
import type { AtlasFeature, AtlasLayer, AtlasGrid } from "../shared/providers/atlas-contract.ts";
import { geometryReader } from "../shared/providers/atlas-vectors-contract.ts";
import { clipRecord } from "./atlas-vectors.ts";
import { workSlice } from "./cover-work.ts";
import type { Frame, XY } from "./types.ts";

const products: Record<string, [string, string, string]> = {
  dynamic: [
    "Dynamic World · Google and WRI",
    "label classes 0–8",
    "A label is the most likely cover class. Check confidence and image date.",
  ],
  openet: [
    "OpenET",
    "evapotranspiration in mm",
    "Confirm the accumulation period and coverage. Estimated ET cannot tell how much water was pumped.",
  ],
  worldcereal: [
    "ESA WorldCereal",
    "classification 0 or 100",
    "Interpret the selected product in its own growing season. Check confidence separately.",
  ],
  smap: ["NASA SMAP", "regional moisture", "Regional moisture can differ from a field reading."],
  treemap: [
    "USDA Forest Service TreeMap",
    "integer plot IDs",
    "Modeled inventory matches describe stands. A plot ID cannot identify a tree.",
  ],
  gap: ["USGS GAP", "binary habitat 0 or 1", "Potential habitat alone cannot establish occupancy."],
  ebird: [
    "Cornell eBird Status and Trends",
    "regional relative abundance",
    "Relative abundance follows a standardized survey model. Nest locations cannot be inferred.",
  ],
  streamstats: [
    "USGS StreamStats",
    "basin or outlet",
    "A basin clipped to the study excludes off-site contributing land. Confirm the selected outlet.",
  ],
};
export const importIds = Object.keys(products);
const regional = (id: string) => id === "smap" || id === "ebird";
export function importGuide(id: string): string {
  if (!importIds.includes(id)) return "";
  if (regional(id))
    return "Regional CSV only · date,value,label,unit for " + products[id][1] + ". Omit coordinates.";
  if (id === "streamstats") return "WGS84 basin or outlet GeoJSON with a date, or date,value,label,unit CSV.";
  return (
    "One-band GeoTIFF (" +
    products[id][1] +
    ") with a year or ISO date in its name, dated WGS84 GeoJSON or date,value,label,unit CSV."
  );
}

function text(value: unknown, max = 80): string {
  if (value == null) return "";
  if (typeof value !== "string" || value.length > max || /[<>\u0000-\u001f]/.test(value))
    throw Error("Check the length and characters in labels and units.");
  return value.trim();
}
function date(value: unknown): string {
  const s = String(value);
  if (/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(s)) {
    const full = s.length === 4 ? s + "-01-01" : s.length === 7 ? s + "-01" : s;
    if (Number.isFinite(Date.parse(full)) && new Date(full).toISOString().startsWith(full)) return s;
  }
  throw Error("Use a data date such as 2025, 2025-04 or 2025-04-18.");
}
function filenameDate(file: File) {
  return file.name.match(/(?:^|\D)((?:19|20)\d{2}(?:-\d{2}(?:-\d{2})?)?)(?=\D|$)/)?.[1];
}
function span(dates: string[]) {
  return dates.length === 1 ? dates[0] : dates[0] + " – " + dates.at(-1);
}

function layer(id: string): AtlasLayer {
  return {
    id,
    credit: "Local import · " + products[id][0],
    date: "",
    scope: regional(id) ? "regional" : "study",
    evidence: "modeled",
    note: products[id][2],
    summary: "",
  };
}

// A deliberately small CSV dialect. Escaped quotes and commas in quoted
// labels are valid. Reject incomplete quoted fields and multi-line labels.
function fields(line: string) {
  const cells: string[] = [];
  let start = 0;
  for (;;) {
    if (cells.length === 4) throw Error("Use only date, value, label and unit columns.");
    let value = "";
    if (line[start] === '"') {
      start++;
      while (true) {
        const end = line.indexOf('"', start);
        if (end < 0) throw Error("Close the quoted CSV field.");
        value += line.slice(start, end);
        start = end + 1;
        if (line[start] !== '"') break;
        value += '"';
        start++;
      }
      if (start < line.length && line[start] !== ",")
        throw Error("Unexpected text after a quoted CSV field.");
    } else {
      const end = line.indexOf(",", start);
      value = line.slice(start, end < 0 ? undefined : end);
      if (value.includes('"')) throw Error("Check the quotes in the CSV.");
      start += value.length;
    }
    cells.push(value.trim());
    if (start >= line.length) return cells;
    start++;
  }
}
function csv(id: string, raw: string) {
  const lines = raw.trim().split(/\r?\n/);
  if (lines.length < 2 || lines.length > 4097)
    throw Error("Choose a CSV with a header and 1–4,096 data rows.");
  const header = fields(lines[0]).map((s) => s.toLowerCase());
  if (
    !header.includes("date") ||
    !header.includes("value") ||
    new Set(header).size !== header.length ||
    header.some((h) => !["date", "value", "label", "unit"].includes(h))
  )
    throw Error("Use date,value and optional label,unit columns. Remove location fields.");
  const groups = new Map<string, { unit: string; points: Map<string, number | null> }>();
  const times = new Set<string>();
  let total = 0;
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const row = fields(line);
    if (row.length !== header.length) throw Error("A row does not match the CSV header.");
    const get = (key: string) => row[header.indexOf(key)];
    const label = text(get("label")) || products[id][1],
      unit = text(get("unit"), 28);
    const stamp = date(get("date"));
    const rawValue = get("value");
    const value = rawValue === "" ? null : Number(rawValue);
    if (
      value !== null &&
      (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(rawValue) || !Number.isFinite(value))
    )
      throw Error("Use numeric values. Leave a missing measurement blank.");
    const group = groups.get(label) ?? { unit, points: new Map<string, number | null>() };
    if (group.unit !== unit || group.points.has(stamp))
      throw Error("Each series needs consistent units and one row per date.");
    group.points.set(stamp, value);
    groups.set(label, group);
    times.add(stamp);
    if (value !== null) total++;
    if (groups.size > 12 || times.size > 730) throw Error("Choose at most 12 series and 730 dates.");
  }
  if (!total) throw Error("No numeric values in this CSV.");
  const dates = [...times].sort(),
    out = layer(id);
  out.date = span(dates);
  out.series = [...groups].map(([label, { unit, points }]) => ({
    label,
    unit,
    dates,
    values: dates.map((d) => points.get(d) ?? null),
  }));
  out.summary = total + " values · " + groups.size + " series";
  out.note += " The file supplies the dates and study context. Spatial coverage is unverified.";
  return out;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Expected a GeoJSON object.");
  return value as Record<string, unknown>;
}
async function geojson(
  id: string,
  raw: string,
  defaultDate: string | undefined,
  frame: Frame,
  signal: AbortSignal,
) {
  const root = record(JSON.parse(raw));
  if (root.crs) throw Error("Export WGS84 longitude and latitude as GeoJSON without a custom CRS.");
  const rows = root.type === "FeatureCollection" ? root.features : [root];
  if (!Array.isArray(rows) || rows.length > 200) throw Error("Use at most 200 GeoJSON features.");
  const check = workSlice(signal),
    decode = geometryReader(8000);
  const byDate = new Map<string, AtlasFeature[]>(),
    legend = new Map<string, string>();
  const out = layer(id);
  if (root.credit) out.credit += " · " + text(root.credit, 140);
  let pieces = 0,
    comparisons = 0;
  for (const rawFeature of rows) {
    const wait = check();
    if (wait) await wait;
    const feature = record(rawFeature);
    if (feature.type !== "Feature" || feature.crs) throw Error("Use WGS84 GeoJSON Features.");
    const p = record(feature.properties ?? {});
    const stamp = date(p.date ?? root.date ?? defaultDate);
    const label = text(p.label ?? p.name) || products[id][1];
    const color = text(p.color) || "#26836E";
    if (!/^#[\da-f]{6}$/i.test(color)) throw Error("Use a six-digit hex color such as #26836E.");
    const unit = text(p.unit, 28);
    if (p.value != null && !Number.isFinite(p.value)) throw Error("Use a numeric GeoJSON value or null.");
    const value = (p.value ?? null) as number | null;
    const item = decode(feature.geometry, {});
    for (const line of item.lines ?? []) comparisons += line.length * frame.boundary.length;
    if (comparisons > 2000000) throw Error("Simplify the input lines or study boundary.");
    const parts = clipRecord(frame, item, {
      label,
      color,
      properties: { date: stamp, value, unit },
      detail: value === null ? stamp : stamp + " · " + value + (unit ? " " + unit : ""),
    });
    if (!parts.length) continue;
    pieces += parts.length;
    if (pieces > 400) throw Error("Choose fewer features or a smaller outline.");
    if (legend.has(label) && legend.get(label) !== color)
      throw Error("One label has more than one map color.");
    legend.set(label, color);
    const matched = byDate.get(stamp) ?? [];
    matched.push(...parts);
    byDate.set(stamp, matched);
    if (byDate.size > 64) throw Error("Choose up to 64 dates for map layers.");
  }
  const dates = [...byDate.keys()].sort();
  if (!dates.length) throw Error("No features intersect this study. Check the WGS84 coordinates.");
  out.date = span(dates);
  out.frames = dates.map((date) => ({ date, features: byDate.get(date) }));
  out.features = out.frames.at(-1)?.features;
  out.legend = [...legend].slice(0, 12).map(([label, color]) => ({ label, color }));
  out.summary =
    pieces +
    " clipped map " +
    (pieces === 1 ? "shape" : "shapes") +
    " · " +
    dates.length +
    (dates.length === 1 ? " date" : " dates");
  return out;
}

function projection(epsg: number) {
  if (epsg === 4326 || epsg === 3857) return proj4("EPSG:4326", "EPSG:" + epsg);
  if (epsg === 5070)
    return proj4(
      "EPSG:4326",
      "+proj=aea +lat_1=29.5 +lat_2=45.5 +lat_0=23 +lon_0=-96 +datum=NAD83 +units=m +no_defs",
    );
  if (epsg === 6543)
    return proj4(
      "EPSG:4326",
      "+proj=lcc +lat_1=36.1666666667 +lat_2=34.3333333333 +lat_0=33.75 +lon_0=-79 +x_0=609601.2192024384 +y_0=0 +ellps=GRS80 +units=us-ft +no_defs",
    );
  const zone = epsg % 100,
    hemisphere = Math.floor(epsg / 100);
  if ((hemisphere === 326 || hemisphere === 327) && zone >= 1 && zone <= 60)
    return proj4(
      "EPSG:4326",
      "+proj=utm +zone=" + zone + (hemisphere === 327 ? " +south" : "") + " +datum=WGS84 +units=m +no_defs",
    );
  throw Error("Export in WGS84, Web Mercator, WGS84 UTM, EPSG:5070 or EPSG:6543.");
}
const dynamic = [
  ["Water", "#419BDF"],
  ["Trees", "#397D49"],
  ["Grass", "#88B053"],
  ["Flooded vegetation", "#7A87C6"],
  ["Crops", "#E49635"],
  ["Shrub and scrub", "#DFC35A"],
  ["Built", "#C4281B"],
  ["Bare", "#A59B8F"],
  ["Snow and ice", "#B39FE1"],
];

function gridLegend(id: string, seen: Set<number>): AtlasGrid["legend"] {
  const codes = [...seen].sort((a, b) => a - b);
  if (id === "openet") {
    const lo = codes[0],
      hi = codes.at(-1)!;
    if (lo < 0) throw Error("Export nonnegative ET in millimeters and mark missing values as NoData.");
    return (lo === hi ? ["#29839C"] : ["#F2D59F", "#8DCBC4", "#1B6F8B"]).map((color, i) => {
      const value = lo + ((hi - lo) * i) / 2;
      return { color, value, label: Number(value.toPrecision(4)) + " mm" };
    });
  }
  if (id === "treemap" && codes.length > 64)
    throw Error("Select a smaller TreeMap subset with up to 64 plot IDs.");
  return codes.map((value, i) => {
    if (!Number.isSafeInteger(value) || value < 0)
      throw Error("Export integer classes and tag missing values as NoData.");
    let style: string[] | undefined;
    if (id === "dynamic") style = dynamic[value];
    if (id === "worldcereal" && (value === 0 || value === 100))
      style = value ? ["Target class", "#729643"] : ["Other", "#DACFA7"];
    if (id === "gap" && (value === 0 || value === 1))
      style = value ? ["Potential habitat", "#397D49"] : ["Outside model class", "#C4BFA3"];
    if (id === "treemap") {
      const colors = ["#2C6855", "#B59C3B", "#5887BB", "#B87257", "#705889", "#83A956", "#438D9A", "#A65576"];
      style = ["Plot code " + value, colors[i % colors.length]];
    }
    if (!style) throw Error("Unexpected raster class. Use " + products[id][1] + " and set a NoData tag.");
    return { value, label: style[0], color: style[1] };
  });
}

async function raster(id: string, file: File, frame: Frame, signal: AbortSignal) {
  const stamp = date(filenameDate(file));
  const bytes = await file.arrayBuffer();
  signal.throwIfAborted();
  const tiff = await fromArrayBuffer(bytes),
    image = await tiff.getImage();
  const width = image.getWidth(),
    height = image.getHeight(),
    tags = image.fileDirectory;
  if (
    image.getSamplesPerPixel() !== 1 ||
    ![8, 16, 32].includes(image.getBitsPerSample()) ||
    ![width, height].every((n) => Number.isSafeInteger(n) && n >= 1 && n <= 8192) ||
    width * height > 4_000_000 ||
    !boundedRasterWindow(image, [0, 0, width, height]) ||
    Math.ceil(width / image.getTileWidth()) * Math.ceil(height / image.getTileHeight()) > 4096
  )
    throw Error("Export a single 8, 16 or 32-bit band with at most four million pixels.");
  const keys = image.getGeoKeys(),
    epsg = Number(keys?.ProjectedCSTypeGeoKey ?? keys?.GeographicTypeGeoKey);
  const project = projection(epsg);
  const tie = tags.getValue("ModelTiepoint"),
    scale = tags.getValue("ModelPixelScale");
  const matrix = tags.getValue("ModelTransformation");
  const [dx, dy] = matrix ? [matrix[0], matrix[5]] : scale ? [scale[0], -scale[1]] : [NaN, NaN];
  const [x0, y0] = matrix
    ? [matrix[3], matrix[7]]
    : tie?.length === 6
      ? [tie[3] - tie[0] * dx, tie[4] - tie[1] * dy]
      : [NaN, NaN];
  if ((matrix && (matrix[1] || matrix[4])) || !(dx > 0 && dy < 0) || ![x0, y0, dx, dy].every(Number.isFinite))
    throw Error("Export a north-up, georeferenced GeoTIFF.");
  // Use a pixel footprint near the study rather than a fixed assumed scale.
  const cx = frame.left + frame.width / 2,
    cy = frame.top + frame.height / 2;
  const [x, y] = project.forward(frame.toGeo(cx, cy));
  const spacing = (pt: XY) => {
    const [a, b] = frame.toLocal(...project.inverse(pt));
    return Math.hypot(a - cx, b - cy) * 0.3048;
  };
  const pitch = Math.max(spacing([x + dx, y]), spacing([x, y + dy]));
  if (!Number.isFinite(pitch) || pitch <= 0) throw Error("The raster cannot be registered to this study.");
  const { grid, indices, positions } = layout(frame, pitch);
  const offset = keys?.GTRasterTypeGeoKey === 2 ? 0.5 : 0;
  const cells = new Map<number, number>();
  let left = width,
    right = 0,
    top = height,
    bottom = 0;
  for (const i of indices) {
    const [u, v] = project.forward([positions[i * 2], positions[i * 2 + 1]]);
    const col = Math.floor((u - x0) / dx + offset),
      row = Math.floor((v - y0) / dy + offset);
    if (!Number.isFinite(col + row) || col < 0 || row < 0 || col >= width || row >= height) continue;
    left = Math.min(left, col);
    right = Math.max(right, col + 1);
    top = Math.min(top, row);
    bottom = Math.max(bottom, row + 1);
    cells.set(i, row * width + col);
  }
  if (!cells.size) throw Error("No raster cells overlap this study.");
  const window = [left, top, right, bottom];
  const data = await image.readRasters({ window, samples: [0], interleave: true, signal });
  signal.throwIfAborted();
  const missing = image.getGDALNoData(),
    values: AtlasGrid["values"] = Array(grid.columns * grid.rows).fill(null);
  const seen = new Set<number>();
  let good = 0;
  for (const [i, cell] of cells) {
    const v = data[(Math.floor(cell / width) - top) * (right - left) + (cell % width) - left];
    if (!Number.isFinite(v) || v === missing) continue;
    values[i] = v;
    seen.add(v);
    good++;
  }
  if (!good) throw Error("The raster has no valid values in this study.");
  const legend = gridLegend(id, seen),
    out = layer(id);
  out.date = stamp;
  out.summary =
    ((100 * good) / indices.length).toFixed(1) +
    "% sampled coverage · " +
    Number(pitch.toPrecision(3)) +
    " m source spacing";
  out.frames = [
    {
      date: stamp,
      grid: { ...grid, values, legend, ramp: id === "openet", unit: id === "openet" ? "mm" : undefined },
    },
  ];
  out.legend = legend.slice(0, 12);
  out.metrics = [
    ["Projection", "EPSG:" + epsg],
    ["Valid samples", good + " / " + indices.length],
  ];
  return out;
}

/** No network access. Read only the fields needed for the selected product. */
export async function importAtlas(
  id: string,
  file: File,
  frame: Frame,
  signal: AbortSignal,
): Promise<AtlasLayer> {
  signal.throwIfAborted();
  if (!importIds.includes(id)) throw Error("Choose a supported import layer.");
  const ext = file.name.split(".").pop()?.toLowerCase();
  const tiff = ext === "tif" || ext === "tiff";
  if (regional(id) && ext !== "csv") throw Error(importGuide(id));
  if (!file.size || file.size > (tiff ? 8 : 1) * 1024 * 1024)
    throw Error("Choose a nonempty CSV or GeoJSON up to 1 MiB, or a GeoTIFF up to 8 MiB.");
  if (tiff && id !== "streamstats") return raster(id, file, frame, signal);
  if (ext !== "csv" && ext !== "json" && ext !== "geojson") throw Error(importGuide(id));
  const raw = await file.text();
  signal.throwIfAborted();
  if (ext === "csv") return csv(id, raw);
  if (frame.boundary.length < 3 || frame.boundary.length > 1024)
    throw Error("Choose a simpler study boundary.");
  return geojson(id, raw, filenameDate(file), frame, signal);
}
