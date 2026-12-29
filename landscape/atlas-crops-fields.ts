import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import clipping from "polygon-clipping";
import type { Frame, Ring } from "./types.ts";
import type { AtlasFeature, AtlasLayer } from "../shared/providers/atlas-contract.ts";
import { webMercatorUnit } from "./cover-raster.ts";
import { bounds } from "./model.ts";
import { workSlice } from "./cover-work.ts";
import { cropRoot } from "./atlas-crops-raster.ts";
import { rasterRequest } from "../global-terrain.mjs";

// Only the maximum zoom retains the detail available in this PMTiles v3
// derivative. Fetch the root, the leaf for each tile and its compressed MVT.
const zoom = 10,
  side = 2 ** zoom;
function tileID(x: number, y: number) {
  let d = (side * side - 1) / 3;
  for (let bit = side >> 1; bit; bit >>= 1) {
    const a = Number(!!(x & bit)),
      b = Number(!!(y & bit));
    d += bit * bit * ((3 * a) ^ b);
    if (!b) {
      if (a) {
        x = bit - 1 - x;
        y = bit - 1 - y;
      }
      [x, y] = [y, x];
    }
  }
  return d;
}
async function block(start: number, length: number, signal: AbortSignal) {
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    !Number.isSafeInteger(length) ||
    length < 1 ||
    length > 1024 * 1024
  )
    throw Error("Invalid field archive range.");
  // Preserve both the requested byte range and the active tab's profile.
  const end = start + length - 1;
  const response = await rasterRequest(
    cropRoot + "csb", signal, undefined, length, { Range: "bytes=" + start + "-" + end },
  );
  if (!response || Number(response.headers.get("Content-Length")) !== length ||
      !response.headers.get("Content-Range")?.startsWith("bytes " + start + "-" + end + "/")) {
    void response?.body?.cancel().catch(() => {});
    throw Error("Field tiles unavailable.");
  }
  const data = new Uint8Array(await response.arrayBuffer());
  if (data.length !== length) throw Error("Incomplete field archive range.");
  return data;
}
async function inflate(data: Uint8Array<ArrayBuffer>) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader(),
    parts: Uint8Array<ArrayBuffer>[] = [];
  let n = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if ((n += value.length) > 4 * 1024 * 1024) {
      void reader.cancel();
      throw Error("Field tile too large.");
    }
    parts.push(value);
  }
  return new PbfReader(await new Blob(parts).arrayBuffer());
}
async function directory(data: Uint8Array<ArrayBuffer>) {
  const p = await inflate(data),
    count = p.readVarint();
  if (count < 1 || count > 20000) throw Error("Invalid field tile directory.");
  let id = 0;
  const entries = Array.from({ length: count }, () => ({
    id: (id += p.readVarint()),
    run: 0,
    length: 0,
    offset: 0,
  }));
  for (const t of entries) t.run = p.readVarint();
  for (const t of entries) t.length = p.readVarint();
  let offset = 0;
  for (const t of entries) {
    const code = p.readVarint();
    t.offset = code ? code - 1 : offset;
    offset = t.offset + t.length;
  }
  return (key: number) => entries.findLast((t) => t.id <= key);
}

async function archive(signal: AbortSignal) {
  const first = await block(0, 16384, signal),
    head = new DataView(first.buffer);
  if (
    new TextDecoder().decode(first.subarray(0, 7)) !== "PMTiles" ||
    first[7] !== 3 ||
    first[97] !== 2 ||
    first[98] !== 2 ||
    first[99] !== 1 ||
    first[101] !== zoom
  )
    throw Error("Unexpected field map version.");
  const offset = (n: number) => Number(head.getBigUint64(n, true));
  const root = await directory(first.subarray(offset(8), offset(8) + offset(16)));
  const leaves = new Map<number, Awaited<ReturnType<typeof directory>>>();
  return async (x: number, y: number) => {
    const id = tileID(x, y);
    let entry = root(id);
    if (entry && !entry.run) {
      let leaf = leaves.get(entry.offset);
      if (!leaf) {
        leaf = await directory(await block(offset(40) + entry.offset, entry.length, signal));
        leaves.set(entry.offset, leaf);
      }
      entry = leaf(id);
    }
    if (!entry || entry.id + entry.run <= id) return;
    const tile = new VectorTile(await inflate(await block(offset(56) + entry.offset, entry.length, signal)));
    const layer = tile.layers.us_usda_cropland;
    if (!layer || layer.length > 20000) throw Error("Unexpected field map layer.");
    return layer;
  };
}

// Vector tiles can include a thin buffer of geometries also present in a
// neighbor. Partition at tile bounds before clipping into the local study.
function tileBounds(x: number, y: number): Ring[] {
  const west = (360 * x) / side - 180,
    east = (360 * (x + 1)) / side - 180;
  const lat = (row: number) => (180 / Math.PI) * Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / side)));
  const north = lat(y),
    south = lat(y + 1);
  return [
    [
      [west, north],
      [east, north],
      [east, south],
      [west, south],
      [west, north],
    ],
  ];
}

export async function fields(frame: Frame, signal: AbortSignal): Promise<AtlasLayer> {
  const { boundary } = frame;
  const extent = bounds(boundary.map((p) => webMercatorUnit(...frame.toGeo(...p))));
  const x0 = Math.floor(side * extent.left),
    x1 = Math.floor(side * (extent.left + extent.width));
  const y0 = Math.floor(side * extent.top),
    y1 = Math.floor(side * (extent.top + extent.height));
  const tiles = (x1 - x0 + 1) * (y1 - y0 + 1);
  if (!Number.isSafeInteger(tiles) || tiles < 1 || tiles > 4 || boundary.length < 3 || boundary.length > 4096)
    throw Error("Choose a smaller study for field outlines.");
  const tile = await archive(signal);
  const features: AtlasFeature[] = [];
  let vertices = 0,
    outputVertices = 0;
  const check = workSlice(signal);
  for (let x = x0; x <= x1; x++)
    for (let y = y0; y <= y1; y++) {
      const layer = await tile(x, y);
      if (!layer) continue;
      const mask = tiles > 1 ? tileBounds(x, y) : null;
      const xMin = (side * extent.left - x) * layer.extent,
        xMax = (side * (extent.left + extent.width) - x) * layer.extent;
      const yMin = (side * extent.top - y) * layer.extent,
        yMax = (side * (extent.top + extent.height) - y) * layer.extent;
      for (let j = 0; j < layer.length; j++) {
        const pause = check();
        if (pause) await pause;
        const item = layer.feature(j),
          [l, t, r, b] = item.bbox();
        if (r < xMin || l > xMax || b < yMin || t > yMax || item.type !== 3) continue;
        const geo = item.toGeoJSON(x, y, zoom).geometry;
        const polygons =
          geo.type === "Polygon" ? [geo.coordinates] : geo.type === "MultiPolygon" ? geo.coordinates : [];
        const props = item.properties;
        const label = String(props["crop:name"] || "Estimated crop field").slice(0, 70);
        for (const polygon of polygons) {
          vertices += polygon.reduce((n, r) => n + r.length, 0);
          if (vertices > 40000) throw Error("Reduce the area to see estimated fields.");
          const pieces = mask ? clipping.intersection(mask, polygon as Ring[]) : [polygon];
          const local: Ring[][] = pieces.map((rings) =>
            rings.map((ring) => ring.map(([lng, lat]) => frame.toLocal(lng, lat))),
          );
          if (!local.length) continue;
          for (const paths of clipping.intersection([boundary], local)) {
            outputVertices += paths.reduce((n, path) => n + path.length, 0);
            if (outputVertices > 40000 || features.length >= 350)
              throw Error("Reduce the area to see estimated fields.");
            features.push({
              kind: "polygon",
              paths,
              color: "#ce871b",
              dashed: true,
              label,
              detail: "Estimated 2023 crop block. Confirm its edges on the ground.",
              properties: {
                field: String(props.id || "").slice(0, 70),
                crop: String(props["crop:code"] || "").slice(0, 8),
              },
            });
          }
        }
      }
    }
  return {
    id: "csb",
    date: "2023",
    credit: "USDA NASS and ERS · 2016–2023 CSB via fiboa, Ivor Bosloper",
    scope: "study",
    evidence: "mapped",
    features,
    empty: features.length === 0,
    legend: [{ label: "Estimated crop block", color: "#ce871b", dashed: true }],
    summary: features.length
      ? features.length + " mapped crop block pieces intersect the study."
      : "No crop blocks in this map extract.",
    note: "Adjacent blocks with the same 2023 crop were merged. Tile edges can split blocks. These estimates share CDL inputs and do not establish ownership.",
  };
}
