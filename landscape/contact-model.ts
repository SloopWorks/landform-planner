import { contains, inRing } from "./model.ts";
import type { Geology } from "./geology.ts";
import type { FieldLog } from "./subsurface-records.ts";
import type { Ring, XY } from "./types.ts";

type Kind = "weathered" | "hard";
interface Observation {
  xy: XY;
  depth: number;
}
interface ContactModel {
  count: number;
  note: string;
  estimate: (x: number, y: number) => number | null;
}

const limitFt = 100 / 0.3048;
const sameLocationFt = 0.01;
type Face = [number, number, number];
function side(a: XY, b: XY, c: XY) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

// Incremental Bowyer–Watson triangulation for at most 200 contact sites.
// Translation and common scaling keep the determinant independent of the
// survey origin. Sorted input makes cocircular insertion order deterministic.
function triangulate(points: Observation[]): Face[] {
  const xs = points.map((p) => p.xy[0]),
    ys = points.map((p) => p.xy[1]);
  const x0 = Math.min(...xs),
    y0 = Math.min(...ys);
  const span = Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0);
  if (!(span > 0 && Number.isFinite(span))) return [];
  const coords: XY[] = points.map(({ xy: [x, y] }) => [(x - x0) / span, (y - y0) / span]);
  const n = coords.length;
  coords.push([-32, -32], [33, -32], [0.5, 33]);
  let faces: Face[] = [[n, n + 1, n + 2]];
  for (let i = 0; i < n; i++) {
    const p = coords[i];
    const rim = new Map<number, [number, number]>();
    const edge = (a: number, b: number) => {
      const key = Math.min(a, b) * coords.length + Math.max(a, b);
      if (!rim.delete(key)) rim.set(key, [a, b]);
    };
    const distance2 = (q: XY) => (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
    faces = faces.filter(([a, b, c]) => {
      const u = coords[a],
        v = coords[b],
        w = coords[c];
      const t1 = distance2(u) * side(p, v, w);
      const t2 = distance2(v) * side(p, w, u);
      const t3 = distance2(w) * side(p, u, v);
      // Roundoff close to a common circle should give one consistent tie
      // outcome rather than preserve some of the co-circular faces.
      const tolerance = 64 * Number.EPSILON * (Math.abs(t1) + Math.abs(t2) + Math.abs(t3));
      if (t1 + t2 + t3 < -tolerance) return true;
      edge(a, b);
      edge(b, c);
      edge(c, a);
      return false;
    });
    for (const [a, b] of rim.values()) {
      const area = side(coords[a], coords[b], p);
      if (area > 0) faces.push([a, b, i]);
      if (area < 0) faces.push([b, a, i]);
    }
    // A planar mesh within the three outer vertices has 2v-5 faces.
    // Refuse malformed floating-point triangulations instead of drawing
    // inconsistent or overlapping patches.
    if (faces.length !== 2 * (i + 4) - 5) return [];
  }
  return faces.filter((face) => face.every((i) => i < n));
}

// The separating axes of a segment and triangle are normals to their
// edges. Reject contact with *any* boundary, even a thin enclave, a hole,
// or a concavity that all three sites and the triangle centroid miss.
function touchesRing(a: XY, b: XY, c: XY, ring: Ring) {
  const minX = Math.min(a[0], b[0], c[0]),
    maxX = Math.max(a[0], b[0], c[0]);
  const minY = Math.min(a[1], b[1], c[1]),
    maxY = Math.max(a[1], b[1], c[1]);
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const p = ring[j],
      q = ring[i];
    if (
      Math.max(p[0], q[0]) < minX ||
      Math.min(p[0], q[0]) > maxX ||
      Math.max(p[1], q[1]) < minY ||
      Math.min(p[1], q[1]) > maxY
    )
      continue;
    if (
      (side(a, b, p) < 0 && side(a, b, q) < 0) ||
      (side(b, c, p) < 0 && side(b, c, q) < 0) ||
      (side(c, a, p) < 0 && side(c, a, q) < 0)
    )
      continue;
    const u = side(p, q, a),
      v = side(p, q, b),
      w = side(p, q, c);
    if (Math.min(u, v, w) <= 0 && Math.max(u, v, w) >= 0) return true;
  }
  return false;
}

function support(a: Observation, b: Observation, c: Observation, boundary: Ring, geology?: Geology) {
  const u = a.xy,
    v = b.xy,
    w = c.xy;
  const longest = Math.max(distance(u, v), distance(v, w), distance(w, u));
  const area = side(u, v, w);
  // Minimum altitude 5% of longest edge. Flat or poorly supported
  // triangles convey a false impression of lateral coverage.
  if (longest > limitFt || !(area >= 0.05 * longest * longest)) return;
  if (touchesRing(u, v, w, boundary)) return;
  if (geology?.units.length) {
    if (
      !geology.units.some(
        (unit) => contains(u, unit.rings) && contains(v, unit.rings) && contains(w, unit.rings),
      )
    )
      return;
    if (geology.units.some((unit) => unit.rings.some((r) => touchesRing(u, v, w, r)))) return;
  }
  const minX = Math.min(u[0], v[0], w[0]),
    maxX = Math.max(u[0], v[0], w[0]);
  const minY = Math.min(u[1], v[1], w[1]),
    maxY = Math.max(u[1], v[1], w[1]);
  return (x: number, y: number) => {
    if (x < minX || x > maxX || y < minY || y > maxY) return null;
    const p: XY = [x, y];
    const wa = side(v, w, p) / area,
      wb = side(w, u, p) / area,
      wc = side(u, v, p) / area;
    if (Math.min(wa, wb, wc) < -1e-12) return null;
    return Math.max(0, wa * a.depth + wb * b.depth + wc * c.depth);
  };
}

function distance(a: XY, b: XY) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** Piecewise-linear depth below local ground, only between observed tops
 * of the selected contact type. No well depth, text or map-derived control. */
export function contactModel(
  logs: FieldLog[],
  kind: Kind,
  boundary: Ring,
  geology?: Geology,
): ContactModel {
  const points: Observation[] = [];
  const none = (note: string, count = points.length): ContactModel => ({
    count,
    note,
    estimate: () => null,
  });
  if (logs.length > 200 || boundary.length < 3 || boundary.some(([x, y]) => !Number.isFinite(x + y)))
    return none("Check the study boundary and log count.");
  const records = logs
    .filter(
      (l) =>
        (l.contact === "hard" || l.contact === "weathered") &&
        Number.isFinite(l.topCm) &&
        Number.isFinite(l.bottomCm) &&
        l.topCm >= 0 &&
        l.topCm < l.bottomCm &&
        l.bottomCm <= 10000 &&
        Number.isFinite(l.xy[0] + l.xy[1]) &&
        inRing(l.xy, boundary),
    )
    .sort((a, b) => a.xy[0] - b.xy[0] || a.xy[1] - b.xy[1] || a.topCm - b.topCm);
  for (const r of records) {
    if (r.contact !== kind) continue;
    for (const other of records) {
      if (other === r || distance(other.xy, r.xy) >= sameLocationFt) continue;
      if (other.contact === kind && other.topCm !== r.topCm)
        return none("Conflicting contact depths at one location. Review the field records.", 0);
      if (other.contact !== kind && (kind === "hard" ? r.topCm < other.topCm : r.topCm > other.topCm))
        return none(
          "Weathered rock is recorded deeper than hard rock at one location. Review the logs.",
          0,
        );
    }
    if (!points.some((p) => distance(p.xy, r.xy) < sameLocationFt))
      points.push({ xy: r.xy, depth: r.topCm });
  }
  if (points.length < 3)
    return none(
      "Mark the same rock contact at three or more distinct sites to estimate its depth between them.",
    );
  const triangles = triangulate(points).flatMap(([i, j, k]) => {
    const face = support(points[i], points[j], points[k], boundary, geology);
    return face ? [face] : [];
  });
  if (!triangles.length)
    return none(
      "No supported triangle. Use well-spaced sites in one mapped unit with each edge at most 100 m.",
    );
  const constraint = geology?.units.length
    ? "Mapped contacts limit coverage."
    : "No mapped contacts available to limit coverage.";
  return {
    count: points.length,
    note:
      "Linear depth estimate inside local triangles up to 100 m per edge. " +
      constraint +
      " Accuracy unverified.",
    estimate(x, y) {
      if (!Number.isFinite(x + y)) return null;
      for (const evaluate of triangles) {
        const value = evaluate(x, y);
        if (value !== null) return value;
      }
      return null;
    },
  };
}
