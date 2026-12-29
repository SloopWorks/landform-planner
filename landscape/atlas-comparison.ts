import type { AtlasFrame, AtlasGrid } from "../shared/providers/atlas-contract.ts";
import type { Layout } from "./atlas-crops-raster.ts";

// Keep proof on the exact live read. A copy, a local import or the older
// prepared example can remain a visual reference without inheriting proof.
interface Registration {
  plan: Layout;
  dimensions: string;
  pixels: Uint16Array;
  date: string;
  grid: AtlasGrid;
  values: AtlasGrid["values"];
  tile?: string;
}
const registrations = new WeakMap<AtlasFrame, Registration>();
export function registerMap(
  frame: AtlasFrame & { grid: AtlasGrid },
  plan: Layout,
  dimensions: string,
  pixels: Uint16Array,
  tile?: string,
) {
  const { date, grid } = frame;
  registrations.set(frame, { plan, dimensions, pixels, date, grid, values: grid.values, tile });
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
export function compareMaps(id: string, left: AtlasFrame, right: AtlasFrame) {
  if (id !== "hls" && id !== "nlcd") return "";
  if (left.date === right.date) return "Choose two different dates to compare.";
  const a = registrations.get(left),
    b = registrations.get(right);
  if (!a || !b)
    return "Visual comparison only. Load both dates live to verify their sources and registration.";
  if (a.plan !== b.plan || a.dimensions !== b.dimensions || !aligned(left, a) || !aligned(right, b))
    return "Visual comparison only. Grid registration differs.";
  if (id === "nlcd") {
    if (!edition(left) || edition(left) !== edition(right) || left.annual?.asset === right.annual?.asset)
      return "Visual comparison only. Check the annual release and map identifiers.";
  } else {
    if (
      !a.tile ||
      a.tile !== b.tile ||
      a.grid.unit !== "NDVI" ||
      b.grid.unit !== "NDVI"
    )
      return "Visual comparison only. Choose verified scenes from the same tile.";
    if (a.date.slice(5, 7) !== b.date.slice(5, 7) || Math.abs(+a.date.slice(8) - +b.date.slice(8)) > 14)
      return "Visual comparison only. Choose the same month, with days no more than two weeks apart.";
  }
  const total = a.plan.indices.length;
  let paired = 0,
    changed = 0,
    difference = 0,
    largest = 0,
    transition = 0;
  const counts = new Map<number, number>();
  const pixels = new Set<number>();
  for (const i of a.plan.indices) {
    const x = a.values[i],
      y = b.values[i];
    if (x === null || y === null) continue;
    if (a.pixels[i] !== b.pixels[i]) return "Visual comparison only. Grid registration differs.";
    if (pixels.size < 4) pixels.add(a.pixels[i]);
    paired++;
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
  const support = paired + " of " + total + " study samples paired. ";
  if (paired < 4 || paired * 2 < total) return support + "Too few common samples to measure change.";
  if (pixels.size < 4) return support + "Too few distinct map pixels to measure change.";
  if (id === "hls") {
    const delta = (difference / paired).toFixed(3);
    return (
      support +
      "Mean change from left to right " +
      (+delta > 0 ? "+" : "") +
      delta +
      " NDVI. Check crop stage and shadows before interpreting greenness."
    );
  }
  const label = (grid: AtlasGrid, code: number) => grid.legend.find((c) => c.value === code)?.label;
  return (
    support +
    changed +
    " changed class (" +
    ((100 * changed) / paired).toFixed(1) +
    "%)." +
    (changed
      ? " Top change, left to right · " +
        label(a.grid, transition >> 8) +
        " → " +
        label(b.grid, transition & 255) +
        " (" +
        largest +
        "). Check mapped edges in the field."
      : " Narrow features can be missed.")
  );
}
