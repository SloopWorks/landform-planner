import { fromArrayBuffer } from "geotiff";
import { boundedRasterWindow } from "../global-terrain.mjs";
import { controlledFetch, providerError } from "../shared/evidence/transport.ts";
import { center } from "./model.ts";
import { layout, envelope, type Layout } from "./atlas-crops-raster.ts";
import { fieldScale, usSurveyArea, type Bounds } from "../shared/providers/soils-contract.ts";
import { lifeRegion } from "../shared/providers/atlas-life-region.ts";
import { plantSource } from "./atlas-life-plants.ts";
import study from "./atlas-life-study.json" with { type: "json" };
import legend from "./atlas-life-legend.json" with { type: "json" };
import type { Frame } from "./types.ts";
import type { AtlasLayer, AtlasGrid, AtlasProvider } from "../shared/providers/atlas-contract.ts";

export const lifeIds: string[] = ["plants", "gbif", "inat", "bees", "phenology", "eddmaps", "edit", "landfire"];
type Names = Record<string, string[]>;
type Get = (path: string) => Promise<Response>;

function checkResponse(response: Response) {
  if (response.ok) return;
  const error = providerError(response);
  if (error.reason === "throttled") error.message = "The data service is limiting requests. Please retry later.";
  throw error;
}

function checkArea(b: Bounds) {
  if (!usSurveyArea(b)) throw Error("Available for covered US studies only.");
  if (!fieldScale(b)) throw Error("Choose a smaller study to load this layer.");
}

async function vegetation(f: Frame, signal: AbortSignal, get: Get, names: Names): Promise<AtlasLayer> {
  const plan = layout(f, 30);
  const b = plan.bbox.split(",").map(Number) as Bounds;
  checkArea(b);
  if (b[0] < -126 || b[2] > -66 || b[1] < 24 || b[3] > 50)
    throw Error("The LANDFIRE map covers the contiguous US.");
  const { columns, rows } = plan.grid;
  const r = await get("/api/atlas/life/landfire?box=" + plan.bbox + "&size=" + columns + "," + rows);
  checkResponse(r);
  const data = await r.arrayBuffer();
  if (data.byteLength > 512000) throw Error("Oversized vegetation map.");
  const image = await (await fromArrayBuffer(data)).getImage();
  const bounds = image.getBoundingBox();
  if (
    image.getSamplesPerPixel() !== 1 ||
    image.getBitsPerSample() !== 16 ||
    image.getWidth() !== columns ||
    image.getHeight() !== rows ||
    image.getGeoKeys()?.GeographicTypeGeoKey !== 4326 ||
    !bounds.every((x, i) => Math.abs(x - b[i]) < 1e-8) ||
    !boundedRasterWindow(image, [0, 0, columns, rows])
  )
    throw Error("Unexpected LANDFIRE grid.");
  const samples = await image.readRasters({ signal, interleave: true });
  return vegetationLayer(plan, samples, names);
}

export function vegetationLayer(plan: Layout, samples: ArrayLike<number>, names: Names): AtlasLayer {
  const { grid, indices, positions, bbox } = plan;
  const { columns, rows } = grid;
  const [w, s, e, n] = bbox.split(",").map(Number);
  const values: AtlasGrid["values"] = Array(columns * rows).fill(null);
  const counts = new Map<number, number>();
  let returned = 0;
  // Geometry is local. The source crop is WGS84 and must be sampled at each
  // local cell center. Out-of-study and unsupported categories remain blank.
  for (const i of indices) {
    const col = Math.floor(((positions[2 * i] - w) * columns) / (e - w)),
      r = Math.floor(((n - positions[2 * i + 1]) * rows) / (n - s));
    if (col < 0 || col >= columns || r < 0 || r >= rows) continue;
    const k = samples[col + r * columns];
    if (!Object.hasOwn(names, k)) continue;
    values[i] = k;
    counts.set(k, (counts.get(k) ?? 0) + 1);
    returned++;
  }
  if (!returned) throw Error("No supported vegetation cells inside this study.");
  const entries = [...counts].sort((a, b) => b[1] - a[1]);
  const legend = entries.map(([value]) => ({ value, label: names[value][0], color: names[value][1] }));
  const metrics: [string, string][] = [["Mapped samples", returned + " / " + indices.length]];
  for (const [code, count] of entries.slice(0, 5))
    metrics.push([names[code][0], ((100 * count) / returned).toFixed(1) + "%"]);
  return {
    id: "landfire",
    scope: "study",
    evidence: "modeled",
    credit: "LANDFIRE · USGS and USDA Forest Service · LF2024 EVT",
    date: "2024",
    summary:
      legend.length +
      " vegetation and land cover classes. Largest share by sample count · " +
      legend[0].label +
      ".",
    note: "30 m source, nearest-neighbor display. Shares use mapped cell centers. Small patches can be missed. Confirm the community on foot.",
    metrics,
    frames: [{ date: "2024", grid: { ...grid, values, legend } }],
  };
}

export async function readLife(
  id: string,
  frame: Frame,
  signal: AbortSignal,
  get: Get,
  names: Names,
): Promise<AtlasLayer> {
  signal.throwIfAborted();
  if (!lifeIds.includes(id)) throw Error("Unknown biodiversity source.");
  if (id === "landfire") return vegetation(frame, signal, get, names);
  const point = frame.toGeo(...center(frame.boundary));
  if (!point.every(Number.isFinite) || Math.abs(point[0]) > 180 || Math.abs(point[1]) > 90)
    throw Error("Invalid geographic position.");
  if (id === "plants") return plantSource(point);
  const box = lifeRegion(id, point);
  if (id === "phenology" && !usSurveyArea(box)) throw Error("Choose a US study for regional phenology.");
  // Only a reporting-cell center leaves the browser for biodiversity lookups.
  let query = "cell=" + [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2].map((v) => v.toFixed(4)).join(",");
  if (id === "edit") {
    const b = envelope(frame);
    checkArea(b.split(",").map(Number) as Bounds);
    query = "box=" + b;
  }
  const response = await get("/api/atlas/life/" + id + "?" + query);
  checkResponse(response);
  const data: AtlasLayer = await response.json();
  if (data.id !== id || data.scope === "study" || data.features || data.frames)
    throw Error("Unexpected life data.");
  return data;
}

export const loadLife: AtlasProvider = (id, frame, signal) =>
  readLife(id, frame, signal, (path) => controlledFetch(path, { signal }), legend);

export function sampleLife(frame: Frame): AtlasLayer[] {
  if (
    study.boundary.length !== frame.boundary.length ||
    !study.boundary.every(([x, y, lon, lat], i) => {
      const [a, b] = frame.boundary[i],
        [lng, north] = frame.toGeo(a, b);
      return Math.hypot(a - x, b - y) < 0.001 && Math.hypot(lng - lon, north - lat) < 1e-7;
    })
  )
    return [];
  return structuredClone(study.layers) as unknown as AtlasLayer[];
}
