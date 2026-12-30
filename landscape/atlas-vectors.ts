import { parseBasin } from "../shared/evidence/basin.ts";
import { controlledFetch, providerError, watershedCooldown, watershedRefusal } from "../shared/evidence/transport.ts";
import { atlasSources } from "../shared/sources/atlas.ts";
import clipping from "polygon-clipping";
import type { AtlasFeature, AtlasLayer, AtlasProvider } from "../shared/providers/atlas-contract.ts";
import {
  vectorCoverage,
  vectorIds,
  type Attributes,
  type VectorRecord,
  type VectorResult,
} from "../shared/providers/atlas-vectors-contract.ts";
import { clipRoad } from "./cover-vectors.ts";
import { workSlice } from "./cover-work.ts";
import { area, bounds, center, contains } from "./model.ts";
import type { Bounds } from "../shared/providers/soils-contract.ts";
import type { Frame, Ring, XY } from "./types.ts";
import study from "./atlas-vectors-study.json" with { type: "json" };

export { vectorIds };

const credits: Record<string, string> = {
  usgs3dhp: "USGS 3D Hydrography Program · 3DHP flowlines",
  nwi: "US Fish and Wildlife Service · National Wetlands Inventory",
  ncstreams: "NC OneMap · major streams",
  crossings: "USGS · D. J. Wieferich (2022) · doi.org/10.5066/P9YX6KTB",
  parcels: "NC OneMap · County parcel records",
  barriers: "USFWS and partners · National Aquatic Barrier Inventory, public prioritization layer v4.5.0",
  padus: "USGS Gap Analysis Project · PAD-US 4.1 Fee (2025)",
  ecoregions: "EPA · Level III and IV terrestrial ecoregions via ArcGIS",
  hydrobasins: "WWF HydroSHEDS · HydroBASINS, Lehner & Grill (2013) via USGS",
  nccpt: "NC Natural Heritage Program · Biodiversity and Wildlife Habitat Assessment",
};
const notes: Record<string, string> = {
  usgs3dhp:
    "Dashed connectors route water through the network. Check channel position and direction after rain.",
  nwi: "Mapped habitat can miss small wetlands. Verify edges on site before planning work. Imagery dates vary.",
  ncstreams: "This layer includes major streams only. Smaller channels may carry water here.",
  crossings: "USGS intersected road and stream lines. Inspect the crossing, outlet and capacity on site.",
  parcels:
    "Tax boundaries can change. Check a current survey before siting work. Only the part inside the study is shown.",
  barriers:
    "This inventory includes dams and selected assessed crossings. Confirm condition and fish passage locally.",
  padus: "Fee lands only. Other designations and easements may apply. Verify public access separately.",
  ecoregions:
    "Use these regional associations to compare habitat and planting options. A field can contain many local habitats.",
  hydrobasins:
    "Regional units intersect the study envelope. A surveyed outlet is needed to delineate local drainage.",
  nccpt:
    "One sample of regional habitat priority at an interior study point. Conditions vary across the study.",
};
const emptyText: Record<string, string> = {
  usgs3dhp: "No 3DHP flowlines in the study.",
  nwi: "No NWI polygons in the study.",
  ncstreams: "No mapped major streams in the study.",
  crossings: "No USGS road crossings in the study.",
  parcels: "No parcel outlines in the study.",
  barriers: "No listed barriers in the study.",
  padus: "No PAD-US fee lands in the study.",
  ecoregions: "No terrestrial ecoregion for this envelope.",
  hydrobasins: "No level 3 basin for this envelope.",
  nccpt: "No assessment cell returned at this point.",
};

function requestArea(frame: Frame): Bounds {
  const ring = frame.boundary;
  if (ring.length < 3 || ring.length > 1024) throw new Error("Choose a simpler study boundary.");
  const sampled: Ring = [];
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = ring[i],
      [a, b] = ring[(i + 1) % ring.length];
    for (let j = 0; j < 4; j++) sampled.push(frame.toGeo(x + ((a - x) * j) / 4, y + ((b - y) * j) / 4));
  }
  const { left, top, width, height } = bounds(sampled);
  const pad = 0.000001;
  return [left - pad, top - pad, left + width + pad, top + height + pad];
}
function coverageText(rows: Attributes[], label: (row: Attributes) => string) {
  const names = [...new Set(rows.map(label))];
  return names.slice(0, 3).join(" · ") + (names.length > 3 ? " +" + (names.length - 3) : "");
}
function regional(layer: AtlasLayer, result: VectorResult) {
  layer.scope = "regional";
  const rows = result.records.map((record) => record.fields);
  if (!rows.length && !result.subwatersheds?.length) return;
  const metrics: [string, string][] = [];
  if (layer.id === "ecoregions") {
    if (rows.some((r) => !r.us_l4code || !r.us_l4name)) throw new Error("Incomplete ecoregion labels.");
    layer.summary = coverageText(rows, (r) => r.us_l4code + " " + r.us_l4name);
    metrics.push(
      ["Level III", coverageText(rows, (r) => String(r.us_l3name ?? "Unknown"))],
      ["Level IV", coverageText(rows, (r) => String(r.us_l4name))],
    );
  } else {
    if (rows.some((r) => !r.hybas_id)) throw new Error("Incomplete basin identifiers.");
    if (rows.length) layer.summary = "Level 3 · " + coverageText(rows, (r) => "Basin " + r.hybas_id);
    for (const row of rows.slice(0, 3)) {
      metrics.push([
        "Pfafstetter " + (row.pfaf_id ?? "unknown"),
        row.sub_area == null ? "Area unknown" : Number(row.sub_area).toLocaleString("en-US") + " km²",
      ]);
      metrics.push([
        "Downstream",
        row.next_down === 0 ? "Terminal unit" : String(row.next_down ?? "Unknown"),
      ]);
    }
    if (result.subwatersheds?.length) {
      layer.credit += " · USGS Watershed Boundary Dataset";
      layer.summary += " · " + coverageText(result.subwatersheds, (r) => String(r.name ?? r.huc12));
      for (const h of result.subwatersheds.slice(0, 4))
        metrics.push(["HUC12 " + h.huc12, String(h.name ?? "Unnamed")]);
    }
  }
  layer.metrics = metrics;
  layer.empty = false;
}
function wetlandClass(code: string) {
  if (code === "PUBHh") return "Impounded, permanently flooded, unconsolidated bottom";
  if (code === "R5UBH") return "Perennial, subtype unknown, unconsolidated bottom";
  return "";
}
function joined(...parts: unknown[]) {
  return parts.filter((v) => v !== null && v !== undefined && v !== "").join(" · ");
}
type Style = Omit<AtlasFeature, "kind" | "paths">;
function describe(id: string, r: Attributes, number: number): Style {
  const properties: Attributes = { sourceId: r.objectid };
  switch (id) {
    case "usgs3dhp": {
      if (!r.featuretypelabel) throw new Error("Missing hydrography class.");
      const label = String(r.featuretypelabel),
        dashed = /connector/i.test(label);
      const date =
        typeof r.featuredate === "number" ? new Date(r.featuredate).toISOString().slice(0, 10) : null;
      return {
        label,
        color: dashed ? "#6B57A7" : "#087394",
        dashed,
        detail: joined(
          r.gnisidlabel,
          r.streamorder == null ? null : "Order " + r.streamorder,
          date,
          dashed ? "Routing link" : r.flowdirectionlabel,
        ),
        properties: {
          ...properties,
          id3dhp: r.id3dhp,
          type: label,
          direction: r.flowdirectionlabel,
          order: r.streamorder,
          date,
        },
      };
    }
    case "nwi": {
      if (!r.wetland_type || !r.attribute) throw new Error("Missing wetland class.");
      const label = String(r.wetland_type),
        code = String(r.attribute);
      return {
        label,
        color: label === "Freshwater Pond" ? "#55D5CC" : label === "Riverine" ? "#45ABC7" : "#6FA887",
        detail: joined(code, wetlandClass(code)),
        properties: { ...properties, code },
      };
    }
    case "ncstreams":
      return {
        label: String(r.stream_nam ?? "Major stream"),
        color: "#175C95",
        detail: joined(r.riv_basin, r.dwq_class),
        properties: { ...properties, basin: r.riv_basin, class: r.dwq_class },
      };
    case "parcels":
      return { label: "Parcel " + number, color: "#E9BA4C", properties };
    case "padus":
      return {
        label: String(r.unit_nm ?? r.loc_ds ?? "Protected fee land"),
        color: "#599A53",
        detail: joined(r.loc_ds, "Access code " + (r.pub_access ?? "unknown"), r.src_date),
        properties: {
          ...properties,
          designation: r.des_tp,
          access: r.pub_access,
          gapStatus: r.gap_sts,
          date: r.src_date,
        },
      };
    case "crossings":
      return {
        label: "Possible crossing",
        color: "#E69C32",
        detail: joined(r.tiger2020_feature_names, r.nhdhr_gnis_stream_name, r.crossing_type),
        properties: { ...properties, crossingId: r.stream_crossing_id, type: r.crossing_type },
      };
    case "barriers": {
      const year = typeof r.yearsurveyed === "number" && r.yearsurveyed > 0 ? r.yearsurveyed : null;
      return {
        label: String(r.barriertype ?? "Aquatic barrier"),
        color: "#B75626",
        detail: joined(
          r.sarpid,
          r.river,
          "Passage · " + (r.passability ?? "Unknown"),
          year,
          /^yes$/i.test(String(r.removed)) ? "Reported removed" : null,
        ),
        properties: { ...properties, id: r.sarpid, passability: r.passability, removed: r.removed, year },
      };
    }
    case "nccpt": {
      const rank = r.rank;
      if (typeof rank !== "number") throw new Error("Assessment unavailable.");
      const label =
        rank === -1 ? "Impervious cover above 20%" : rank === 0 ? "Unrated" : "Priority " + rank + " / 10";
      return {
        label,
        color: rank < 1 ? "#8C8680" : rank >= 7 ? "#165E55" : "#79A458",
        detail: "NC habitat assessment · one sample",
        properties: { class: rank },
      };
    }
    default:
      throw new Error("Unknown map feature.");
  }
}

/** Keep the clipping mask in local survey feet. Each output polygon retains its own holes. */
export function clipRecord(frame: Frame, record: VectorRecord, style: Style): AtlasFeature[] {
  const project = ([lon, lat]: XY): XY => {
    const xy = frame.toLocal(lon, lat);
    if (!xy.every(Number.isFinite)) throw new Error("Invalid map projection.");
    return xy;
  };
  const mask = [frame.boundary];
  if (record.point) {
    const p = project(record.point);
    return contains(p, mask) ? [{ ...style, kind: "point", paths: [[p]] }] : [];
  }
  if (record.lines) {
    const paths = record.lines.flatMap((r) => clipRoad(r.map(project), mask));
    return paths.length ? [{ ...style, kind: "line", paths }] : [];
  }
  if (!record.polygons) throw new Error("No map geometry.");
  const polygons = record.polygons.map((poly) => poly.map((ring) => ring.map(project)));
  const parts = clipping.intersection(mask, polygons);
  return parts.map((paths) => {
    const acres = (area(paths[0]) - paths.slice(1).reduce((sum, hole) => sum + area(hole), 0)) / 43560;
    return {
      ...style,
      kind: "polygon",
      paths,
      detail: joined(acres < 0.01 ? "<0.01 ac" : acres.toFixed(2) + " ac", style.detail),
      properties: { ...style.properties, acres },
    };
  });
}
function plural(n: number, word: string) {
  return n + " " + word + (n === 1 ? "" : "s");
}

function summarize(layer: AtlasLayer, count: number) {
  const features = layer.features!;
  if (!count) return;
  layer.empty = false;
  let label = "";
  switch (layer.id) {
    case "usgs3dhp": {
      const connectors = features.filter((f) => f.dashed).length;
      const channels = features.filter((f) => f.label === "Channel Line").length;
      const others = count - connectors - channels;
      layer.summary = [
        channels && plural(channels, "channel"),
        connectors && plural(connectors, "connector"),
        others && plural(others, "other flowline"),
      ]
        .filter(Boolean)
        .join(" · ");
      break;
    }
    case "nwi": {
      const ponds = features.filter((f) => f.label === "Freshwater Pond");
      const total = ponds.reduce((acres, f) => acres + Number(f.properties?.acres), 0);
      const pondCount = new Set(ponds.map((f) => f.properties?.sourceId)).size;
      layer.summary = pondCount
        ? plural(pondCount, "pond") +
          " · " +
          (total < 0.01 ? "<0.01" : total.toFixed(2)) +
          " ac of pond habitat"
        : plural(count, "habitat record");
      const types = [...new Set(features.map((f) => f.label))];
      layer.metrics = types
        .slice(0, 6)
        .map((type) => [
          type,
          String(new Set(features.filter((f) => f.label === type).map((f) => f.properties?.sourceId)).size),
        ]);
      break;
    }
    case "ncstreams":
      layer.summary = plural(count, "major stream record");
      label = "Major stream";
      break;
    case "parcels":
      layer.summary = plural(count, "parcel record") + " intersecting the study";
      label = "Parcel edge";
      break;
    case "padus":
      layer.summary = plural(count, "protected fee parcel");
      label = "Fee land";
      break;
    case "crossings":
      layer.summary = plural(count, "possible road crossing");
      break;
    case "barriers":
      layer.summary =
        count === 1 ? joined(features[0].label, features[0].detail) : plural(count, "listed barrier");
      break;
    case "nccpt":
      layer.summary = "Habitat sample · " + features[0].label;
      break;
  }
  const legend = new Map<string, { label: string; color: string; dashed?: boolean }>();
  for (const f of features)
    legend.set(label || f.label, { label: label || f.label, color: f.color, dashed: f.dashed });
  layer.legend = [...legend.values()].slice(0, 10);
}

async function projectResult(
  id: string,
  frame: Frame,
  result: VectorResult,
  signal: AbortSignal,
): Promise<AtlasLayer> {
  const layer: AtlasLayer = {
    id,
    credit: credits[id],
    date: "Retrieved " + result.retrieved,
    evidence: id === "crossings" || id === "nccpt" ? "modeled" : "mapped",
    scope: id === "nccpt" ? "regional" : "study",
    summary: emptyText[id],
    note: notes[id],
    empty: true,
  };
  if (id === "ecoregions" || id === "hydrobasins") {
    regional(layer, result);
    return layer;
  }
  layer.features = [];
  const check = workSlice(signal);
  let count = 0,
    comparisons = 0;
  for (const record of result.records) {
    const wait = check();
    if (wait) await wait;
    for (const line of record.lines ?? []) comparisons += line.length * frame.boundary.length;
    if (comparisons > 2000000) throw new Error("Choose a simpler outline to compare streams.");
    const pieces = clipRecord(frame, record, describe(id, record.fields, count + 1));
    if (pieces.length) count++;
    if (layer.features.length + pieces.length > 500)
      throw new Error("Choose a smaller study to display this layer.");
    layer.features.push(...pieces);
  }
  summarize(layer, count);
  return layer;
}

// Never serialize a precise query or reuse it after changing the study.
const scopes = new WeakMap<AtlasLayer, {
  boundary: Ring; params: string; transform: Frame["toGeo"]; stop?: string;
}>();
export function watershedNotice(layer?: AtlasLayer) {
  return layer && scopes.get(layer)?.stop;
}
export const loadVector: AtlasProvider = (id, frame, signal) => readVector(id, frame, signal);
export async function retryWatershed(previous: AtlasLayer, frame: Frame, signal: AbortSignal) {
  const status = previous.basin?.wbd;
  if (previous.id !== "hydrobasins" || status?.state !== "failed" || !atlasSources.choose("wbd"))
    throw Error("No watershed supplement to retry.");
  if (status.retryAt && status.retryAt > Date.now())
    throw Error("Watershed requests are temporarily limited.");
  return readVector("hydrobasins", frame, signal, previous);
}
async function readVector(
  id: string,
  frame: Frame,
  signal: AbortSignal,
  previous?: AtlasLayer,
): Promise<AtlasLayer> {
  if (!vectorIds.includes(id)) throw new Error("Unknown atlas layer.");
  signal.throwIfAborted();
  const box = requestArea(frame);
  const coverage = vectorCoverage(id, box);
  if (coverage) throw new Error(coverage);
  const params = new URLSearchParams({ bbox: box.map((n) => n.toFixed(7)).join(",") });
  if (id === "nccpt")
    params.set(
      "point",
      frame
        .toGeo(...center(frame.boundary))
        .map((n) => n.toFixed(8))
        .join(","),
    );
  const scope = { boundary: frame.boundary, params: String(params), transform: frame.toGeo };
  if (previous) {
    const prior = scopes.get(previous);
    if (
      !prior ||
      prior.boundary !== scope.boundary ||
      prior.params !== scope.params ||
      prior.transform !== scope.transform
    )
      throw Error("The active study changed.");
    params.set("part", "wbd");
  }
  const response = await controlledFetch("/api/atlas/vectors/" + id + "?" + params, { signal }, 16500);
  if (!response.ok) {
    if (response.status === 413) throw Error("Too many features. Choose a smaller study.");
    throw providerError(response);
  }
  const raw = await response.json();
  signal.throwIfAborted();
  if (id === "hydrobasins") {
    const basin = parseBasin(raw, previous?.basin);
    if (basin.wbd.state === "failed" && (basin.wbd.reason === "throttled" || basin.wbd.retryAt))
      watershedCooldown(signal, Math.max(Date.now() + 1000, basin.wbd.retryAt ?? Date.now() + 60000));
    const layer = await projectResult(id, frame, basin, signal);
    layer.basin = basin;
    const refusal = watershedRefusal(signal);
    const stop = refusal?.reason === "denied" ? "The US subwatershed provider declined access for this study."
      : refusal?.reason === "retired" ? "The US subwatershed service is no longer available." : undefined;
    scopes.set(layer, { ...scope, stop });
    return layer;
  }
  const result: VectorResult = raw;
  if (!result.retrieved || !Array.isArray(result.records)) throw Error("Incomplete map data.");
  return projectResult(id, frame, result, signal);
}

// Local coordinates in this saved layer set are meaningful only on the exact
// registered study. A similarly sized import must never inherit its geometry.
export function sampleVectors(frame: Frame): AtlasLayer[] {
  if (
    frame.boundary.length !== study.boundary.length ||
    !study.boundary.every(([x, y, lon, lat], i) => {
      const [a, b] = frame.boundary[i],
        [lng, north] = frame.toGeo(a, b);
      return Math.hypot(a - x, b - y) < 0.001 && Math.hypot(lng - lon, north - lat) < 1e-7;
    })
  )
    return [];
  return structuredClone(study.layers) as unknown as AtlasLayer[];
}
