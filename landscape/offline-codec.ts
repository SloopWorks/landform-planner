import type { Dataset, Site, Evidence, Edits, Plan, Transform } from "./model.ts";
import type { Layers } from "./paint.ts";
import type { XY } from "./types.ts";

export interface OfflineState {
  version: 1;
  site: Site;
  data: Evidence;
  edits: Edits;
  maps: Layers;
  probe: XY;
  rain: number;
  gw?: import("./groundwater.ts").GroundState;
  atlas?: import("./atlas.ts").AtlasState;
  sub?: import("./subsurface.ts").SubState;
  threshold?: number;
  settings: Plan["settings"] & { maxCandidates?: number };
  baseLayers: Record<string, boolean | string>;
  bundled: boolean;
  metric: boolean;
  terrain: boolean;
  exaggeration: string;
  interval: string;
}

// Store just the view, including any byte offset, without rounding floats or
// losing the NaN cells that distinguish missing elevations from zero heights.
export function base64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 16384) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 16384)));
  }
  return btoa(chunks.join(""));
}

const maxChars = 48 * 1024 * 1024;
const formats = { u8: Uint8Array, i16: Int16Array, f32: Float32Array };
const invalid = () => new Error("The offline study is incomplete or uses an unsupported format.");

function encodeValue(key: string, value: unknown) {
  // Zoom detail uses transient server windows. Keep the site's georeferenced
  // overview itself, never the online provider, worker or object handles.
  if (key === "detailSource") return undefined;
  if (!ArrayBuffer.isView(value)) return value;
  const format =
    value instanceof Float32Array
      ? "f32"
      : value instanceof Int16Array
        ? "i16"
        : value instanceof Uint8Array
          ? "u8"
          : null;
  if (!format || value.byteLength > maxChars * 0.75) throw invalid();
  return { $grid: format, bytes: base64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) };
}

function decodeValue(_key: string, value: unknown) {
  if (!value || typeof value !== "object" || !Object.hasOwn(value, "$grid")) return value;
  const { $grid, bytes } = value as { $grid: keyof typeof formats; bytes: unknown };
  if (!Object.hasOwn(formats, $grid) || typeof bytes !== "string") throw invalid();
  const binary = atob(bytes);
  const array = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) array[i] = binary.charCodeAt(i);
  return new formats[$grid](array.buffer);
}

export function validateImage(image: string): string {
  if (
    image.length > 24 * 1024 * 1024 ||
    !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image)
  )
    throw new Error("The overview image is missing or cannot be included safely.");
  return image;
}

/** Inert JSON embedded as script text. Escape every '<', including end tags and comments. */
export function encodeStudy(state: OfflineState): string {
  if (state.site.dataset?.aerial) validateImage(state.site.dataset.aerial);
  const json = JSON.stringify(state, encodeValue).replaceAll("<", "\\u003c");
  if (json.length > maxChars)
    throw new Error("The study is too large for one offline file. Try a smaller outline.");
  return json;
}

export function decodeStudy(json: string): OfflineState {
  if (!json || json.length > maxChars) throw invalid();
  try {
    const state: OfflineState = JSON.parse(json, decodeValue);
    const d = state.site.dataset as
      (Dataset & { elevations: unknown; rows: number; columns: number }) | undefined;
    if (
      state.version !== 1 ||
      !Array.isArray(state.site.boundary) ||
      state.site.boundary.length < 3 ||
      !state.data.cover ||
      !state.data.soils ||
      !state.settings ||
      !state.maps ||
      !state.edits ||
      !Array.isArray(state.probe) ||
      state.probe.length !== 2 ||
      !state.probe.every(Number.isFinite)
    )
      throw invalid();
    if (d) {
      if (
        !(d.elevations instanceof Float32Array || d.elevations instanceof Int16Array) ||
        !Number.isInteger(d.columns) ||
        !Number.isInteger(d.rows) ||
        Math.min(d.columns, d.rows) < 2 ||
        d.elevations.length !== d.columns * d.rows ||
        d.elevations.length > 1_300_000
      )
        throw invalid();
      if (d.aerial) validateImage(d.aerial);
    }
    return state;
  } catch {
    throw invalid();
  }
}

/** Rebuild the live survey's projection with the app's existing proj4 bundle.
 * Its reference frame is in meters, while the planner's coordinates are feet. */
export function restoreProjection(site: Site, transform: (site: Site) => Transform | null): void {
  const d = site.dataset;
  if (!d?.live) return;
  if (!d.referenceFrame || !d.crs || !/^EPSG:32[67](?:0[1-9]|[1-5]\d|6[01])$/.test(d.crs)) throw invalid();
  // proj4js includes all UTM zones. Supply the UPS definition at either pole.
  const crs = d.crs.endsWith("61")
    ? "+proj=stere +lat_0=" +
      (d.crs === "EPSG:32661" ? 90 : -90) +
      " +lon_0=0 +k=0.994 +x_0=2000000 +y_0=2000000 +datum=WGS84 +units=m +no_defs"
    : d.crs;
  const projection = transform({ ...site, dataset: { ...d, crs, extent: d.referenceFrame } });
  if (!projection) throw invalid();
  Object.assign(d, { toGeographic: projection.toGeo, toLocal: projection.toLocal });
}
