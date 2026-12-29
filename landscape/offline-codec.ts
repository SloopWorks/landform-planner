import { projectDraftSchema, type ProjectDraft } from "../shared/schema.ts";
import { filesIn, matchesMedia, MEDIA_MAX_ITEMS, MEDIA_MAX_TOTAL } from "../shared/mark-media.ts";
import { MAX_PROJECT_MARKS } from "../shared/project.ts";
import type { Dataset, Site, Evidence, Edits, Plan, Transform } from "./model.ts";
import type { Layers } from "./paint.ts";
import type { XY } from "./types.ts";
import { gradeStrokesSchema, type GradeStroke } from "../shared/grade.ts";

export interface OfflineState {
  version: 1;
  site: Site;
  gradeStrokes?: GradeStroke[];
  drawings?: ProjectDraft;
  /** Only files explicitly included with local drawings. Values are raw base64, never URLs. */
  drawingFiles?: Record<string, string>;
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
  if ("toBase64" in bytes && typeof bytes.toBase64 === "function") return bytes.toBase64();
  // Keep fallback slices on a multiple of three, so only the last slice
  // needs padding. Avoid a second full-size binary string for a video.
  const chunks: string[] = [];
  const stride = 3 * 4096;
  for (let i = 0; i < bytes.length; i += stride)
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + stride))));
  return chunks.join("");
}

const maxChars = 48 * 1024 * 1024;
// Keep the original study limit. Only validated file bytes may use this
// additional space, including base64 padding for individually encoded files.
const maxPayloadChars = maxChars + 4 * (Math.ceil(MEDIA_MAX_TOTAL / 3) + MEDIA_MAX_ITEMS * MAX_PROJECT_MARKS);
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
  if (!Object.hasOwn(formats, $grid) || typeof bytes !== "string" || bytes.length > maxChars) throw invalid();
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

function drawingEntries<T>(drawings?: ProjectDraft, files?: Record<string, T>) {
  const invalidFiles = () => new Error("Check the drawing attachments before saving the offline study.");
  const parsed = drawings && projectDraftSchema.safeParse(drawings);
  if (drawings !== undefined && !parsed?.success) throw invalidFiles();
  const references = parsed?.success ? filesIn(parsed.data.annotations) : [];
  if (files === undefined && !references.length) return [];
  if (
    !files ||
    typeof files !== "object" ||
    Array.isArray(files) ||
    Object.keys(files).length !== references.length
  )
    throw invalidFiles();
  return references.map((ref) => {
    if (!Object.hasOwn(files, ref.fileId)) throw invalidFiles();
    return { ref, value: files[ref.fileId] };
  });
}

/** Snapshot the selected files before starting any asynchronous work. No
 * remote retrieval, file names, transient previews or unreferenced bytes. */
export async function encodeDrawingFiles(drawings?: ProjectDraft, files?: Record<string, Blob>) {
  const entries = drawingEntries(drawings, files);
  if (!entries.length) return;
  const encoded: Record<string, string> = {};
  for (const { ref, value } of entries) {
    if (!(value instanceof Blob) || value.type !== ref.mime || value.size !== ref.bytes)
      throw new Error("A drawing attachment changed. Select the file again before saving.");
    encoded[ref.fileId] = base64(new Uint8Array(await value.arrayBuffer()));
  }
  return encoded;
}

function drawingChars(state: Pick<OfflineState, "drawings" | "drawingFiles">): number {
  let count = 0;
  for (const { ref, value } of drawingEntries(state.drawings, state.drawingFiles)) {
    if (typeof value !== "string" || value.length !== 4 * Math.ceil(ref.bytes / 3)) throw invalid();
    // Check the alphabet, exact padding and signature without allocating a
    // second decoded copy of every image or video just to validate it.
    const tail = value.slice(-4);
    const last = atob(tail);
    if (
      last.length !== ((ref.bytes - 1) % 3) + 1 ||
      btoa(last) !== tail ||
      /[^A-Za-z0-9+/]/.test(value.slice(0, -4))
    )
      throw invalid();
    const header = Uint8Array.from(atob(value.slice(0, 88)), (c) => c.charCodeAt(0));
    if (!matchesMedia(ref.mime, header)) throw invalid();
    count += value.length;
  }
  return count;
}

/** Inert JSON embedded as script text. Escape every '<', including end tags and comments.
 * Keep validated base64 separate so packing a large video into HTML avoids
 * copying its entire contents into the DOM and through outerHTML. */
export function studyParts(state: OfflineState): string[] {
  return prepareStudy(state)(state.site.dataset?.aerial, state.drawingFiles);
}

/** Freeze the selected generation before reading assets or attachments.
 * Only the checked image and the exact selected file bodies may arrive later. */
export function prepareStudy(state: OfflineState) {
  const { drawingFiles: _, site, ...rest } = state;
  const drawings = structuredClone(state.drawings);
  const token = site.dataset?.aerial ? crypto.randomUUID() : undefined;
  const frozen = token ? { ...site, dataset: { ...site.dataset, aerial: token } } : site;
  const json = JSON.stringify({ site: frozen, ...rest }, encodeValue).replaceAll("<", "\\u003c");
  const sections = token ? json.split(token) : [json];
  if (token && sections.length !== 2) throw invalid();
  return (aerial?: string, drawingFiles?: OfflineState["drawingFiles"]) => {
    if (!!aerial !== !!token) throw invalid();
    const mediaChars = drawingChars({ drawings, drawingFiles });
    const parts = aerial ? [sections[0], validateImage(aerial), sections[1]] : [json];
    if (drawingFiles) {
      parts[parts.length - 1] = parts[parts.length - 1].slice(0, -1) + ',"drawingFiles":{';
      let prefix = "";
      for (const [id, value] of Object.entries(drawingFiles)) {
        parts.push(prefix + '"' + id + '":"', value, '"');
        prefix = ",";
      }
      parts.push("}}");
    }
    if (parts.reduce((n, part) => n + part.length, 0) - mediaChars > maxChars)
      throw new Error("The study is too large for one offline file. Try a smaller outline.");
    return parts;
  };
}

export function encodeStudy(state: OfflineState): string {
  return studyParts(state).join("");
}

export function decodeStudy(json: string): OfflineState {
  if (!json || json.length > maxPayloadChars) throw invalid();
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
        d.proposedGrade ||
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
    if (state.gradeStrokes !== undefined && (!d || !gradeStrokesSchema.safeParse(state.gradeStrokes).success))
      throw invalid();
    if (json.length - drawingChars(state) > maxChars) throw invalid();
    if (state.drawings !== undefined) {
      const { annotations } = state.drawings;
      if (
        annotations.some((a) =>
          a.points.some(
            ([x, y]) => x < 0 || y < 0 || x > (d?.width ?? 1200) + 0.001 || y > (d?.height ?? 720) + 0.001,
          ),
        )
      )
        throw invalid();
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
