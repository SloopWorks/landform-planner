import { boundedBytes } from "../shared/providers/response.ts";
import { classifyRings, VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import clipping from "polygon-clipping";
import { webMercatorUnit } from "./cover-raster.ts";
import { workSlice } from "./cover-work.ts";
import { siteAccess, siteDeadline, siteRetryGate } from "./site-request.ts";
import { area, bounds, center, contains } from "./model.ts";
import {
  label,
  mapRecord,
  minZoom,
  maxZoom,
  pointLimit,
  tileLimit,
  type GeologicRecord,
  type Row,
} from "../shared/providers/geology-contract.ts";
import type { Frame, Ring, Source, XY } from "./types.ts";

export type { GeologicRecord } from "../shared/providers/geology-contract.ts";
export interface GeologicUnit extends GeologicRecord {
  rings: Ring[];
  color: string;
  material: string | null;
}
export interface Geology {
  units: GeologicUnit[];
  point?: { xy: XY; records: GeologicRecord[] };
  sources: Source[];
  notes: string[];
}

export function geologyAt(data: Geology, point: XY) {
  // The center query can contain competing maps. Never extend it into a gap.
  // Generalized contacts can overlap slightly. Inspect the last painted polygon.
  return data.units.findLast((unit) => contains(point, unit.rings));
}

export function geologySummary(record: GeologicRecord) {
  const { name, lithology, age } = record;
  return [name, lithology?.toLowerCase() === name.toLowerCase() ? null : lithology, age]
    .filter(Boolean)
    .join(" · ");
}

function coordinates(frame: Frame, xy: XY) {
  const [lng, lat] = frame.toGeo(...xy);
  if (!(Math.abs(lng) <= 180 && Math.abs(lat) <= 90)) throw new Error("Unregistered study.");
  return [lng, lat] as XY;
}

export async function loadGeologyPoint(
  frame: Frame,
  signal: AbortSignal,
  gate = siteRetryGate(),
): Promise<Geology["point"]> {
  signal.throwIfAborted();
  const xy = center(frame.boundary);
  const [lng, lat] = coordinates(frame, xy);
  const response = await gate.request(
    `/api/geology/point?lng=${lng.toFixed(7)}&lat=${lat.toFixed(7)}`,
    siteDeadline(signal, 12500),
  );
  const bytes = await boundedBytes(response, pointLimit, "application/json");
  signal.throwIfAborted();
  const records: GeologicRecord[] = JSON.parse(new TextDecoder().decode(bytes));
  if (
    !Array.isArray(records) ||
    records.length > 24 ||
    records.some(
      (r) =>
        !r ||
        !Number.isSafeInteger(r.sourceId) ||
        !Number.isSafeInteger(r.mapId) ||
        typeof r.name !== "string" ||
        typeof r.source !== "string",
    )
  )
    throw new Error("Invalid geologic records.");
  return records.length ? { xy, records } : undefined;
}

interface Tile {
  path: string;
  project: (u: number, v: number) => XY;
  mask: Ring[][];
  window: [number, number, number, number];
}

function tiles(frame: Frame): Tile[] {
  const points: Ring = [];
  for (const p of frame.boundary) {
    const [u, v] = webMercatorUnit(...coordinates(frame, p));
    if (v < 0 || v >= 1) return [];
    // Unwrap a boundary crossing the date line before counting tiles.
    points.push([points.length ? u + Math.round(points[0][0] - u) : u, v]);
  }
  const { left, top, width, height } = bounds(points);
  // Always take one zoom for the whole study. Mixing zooms also mixes source maps.
  for (let z = maxZoom; z >= minZoom; z--) {
    const n = 2 ** z,
      west = Math.floor(left * n),
      east = Math.floor((left + width) * n),
      north = Math.floor(top * n),
      south = Math.floor((top + height) * n);
    if ((east - west + 1) * (south - north + 1) > 4) continue;
    const plan: Tile[] = [];
    for (let i = west; i <= east; i++)
      for (let j = north; j <= south; j++) {
        const x = (i + n) % n;
        const project = (u: number, v: number): XY => {
          const lon = ((x + u) / n - 0.5) * 360;
          const lat = (180 / Math.PI) * Math.atan(Math.sinh(Math.PI * (1 - (2 * (j + v)) / n)));
          const p = frame.toLocal(lon, lat);
          if (!p.every(Number.isFinite)) throw new Error("Invalid map projection.");
          return p;
        };
        // MVT features extend into a buffer. Trim each to its own tile to avoid
        // duplicated area where neighboring tiles overlap.
        const mask = clipping.intersection(
          [frame.boundary],
          [[project(0, 0), project(1, 0), project(1, 1), project(0, 1)]],
        );
        if (mask.length)
          plan.push({
            path: `/api/geology/tile/${z}/${x}/${j}`,
            project,
            mask,
            window: [left * n - i, top * n - j, (left + width) * n - i, (top + height) * n - j],
          });
      }
    return plan;
  }
  return [];
}

function reference(row: Row) {
  const title = label(row.ref_title, 840) ?? label(row.ref_name);
  if (!title) return null;
  const year = label(row.ref_year, 12);
  const shortTitle = label(row.ref_name);
  // Some maps give a scale only in their short name, e.g. DiGMapGB-625.
  const namedScale =
    shortTitle && shortTitle !== title && !title.includes("1:") && shortTitle.includes("1:")
      ? shortTitle
      : null;
  return [
    label(row.ref_authors),
    title,
    namedScale,
    label(row.ref_source),
    year && !title.includes(year) ? year : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function material(row: Row) {
  const values = [row.lith_class1, row.lith_type1, row.lith_type2, row.lith_type3]
    .map((v) => label(v, 48))
    .filter(Boolean);
  return [...new Set(values)].join(" · ") || null;
}

interface Budget {
  features: number;
  vertices: number;
  comparisons: number;
  pieces: number;
  output: number;
}
interface Group {
  record: GeologicRecord;
  material: string | null;
  shapes: Ring[][];
}

async function decode(tile: Tile, bytes: Uint8Array, budget: Budget, signal: AbortSignal) {
  const groups: Group[] = [];
  const layer = new VectorTile(new PbfReader(bytes)).layers.units;
  if (!layer) return groups;
  budget.features -= layer.length;
  if (budget.features < 0 || layer.extent < 1 || layer.extent > 65536) throw new Error("Unsupported map.");
  const check = workSlice(signal);
  const maskSize = tile.mask.flat(2).length;
  for (let i = 0; i < layer.length; i++) {
    const pause = check();
    if (pause) await pause;
    const feature = layer.feature(i);
    if (feature.type !== 3) continue;
    // Skip distant polygons before loading their coordinate arrays. Include
    // a small margin for quantization and projection curvature along edges.
    const [l, t, r, b] = feature.bbox(),
      [west, north, east, south] = tile.window;
    if (
      r < west * layer.extent - 4 ||
      b < north * layer.extent - 4 ||
      l > east * layer.extent + 4 ||
      t > south * layer.extent + 4
    )
      continue;
    const raw = feature.loadGeometry();
    const count = raw.reduce((n, ring) => n + ring.length, 0);
    budget.vertices -= count;
    budget.comparisons -= count * maskSize;
    if (count > 6000 || budget.vertices < 0 || budget.comparisons < 0) throw new Error("Dense geology tile.");
    if (!count) continue;
    if (raw.some((ring) => ring.length < 4 || ring[0].x !== ring.at(-1)?.x || ring[0].y !== ring.at(-1)?.y))
      throw new Error("Unclosed geologic unit.");
    const polygons = classifyRings(raw).map((polygon) =>
      polygon.map((ring) =>
        ring.map((p) => {
          const u = p.x / layer.extent,
            v = p.y / layer.extent;
          if (Math.min(u, v) < -0.1 || Math.max(u, v) > 1.1) throw new Error("Bad tile geometry.");
          return tile.project(u, v);
        }),
      ),
    );
    if (!polygons.length) continue;
    const shapes = clipping.intersection(tile.mask, polygons);
    if (!shapes.length) continue;
    budget.pieces -= shapes.length;
    for (const shape of shapes) for (const ring of shape) budget.output -= ring.length;
    if (budget.pieces < 0 || budget.output < 0) throw new Error("Too many geologic polygons.");
    const row = feature.properties;
    groups.push({ record: mapRecord(row, reference(row)), material: material(row), shapes });
  }
  return groups;
}

// Original legend colors often repeat across contacts. Assign distinct swatches
// by source and name, including disconnected pieces of a single formation.
const palette = [
  "#ba7757",
  "#709e92",
  "#d4aa5a",
  "#9c81b3",
  "#6b91b9",
  "#b49a76",
  "#a0a85f",
  "#cb8898",
  "#827055",
  "#5a8382",
  "#c38442",
  "#8785a6",
];

// Keep decoded fragments only while the frame has missing tiles. Retry with
// the remaining geometry budget, without storing or fetching successful bytes.
interface PartialMap {
  pieces: Map<string, Group[]>;
  remaining: Budget;
}
async function overlay(
  frame: Frame,
  signal: AbortSignal,
  gate: ReturnType<typeof siteRetryGate>,
  previous?: PartialMap,
) {
  const plan = tiles(frame);
  const budget: Budget = previous
    ? { ...previous.remaining }
    : {
        features: 2200,
        vertices: 40000,
        comparisons: 3000000,
        pieces: 500,
        output: 25000,
      };
  const pieces = new Map(previous?.pieces);
  const missing = plan.filter((tile) => !pieces.has(tile.path));
  const results = await Promise.allSettled(
    missing.map(async (tile) => {
      const response = await gate.request(tile.path, siteDeadline(signal, 12500));
      return boundedBytes(response, tileLimit, "application/x-protobuf");
    }),
  );
  for (const [i, result] of results.entries()) {
    signal.throwIfAborted();
    if (result.status === "rejected") continue;
    try {
      const tile = missing[i];
      pieces.set(tile.path, await decode(tile, result.value, budget, signal));
    } catch {
      signal.throwIfAborted();
    }
  }

  const maps = new Map<string, Group>();
  for (const tile of plan) {
    for (const group of pieces.get(tile.path) ?? []) {
      const id = group.record.sourceId + "/" + group.record.mapId;
      const prior = maps.get(id);
      if (prior) prior.shapes.push(...group.shapes);
      else maps.set(id, { ...group, shapes: [...group.shapes] });
    }
  }
  const incomplete = pieces.size < plan.length;
  const retry =
    incomplete && Object.values(budget).every((n) => n > 0) ? { pieces, remaining: budget } : undefined;

  const units: GeologicUnit[] = [];
  const colors = new Map<string, string>();
  const check = workSlice(signal);
  let mapped = 0;
  for (const { record, material, shapes } of maps.values()) {
    const wait = check();
    if (wait) await wait;
    const key = record.sourceId + "/" + record.name;
    const color = colors.get(key) ?? palette[colors.size % palette.length];
    colors.set(key, color);
    // Dissolve internal tile boundaries for a polygon spanning multiple tiles.
    for (const rings of shapes.length > 1 ? clipping.union(shapes) : shapes) {
      units.push({ ...record, rings, material, color });
      mapped += area(rings[0]) - rings.slice(1).reduce((n, hole) => n + area(hole), 0);
    }
  }
  const total = area(frame.boundary);
  return {
    units,
    retry,
    incomplete: incomplete || Math.abs(mapped - total) > total * 0.001,
  };
}

function credits(records: GeologicRecord[]): Source[] {
  if (!records.length) return [];
  const sources: Source[] = [
    {
      label: "Macrostrat",
      url: "https://macrostrat.org/about",
      credit:
        "Peters, Husson & Czaplewski (2018) · University of Wisconsin–Madison · doi:10.1029/2018GC007467",
      detail:
        "Geologic map units and center lookup. Polygons reprojected, clipped and recolored. Descriptions may be shortened.",
    },
    {
      label: "CC BY 4.0",
      url: "https://creativecommons.org/licenses/by/4.0/",
      credit: "Macrostrat data. Original map credits follow.",
    },
  ];
  const seen = new Set<number>();
  for (const { sourceId, source } of records) {
    if (seen.has(sourceId)) continue;
    seen.add(sourceId);
    sources.push({
      label: "Map source " + sourceId,
      url: "https://macrostrat.org/api/v2/defs/sources?source_id=" + sourceId,
      credit: source,
      detail: /British Geological Survey/i.test(source)
        ? "Contains British Geological Survey materials ©NERC " + new Date().getUTCFullYear()
        : undefined,
    });
  }
  return sources;
}

export function geologyReader(frame: Frame, direct = siteAccess()) {
  // The center and all tiles go to Macrostrat, including on a later Retry.
  const gate = siteRetryGate(direct.macrostrat);
  let map: Awaited<ReturnType<typeof overlay>> | undefined;
  let point: Geology["point"];
  let pointReady = false,
    mapAttempted = false,
    pointAttempted = false;

  function compose(): Geology {
    const notes: string[] = [];
    if (gate.access.refusal) notes.push("Macrostrat requests have stopped for this study.");
    // Never mutate a published map when a later point supplies the source scale.
    const scaleBySource = new Map(point?.records.map((r) => [r.sourceId, r.scale]));
    const units = (map?.units ?? []).map((unit) => ({
      ...unit,
      scale: unit.scale ?? scaleBySource.get(unit.sourceId) ?? null,
    }));
    if (mapAttempted && !units.length) notes.push("No geologic polygons were available at this study scale.");
    else if (map?.incomplete) notes.push("Geologic map coverage is incomplete. Blank areas are unknown.");
    if (pointAttempted && !point) notes.push("No geologic map records were available near the study center.");
    else if (point)
      notes.push(
        "Center records describe the geology at different map scales. The list has no vertical order.",
      );
    if (units.length || point)
      notes.push("Map boundaries are approximate. Verify depth, strength and permeability on site.");
    return {
      units,
      point,
      notes,
      sources: credits([...units, ...(point?.records ?? [])]),
    };
  }

  return (signal: AbortSignal, deferred?: (until: number) => void) => {
    signal.throwIfAborted();
    const jobs: Promise<Geology>[] = [];
    if (!gate.ready(deferred)) return jobs;
    if (frame.boundary.length < 3 || frame.boundary.length > 4096 || !(area(frame.boundary) > 0)) {
      if (!mapAttempted)
        jobs.push(
          Promise.resolve({
            units: [],
            sources: [],
            notes: ["A supported outline is required for geologic mapping."],
          }),
        );
      mapAttempted = true;
      return jobs;
    }
    const timeout = siteDeadline(signal, 24000);
    if (!map || map.retry)
      jobs.push(
        overlay(frame, timeout, gate, map?.retry)
          .catch(() => undefined)
          .then((next) => {
            signal.throwIfAborted();
            if (next) map = next;
            mapAttempted = true;
            return compose();
          }),
      );
    if (!pointReady)
      jobs.push(
        loadGeologyPoint(frame, timeout, gate)
          .then(
            (value) => ({ value }),
            () => undefined,
          )
          .then((result) => {
            signal.throwIfAborted();
            point = result?.value;
            pointReady = !!result;
            pointAttempted = true;
            return compose();
          }),
      );
    return jobs;
  };
}

export async function loadGeology(frame: Frame, signal: AbortSignal): Promise<Geology> {
  let result: Geology | undefined;
  await Promise.all(geologyReader(frame)(signal).map((job) => job.then((data) => (result = data))));
  signal.throwIfAborted();
  return result!;
}
