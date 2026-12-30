import { classifyRings, VectorTile, type VectorTileFeature } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import clipping from "polygon-clipping";
import { workSlice } from "./cover-work.ts";
import { siteDeadline, siteRequest, siteRetryAt } from "./site-request.ts";
import { intersection } from "./analysis.ts";
import { bounds, contains } from "./model.ts";
import { webMercatorUnit, type CoverAccess } from "./cover-raster.ts";
import { providerError, ProviderError } from "../shared/evidence/transport.ts";
import type { Building, Frame, Ring, Road, Source, XY } from "./types.ts";

const address = "/api/remote/planet";
const tilesWide = 2 ** 14;
const maxTiles = 12;
const maxFeatures = 900;
const roadClasses = new Set([
  "motorway",
  "trunk",
  "primary",
  "secondary",
  "tertiary",
  "minor",
  "service",
  "track",
  "raceway",
  "busway",
]);
const surfaceCodes = new Set([
  "paved",
  "unpaved",
  "gravel",
  "asphalt",
  "dirt",
  "cobblestone",
  "concrete",
  "paving_stones",
]);

interface Tile {
  x: number;
  y: number;
  area: Ring[][];
  bounds: ReturnType<typeof bounds>;
}
interface Vectors {
  buildings: Building[];
  roads: Road[];
  water: Ring[][];
  parking: Ring[][];
  sources: Source[];
  notes: string[];
}
interface Budget {
  access: CoverAccess;
  bytes: number;
  pieces: number;
  features: number;
  vertices: number;
  comparisons: number;
}
function atLimit(budget: Budget) {
  return (
    budget.bytes < 0 ||
    budget.features < 0 ||
    budget.comparisons < 0 ||
    budget.vertices <= 0 ||
    budget.pieces <= 0
  );
}

function reserveFeature(budget: Budget, vertices: number) {
  if (atLimit(budget)) throw new Error("Vector limit reached.");
  budget.pieces--;
  budget.vertices -= vertices;
  if (budget.vertices < 0) throw new Error("Vertex limit reached.");
}

class MissingTile extends Error {}

/** Enforce a decompressed limit too. OpenFreeMap normally serves gzipped PBF. */
async function readBytes(url: string, budget: Budget, limit: number, signal: AbortSignal) {
  if (budget.access.refusal) throw budget.access.refusal;
  const response = await siteRequest(url, siteDeadline(signal, 9000));
  if (!response.ok || !response.body || Number(response.headers.get("Content-Length")) > limit) {
    const failure = response.ok ? undefined : providerError(response);
    const until = siteRetryAt(failure);
    if (until === Infinity) budget.access.refusal = failure;
    else if (until != null) budget.access.retryAt = Math.max(until, budget.access.retryAt ?? 0);
    void response.body?.cancel().catch(() => {});
    if (response.status === 404) throw new MissingTile("Tile unavailable.");
    if (failure) throw failure;
    throw new Error("Vector data unavailable.");
  }
  const reader = response.body.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    budget.bytes -= value.byteLength;
    if (size > limit || budget.bytes < 0) {
      await reader.cancel();
      throw new Error("Vector download exceeds the limit.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function project(frame: Frame, x: number, y: number): XY {
  const lon = 360 * (x / tilesWide - 0.5);
  const lat = (180 / Math.PI) * Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / tilesWide)));
  const p = frame.toLocal(lon, lat);
  if (!p.every(Number.isFinite)) throw new Error("Invalid tile projection.");
  return p;
}

function planTiles(frame: Frame): Tile[] {
  if (frame.boundary.length < 3 || frame.boundary.length > 4096)
    throw new Error("Unsupported study boundary.");
  const points: Ring = [];
  for (const p of frame.boundary) {
    const [u, v] = webMercatorUnit(...frame.toGeo(...p));
    if (!Number.isFinite(u + v) || v < 0 || v >= 1) throw new Error("Outside OpenFreeMap.");
    let x = (((u % 1) + 1) % 1) * tilesWide;
    if (points.length) x += tilesWide * Math.round((points[0][0] - x) / tilesWide);
    points.push([x, v * tilesWide]);
  }
  const { left, top, width, height } = bounds(points);
  const west = Math.floor(left),
    east = Math.floor(left + width),
    north = Math.floor(top),
    south = Math.floor(top + height);
  if ((east - west + 1) * (south - north + 1) > maxTiles)
    throw new Error("Choose a smaller area to load buildings and roads.");
  const tiles: Tile[] = [];
  for (let y = north; y <= south; y++)
    for (let x = west; x <= east; x++) {
      const wrapped = (x + tilesWide) % tilesWide;
      const ring: Ring = [
        project(frame, wrapped, y),
        project(frame, wrapped + 1, y),
        project(frame, wrapped + 1, y + 1),
        project(frame, wrapped, y + 1),
      ];
      const area = clipping.intersection([ring], [frame.boundary]);
      if (area.length) {
        const extent = bounds(points.map(([u, v]) => [u - x, v - y]));
        tiles.push({ x: wrapped, y, area, bounds: extent });
      }
    }
  return tiles;
}

// Split road segments where they enter or leave a concave mask. This preserves
// gaps and avoids fabricating a connection across an excluded interval.
export function clipRoad(points: Ring, polygon: Ring[]): Ring[] {
  const lines: Ring[] = [];
  for (let j = 1; j < points.length; j++) {
    const [x, y] = points[j - 1],
      dx = points[j][0] - x,
      dy = points[j][1] - y;
    if (!dx && !dy) continue;
    const cuts = [0, 1];
    for (const ring of polygon) {
      for (let k = 0, last = ring.length - 1; k < ring.length; last = k++) {
        const t = intersection(points[j - 1], points[j], ring[last], ring[k]);
        if (t !== null && t > 0 && t < 1) cuts.push(t);
      }
    }
    cuts.sort((a, b) => a - b);
    const at = (t: number): XY => [x + t * dx, y + t * dy];
    for (let i = 1; i < cuts.length; i++) {
      const from = cuts[i - 1],
        to = cuts[i];
      if (to - from < 1e-10 || !contains(at((from + to) / 2), polygon)) continue;
      const a = at(from),
        b = at(to);
      const line = lines.at(-1),
        last = line?.at(-1);
      if (line && last && Math.hypot(last[0] - a[0], last[1] - a[1]) < 1e-6) line.push(b);
      else lines.push([a, b]);
    }
  }
  return lines;
}

function estimateHeight(f: VectorTileFeature) {
  const h = f.properties.render_height;
  return typeof h === "number" && h > 0 && h < 1100 && !f.properties.hide_3d ? h / 0.3048 : null;
}

async function addFeature(
  frame: Frame,
  tile: Tile,
  id: string,
  f: VectorTileFeature,
  out: Vectors,
  budget: Budget,
  check: ReturnType<typeof workSlice>,
) {
  const cls = String(f.properties.class);
  if (id === "transportation") {
    if (f.type !== 2 || !roadClasses.has(cls) || f.properties.brunnel === "tunnel" || f.properties.indoor)
      return;
  } else if (f.type !== 3 || (id === "landuse" && cls !== "parking")) return;

  const raw = f.loadGeometry();
  if (!raw.length || f.extent <= 0) return;
  const local = (p: { x: number; y: number }) =>
    project(frame, tile.x + p.x / f.extent, tile.y + p.y / f.extent);
  const pieces = f.type === 2 ? raw.map((line) => [line]) : classifyRings(raw);
  for (const piece of pieces) {
    const wait = check();
    if (wait) await wait;
    // A single OMT building feature can group thousands of disconnected
    // footprints at a common render height. Cull those before reprojection.
    const { left, top, width, height } = tile.bounds;
    if (
      piece[0].every((p) => p.x < left * f.extent - 1) ||
      piece[0].every((p) => p.y < top * f.extent - 1) ||
      piece[0].every((p) => p.x > (left + width) * f.extent + 1) ||
      piece[0].every((p) => p.y > (top + height) * f.extent + 1)
    )
      continue;
    const count = piece.reduce((n, r) => n + r.length, 0);
    if (count > 6000) throw new Error("Unsupported map geometry.");
    const rings = piece.map((r) => r.map(local));
    const box = bounds(rings[0]);
    if (
      box.left > frame.left + frame.width ||
      box.left + box.width < frame.left ||
      box.top > frame.top + frame.height ||
      box.top + box.height < frame.top
    )
      continue;
    for (const poly of tile.area) {
      budget.comparisons -= count * poly[0].length;
      if (budget.comparisons < 0) throw new Error("Too many features.");
      if (id === "transportation") {
        const surface = String(f.properties.surface);
        for (const points of clipRoad(rings[0], poly)) {
          reserveFeature(budget, points.length);
          out.roads.push({ points, surface: surfaceCodes.has(surface) ? surface : undefined });
        }
      } else {
        for (const shape of clipping.intersection(poly, rings)) {
          reserveFeature(
            budget,
            shape.reduce((n, r) => n + r.length, 0),
          );
          if (id === "building")
            out.buildings.push({ rings: shape, heightFt: estimateHeight(f), estimated: true });
          else if (id === "water") out.water.push(shape);
          else out.parking.push(shape);
        }
      }
    }
  }
}

async function decodeTile(
  bytes: Uint8Array,
  frame: Frame,
  tile: Tile,
  out: Vectors,
  budget: Budget,
  signal: AbortSignal,
) {
  const check = workSlice(signal);
  const { layers } = new VectorTile(new PbfReader(bytes));
  // Process water and roads before dense building blocks.
  for (const key of ["water", "transportation", "landuse", "building"]) {
    const layer = layers[key];
    if (!layer) continue;
    for (let i = 0; i < layer.length; i++) {
      if (--budget.features < 0) throw new Error("Feature limit reached.");
      await addFeature(frame, tile, key, layer.feature(i), out, budget, check);
    }
  }
}

async function readVersion(budget: Budget, signal: AbortSignal) {
  const metadata = await readBytes(address, budget, 512 * 1024, signal);
  const template: unknown = JSON.parse(new TextDecoder().decode(metadata))?.tiles?.[0];
  // Only consume the planet set on this host, never arbitrary URLs in TileJSON.
  const version =
    typeof template === "string" &&
    /^https:\/\/tiles\.openfreemap\.org\/planet\/([\w.-]{1,64})\/\{z\}\/\{x\}\/\{y\}\.pbf$/.exec(
      template,
    )?.[1];
  if (!version || version.startsWith(".")) throw new Error("Unsupported map catalog.");
  return version;
}

interface PartialVectors {
  frame: Frame;
  version: string;
  completed: Map<number, Vectors | null>;
  budget: Budget;
  retryAt?: number;
}

export async function readVectors(
  frame: Frame,
  signal: AbortSignal,
  previous?: PartialVectors,
  access: CoverAccess = {},
): Promise<Vectors & { retry?: PartialVectors }> {
  signal.throwIfAborted();
  if (previous && previous.frame !== frame) throw Error("Map study changed.");
  const tiles = planTiles(frame);
  const budget = previous
    ? { ...previous.budget, access }
    : {
        access,
        bytes: 8 * 1024 * 1024,
        pieces: maxFeatures,
        features: 30_000,
        vertices: 40_000,
        comparisons: 3_000_000,
      };
  const version = previous?.version ?? (await readVersion(budget, signal));
  const completed = new Map(previous?.completed);
  const date = /^(\d{4})(\d{2})(\d{2})_/.exec(version);
  const out: Vectors = {
    buildings: [],
    roads: [],
    water: [],
    parking: [],
    notes: [],
    sources: [
      {
        label: "OpenFreeMap",
        url: "https://openfreemap.org/",
        date: date ? date.slice(1).join("-") + " tile edition" : undefined,
        credit: "OpenFreeMap · © OpenMapTiles · Data from OpenStreetMap contributors",
        detail:
          "Study-clipped map features. Display heights may use defaults. Missing footprints, roads or water do not establish absence.",
      },
      {
        label: "OpenMapTiles",
        url: "https://openmaptiles.org/docs/schema/",
        credit: "© OpenMapTiles · CC BY 4.0",
      },
      {
        label: "OpenStreetMap",
        url: "https://www.openstreetmap.org/copyright",
        credit: "© OpenStreetMap contributors · ODbL",
      },
    ],
  };
  for (const [index, tile] of tiles.entries()) {
    if (completed.has(index)) continue;
    if (signal.aborted || access.refusal || (access.retryAt ?? 0) > Date.now() || atLimit(budget)) break;
    try {
      const path = address + "?" + new URLSearchParams({ version, x: String(tile.x), y: String(tile.y) });
      const bytes = await readBytes(path, budget, 3 * 1024 * 1024, signal);
      // Commit only completely decoded, clipped tiles. Never append fragments
      // from an interrupted decode or mix tiles across catalog editions.
      const part: Vectors = { buildings: [], roads: [], water: [], parking: [], notes: [], sources: [] };
      await decodeTile(bytes, frame, tile, part, budget, signal);
      signal.throwIfAborted();
      completed.set(index, part);
    } catch (error) {
      if (error instanceof MissingTile) completed.set(index, null);
      if (error instanceof ProviderError && (error.retryAt != null || error.reason !== "unavailable")) break;
    }
  }
  if (signal.aborted && signal.reason?.name !== "TimeoutError") signal.throwIfAborted();
  let loaded = 0;
  for (let i = 0; i < tiles.length; i++) {
    const part = completed.get(i);
    if (!part) continue;
    loaded++;
    out.roads.push(...part.roads);
    out.buildings.push(...part.buildings);
    out.water.push(...part.water);
    out.parking.push(...part.parking);
  }
  if (!loaded) out.sources = [];
  const retry =
    !access.refusal && completed.size < tiles.length && !atLimit(budget)
      ? { frame, version, completed, budget, retryAt: access.retryAt }
      : undefined;
  if (!retry && !access.refusal && loaded < tiles.length)
    out.notes.push("Some map features could not be loaded. Select a smaller area for more detail.");
  if (out.buildings.some((b) => b.heightFt !== null))
    out.notes.push("Building heights are illustrative OpenMapTiles estimates and may use defaults.");
  return { ...out, retry };
}
