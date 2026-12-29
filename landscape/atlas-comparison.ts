import type { AtlasFrame, AtlasGrid } from "../shared/providers/atlas-contract.ts";
import type { Layout } from "./atlas-crops-raster.ts";
import { nativeIndices, noPixel, probeText, type HlsObservation } from "./atlas-hls.ts";
import { nativePixelAt } from "./atlas-hls-raster.ts";
import type { XY } from "./types.ts";

// Keep proof on the exact live read. A copy, a local import or the older
// prepared example can remain a visual reference without inheriting proof.
interface Registration {
  plan: Layout;
  dimensions: string;
  pixels: Uint16Array;
  date: string;
  grid: AtlasGrid;
  values: AtlasGrid["values"];
  epoch: number | null;
  hls?: HlsObservation;
}
const registrations = new WeakMap<AtlasFrame, Registration>();
export function registerMap(
  frame: AtlasFrame & { grid: AtlasGrid },
  plan: Layout,
  dimensions: string,
  pixels: Uint16Array,
  observation: HlsObservation | { epoch: number | null },
) {
  const { date, grid } = frame;
  const { epoch } = observation;
  const hls = "proof" in observation ? observation : undefined;
  // The proof applies to this exact sample vector, including its gaps.
  Object.freeze(grid.values);
  registrations.set(frame, { plan, dimensions, pixels, date, grid, values: grid.values, epoch, hls });
  return frame;
}
function aligned(f: AtlasFrame, record: Registration) {
  const {
    grid: g,
    plan: { grid: p },
  } = record;
  return (
    f.date === record.date &&
    f.grid === g &&
    g.values === record.values &&
    g.left === p.left &&
    g.top === p.top &&
    g.width === p.width &&
    g.height === p.height &&
    g.columns === p.columns &&
    g.rows === p.rows &&
    g.values.length === p.columns * p.rows
  );
}
function edition(f: AtlasFrame) {
  const annual = f.annual;
  if (
    !annual?.asset ||
    annual.verifiedYear !== annual.requestedYear ||
    f.date !== String(annual.verifiedYear)
  )
    return;
  // The annual reader already checked that a version suffix matches the requested year.
  return annual.release?.replace(/: *\d{4}$/, "");
}
function nativeHls(frame: AtlasFrame) {
  const record = registrations.get(frame);
  if (!record?.hls || !aligned(frame, record)) return;
  return record.hls.proof.date === frame.date && record.grid.unit === "NDVI" ? record : undefined;
}
export const verifiedHls = (frame: AtlasFrame) => !!nativeHls(frame);
function probeSample(frame: AtlasFrame, point: XY) {
  const record = nativeHls(frame);
  if (!record?.hls) return;
  const { plan, hls } = record;
  return { hls, pixel: nativePixelAt(plan, hls.proof.frame, point) };
}
export function hlsProbe(frame: AtlasFrame, point: XY) {
  const sample = probeSample(frame, point);
  return sample ? probeText(sample.hls, sample.pixel) : "";
}
// Undefined indicates an unverified frame. Null means no usable NDVI here.
export function hlsNdvi(frame: AtlasFrame, point: XY) {
  const sample = probeSample(frame, point);
  if (!sample) return;
  return sample.pixel === noPixel ? null : nativeIndices(sample.hls.samples, sample.pixel)[0];
}

function pairedMaps(id: string, left: AtlasFrame, right: AtlasFrame, box?: readonly number[]) {
  if (id !== "hls" && id !== "nlcd") return "";
  if (left.date === right.date) return "Choose two different dates to compare.";
  const a = registrations.get(left),
    b = registrations.get(right);
  if (!a || !b)
    return id === "hls"
      ? "Visual comparison only. Both dates need verified native S30 grids and bands."
      : "Visual comparison only. Load both dates live to verify their sources and registration.";
  if (a.plan !== b.plan || a.dimensions !== b.dimensions || !aligned(left, a) || !aligned(right, b))
    return "Visual comparison only. Grid registration differs.";
  if (a.epoch !== b.epoch)
    return "Visual comparison only. The two maps need matching coordinate epochs.";
  if (id === "nlcd") {
    if (!edition(left) || edition(left) !== edition(right) || left.annual?.asset === right.annual?.asset)
      return "Visual comparison only. Check the annual release and map identifiers.";
  } else {
    const u = a.hls?.proof,
      v = b.hls?.proof;
    if (
      !u ||
      !v ||
      u.tile !== v.tile ||
      u.scene === v.scene ||
      u.date !== a.date ||
      v.date !== b.date ||
      u.epsg !== v.epsg ||
      u.originX !== v.originX ||
      u.originY !== v.originY ||
      u.frame.west !== v.frame.west ||
      u.frame.north !== v.frame.north ||
      a.grid.unit !== "NDVI" ||
      b.grid.unit !== "NDVI"
    )
      return "Visual comparison only. Choose verified scenes from the same tile.";
    if (a.date.slice(5, 7) !== b.date.slice(5, 7) || Math.abs(+a.date.slice(8) - +b.date.slice(8)) > 14)
      return "Visual comparison only. Choose the same month, with days no more than two weeks apart.";
  }
  if (box && (box.length !== 4 || !box.every(Number.isFinite) || box[0] >= box[2] || box[1] >= box[3]))
    return "Invalid area. Choose a square inside the study.";
  const { columns, rows, width, height, top, left: west } = a.plan.grid;
  let total = 0,
    paired = 0,
    changed = 0,
    difference = 0,
    largest = 0,
    transition = 0;
  const counts = new Map<number, number>();
  const pixels = new Set<number>();
  for (const i of a.plan.indices) {
    if (box) {
      const x = west + (((i % columns) + 0.5) * width) / columns;
      const y = top + ((Math.floor(i / columns) + 0.5) * height) / rows;
      if (x < box[0] || y < box[1] || x >= box[2] || y >= box[3]) continue;
    }
    total++;
    const x = a.values[i],
      y = b.values[i];
    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (a.pixels[i] === noPixel || a.pixels[i] !== b.pixels[i])
      return "Visual comparison only. Grid registration differs.";
    paired++;
    if (pixels.has(a.pixels[i])) continue;
    pixels.add(a.pixels[i]);
    if (id === "hls") difference += y - x;
    else if (x !== y) {
      changed++;
      const key = x * 256 + y;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      if (count > largest) {
        largest = count;
        transition = key;
      }
    }
  }
  if (!total) return "No sample centers here. Try a larger area.";
  const count = pixels.size;
  const support =
    paired +
    " of " +
    total +
    (box ? " selected" : " study") +
    " samples paired. " +
    count +
    " distinct " +
    (id === "hls" ? "native" : "delivered") +
    (count === 1 ? " pixel. " : " pixels. ");
  if (paired < 4 || paired * 2 < total) return support + "Too few common samples to measure change.";
  if (count < 4) return support + "Too few distinct map pixels to measure change.";
  return { a, b, support, count, difference, changed, largest, transition };
}

export function comparableHls(left: AtlasFrame, right: AtlasFrame, box?: readonly number[]) {
  return typeof pairedMaps("hls", left, right, box) !== "string";
}

export function compareMaps(id: string, left: AtlasFrame, right: AtlasFrame, box?: readonly number[]) {
  const result = pairedMaps(id, left, right, box);
  if (typeof result === "string") return result;
  const { a, b, support, count, difference, changed, largest, transition } = result;
  if (id === "hls") {
    const delta = Number((difference / count).toFixed(3));
    return (
      support +
      "Mean change from left to right " +
      (delta > 0 ? "+" : "") +
      delta.toFixed(3) +
      " NDVI. Image alignment remains unknown. Check fixed landmarks, crop stage and shadows."
    );
  }
  const label = (grid: AtlasGrid, code: number) => grid.legend.find((c) => c.value === code)?.label;
  return (
    support +
    changed +
    " changed class (" +
    ((100 * changed) / count).toFixed(1) +
    "%)." +
    (changed
      ? " Top change, left to right · " +
        label(a.grid, transition >> 8) +
        " → " +
        label(b.grid, transition & 255) +
        " (" +
        largest +
        "). Check mapped edges in the field."
      : " Narrow features can be missed.") +
    " Native cell support is unknown."
  );
}
