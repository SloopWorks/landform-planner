import { classifyRings, VectorTile, type VectorTileFeature } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import clipping from "polygon-clipping";
import { boundedBytes } from "../shared/providers/response.ts";
import { siteDeadline, siteRetryGate } from "./site-request.ts";
import { center, bounds } from "./model.ts";
import { workSlice } from "./cover-work.ts";
import type { AquiferData, GroundAquifer, GroundSource } from "../shared/providers/groundwater-contract.ts";
import { usSurveyArea, type Bounds } from "../shared/providers/soils-contract.ts";
import type { Frame, Ring, XY } from "./types.ts";
import sample from "./groundwater-aquifers-study.json" with { type: "json" };

// Source maps such as the Piedmont extent specify a maximum scale of
// 1:2,500,000. Keep these polygons in their own fixed regional overview.
const tileSize = 4096,
  world = 64 * tileSize; // USGS viewer zoom 6
const rad = Math.PI / 180;
const viewer = "https://water.usgs.gov/themes/aquifers/";
const sourceId = "usgs-principal";
const toMapX = (lon: number) => Math.round(((lon + 180) / 360) * world);
const toMapY = (lat: number) => Math.round(((1 - Math.asinh(Math.tan(lat * rad)) / Math.PI) * world) / 2);
const round = (n: number) => Math.round(n * 1e4) / 1e4;
const lonOf = (x: number) => round((x * 360) / world - 180);
const latOf = (y: number) => round(Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / world))) / rad);

function label(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 160 || /[<>\u0000-\u001f]/.test(value))
    throw new Error("Invalid aquifer record.");
  return value.trim();
}

// A few viewer records combine two releases with quotes and a semicolon.
// Build links only from USGS dataset DOI identifiers.
function dois(field: unknown) {
  return Array.from(
    String(field).matchAll(/https:\/\/doi\.org\/10\.5066\/(P[A-Z0-9]{7})\b/g),
    ([, id]) => "https://doi.org/10.5066/" + id,
  );
}
const colors = [
  "#5372a8",
  "#137f86",
  "#bd7430",
  "#7863a5",
  "#a94e64",
  "#628341",
  "#986849",
  "#388cc1",
  "#7b7350",
  "#367063",
  "#b1699b",
  "#735c46",
];
const accents: Record<string, string> = {
  "62PDMBRX": "#137f86",
  "29ERLMZC": "#bd7430",
  "22NATLCP_54CSLHYN": "#7863a5",
  "40MSSPPI": "#986849",
  "21SECSLP": "#5372a8",
  "39VLYRDG": "#628341",
  "53PDMBRC": "#a94e64",
};

// Cross-checked the viewer against USGS Water Data's national-aquifer-codes
// collection. Apply only exact known conflicts and disclose the source value.
const nationalCodes: Record<string, string> = {
  "62PDMBRX/N600PDMBRX": "N400PDMBRX",
  "58PCFNWV/N600PCFNWV": "N100PCFNWV",
  "06SKRVPB/N100SKRVPB": "N600SKRVPB",
};

function unit(properties: VectorTileFeature["properties"], ncRegion: boolean): GroundAquifer {
  const id = label(properties.AQ_ID),
    rawCode = label(properties.USGS_Natio);
  const code = nationalCodes[id + "/" + rawCode] ?? rawCode;
  if (
    !/^\d{2}[A-Z0-9]+(_\d{2}[A-Z0-9]+)?$/.test(id) ||
    !/^[SN]\d{3}[A-Z0-9]+(_[SN]\d{3}[A-Z0-9]+)?$/.test(code)
  )
    throw new Error("Invalid USGS aquifer identifier.");
  const [url, ...others] = dois(properties.extent_doi);
  const links = others.map((url) => ({ title: "Additional USGS extent", url }));
  const frameworks = dois(properties.framework);
  for (const release of frameworks)
    if (release !== url) links.push({ title: "USGS hydrogeologic framework", url: release });
  let description = "Regional footprint. Local aquifers and gaps may be missing.";
  if (frameworks.length)
    description =
      "USGS links a regional framework. Its model coverage and units may differ from the mapped extent.";
  if (id.includes("_"))
    description =
      "USGS groups two systems in this footprint. The map cannot distinguish their local extents.";
  if (id === "15SURFCL")
    description = "The viewer links the Floridan framework, which covers only part of this region.";
  if (id === "06SKRVPB" || id === "59SKRVPV")
    description = "USGS maps the surficial extent. The full subsurface extent can differ.";
  if (id === "62PDMBRX" || id === "29ERLMZC") {
    description =
      id === "62PDMBRX"
        ? "Weathered rock can store water that moves through bedrock fractures. Fractures vary over short distances."
        : "Fault-bounded basins contain sedimentary rock. Fractures can influence local groundwater flow.";
    links.push({ title: "USGS Piedmont atlas", url: "https://pubs.usgs.gov/ha/ha730/ch_l/L-text4.html" });
    if (ncRegion)
      links.push({
        title: "NC groundwater data",
        url: "https://www.deq.nc.gov/about/divisions/water-resources/groundwater-resources/groundwater-management-data-tools-technical-reports",
      });
  }
  if (ncRegion && ["22NATLCP_54CSLHYN", "21SECSLP", "15SURFCL"].includes(id))
    links.push({
      title: "NC Coastal Plain framework",
      url: "https://www.ncwater.org/GWMS/openlayers/ol.php?entrance=home_page&menulist=bl",
    });
  if (code !== rawCode) {
    description += " USGS Water Data lists " + code + ". The map viewer uses " + rawCode + ".";
    links.push({
      title: "USGS national code",
      url:
        "https://api.waterdata.usgs.gov/ogcapi/v1/collections/national-aquifer-codes/items/" +
        code +
        "?f=html",
    });
  }
  return {
    source: sourceId,
    id,
    code,
    viewerCode: rawCode,
    name: label(properties.AQ_NAME),
    rock: label(properties.ROCK_NAME),
    scale: "Overview limit · 1:2,500,000",
    url,
    links,
    description,
    polygons: [],
    color: accents[id] ?? colors[Number(id.slice(0, 2)) % colors.length],
  };
}

interface Tile {
  x: number;
  y: number;
  data: Uint8Array | null;
  retrieved: string;
}
async function readTile(
  x: number,
  y: number,
  signal: AbortSignal,
  fetcher: typeof fetch,
  gate: ReturnType<typeof siteRetryGate>,
): Promise<Tile> {
  const response = await gate.request("/api/groundwater/aquifers?x=" + x + "&y=" + y, signal, fetcher);
  const retrieved = response.headers.get("X-Retrieved");
  if (!retrieved || !/^\d{4}-\d{2}-\d{2}$/.test(retrieved))
    throw new Error("Unknown aquifer retrieval date.");
  if (response.status === 204) return { x, y, data: null, retrieved };
  const data = await boundedBytes(response, 256 * 1024, "application/vnd.mapbox-vector-tile");
  return { x, y, data, retrieved };
}

// Clip away MVT buffers in one shared integer coordinate system before
// unioning adjacent fragments. Retain holes and overlaps between aquifers.
async function decode(tile: Tile, region: Bounds, ncRegion: boolean, pause: ReturnType<typeof workSlice>) {
  if (!tile.data) return [];
  const layer = new VectorTile(new PbfReader(tile.data)).layers["principal-aquifers"];
  if (!layer || layer.extent !== tileSize || layer.length > 128) throw new Error("Unsupported aquifer tile.");
  const x0 = tile.x * tileSize,
    y0 = tile.y * tileSize;
  const l = Math.max(x0, region[0]),
    t = Math.max(y0, region[1]);
  const r = Math.min(x0 + tileSize, region[2]),
    b = Math.min(y0 + tileSize, region[3]);
  const mask: Ring = [
    [l, t],
    [r, t],
    [r, b],
    [l, b],
    [l, t],
  ];
  const results: GroundAquifer[] = [];
  let count = 0;
  for (let i = 0; i < layer.length; i++) {
    const wait = pause();
    if (wait) await wait;
    const feature = layer.feature(i);
    if (feature.type !== 3) throw new Error("Expected polygons.");
    const [left, top, right, bottom] = feature.bbox();
    if (x0 + right <= l || y0 + bottom <= t || x0 + left >= r || y0 + top >= b) continue;
    const polygons: Ring[][] = classifyRings(feature.loadGeometry()).map((polygon) =>
      polygon.map((ring) =>
        ring.map(({ x, y }): XY => {
          if (++count > 60000 || !Number.isFinite(x + y) || Math.abs(x) > 8192 || Math.abs(y) > 8192)
            throw new Error("Oversized aquifer geometry.");
          return [x + x0, y + y0];
        }),
      ),
    );
    // Most islands in the detailed coastal tiles lie wholly inside or
    // outside the clip. Avoid a large sweep across thousands of them.
    const clipped: Ring[][] = [];
    const crossing: Ring[][] = [];
    for (const poly of polygons) {
      const { left: minX, top: minY, width, height } = bounds(poly[0]);
      const maxX = minX + width,
        maxY = minY + height;
      if (maxX <= l || minX >= r || maxY <= t || minY >= b) continue;
      if (minX >= l && minY >= t && maxX <= r && maxY <= b) clipped.push(poly);
      else crossing.push(poly);
    }
    if (crossing.length) clipped.push(...clipping.intersection(crossing, [mask]));
    if (!clipped.length) continue;
    const aquifer = unit(feature.properties, ncRegion);
    aquifer.polygons = clipped;
    results.push(aquifer);
  }
  return results;
}

export async function loadAquifers(
  frame: Frame,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  gate = siteRetryGate(),
): Promise<AquiferData> {
  signal.throwIfAborted();
  const [lon, lat] = frame.toGeo(...center(frame.boundary));
  if (!Number.isFinite(lon + lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90)
    throw new Error("Invalid study center.");
  const extent = 150 / (3958.76 * rad),
    halfWidth = extent / Math.cos(Math.min(Math.abs(lat), 75) * rad);
  const source: GroundSource = {
    id: sourceId,
    title: "USGS Principal Aquifer Viewer",
    url: viewer,
    retrieved: new Date().toISOString().slice(0, 10),
    status: "outside",
    description:
      "Ground Water Atlas (1990–2000) and linked releases. Approx. 300 mi across. Generalized footprints can overlap and omit local aquifers. They cannot establish site boundaries, depth, yield or water quality.",
  };
  const result: AquiferData = {
    sources: [source],
    aquifers: [],
    box: [
      Math.max(-180, lon - halfWidth),
      Math.max(-90, lat - extent),
      Math.min(180, lon + halfWidth),
      Math.min(90, lat + extent),
    ],
  };
  if (!usSurveyArea([lon, lat, lon, lat]) || lon < -165 || lon > -64 || lat < 17 || lat > 69) {
    source.note = "Outside the U.S. principal aquifer map coverage.";
    return result;
  }
  const [w, s, e, n] = result.box;
  const region: Bounds = [toMapX(w), toMapY(n), toMapX(e), toMapY(s)];
  result.box = [lonOf(region[0]), latOf(region[3]), lonOf(region[2]), latOf(region[1])];
  const ncRegion = lon >= -84.4 && lon <= -75.3 && lat >= 33.7 && lat <= 36.6;
  const requests: Promise<Tile>[] = [];
  const deadline = siteDeadline(signal, 12500);
  for (let x = Math.floor(region[0] / tileSize); x * tileSize < region[2]; x++)
    for (let y = Math.floor(region[1] / tileSize); y * tileSize < region[3]; y++)
      requests.push(readTile(x, y, deadline, fetcher, gate));
  const tiles = await Promise.allSettled(requests);
  const pause = workSlice(signal);
  const groups = new Map<string, GroundAquifer>();
  const dates: string[] = [];
  let failed = 0;
  for (const item of tiles) {
    signal.throwIfAborted();
    if (item.status === "rejected") {
      failed++;
      continue;
    }
    try {
      const fragments = await decode(item.value, region, ncRegion, pause);
      for (const aq of fragments) {
        const other = groups.get(aq.id);
        if (
          other &&
          (aq.name !== other.name ||
            aq.code !== other.code ||
            aq.viewerCode !== other.viewerCode ||
            aq.url !== other.url ||
            aq.rock !== other.rock)
        )
          throw new Error("Inconsistent USGS aquifer identifiers.");
      }
      for (const aq of fragments) {
        const existing = groups.get(aq.id);
        if (existing) existing.polygons.push(...aq.polygons);
        else groups.set(aq.id, aq);
      }
      dates.push(item.value.retrieved);
    } catch {
      signal.throwIfAborted();
      failed++;
    }
  }
  if (dates.length) source.retrieved = dates.sort()[0];
  for (const aq of groups.values()) {
    const wait = pause();
    if (wait) await wait;
    const seam: Ring[][] = [],
      polygons: Ring[][] = [];
    for (const p of aq.polygons) {
      if (p[0].some(([x, y]) => x % tileSize === 0 || y % tileSize === 0)) seam.push(p);
      else polygons.push(p);
    }
    if (seam.length) polygons.push(...(seam.length === 1 ? seam : clipping.union(seam)));
    aq.polygons = polygons.map((p) => p.map((r) => r.map(([x, y]): XY => [lonOf(x), latOf(y)])));
    result.aquifers.push(aq);
  }
  if (failed) {
    source.status = dates.length ? "partial" : "unavailable";
    source.note = failed + " of " + tiles.length + " map tiles unavailable. Gaps have unknown coverage.";
  } else if (!result.aquifers.length) {
    source.status = "empty";
    source.note = "No principal aquifer mapped in this region. Local groundwater may still occur.";
  } else source.status = "ok";
  return result;
}

export function sampleAquifers(frame: Frame): AquiferData | undefined {
  if (
    frame.boundary.length !== sample.boundary.length ||
    !sample.boundary.every(([x, y, lon, lat], i) => {
      const [a, b] = frame.boundary[i],
        [lng, north] = frame.toGeo(a, b);
      return Math.hypot(a - x, b - y) < 0.001 && Math.hypot(lng - lon, north - lat) < 1e-7;
    })
  )
    return;
  return structuredClone(sample.data) as unknown as AquiferData;
}
