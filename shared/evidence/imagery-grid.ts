import type { GeoTIFFImage } from "geotiff";
import clipping from "polygon-clipping";
import proj4 from "proj4";
import type { imageryRegions } from "../sources/imagery.ts";

export type ImageryRegion = (typeof imageryRegions)[number];
export type ImageryFrame = {
  epsg: number;
  west: number;
  south: number;
  east: number;
  north: number;
  columns: number;
  rows: number;
};
type Point = [number, number];
export type Footprint = Point[][];

// These WGS84 interiors only qualify a catalog lookup. An edition's actual
// footprint (e.g. the selected areas of VT 2023) still has to intersect.
// Use full EPSG identifiers to distinguish north and south UTM false northings.
type LocalRegion = Exclude<ImageryRegion, "us" | "conus">;
type Interior = { epsgs: number[] } & ({ ring: Point[] } | { parts: Point[][] });
const regions: Record<LocalRegion, Interior> = {
  // Inland approximations for Mallorca, Menorca, Eivissa and Formentera.
  // A frame must fit in one part. Never join islands across open water.
  "es-ib": {
    epsgs: [32631],
    parts: [
      [[2.43,39.55],[2.62,39.71],[2.91,39.84],[3.09,39.88],[3.10,39.78],[3.23,39.71],
       [3.34,39.72],[3.38,39.62],[3.13,39.36],[3.04,39.32],[2.84,39.40],[2.75,39.55],[2.59,39.56]],
      [[3.85,39.97],[3.93,40.02],[4.07,40.03],[4.20,39.98],[4.28,39.89],[4.21,39.86],[4,39.94]],
      [[1.27,38.94],[1.35,39.01],[1.51,39.07],[1.57,39.02],[1.40,38.90],[1.33,38.89]],
      [[1.40,38.695],[1.43,38.72],[1.46,38.71],[1.46,38.69],[1.41,38.68]],
    ],
  },
  nc: {
    epsgs: [32617, 32618],
    ring: [
      [-84.25, 35.02], [-84.25, 35.21], [-83.6, 35.52], [-82.86, 35.72],
      [-82.42, 35.98], [-81.94, 36.14], [-81.66, 36.53], [-75.8, 36.53],
      [-75.51, 35.74], [-75.51, 35.2], [-77.14, 34.62], [-77.96, 33.86],
      [-78.56, 33.9], [-79.7, 34.84], [-80.8, 34.84], [-80.91, 35.16],
      [-81.36, 35.18], [-82.3, 35.2], [-83.15, 35.02],
    ],
  },
  ct: {
    epsgs: [32618, 32619],
    ring: [
      [-73.42, 41.22], [-73.42, 41.96], [-71.87, 41.96],
      [-71.87, 41.42], [-72.35, 41.33], [-72.95, 41.29],
    ],
  },
  dc: {
    epsgs: [32618],
    ring: [
      [-77.095, 38.937], [-77.04, 38.987], [-76.92, 38.892],
      [-77.005, 38.825], [-77.048, 38.89], [-77.055, 38.91],
    ],
  },
  ky: {
    epsgs: [32616, 32617],
    ring: [
      [-88.95, 36.65], [-88.7, 37.06], [-86.6, 37.7], [-85.55, 38.26],
      [-84.6, 38.65], [-83.1, 38.2], [-82.78, 37.55], [-84.05, 36.69],
    ],
  },
  or: {
    epsgs: [32610, 32611],
    ring: [
      [-124.05, 42.05], [-123.82, 45.95], [-123.2, 45.95], [-122.75, 45.56],
      [-121, 45.53], [-118.8, 45.9], [-117.25, 45.9], [-117.25, 42.05],
    ],
  },
  in: {
    epsgs: [32616, 32617],
    ring: [
      [-87.35, 38.24], [-87.35, 41.56], [-86.85, 41.65],
      [-84.88, 41.65], [-84.88, 39.24], [-85.26, 38.91], [-86, 38.44],
    ],
  },
  ma: {
    epsgs: [32618, 32619],
    ring: [
      [-73.29, 42.08], [-73.0, 42.69], [-71.42, 42.66],
      [-71.1, 42.62], [-71.03, 42.35], [-71.25, 42.07],
    ],
  },
  // NH GRANIT and VCGI. Omit the shared river border and the coastal strip.
  nh: {
    epsgs: [32618, 32619],
    ring: [
      [-72.32, 42.8], [-72.26, 43.27], [-72.15, 43.6], [-72.01, 43.87],
      [-71.96, 44.16], [-71.81, 44.27], [-71.54, 44.34], [-71.32, 44.88],
      [-71.17, 44.88], [-71.1, 44.1], [-71.08, 43.34], [-71.21, 42.88], [-71.46, 42.8],
    ],
  },
  vt: {
    epsgs: [32618, 32619],
    ring: [
      [-73.15, 42.8], [-73.17, 43.56], [-73.15, 44.12], [-73.22, 44.42], [-73.22, 44.6],
      [-73.14, 44.85], [-72.02, 44.85], [-71.74, 44.7], [-71.84, 44.5], [-72.09, 44.41],
      [-72.2, 44.1], [-72.45, 43.75], [-72.55, 43.3], [-72.67, 42.8],
    ],
  },
  // StratMap county interiors around Bryan–College Station and Tyler.
  "tx-brazos": {
    epsgs: [32614],
    ring: [
      [-96.4, 30.57], [-96.44, 30.68], [-96.4, 30.78], [-96.3, 30.78],
      [-96.22, 30.65], [-96.24, 30.54], [-96.32, 30.52],
    ],
  },
  "tx-smith": {
    epsgs: [32615],
    ring: [
      [-95.48, 32.22], [-95.48, 32.47], [-95.15, 32.47], [-95.13, 32.28], [-95.27, 32.22],
    ],
  },
  // Geospatial Ontario project areas (data.ontario.ca/dataset/open-ontario-imagery).
  // Restrict the two northern projects to the Sudbury and Thunder Bay blocks.
  "on-drape": {
    epsgs: [32618],
    ring: [
      [-76.5, 44.55], [-76.5, 45.22], [-76.12, 45.27], [-75.91, 45.31],
      [-75.76, 45.35], [-75.66, 45.39], [-75.4, 45.42], [-75.16, 45.42],
      [-75.03, 45.12], [-75.65, 44.83], [-76.32, 44.55],
    ],
  },
  "on-swoop": {
    epsgs: [32617],
    ring: [
      [-81.95, 42.72], [-82.05, 43.06], [-81.65, 43.21], [-81.52, 43.64],
      [-80.72, 43.85], [-80.36, 43.56], [-80.12, 43.06], [-80.62, 42.81], [-81.1, 42.72],
    ],
  },
  "on-scoop": {
    epsgs: [32617],
    ring: [
      [-79.69, 43.71], [-79.8, 44], [-79.8, 44.66], [-79.35, 44.92],
      [-78.05, 44.88], [-78.05, 44.12], [-78.38, 44.07], [-79.25, 43.82], [-79.45, 43.7],
    ],
  },
  "on-algonquin": {
    epsgs: [32617],
    ring: [
      [-78.62, 45.52], [-78.62, 45.73], [-78.38, 45.73], [-78.38, 45.52],
    ],
  },
  "on-coop": {
    epsgs: [32617],
    ring: [
      [-81.35, 46.35], [-81.35, 46.64], [-80.89, 46.79], [-80.65, 46.65], [-80.6, 46.38],
    ],
  },
  "on-nwoop": {
    epsgs: [32616],
    ring: [
      [-89.5, 48.3], [-89.5, 48.53], [-89.24, 48.54], [-89.23, 48.44], [-89.26, 48.38], [-89.31, 48.3],
    ],
  },
  // Inset from the GeoNB published EPSG:2953 service envelopes and
  // the provincial boundary. Only a returned primary footprint can cover a study.
  "nb-2014": {
    epsgs: [32620],
    ring: [[-64.91, 46.04], [-64.91, 46.16], [-64.65, 46.16], [-64.65, 46.04]],
  },
  "nb-2015": {
    epsgs: [32619, 32620],
    ring: [
      [-67.24, 45.35], [-67.24, 45.73], [-67.59, 46], [-67.59, 46.15],
      [-64.54, 46.15], [-64.56, 46.02], [-65.25, 45.72], [-65.81, 45.43], [-66.56, 45.33],
    ],
  },
  "nb-2016": {
    epsgs: [32619, 32620],
    ring: [
      [-67.68, 46.05], [-67.69, 47.05], [-67.41, 47.4], [-66.53, 47.78],
      [-65.77, 47.46], [-65.22, 47.18], [-65.22, 46.79], [-64.83, 46.2], [-64.56, 46.16], [-64.57, 46.05],
    ],
  },
  "nb-2017": {
    epsgs: [32619, 32620],
    ring: [
      [-67.24, 45.35], [-67.24, 45.73], [-67.68, 46.05], [-67.69, 47.05],
      [-67.41, 47.4], [-66.53, 47.78], [-65.77, 47.46], [-65.22, 47.18],
      [-65.22, 46.79], [-64.83, 46.2], [-64.54, 46.15], [-64.56, 46.02],
      [-65.25, 45.72], [-65.81, 45.43], [-66.56, 45.33],
    ],
  },
  "nb-2021": {
    epsgs: [32620],
    ring: [[-64.56, 46.195], [-64.56, 46.24], [-64.48, 46.231], [-64.41, 46.195]],
  },
  "nb-2023": {
    epsgs: [32619],
    ring: [[-66.78, 45.86], [-66.78, 46.04], [-66.52, 46.04], [-66.52, 45.86]],
  },
  "nb-2025": {
    epsgs: [32619, 32620],
    ring: [
      [-66.57, 45.33], [-66.57, 46.22], [-64.91, 46.22], [-64.54, 46.15],
      [-64.56, 46.02], [-65.25, 45.72], [-65.81, 45.43],
    ],
  },
  "nz-dunedin": {
    epsgs: [32759],
    ring: [
      [170.47, -45.891], [170.47, -45.849], [170.514, -45.849], [170.515, -45.87],
      [170.503, -45.881], [170.497, -45.891],
    ],
  },
};

function pair(p: readonly [number, number]) {
  return Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

// Generalize inland from the Canadian boundary in assets/provider-regions.mjs
// (Natural Earth) and the IBWC U.S.–Mexico continental boundary map. The old
// terrain envelope includes Ontario and northern Mexico. Imagery searches
// stay on one side of the border even when a terrain study spans both sides.
const conus: Point[] = [
  [-124.9, 48.23], [-123.15, 48.2], [-122.77, 48.42], [-122.65, 48.95],
  [-95.3, 48.95], [-95, 48.65], [-94.2, 48.6], [-93.9, 48.45], [-93, 48.46],
  [-92.68, 48.33], [-92.2, 48.14], [-91.8, 47.95], [-89.28, 47.9], [-88.48, 48.15],
  [-85, 46.86], [-84.65, 46.4], [-84.28, 46.39], [-84.16, 46.11], [-84.08, 45.98],
  [-83.76, 45.95], [-83.74, 45.68], [-82.68, 45.24], [-82.29, 43.63], [-82.61, 42.78],
  [-82.7, 42.62], [-83.12, 42.35], [-83.24, 42.09], [-83.23, 41.87], [-82.69, 41.57],
  [-82.45, 41.58], [-81.22, 42.1], [-80.2, 42.3], [-78.99, 42.73], [-78.83, 42.89], [-78.96, 43.24],
  [-78.7, 43.53], [-76.9, 43.54], [-76.27, 44.1], [-75.91, 44.25], [-75.25, 44.72],
  [-74.66, 44.95], [-71.42, 44.95], [-71.22, 45.21], [-70.7, 45.13], [-70.24, 45.76],
  [-70.1, 46.14], [-69.23, 47.22], [-68.8, 47.12], [-68.05, 47.12], [-67.94, 47.06],
  [-67.94, 45.62], [-67.57, 45.52], [-67.57, 45.18], [-67.17, 45], [-67.23, 44.5],
  [-69.65, 41.1], [-74.84, 38], [-75, 35], [-80, 31], [-80.05, 26], [-80.5, 25.1],
  [-82, 24.4], [-84, 29.5], [-88.1, 29.8], [-90, 28.7], [-94.7, 29], [-97.2, 26.15],
  [-97.54, 26.16], [-98.6, 26.34], [-99.21, 26.8], [-99.29, 27.6], [-100.35, 28.92],
  [-100.8, 29.6], [-101.5, 29.96], [-102.6, 30], [-103.41, 29.4], [-104.46, 30.05],
  [-104.7, 30.75], [-106.38, 31.87], [-106.65, 31.9], [-108.15, 31.9], [-108.4, 31.45],
  [-111.06, 31.45], [-114.57, 32.6], [-114.7, 32.83], [-115.05, 32.81],
  [-117.3, 32.64], [-121, 34.1], [-124.9, 40.4],
];
const usMasks: Point[][] = [
  conus,
  [
    [-188, 51], [-188, 53.5], [-171, 55.6], [-168, 65.5], [-167, 72], [-141.1, 72],
    [-141.1, 60.07], [-139.45, 60.02], [-137.49, 58.79], [-136.4, 59.08], [-135.78, 59.45],
    [-135.2, 59.26], [-134.53, 58.8], [-133.76, 58.5], [-132.65, 57.38], [-132.02, 56.55],
    [-130.55, 56.05], [-130.55, 54.85], [-133.1, 54.86], [-141.1, 59], [-151, 57], [-177, 51],
  ],
  rectangle(-161, 18, -154, 23)[0], // Hawaii
  rectangle(-67.5, 17.8, -65.1, 18.6)[0], // Puerto Rico
  rectangle(-65.1, 17.6, -64.6, 18.35)[0], // U.S. Virgin Islands
  rectangle(144, 13, 146, 21)[0], // Guam and Northern Mariana Islands
];

// Unwrap the Aleutians before calculating a window's longitude extrema.
function longitude(lon: number) {
  return lon >= 172 ? lon - 360 : lon;
}

function contains(ring: Point[], point: readonly [number, number]) {
  const lon = longitude(point[0]), lat = point[1];
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x, y] = ring[i], [u, v] = ring[j];
    // Points on an edge are ambiguous regardless of edge direction.
    if (lon >= Math.min(x, u) && lon <= Math.max(x, u) && lat >= Math.min(y, v) && lat <= Math.max(y, v) &&
        Math.abs((lon - x) * (v - y) - (lat - y) * (u - x)) < 1e-12) return false;
    if ((y > lat) !== (v > lat) && lon < x + ((lat - y) * (u - x)) / (v - y)) inside = !inside;
  }
  return inside;
}

function maskAt(region: ImageryRegion, point: readonly [number, number]) {
  if (!pair(point) || Math.abs(point[0]) > 180 || Math.abs(point[1]) > 90 || typeof region !== "string") return;
  if (region === "us") return usMasks.find((ring) => contains(ring, point));
  if (region === "conus") return contains(conus, point) ? conus : undefined;
  if (!Object.hasOwn(regions, region)) return;
  const bounds = regions[region];
  if ("parts" in bounds) return bounds.parts.find(ring => contains(ring, point));
  return contains(bounds.ring, point) ? bounds.ring : undefined;
}

export function imageryRegionPoint(region: ImageryRegion, point: readonly [number, number]): boolean {
  return Boolean(maskAt(region, point));
}

function validFrame(frame: ImageryFrame) {
  if (!frame) return false;
  const { epsg, west, south, east, north, columns, rows } = frame;
  return Number.isInteger(epsg) && ((epsg >= 32601 && epsg <= 32660) || (epsg >= 32701 && epsg <= 32760))
    && [west, south, east, north].every(Number.isFinite)
    && west >= 0 && west < east && east <= 1_000_000
    && south >= 0 && south < north && north <= 10_000_000
    && [columns, rows].every((size) => Number.isSafeInteger(size) && size > 0);
}

function rectangle(w: number, s: number, e: number, n: number): Footprint {
  return [[[w, s], [w, n], [e, n], [e, s], [w, s]]];
}

/** Check the projected window without accepting a separately supplied pin. */
export function coversImageryRegion(region: ImageryRegion, frame: ImageryFrame): boolean {
  if (!validFrame(frame) || typeof region !== "string") return false;
  const { west, south, east, north, epsg } = frame;
  if (Math.max(east - west, north - south) > 100_000) return false;
  const national = region === "us" || region === "conus";
  if (national ? epsg > 32660 : !Object.hasOwn(regions, region) || !regions[region].epsgs.includes(epsg)) return false;
  try {
    const crs = proj4("EPSG:4326", "EPSG:" + epsg);
    const ring = maskAt(region, crs.inverse<Point>([(west + east) / 2, (south + north) / 2]));
    if (!ring) return false;
    const covered = (w: number, s: number, e: number, n: number, depth: number): boolean => {
      // UTM edges curve in longitude/latitude. In either hemisphere latitude
      // reaches an extremum at the central meridian, if crossed.
      const xs = [w, e];
      if (w < 500000 && e > 500000) xs.push(500000);
      const points: Point[] = [];
      for (const x of xs) for (const y of [s, n]) {
        const p = crs.inverse<Point>([x, y]);
        if (!contains(ring, p)) return false;
        const [u, v] = crs.forward(p);
        if (!(Math.hypot(x - u, y - v) <= 0.01)) return false;
        points.push(p);
      }
      const lons = points.map(([x]) => longitude(x)), lats = points.map(([, y]) => y);
      // Include a small margin around the envelope so that tangency at a
      // concave vertex cannot count as proof of interior coverage.
      const margin = 1e-6;
      const envelope = rectangle(
        Math.min(...lons) - margin, Math.min(...lats) - margin,
        Math.max(...lons) + margin, Math.max(...lats) + margin,
      );
      if (!clipping.difference(envelope, [ring]).length) return true;
      // A broad envelope can extend beyond the real window. Refine just
      // ambiguous border cases. Both halves must pass, with no sampling gap.
      if (!depth) return false;
      const x = (w + e) / 2, y = (s + n) / 2;
      return e - w >= n - s
        ? covered(w, s, x, n, depth - 1) && covered(x, s, e, n, depth - 1)
        : covered(w, s, e, y, depth - 1) && covered(w, y, e, n, depth - 1);
    };
    return covered(west, south, east, north, 3);
  } catch {
    return false;
  }
}

function clippedFootprint(crop: Footprint, rings: Footprint) {
  if (!Array.isArray(rings) || !rings.length || rings.length > 32) return;
  let vertices = 0;
  for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length < 4 || ring.length > 2048) return;
    vertices += ring.length;
    if (vertices > 4096 || !ring.every(pair)) return;
    const [x, y] = ring[0], last = ring[ring.length - 1];
    if (x !== last[0] || y !== last[1]) return;
    let area = 0;
    for (let i = 1; i < ring.length; i++) {
      const [a, b] = ring[i - 1], [c, d] = ring[i];
      area += (a - x) * (d - y) - (b - y) * (c - x);
    }
    if (!Number.isFinite(area) || !area) return;
  }
  // ArcGIS rings are unordered. XOR treats multipart exteriors and holes
  // by parity regardless of winding. A shared edge alone has no area.
  const [first, ...rest] = rings;
  const footprint = rest.length ? clipping.xor([first], ...rest.map((r) => [r])) : [first];
  return footprint.length ? clipping.intersection(crop, footprint) : undefined;
}

/** The frame and all rings use the same projected east/north coordinates. */
export function intersectsImagery(frame: ImageryFrame, rings: Footprint, within?: Footprint): boolean {
  if (!validFrame(frame)) return false;
  try {
    const crop = rectangle(frame.west, frame.south, frame.east, frame.north);
    const area = clippedFootprint(crop, rings);
    if (!area?.length || !within) return Boolean(area?.length);
    const other = clippedFootprint(crop, within);
    return Boolean(other?.length && clipping.intersection(area, other).length);
  } catch {
    return false;
  }
}

/** Each selected pin must intersect. Their union must leave no uncovered area. */
export function coversImageryFrame(frame: ImageryFrame, footprints: Footprint[]): boolean {
  if (!validFrame(frame) || !Array.isArray(footprints) || !footprints.length || footprints.length > 12) return false;
  try {
    const crop = rectangle(frame.west, frame.south, frame.east, frame.north);
    const pieces = [];
    for (const rings of footprints) {
      const part = clippedFootprint(crop, rings);
      if (!part?.length) return false;
      pieces.push(part);
    }
    return !clipping.difference(crop, ...pieces).length;
  } catch {
    return false;
  }
}

/** North-up PixelIsArea frame. dx and dy are signed, cx and cy locate the first sample centre. */
export function imageryAffine(frame: ImageryFrame) {
  if (!validFrame(frame)) throw Error("Unsupported projected imagery frame.");
  return affine(frame);
}

function affine(frame: ImageryFrame) {
  const { west, north, east, south, columns, rows } = frame;
  const dx = (east - west) / columns, dy = (south - north) / rows;
  return { west, north, dx, dy, cx: west + dx / 2, cy: north + dy / 2 };
}

type GridOptions = {
  epoch?: number;
  expectedEpoch?: number;
  noData?: number | null;
  allowMatrix?: boolean;
};

// An EPSG code already identifies the datum and horizontal units. Reject
// contradictory supplemental keys, duplicate entries and custom projections.
// Read the raw directory because geotiff.js does not name epoch key 5120.
function gridReference(image: GeoTIFFImage, epsg: number, options: GridOptions) {
  const tags = image.fileDirectory;
  const keys = tags.getValue("GeoKeyDirectory");
  if (!(keys instanceof Uint16Array) || keys[0] !== 1 || keys[1] !== 1 || keys[2] > 1 ||
      keys[3] > 128 || keys.length !== 4 * (1 + keys[3])) return;
  const seen = new Set<number>();
  let epoch = options.epoch;
  const geographic = epsg === 4326;
  const codes = new Map([
    [1024, geographic ? 2 : 1], [1025, 1], [2048, 4326], [2050, 6326], [2051, 8901],
    [2052, 9001], [2056, 7030],
  ]);
  const wgs84 = new Map([
    [2053, 1], [2055, Math.PI / 180], [2057, 6378137], [2058, 6356752.314245],
    [2059, 298.257223563], [2061, 0],
  ]);
  if (!geographic) {
    codes.set(3072, epsg);
    codes.set(3076, 9001);
    wgs84.set(3077, 1);
  }
  for (let i = 4; i < keys.length; i += 4) {
    const id = keys[i], source = keys[i + 1], count = keys[i + 2], offset = keys[i + 3];
    if (seen.has(id)) return;
    seen.add(id);
    if (codes.has(id)) {
      if (source !== 0 || count !== 1 || offset !== codes.get(id)) return;
    } else if (id === 2054 || (geographic && id === 2060)) {
      if (source !== 0 || count !== 1 || (offset !== 9102 && offset !== 9122)) return;
    } else if (id === 5120 || wgs84.has(id)) {
      const values = tags.getValue("GeoDoubleParams");
      if (source !== 34736 || count !== 1 || !(values instanceof Float64Array)) return;
      const value = values[offset];
      if (!Number.isFinite(value)) return;
      if (id === 5120) {
        if (epoch !== undefined && value !== epoch) return;
        epoch = value;
      } else {
        const standard = wgs84.get(id)!;
        if (Math.abs(value - standard) > Math.abs(standard) * 1e-11) return;
      }
    } else if (geographic) {
      // Geographic exports have no projected axes, custom transformation or
      // vertical CRS. Only the model and geographic citations may supplement them.
      if (id !== 1026 && id !== 2049) return;
      const text = tags.getValue("GeoAsciiParams");
      if (source !== 34737 || !count || typeof text !== "string" || offset + count > text.length) return;
    } else if ((id >= 3074 && id <= 3095) || id === 2062) return;
  }
  if (![1024, 1025, geographic ? 2048 : 3072].every((k) => seen.has(k)) ||
      (epoch !== undefined && (!Number.isFinite(epoch) || epoch < 1900 || epoch > 2100)) ||
      (options.expectedEpoch !== undefined && options.expectedEpoch !== epoch)) return;
  return { epoch: epoch ?? null };
}

// Match the northUpAnchor policy without importing browser raster code into the Worker.
function northUp(image: GeoTIFFImage, allowMatrix: boolean) {
  const tags = image.fileDirectory;
  const tie = tags.getValue("ModelTiepoint"), scale = tags.getValue("ModelPixelScale");
  const m = tags.getValue("ModelTransformation");
  if (tags.hasTag("Orientation") && tags.actualizedFields.get(274) !== 1) return;
  if (m) {
    if (!allowMatrix || tie || scale || !(m instanceof Float64Array) || m.length !== 16 || !m.every(Number.isFinite) ||
        m[0] <= 0 || m[5] >= 0 || m[15] !== 1 ||
        [1, 2, 4, 6, 8, 9, 12, 13, 14].some((i) => m[i] !== 0)) return;
    return { west: m[3], north: m[7], dx: m[0], dy: m[5] };
  }
  if (!(tie instanceof Float64Array) || !(scale instanceof Float64Array) ||
      tie.length !== 6 || scale.length !== 3 || !tie.every(Number.isFinite) ||
      !scale.every(Number.isFinite) || tie[0] !== 0 || tie[1] !== 0 || tie[2] !== 0 ||
      scale[0] <= 0 || scale[1] <= 0) return;
  return { west: tie[3], north: tie[4], dx: scale[0], dy: -scale[1] };
}

// Check both edges and accumulated drift over the full window. The absolute
// tolerance is in the model's units, capped at 1% of the finer pixel spacing.
/** Pyramid levels can omit their grid tags but declare their own fill.
 * null means absent, undefined means malformed. */
export function imageryNoData(image: GeoTIFFImage, geographic = false) {
  // Legacy geographic exports can omit the ASCII terminator. Do not truncate
  // the last digit, accept an empty string as zero or parse a non-decimal token.
  const raw = image.fileDirectory.getValue("GDAL_NODATA");
  if (raw === undefined) return null;
  if (typeof raw !== "string" || (!geographic && !raw.endsWith("\0"))) return;
  const token = raw.replace(/\0$/, "").trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)) return;
  const noData = Number(token);
  return Number.isFinite(noData) ? noData : undefined;
}

function checkedGrid(image: GeoTIFFImage, frame: ImageryFrame, options: GridOptions) {
  const reference = gridReference(image, frame.epsg, options);
  const actual = northUp(image, options.allowMatrix === true);
  if (!reference || !actual) return;
  const expected = affine(frame);
  const { west, north, dx, dy } = actual;
  const geographic = frame.epsg === 4326;
  const tolerance = Math.min(geographic ? 1e-8 : 0.001, Math.min(expected.dx, -expected.dy) / 100);
  if (Math.max(
    Math.abs(west - frame.west), Math.abs(north - frame.north),
    Math.abs(west + dx * frame.columns - frame.east), Math.abs(north + dy * frame.rows - frame.south),
    Math.abs(dx - expected.dx) * frame.columns, Math.abs(dy - expected.dy) * frame.rows,
  ) > tolerance) return;
  const noData = imageryNoData(image, geographic);
  if (noData === undefined || (options.noData !== undefined && options.noData !== noData)) return;
  return { expected, actual, ...reference, noData };
}

/** This validates grid geometry only. The decoder owns sample, mask and byte checks. */
export function validateImageryGrid(image: GeoTIFFImage, frame: ImageryFrame, options: GridOptions = {}) {
  if (!validFrame(frame)) return;
  try {
    if (image.getWidth() !== frame.columns || image.getHeight() !== frame.rows) return;
    const grid = checkedGrid(image, frame, options);
    if (!grid) return;
    return { ...grid.expected, epoch: grid.epoch, noData: grid.noData };
  } catch {
    return;
  }
}

/** Geographic map exports use longitude and latitude in degrees, in that order.
 * The provider may resize a crop. Retain the actual spacing for pixel lookup. */
export function validateGeographicGrid(image: GeoTIFFImage, bounds: readonly number[]) {
  try {
    const [west, south, east, north] = bounds;
    const columns = image.getWidth(), rows = image.getHeight();
    if (bounds.length !== 4 || !bounds.every(Number.isFinite) ||
        !(west >= -180 && west < east && east <= 180 && south >= -90 && south < north && north <= 90) ||
        ![columns, rows].every((n) => Number.isSafeInteger(n) && n > 0)) return;
    const grid = checkedGrid(image, { epsg: 4326, west, south, east, north, columns, rows }, { allowMatrix: true });
    if (!grid) return;
    return { ...grid.actual, epoch: grid.epoch, noData: grid.noData };
  } catch {
    return;
  }
}

type Checkpoint = {
  id: string;
  independent: true;
  pixel: readonly [number, number];
  ground: readonly [number, number];
};
type Registration = {
  registration: "grid" | "checked" | "failed";
  checkpoints: number;
  residualM: number | null;
  maximumM: number | null;
};

/** Held-out controls only, zero-based centre indices and independent coordinates
 * in the very same projected CRS and epoch. Never refit the image to the checks. */
export function imageryCheckpoints(frame: ImageryFrame, checks: readonly Checkpoint[]): Registration {
  const invalid: Registration = { registration: "failed", checkpoints: 0, residualM: null, maximumM: null };
  if (!validFrame(frame) || !Array.isArray(checks) || checks.length > 4096) return invalid;
  if (!checks.length) return { ...invalid, registration: "grid" };
  const { dx, dy, cx, cy } = imageryAffine(frame);
  const ids = new Set<string>(), pixels = new Set<string>(), ground = new Set<string>();
  const corners = new Set<number>();
  let squares = 0, maximumM = 0;
  for (const check of checks) {
    if (!check || check.independent !== true || typeof check.id !== "string" || !check.id.trim() ||
        !pair(check.pixel) || !pair(check.ground)) return invalid;
    const [col, row] = check.pixel, [x, y] = check.ground;
    if (col < 0 || row < 0 || col > frame.columns - 1 || row > frame.rows - 1) return invalid;
    ids.add(check.id.trim());
    pixels.add(check.pixel.join(","));
    ground.add(check.ground.join(","));
    const residual = Math.hypot(cx + col * dx - x, cy + row * dy - y);
    squares += residual * residual;
    maximumM = Math.max(maximumM, residual);
    const u = (col + 0.5) / frame.columns, v = (row + 0.5) / frame.rows;
    if (Math.abs(u - 0.5) >= 0.25 && Math.abs(v - 0.5) >= 0.25)
      corners.add((u > 0.5 ? 1 : 0) + (v > 0.5 ? 2 : 0));
  }
  const checkpoints = checks.length;
  if (![ids, pixels, ground].every((set) => set.size === checkpoints) || !Number.isFinite(squares)) return invalid;
  const residualM = Math.sqrt(squares / checkpoints), pitch = Math.min(dx, -dy);
  const failed = residualM > pitch / 2 || maximumM > pitch;
  return { registration: failed ? "failed" : corners.size === 4 ? "checked" : "grid", checkpoints, residualM, maximumM };
}
