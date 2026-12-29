import symbols from "../shared/legend-symbols.json" with { type: "json" };
import type { ARLayer, ARPoint, ARPath, ARPin } from "../shared/ar-contract.ts";
import type { ViewState } from "./view.ts";
import type { Dataset, Route } from "./model.ts";
import type { Ring, XY } from "./types.ts";
import { gridCuts } from "./analysis.ts";
import { buildFlowNetwork } from "./flow-network.ts";
import { registerRunoff } from "./ar-flow.ts";
import { bounds, inRing, patchColors } from "./model.ts";
import { clipRoad } from "./cover-vectors.ts";
import { frameFor, proposed, short, sources } from "./atlas.ts";
import { selectedReading, tag } from "./groundwater.ts";

// Local picking metadata never becomes a property of a serialized scene.
const sharedIds = new WeakMap<ARPin | ARPath, string>();
export function sharedMarkId(item:ARPin | ARPath){ return sharedIds.get(item); }

type Local = XY | { x: number; y: number };
interface Design {
  id?: string;
  label?: string;
  name?: string;
  points: Local[];
  color?: string;
  closed?: boolean;
  marker?: boolean;
}
export interface ARExtras {
  /** Committed session annotations only. No cursors or alignment controls. */
  sharedMarks?: { id: string; label: string; color: string; points: XY[] }[];
  contours?: { level: number; lines: Ring[] }[];
  interval?: number;
  trace?: { points: Local[]; target?: Local | null } | null;
  design?: Design[];
  selected?: string | null;
  inGap?: (x: number, y: number, dataset?: Dataset) => boolean;
}

const xy = (p: Local): XY => (Array.isArray(p) ? p : [p.x, p.y]);
const color = (s?: string) => (s && /^#[0-9a-f]{6}$/i.test(s) ? s : undefined);
const text = (s: string, limit = 64) =>
  typeof s === "string"
    ? s
        .replace(/[\u0000-\u001f]/g, " ")
        .trim()
        .slice(0, limit)
    : "";
const valid = (p: XY) => Number.isFinite(p[0]) && Number.isFinite(p[1]);
const close = (a: XY, b: XY) => Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7;
const maxPoints = 12000;
const maxPins = 180;
const maxPieces = 1200;
const maxPairs = 3500000;
const maxInput = 100000;
const pitchOf = (dataset?: Dataset) => Math.max(0.01, dataset?.spacing ?? 3.125);

function alongBoundary(a: XY, b: XY, ring: Ring) {
  // Existing polygon layers may have been cropped to the study. Do not
  // project a manufactured crop edge as a parcel line, channel or contact.
  const x = (a[0] + b[0]) / 2,
    y = (a[1] + b[1]) / 2;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [u, v] = ring[j],
      [p, q] = ring[i],
      dx = p - u,
      dy = q - v;
    if (
      x < Math.min(u, p) - 1e-6 ||
      x > Math.max(u, p) + 1e-6 ||
      y < Math.min(v, q) - 1e-6 ||
      y > Math.max(v, q) + 1e-6
    )
      continue;
    const tolerance = 1e-6 * Math.hypot(dx, dy);
    if (
      tolerance > 0 &&
      Math.abs((x - u) * dy - (y - v) * dx) <= tolerance &&
      Math.abs((a[0] - u) * dy - (a[1] - v) * dx) <= tolerance
    )
      return true;
  }
  return false;
}

function group(
  v: ViewState,
  extras: ARExtras,
  id: string,
  title: string,
  colorHex: string,
  note: string,
  weight = 2,
) {
  const layer: ARLayer = {
    id,
    title,
    color: colorHex,
    note,
    weight,
    paths: [],
    pins: [],
  };
  const { boundary, dataset } = v.site;
  const extent = bounds(boundary);
  const pitch = pitchOf(dataset);
  const labelLimit = id === "shared-marks" ? 160 : 64;
  let clipped = false,
    gap = false,
    vertices = 0,
    work = 0,
    examined = 0,
    cells = 0;
  const used = new Map<string, number>();
  const full = () =>
    vertices >= maxPoints ||
    layer.paths.length >= maxPieces ||
    work > maxPairs ||
    examined > maxInput ||
    cells > maxInput;
  function ground(x: number, y: number) {
    if (!dataset && extras.inGap?.(x, y, dataset)) return NaN;
    return v.ground(x, y, dataset);
  }
  function pin(point: Local, label: string, ink?: string) {
    if (layer.pins.length >= maxPins) {
      clipped = true;
      return;
    }
    const p = xy(point);
    if (!valid(p) || (!inRing(p, boundary) && !alongBoundary(p, p, boundary))) return;
    const z = ground(p[0], p[1]);
    if (!Number.isFinite(z)) {
      gap = true;
      return;
    }
    layer.pins.push({
      point: [p[0], p[1], z],
      label: text(label, labelLimit),
      color: color(ink),
    });
    return layer.pins.at(-1);
  }
  function path(points: Local[], key: string, label?: string, ink?: string, closed = false) {
    const before = layer.paths.length;
    if (points.length < 2) return;
    if (full()) {
      clipped = true;
      return;
    }
    // Reject wholly offsite runs before the more expensive polygon clipping.
    if ((examined += points.length) > maxInput) {
      clipped = true;
      return;
    }
    const line = points.map(xy);
    if (!line.every(valid)) {
      gap = true;
      return;
    }
    if (closed && !close(line[0], line.at(-1)!)) line.push(line[0]);
    const b = bounds(line);
    if (
      b.left + b.width < extent.left ||
      b.left > extent.left + extent.width ||
      b.top + b.height < extent.top ||
      b.top > extent.top + extent.height
    )
      return;
    const uncut = id === "boundary";
    if (!uncut && (work += boundary.length * line.length) > maxPairs) {
      clipped = true;
      return;
    }
    const parts = uncut ? [line] : clipRoad(line, [boundary]);
    for (const part of parts) {
      let segment: ARPoint[] = [],
        skipped = 0;
      function flush() {
        if (segment.length > 1) {
          const n = used.get(key) ?? 0;
          used.set(key, n + 1);
          layer.paths.push({
            id: n ? key + "." + n : key,
            label: label
              ? text(
                  n &&
                    (key === label ||
                      id === "manual" ||
                      id === "design" ||
                      id === "flow" ||
                      id === "shared-marks")
                    ? label + " · part " + (n + 1)
                    : label,
                  labelLimit,
                )
              : undefined,
            points: segment,
            color: color(ink),
          });
        }
        segment = [];
        skipped = 0;
      }
      const append = (x: number, y: number, z: number) => {
        if (!Number.isFinite(z)) {
          gap = true;
          flush();
          return;
        }
        const prev = segment.at(-1);
        if (prev && Math.abs(x - prev[0]) + Math.abs(y - prev[1]) < 1e-7) return;
        if (full()) {
          clipped = true;
          return;
        }
        // The plan and soil boundaries often contain runs of closely spaced
        // samples. Drop only collinear points on nearly straight terrain.
        const a = segment.at(-2);
        if (a && prev && skipped < 3) {
          const dx = x - a[0],
            dy = y - a[1],
            length2 = dx * dx + dy * dy;
          const t = ((prev[0] - a[0]) * dx + (prev[1] - a[1]) * dy) / length2;
          if (
            t > 0 &&
            t < 1 &&
            length2 <= 16 * pitch * pitch &&
            Math.abs(prev[0] - a[0] - dx * t) + Math.abs(prev[1] - a[1] - dy * t) < 1e-5 &&
            Math.abs(prev[2] - a[2] - (z - a[2]) * t) < 0.025
          ) {
            segment.pop();
            vertices--;
            skipped++;
          } else skipped = 0;
        } else skipped = 0;
        segment.push([x, y, z]);
        vertices++;
      };
      for (let i = 1; i < part.length; i++) {
        if (full()) {
          clipped = true;
          break;
        }
        const a = part[i - 1],
          b = part[i],
          dx = b[0] - a[0],
          dy = b[1] - a[1],
          len = Math.hypot(dx, dy);
        if (!len) continue;
        if (closed && !uncut && id !== "edits" && id !== "design" && alongBoundary(a, b, boundary)) {
          flush();
          continue;
        }
        if (!Number.isFinite(len) || len / pitch > 16000) {
          clipped = true;
          flush();
          continue;
        }
        let t0 = 0,
          z0 = ground(a[0], a[1]);
        append(a[0], a[1], z0);
        // Imported rasters sample at cell centers. The procedural example
        // samples at integer grid intersections.
        const events = gridCuts(a, b, pitch, dataset ? 0.5 : 0);
        cells += events.length - 1;
        for (let j = 1; j < events.length; j++) {
          if (full()) {
            clipped = true;
            break;
          }
          const t = events[j];
          if (t - t0 < 1e-10) continue;
          const mid = (t0 + t) / 2,
            mx = a[0] + dx * mid,
            my = a[1] + dy * mid;
          const z = ground(mx, my),
            x = a[0] + dx * t,
            y = a[1] + dy * t,
            z1 = ground(x, y);
          if (!Number.isFinite(z)) {
            gap = true;
            flush();
          } else if (!Number.isFinite(z0 + z1)) append(mx, my, z);
          else {
            // Along a straight line the DEM's bilinear interpolation is
            // quadratic in each cell. Halving a span quarters its chord error.
            const slices = Math.min(8, Math.ceil(Math.sqrt(Math.abs(z - (z0 + z1) / 2) / 0.06)));
            for (let k = 1; k < slices; k++) {
              if (k * 2 === slices) {
                append(mx, my, z);
                continue;
              }
              const s = t0 + ((t - t0) * k) / slices,
                sx = a[0] + dx * s,
                sy = a[1] + dy * s;
              append(sx, sy, ground(sx, sy));
            }
          }
          append(x, y, z1);
          t0 = t;
          z0 = z1;
        }
      }
      flush();
      if (full()) {
        clipped = true;
        break;
      }
    }
    if (id === "flow" || id === "shared-marks") return layer.paths.slice(before);
    return undefined;
  }
  function publish(out: ARLayer[], partial = false) {
    if (!layer.paths.length && !layer.pins.length) return;
    if (clipped || partial) layer.note += " Partial view for performance.";
    if (gap) layer.note += " Ground gaps omitted.";
    out.push(layer);
  }
  return { path, pin, publish };
}

function planLayers(v: ViewState, e: ARExtras, out: ARLayer[]) {
  const { plan } = v;
  const surface = v.site.dataset?.proposedGrade ? "proposed grade" : "existing ground";
  const routes = (
    id: "keylines" | "guides" | "graded" | "transects",
    title: string,
    ink: string,
    note: string,
    width: number,
  ) => {
    const layer = group(v, e, id, title, ink, note, width);
    const selected = plan[id]?.find((r) => r.id === e.selected);
    const draw = (r: Route) => {
      const label = r.id;
      // Planning retains detached segments. The longest segment may be in
      // the middle of the array and should keep the original route ID.
      const segments = r.segments?.length ? r.segments : [r.points];
      const main = segments.indexOf(r.points);
      if (main >= 0) layer.path(r.points, r.id, label);
      segments.forEach((s, i) => {
        if (i !== main) layer.path(s, r.id, label);
      });
      if (r === selected && id !== "keylines" && r.points.length)
        layer.pin(r.points[Math.floor(r.points.length / 2)], label);
    };
    if (selected) draw(selected);
    for (const route of plan[id] ?? []) if (route !== selected) draw(route);
    if (id === "keylines") {
      const { candidates } = plan as typeof plan & {
        candidates?: (Local & { keylineId?: string })[];
      };
      for (const p of candidates ?? [])
        if (p.keylineId && plan.keylines.some((r) => r.id === p.keylineId))
          layer.pin(p, p.keylineId + " keypoint");
    }
    layer.publish(out);
  };
  if (plan) {
    routes("keylines", "Keylines", "#ffd15a", "Candidate keylines and valley keypoints.", 4);
    routes("guides", "Guides", "#f6fcfb", "Proposed passes around each keyline.", 2.5);
    routes("graded", "Graded routes", "#ffa278", `${plan.settings.grade}% target on ${surface}.`, 3);
    routes("transects", "Transects", "#cdacff", "Sampling lines used to find keypoints.", 1.5);
  }
  const manual = group(v, e, "manual", "Manual line", "#fe9ad8", `Active trace on ${surface}.`, 3);
  if (e.trace?.points.length) {
    manual.path(e.trace.points, "manual", "Manual line");
    manual.pin(e.trace.points[0], "Start");
    if (e.trace.target) manual.pin(e.trace.target, "Target");
  }
  manual.publish(out);
  const design = group(
    v,
    e,
    "design",
    "Design",
    "#fead71",
    `Design alignments on ${surface}. No excavation depths.`,
    3,
  );
  e.design?.forEach((r, i) => {
    const id = r.id || "design-" + i,
      label = r.name || r.label || id;
    if (r.marker || r.points.length === 1) {
      if (r.points.length) design.pin(r.points[0], label, r.color);
    } else design.path(r.points, id, label, r.color, r.closed);
  });
  design.publish(out);
}

function contourLayer(v: ViewState, e: ARExtras, out: ARLayer[]) {
  if (!e.contours?.length) return;
  const { dataset, boundary } = v.site;
  const b = bounds(boundary);
  // The contour cache spans the entire elevation grid. Estimate the cost
  // inside this study only. Retain segments that cross the bounds even
  // when neither endpoint is inside, then clip to the actual outline.
  let count = 0,
    distance = 0;
  const levels = e.contours
    .map(({ level, lines }) => {
      const runs: Ring[] = [];
      for (const line of lines) {
        let run: Ring | undefined;
        for (let i = 1; i < line.length; i++) {
          const a = line[i - 1],
            p = line[i];
          if (
            Math.max(a[0], p[0]) < b.left ||
            Math.min(a[0], p[0]) > b.left + b.width ||
            Math.max(a[1], p[1]) < b.top ||
            Math.min(a[1], p[1]) > b.top + b.height
          ) {
            run = undefined;
            continue;
          }
          if (!run) {
            run = [a];
            runs.push(run);
            count++;
          }
          run.push(p);
          count++;
          distance += Math.hypot(a[0] - p[0], a[1] - p[1]);
        }
      }
      return { level, runs };
    })
    .filter((c) => c.runs.length);
  if (!levels.length) return;
  // At fine spacing thin by level, keeping regular elevation intervals
  // throughout the site instead of showing only the bottom of a valley.
  const stride = Math.ceil(
    Math.max(
      1,
      count / maxInput,
      (count * boundary.length) / maxPairs,
      distance / pitchOf(dataset) / (maxPoints * 0.96),
    ),
  );
  const note = e.interval
    ? `Terrain contours · ${v.u.format(e.interval * stride, "ft", 1)} spacing.`
    : "Terrain contours.";
  const layer = group(v, e, "contours", "Contours", "#f3dfad", note, 1.4);
  const selected = levels.filter(
    ({ level }, i) => !((e.interval ? Math.round(level / e.interval) : i) % stride),
  );
  if (!selected.length) selected.push(levels[0]);
  for (const { runs, level } of selected) {
    const label = v.u.format(level, "ft", 1);
    for (const line of runs) layer.path(line, "contour-" + level, label);
  }
  layer.publish(out, stride > 1);
}

function atlasLayers(v: ViewState, e: ARExtras, out: ARLayer[]) {
  if (!v.atlas) return;
  for (const l of Object.values(v.atlas.layers)) {
    if (l.scope !== "study") continue;
    const frame = frameFor(v.atlas, l.id),
      features = frame?.features ?? l.features;
    if (!features?.length) continue;
    const title = short[l.id] ?? sources[l.id]?.name ?? l.id;
    let note = `${l.credit} · ${l.evidence} · ${frame?.date ?? l.date}.`;
    if (l.id === "usgs3dhp" && features.some((f) => f.dashed)) note += " Violet links show modeled routing.";
    const layer = group(v, e, "atlas-" + l.id, title, color(features[0].color) ?? "#ace5be", note);
    features.forEach((f, i) => {
      const ink = l.id === "usgs3dhp" && f.dashed ? symbols.connector.color : f.color;
      for (const line of f.paths) {
        if (f.kind === "point") {
          for (const p of line) layer.pin(p, f.label, ink);
        } else layer.path(line, `${l.id}-${i}`, f.label, ink, f.kind === "polygon");
      }
    });
    layer.publish(out);
  }
  const planting = proposed(v, true);
  if (planting) {
    const trees = group(v, e, "trees", "Tree proposal", "#a3f37e", planting.note);
    planting.paths.forEach((p, i) => trees.path(p, "planting-" + i, "Tree row"));
    planting.trees.forEach((t, i) => trees.pin(t.point, "Tree " + (i + 1)));
    if (planting.stage)
      planting.conflicts.forEach((c) => trees.pin(c.point, "Check · " + c.reason, symbols.conflict.color));
    trees.publish(out);
  }
}

/** The project API validates members and revision. Drape only committed XY
 * positions against this study's ground, splitting strokes at coverage gaps. */
export function sharedLayer(v: ViewState, e: ARExtras): ARLayer | undefined {
  if (!e.sharedMarks?.length || v.site.boundary.length < 3) return;
  const layer = group(
    v,
    e,
    "shared-marks",
    "Shared marks",
    "#ffcb55",
    "Project pins and strokes on the study terrain. Check positions independently.",
    6,
  );
  for (const { id, label, color, points } of e.sharedMarks) {
    const features = points.length===1 ? [layer.pin(points[0],label,color)] : layer.path(points, "shared-" + id, label, color);
    for(const f of features??[]) if(f) sharedIds.set(f,id);
  }
  const out: ARLayer[] = [];
  layer.publish(out);
  return out[0];
}

/** Assemble once per plan or evidence change, never per camera frame. */
export function arLayers(v: ViewState, e: ARExtras = {}): ARLayer[] {
  const out: ARLayer[] = [];
  if (v.site.boundary.length < 3) return out;
  const create = (id: string, title: string, ink: string, note: string, weight?: number) =>
    group(v, e, id, title, ink, note, weight);
  planLayers(v, e, out);
  const outline = create("boundary", "Study outline", "#8cf8b6", "Work area selected in Landform.", 3);
  outline.path(v.site.boundary, "boundary", "Study outline", undefined, true);
  outline.publish(out);
  contourLayer(v, e, out);

  const threshold = Number.isFinite(v.water?.threshold)
    ? " · ≥ " + v.u.format(v.water.threshold, "acres", v.water.threshold < 0.1 ? 3 : 2)
    : "";
  const flow = create(
    "flow",
    "Drainage",
    "#54d9ff",
    `Modeled runoff${threshold}. Max is the largest upstream area on a modeled reach. Pale blue marks incomplete catchments. Pulses show direction only. Depth and velocity unknown.`,
    2.5,
  );
  // Use the same exact directed topology and confluence timing as Map and 3D.
  const network = buildFlowNetwork(v.water?.links ?? []);
  // Allocate the broad channels first if a dense study exceeds the layer budget.
  network.paths
    .sort((a, b) => b.width - a.width)
    .forEach((reach, i) => {
      const area = v.u.format(reach.acres, "acres", reach.acres < 0.1 ? 3 : 2);
      const label = "Runoff " + (i + 1) + " · max " + area + (reach.partial ? " · edge" : "");
      const fragments = flow.path(
        reach.points,
        "flow-" + i,
        label,
        reach.partial ? symbols.incomplete.color : undefined,
      );
      if (fragments) registerRunoff(reach, fragments, area);
    });
  flow.publish(out);
  const checks = create(
    "checks",
    "Drainage crossings",
    "#ff9974",
    "Modeled crossings. Edge estimates may be incomplete.",
  );
  for (const h of v.checks?.checks ?? [])
    checks.pin(h.point, `${h.name} · ${v.u.format(h.acres, "acres", 1)}${h.partial ? " · edge" : ""}`);
  checks.publish(out);
  const issues = create(
    "issues",
    "Blocked passes",
    "#ff8070",
    "Modeled blocked sections in the pass assessment.",
    3,
  );
  for (const r of v.checks?.results ?? [])
    for (const line of r.issues) issues.path(line, "issue-" + r.id, r.id + " blocked");
  issues.publish(out);

  const { data, edits } = v;
  const marks = create("marks", "Field marks", "#ffe487", "Your recorded locations.");
  for (const m of edits.marks) marks.pin(m.point, m.label);
  marks.publish(out);
  const patches = create(
    "edits",
    "Field edits",
    "#bdffa2",
    "Work boundary, exclusions and your mapped patches.",
  );
  if (edits.field) patches.path(edits.field, "field", "Work boundary", undefined, true);
  edits.patches.forEach((p, i) => patches.path(p.ring, "patch-" + i, p.name, patchColors[p.kind], true));
  patches.publish(out);
  const examples = create(
    "example",
    "Example patches",
    "#ecde9c",
    "Illustrative patches for this sample study.",
  );
  data.examples.forEach((p, i) => examples.path(p.ring, "example-" + i, p.name, patchColors[p.kind], true));
  examples.publish(out);
  const reference = create("reference", "Reference line", "#add5ff", "Reference alignment from the study.");
  if (data.reference) reference.path(data.reference, "reference", "Reference");
  reference.publish(out);

  const { cover, soils } = data;
  const buildings = create("buildings", "Buildings", "#ffbf89", "Mapped footprints on terrain.");
  cover.buildings.forEach((b, i) =>
    b.rings.forEach((r) => buildings.path(r, "building-" + i, b.name || "Building", undefined, true)),
  );
  buildings.publish(out);
  const roads = create("roads", "Roads", "#eceaf5", "Mapped centerlines.");
  cover.roads.forEach((r, i) => roads.path(r.points, "road-" + i, r.name || "Road"));
  roads.publish(out);
  for (const id of ["water", "parking"] as const) {
    const title = id === "water" ? "Surface water" : "Parking";
    const layer = create(id, title, id === "water" ? "#84ceff" : "#cedaff", "Mapped edges.");
    cover[id]?.forEach((rings, i) =>
      rings.forEach((r) => layer.path(r, id + "-" + i, title, undefined, true)),
    );
    layer.publish(out);
  }
  const soil = create(
    "soil",
    "Soil map units",
    "#f9d197",
    "Generalized soil boundaries. Confirm with field observations.",
  );
  soils.units.forEach((s, i) =>
    s.rings.forEach((r) => soil.path(r, "soil-" + i, s.symbol + " · " + s.name, undefined, true)),
  );
  soil.publish(out);
  const flood = create(
    "flood",
    "Flood zones",
    "#79acf9",
    soils.zones.some((z) => z.zone === "Modeled river flood")
      ? "Modeled river flooding. Check local coverage and conditions."
      : "Mapped flood zones. Water levels may vary.",
  );
  soils.zones.forEach((s, i) =>
    s.rings.forEach((r) => flood.path(r, "flood-" + i, "Zone " + s.zone, undefined, true)),
  );
  flood.publish(out);
  const rock = create("geology", "Geology", "#e59ef9", "Generalized map contacts at the surface.");
  data.geology?.units.forEach((s, i) =>
    s.rings.forEach((r) => rock.path(r, "geo-" + i, s.name, s.color, true)),
  );
  rock.publish(out);

  const wells = create(
    "wells",
    "Wells",
    "#82eaff",
    "Surface locations. Water readings are relative to ground on the recorded date.",
  );
  for (const w of v.gw?.located ?? []) {
    if (!w.inside) continue;
    const r = selectedReading(w, v.gw);
    const id = tag(v.gw, w);
    if (!r) {
      wells.pin(w.point, id + " · " + (w.name || w.id));
      continue;
    }
    // Keep the date visible on a narrow screen when the label is shortened.
    const depth =
      r.depthFt === 0
        ? "at ground"
        : v.u.format(Math.abs(r.depthFt), "ft", 1) + (r.depthFt < 0 ? " above" : " below");
    wells.pin(w.point, `${id} ${r.date ?? "undated"} · ${depth}`);
  }
  wells.publish(out);
  const logs = create(
    "logs",
    "Field logs",
    "#eacc94",
    "Logged subsurface intervals at the surface location.",
  );
  for (const r of v.sub?.logs ?? [])
    logs.pin(r.xy, `${r.material} · ${r.topCm}–${r.bottomCm} cm${r.review ? " · AI reviewed" : ""}`);
  logs.publish(out);
  const review = create("review", "Image checks", "#eaabff", "AI image suggestions for field verification.");
  data.online?.points.forEach((p, i) => review.pin(p, "AI check " + (i + 1)));
  review.publish(out);

  atlasLayers(v, e, out);
  if (!out.some((l) => l.id === "atlas-parcels")) {
    const parcels = create("parcels", "Parcel edges", "#e9ba4c", "Approximate mapped cadastral lines.");
    const dataset = v.site.dataset as (Dataset & { parcels?: Ring[]; addressParcel?: Ring[] }) | undefined;
    dataset?.addressParcel?.forEach((r, i) =>
      parcels.path(r, "address-" + i, "Address parcel", undefined, true),
    );
    dataset?.parcels?.forEach((r, i) => parcels.path(r, "parcel-" + i, "Parcel", undefined, true));
    parcels.publish(out);
  }
  const shared = sharedLayer(v, e);
  if (shared) out.push(shared);
  return out;
}
