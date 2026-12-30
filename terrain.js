// @ts-check
"use strict";

/** @import { XY, Ring } from "./landscape/types.ts" */
/** @import { ElevationGrid } from "./landscape/survey-grid.ts" */

(() => {
  /** @typedef {ElevationGrid & { parcels?: Ring[], addressParcel?: Ring[] }} MapGrid */
  /** @typedef {{ x: number, y: number }} Position */
  /** @typedef {Position & { z: number, outwardDistance: number }} TracePoint */
  /** @typedef {{ points: TracePoint[], stop: string }} Leg */
  /** @typedef {{ mode?: "both" | "bearing" | "destination" | "ridge" | "valley", bearing?: number, destination?: Position | null }} TraceOptions */
  /** @typedef {Position & { kind: string }} Target */
  /** @typedef {(x: number, y: number) => number} Sample */
  /** @typedef {{ lines: { level: number, lines: Ring[] }[], spacing: number, paths: string, labels: string }} Contours */

  const width = 1200;
  const height = 720;
  const grid = 3.125;
  const extent = { x: -400, y: -550, right: 1600, bottom: 1275 };
  /** @type {Ring} */
  const siteBoundary = [[209, 328], [281, 235], [440, 192], [651, 204], [815, 259], [956, 379], [916, 492], [788, 559], [580, 565], [383, 532], [238, 477]];
  /** @type {Ring} */
  const pilotBoundary = [[120, 126], [1063, 132], [1111, 592], [1015, 645], [135, 631]];
  const gap = { x: 908, y: 479, rx: 71, ry: 104 };
  const sample = { name: "Mill Creek Field", location: "Forsyth County, North Carolina", boundary: siteBoundary };
  const aerialCredit = "Map services and data available from U.S. Geological Survey, National Geospatial Program.";
  /** @type {Window & { LandformAerialTextures?: Record<string, string> }} */
  const host = window;
  const aerialUrl = (host.location?.protocol === "file:" && host.LandformAerialTextures?.["assets/forsyth-aerial.jpg"])
    || new URL("assets/forsyth-aerial.jpg", document.baseURI).href;
  const places = [
    { id: "lewisville", name: "Lewisville", county: "Forsyth County · Pilot example", terms: "forsyth county nc north carolina", boundary: siteBoundary, center: [600, 360] },
    { id: "clemmons", name: "Clemmons", county: "Forsyth County · Pilot example", terms: "winston-salem winston salem forsyth county nc north carolina", boundary: [[258, 303], [408, 226], [694, 233], [860, 347], [814, 505], [460, 528], [303, 462]], center: [570, 362] },
    { id: "outside", name: "Yadkinville", county: "Yadkin County · Outside pilot", terms: "outside pilot coverage yadkin county nc north carolina", boundary: [[38, 296], [118, 263], [200, 282], [210, 429], [85, 467], [26, 417]], center: [516, 360], outside: true }
  ];

  /** @param {number} value */
  const sq = value => value * value;
  /** @param {number} value @param {number} min @param {number} max */
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  /** @param {Ring} points */
  const coordList = points => points.map(([x, y]) => x.toFixed(1) + "," + y.toFixed(1)).join(" ");
  /** @param {Ring} points */
  const pathFrom = points => points.length ? "M" + coordList(points).replaceAll(" ", " L") : "";
  /** @param {number} x @param {number} y @param {number} cx @param {number} cy @param {number} rx @param {number} ry */
  const gauss = (x, y, cx, cy, rx, ry) => Math.exp(-(sq((x - cx) / rx) + sq((y - cy) / ry)));

  /** @param {number} x */
  function valleyCenter(x) {
    return 475 + 49 * Math.sin((x - 300) / 230) + 27 * Math.sin((x - 80) / 125);
  }

  /** @param {number} x @param {number} y */
  function planningElevation(x, y) {
    return 780 + .024 * x + .127 * (430 - y)
      + 67 * gauss(x, y, 295, 138, 256, 210)
      + 90 * gauss(x, y, 1000, 90, 235, 273)
      + 86 * gauss(x, y, 92, 674, 268, 190)
      + 57 * gauss(x, y, 1105, 754, 320, 247)
      - 23 * Math.exp(-sq((y - valleyCenter(x)) / 92))
      + 19 * Math.sin((x + .73 * y) / 146)
      + 7 * Math.sin((x - 1.58 * y) / 82)
      + 2.1 * Math.sin((x + 1.33 * y) / 34);
  }

  /** @param {number} x @param {number} y */
  function sourceElevation(x, y) {
    return planningElevation(x, y)
      + .9 * Math.exp(-sq((x - 603) / 30)) * (.68 + .32 * Math.cos(y / 62))
      + .10 * Math.sin((x + .35 * y) / 13);
  }

  /** @param {number} position @param {number} spacing @param {number} max */
  function rasterIndex(position, spacing, max) {
    const index = clamp(position / spacing - .5, 0, max);
    const center = Math.round(index);
    return Math.abs(index - center) < 1e-9 ? center : index;
  }

  /** @param {number} x @param {number} y @param {ElevationGrid} [dataset] */
  function ground(x, y, dataset) {
    if (dataset) {
      if (x < 0 || x > dataset.width || y < 0 || y > dataset.height) return NaN;
      const column = rasterIndex(x, dataset.spacing, dataset.columns - 1);
      const row = rasterIndex(y, dataset.spacing, dataset.rows - 1);
      const left = Math.floor(column);
      const top = Math.floor(row);
      const right = Math.min(left + 1, dataset.columns - 1);
      const bottom = Math.min(top + 1, dataset.rows - 1);
      const wx = column - left;
      const wy = row - top;
      const { elevations, columns } = dataset;
      const nw = elevations[top * columns + left];
      const ne = elevations[top * columns + right];
      const sw = elevations[bottom * columns + left];
      const se = elevations[bottom * columns + right];
      const noData = dataset.noData ?? -32768;
      if (nw === noData || (wx && ne === noData) || (wy && sw === noData) || (wx && wy && se === noData)) return NaN;
      const upper = nw * (1 - wx) + ne * wx;
      const lower = sw * (1 - wx) + se * wx;
      return dataset.elevationOffset + (upper * (1 - wy) + lower * wy) * (dataset.elevationScale ?? .01);
    }
    const left = Math.floor(x / grid) * grid;
    const top = Math.floor(y / grid) * grid;
    const wx = (x - left) / grid;
    const wy = (y - top) / grid;
    const upper = sourceElevation(left, top) * (1 - wx) + sourceElevation(left + grid, top) * wx;
    const lower = sourceElevation(left, top + grid) * (1 - wx) + sourceElevation(left + grid, top + grid) * wx;
    return upper * (1 - wy) + lower * wy;
  }

  /** @param {number} x @param {number} y @param {Ring} polygon */
  function inside(x, y, polygon) {
    let result = false;
    for (let a = 0, b = polygon.length - 1; a < polygon.length; b = a++) {
      const [ax, ay] = polygon[a];
      const [bx, by] = polygon[b];
      if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) result = !result;
    }
    return result;
  }

  /** @param {number} x @param {number} y @param {ElevationGrid} [dataset] */
  function inGap(x, y, dataset) {
    if (dataset) return !Number.isFinite(ground(x, y, dataset));
    return sq((x - gap.x) / gap.rx) + sq((y - gap.y) / gap.ry) < 1;
  }

  /** An unclosed ring. Tolerance applies to the cross product in the caller's squared units.
   * @param {Ring} points
   * @param {number} tolerance
   */
  function simplePolygon(points, tolerance) {
    /** @param {XY} a @param {XY} b @param {XY} c */
    const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    /** @param {XY} a @param {XY} b @param {XY} c */
    const onSegment = (a, b, c) => Math.abs(cross(a, b, c)) < tolerance &&
      c.every((value, axis) => value >= Math.min(a[axis], b[axis]) && value <= Math.max(a[axis], b[axis]));
    for (let first = 0; first < points.length; first++) {
      const a = points[first];
      const b = points[(first + 1) % points.length];
      for (let second = first + 2; second < points.length; second++) {
        if (!first && second === points.length - 1) continue;
        const c = points[second];
        const d = points[(second + 1) % points.length];
        if ((cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) ||
            onSegment(a, b, c) || onSegment(a, b, d) || onSegment(c, d, a) || onSegment(c, d, b)) return false;
      }
    }
    return true;
  }

  /** @param {Ring} points */
  function acreage(points) {
    const area = points.reduce((total, [x, y], index) => {
      const [nextX, nextY] = points[(index + 1) % points.length];
      return total + x * nextY - y * nextX;
    }, 0);
    return Math.abs(area) / (2 * 43560);
  }

  /** @param {Position} a @param {Position} b */
  const distanceBetween = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  /** @param {Position} a @param {Position} b */
  const angleBetween = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);
  /** @param {number} a @param {number} b */
  const angleDelta = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
  /** @param {Position} a @param {Position} b @param {number} t */
  const interpolate = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const zTolerance = .003;

  /** @param {Position} anchor @param {number} bearing @param {number} rate @param {Sample} sample @param {number} cell */
  function initialHeadings(anchor, bearing, rate, sample, cell) {
    const radius = Math.min(8, cell);
    const dx = (sample(anchor.x + radius, anchor.y) - sample(anchor.x - radius, anchor.y)) / (2 * radius);
    const dy = (sample(anchor.x, anchor.y + radius) - sample(anchor.x, anchor.y - radius)) / (2 * radius);
    const norm = Math.hypot(dx, dy);
    if (!Number.isFinite(norm) || norm < .0001 || Math.abs(rate) >= norm) return [bearing, bearing + Math.PI];
    const normal = Math.atan2(dy, dx);
    const tangentOffset = Math.acos(rate / norm);
    return [normal + tangentOffset, normal - tangentOffset]
      .sort((a, b) => Math.abs(angleDelta(a, bearing)) - Math.abs(angleDelta(b, bearing)));
  }

  // On a circle the horizontal distance is fixed, even when the line turns back in X or Y.
  /** @param {Position} current @param {number} heading @param {number} radius @param {number} target @param {Sample} sample */
  function nextOnGrade(current, heading, radius, target, sample) {
    /** @param {number} offset */
    const evaluate = offset => {
      const x = current.x + radius * Math.cos(heading + offset);
      const y = current.y + radius * Math.sin(heading + offset);
      const z = sample(x, y);
      return { x, y, z, offset, error: z - target };
    };
    const roots = [];
    const window = Math.PI * .6;
    const probes = 24;
    let previous;
    for (let i = 0; i <= probes; i++) {
      const next = evaluate(window * (2 * i / probes - 1));
      if (Math.abs(next.error) <= zTolerance) roots.push(next);
      if (previous && previous.error * next.error < 0) {
        let low = previous;
        let high = next;
        for (let step = 0; step < 13; step++) {
          const mid = evaluate((low.offset + high.offset) / 2);
          if (!Number.isFinite(mid.error)) break;
          if (Math.abs(mid.error) <= zTolerance) {
            roots.push(mid);
            break;
          }
          if (low.error * mid.error > 0) low = mid;
          else high = mid;
        }
      }
      previous = next;
    }
    return roots.sort((a, b) => Math.abs(a.offset) - Math.abs(b.offset));
  }

  /** @param {Position} a @param {Position} b @param {Ring} boundary */
  function crossesBoundary(a, b, boundary) {
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const crossings = [0, 1];
    for (let i = 0; i < boundary.length; i++) {
      const [x, y] = boundary[i];
      const [nextX, nextY] = boundary[(i + 1) % boundary.length];
      const dx = nextX - x;
      const dy = nextY - y;
      const determinant = vx * dy - vy * dx;
      if (Math.abs(determinant) < 1e-8) continue;
      const t = ((x - a.x) * dy - (y - a.y) * dx) / determinant;
      const u = ((x - a.x) * vy - (y - a.y) * vx) / determinant;
      if (t > 1e-8 && t < 1 - 1e-8 && u >= 0 && u <= 1) crossings.push(t);
    }
    if (crossings.length === 2) return false;
    crossings.sort((left, right) => left - right);
    return crossings.slice(1).some((t, index) => {
      if (t - crossings[index] < 1e-8) return false;
      const point = interpolate(a, b, (crossings[index] + t) / 2);
      return !inside(point.x, point.y, boundary);
    });
  }

  /**
   * @param {TracePoint} anchor
   * @param {number} heading
   * @param {number} rate
   * @param {{sample: Sample, usable: (point: Position) => string | null,
   *   crosses: (a: Position, b: Position) => boolean, step: number,
   *   cell: number, limit: number, reach?: number}} options
   * @returns {Leg}
   */
  function traceLeg(anchor, heading, rate, { sample, usable, crosses, step, cell, limit, reach = Infinity }) {
    const points = [anchor];
    const initialHeading = heading;
    const minimumStep = Math.max(.15, step / 16);
    for (let i = 0; i < limit; i++) {
      const current = points[points.length - 1];
      const remaining = reach - current.outwardDistance;
      if (remaining < minimumStep) return { points, stop: "reach" };
      /** @type {TracePoint | undefined} */
      let next;
      let obstruction;
      for (let radius = Math.min(step, remaining); radius >= minimumStep && !next; radius /= 2) {
        const target = anchor.z + rate * (current.outwardDistance + radius);
        const candidates = nextOnGrade(current, heading, radius, target, sample);
        if (!candidates.length) {
          const ahead = { x: current.x + radius * Math.cos(heading), y: current.y + radius * Math.sin(heading) };
          obstruction ??= usable(ahead);
        }
        for (const candidate of candidates) {
          if (crosses(current, candidate)) {
            obstruction ??= "boundary";
            continue;
          }
          const sections = Math.max(1, Math.ceil(radius / (cell / 3)));
          let blocked;
          for (let section = 1; section <= sections; section++) {
            blocked = usable(interpolate(current, candidate, section / sections));
            if (blocked) break;
          }
          if (blocked) {
            obstruction ??= blocked;
            continue;
          }
          next = { x: candidate.x, y: candidate.y, z: candidate.z, outwardDistance: current.outwardDistance + radius };
          break;
        }
      }
      if (!next) return { points, stop: obstruction || "resolution" };

      const nearStart = distanceBetween(next, anchor);
      const circuitLength = next.outwardDistance;
      const continuesAround = Math.abs(angleDelta(angleBetween(current, next), initialHeading)) < Math.PI / 2;
      if (rate === 0 && circuitLength > 6 * step && nearStart <= step * .9 && continuesAround
          && circuitLength + nearStart <= reach && !crosses(next, anchor) && !usable(interpolate(anchor, next, .5))) {
        points.push(next, { ...anchor, outwardDistance: circuitLength + nearStart });
        return { points, stop: "closed" };
      }
      if (nearStart < minimumStep && circuitLength > 4 * step) return { points, stop: "resolution" };
      heading = angleBetween(current, next);
      points.push(next);
    }
    return { points, stop: "limit" };
  }

  /** @param {Leg[]} legs @param {"ridge" | "valley"} mode @param {number} step @param {number} cell @param {Sample} sample */
  function terrainFeature(legs, mode, step, cell, sample) {
    const radius = Math.max(26, 5 * cell);
    const sign = mode === "valley" ? 1 : -1;
    let feature;
    for (const leg of legs) {
      let probed = 0;
      for (let index = 1; index < leg.points.length - 1; index++) {
        const point = leg.points[index];
        // Evaluate a cross-section large enough to look past cell-scale bumps.
        if (point.outwardDistance < radius || point.outwardDistance - probed < step) continue;
        probed = point.outwardDistance;
        const direction = angleBetween(leg.points[index - 1], leg.points[index + 1]);
        /** @param {number} distance */
        const reliefAt = distance => {
          const dx = Math.cos(direction) * distance;
          const dy = Math.sin(direction) * distance;
          return Math.min(sign * (sample(point.x + dx, point.y + dy) - point.z),
            sign * (sample(point.x - dx, point.y - dy) - point.z));
        };
        const nearRelief = reliefAt(radius);
        const farRelief = reliefAt(radius * 1.65);
        if (!(nearRelief >= .35 && farRelief >= .55)) continue;
        const score = Math.min(18, nearRelief + farRelief / 2) / (1 + point.outwardDistance / (6 * radius));
        if (!feature || score > feature.score) feature = { leg, index, point, score };
      }
    }
    return feature;
  }

  /** @param {Leg[]} legs @param {Position} target @param {Sample} sample */
  function nearestApproach(legs, target, sample) {
    let best;
    for (const leg of legs) {
      const [anchor] = leg.points;
      const originDistance = distanceBetween(anchor, target);
      for (let i = 1; i < leg.points.length; i++) {
        const a = leg.points[i - 1];
        const b = leg.points[i];
        const length = distanceBetween(a, b);
        const t = clamp(((target.x - a.x) * (b.x - a.x) + (target.y - a.y) * (b.y - a.y)) / sq(length), 0, 1);
        const xy = interpolate(a, b, t);
        const distance = distanceBetween(xy, target);
        if (distance >= (best?.distance ?? originDistance) - .02) continue;
        const z = sample(xy.x, xy.y);
        if (!Number.isFinite(z)) continue;
        const points = leg.points.slice(0, i);
        if (t * length > .02) points.push({ ...xy, z, outwardDistance: a.outwardDistance + t * length });
        best = { points, distance, endReason: t > .999 && i === leg.points.length - 1 ? leg.stop : "closest" };
      }
    }
    return best;
  }

  /** @param {TracePoint} anchor @param {Leg[]} legs @param {Target | null} [target] @param {number} [targetDistance] */
  function traceResult(anchor, legs, target, targetDistance) {
    const [first, second] = legs;
    const reverse = second ? first.points.slice(1).reverse() : [];
    const startIndex = reverse.length;
    const priorLength = second ? first.points[first.points.length - 1].outwardDistance : 0;
    const points = [...reverse.map(point => ({ ...point, distance: priorLength - point.outwardDistance })),
      ...((second ?? first).points.map(point => ({ ...point, distance: priorLength + point.outwardDistance })))];
    const last = points[points.length - 1];
    const distance = last.distance;
    const endings = legs.map((leg, index) => ({
      stop: leg.stop,
      point: second && index === 0 ? points[0] : last,
      change: leg.points[leg.points.length - 1].z - anchor.z,
      distance: leg.points[leg.points.length - 1].outwardDistance
    }));
    const events = [];
    /** @type {Partial<Record<string, string>>} */
    const blocked = {
      gap: "Trace ends at a data gap",
      resolution: "Trace could not continue on this grid",
      limit: "Trace reached its search limit"
    };
    for (const ending of endings) {
      if (blocked[ending.stop]) events.push({ type: "stop", reason: ending.stop, point: ending.point, label: blocked[ending.stop] });
    }
    if (!events.length && distance > 0) {
      events.push({ type: "verify", point: points[Math.floor(points.length / 2)], label: "Verify elevations in the field" });
    }
    const totalChange = endings.reduce((sum, ending) => sum + ending.change, 0);
    return {
      points, start: points[startIndex], startIndex, stop: endings.find(ending => blocked[ending.stop])?.stop ?? endings[0].stop,
      legs: endings, distance, change: last.z - points[0].z, average: distance ? 100 * totalChange / distance : 0,
      events, target, targetDistance
    };
  }

  /**
   * @param {Position} start
   * @param {number} grade
   * @param {number | TraceOptions} settings
   * @param {Ring} boundary
   * @param {ElevationGrid} [dataset]
   */
  function trace(start, grade, settings, boundary, dataset) {
    /** @type {TraceOptions} */
    const options = typeof settings === "number" ? { mode: "bearing", bearing: settings < 0 ? 270 : 90 } : settings;
    const mode = options?.mode ?? "both";
    const destination = mode === "destination" ? options.destination : null;
    /** @type {Sample} */
    const sample = (x, y) => !dataset && inGap(x, y) ? NaN : ground(x, y, dataset);
    /** @param {Position} point */
    const usable = point => !inside(point.x, point.y, boundary) ? "boundary" :
      !Number.isFinite(sample(point.x, point.y)) ? "gap" : null;
    const anchor = { x: start.x, y: start.y, z: sample(start.x, start.y), outwardDistance: 0 };
    /** @param {string} stop @param {Target | null} [target] @param {number} [miss] */
    const onlyStart = (stop, target = null, miss) => traceResult(anchor, [{ points: [anchor], stop }], target, miss);
    const obstructed = usable(anchor);
    if (obstructed) return onlyStart(obstructed);
    if (mode === "destination" && !destination) return onlyStart("waiting");
    const cell = dataset?.spacing ?? grid;
    const step = clamp(1.8 * cell, 3, 12);
    const rate = grade / 100;
    const bearing = destination ? angleBetween(anchor, destination) : ((options?.bearing ?? 90) - 90) * Math.PI / 180;
    const headings = initialHeadings(anchor, bearing, rate, sample, cell);
    const xs = boundary.map(point => point[0]);
    const ys = boundary.map(point => point[1]);
    const span = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const limit = clamp(Math.ceil(span * 7 / step), 100, 2200);
    /** @param {Position} a @param {Position} b */
    const crosses = (a, b) => crossesBoundary(a, b, boundary);
    /** @param {number} heading */
    const follow = heading => traceLeg(anchor, heading, rate, { sample, usable, crosses, step, cell, limit });
    const first = follow(headings[0]);
    if (mode === "bearing") return traceResult(anchor, [first]);
    if (mode === "both" && first.stop === "closed") return traceResult(anchor, [first]);
    const second = follow(headings[1]);
    if (mode === "ridge" || mode === "valley") {
      const feature = terrainFeature([first, second], mode, step, cell, sample);
      if (!feature) return onlyStart("no-feature");
      return traceResult(anchor, [{ points: feature.leg.points.slice(0, feature.index + 1), stop: "feature" }],
        { ...feature.point, kind: mode });
    }
    if (destination) {
      const target = { ...destination, kind: "destination" };
      const best = nearestApproach([first, second], target, sample);
      if (!best) return onlyStart("closest", target, distanceBetween(anchor, target));
      const stop = best.distance <= Math.max(.4, Math.min(2, cell / 3)) ? "destination" : best.endReason;
      return traceResult(anchor, [{ points: best.points, stop }], target, best.distance);
    }
    if (second.stop === "closed") return traceResult(anchor, [second]);
    return traceResult(anchor, [second, first]);
  }

  /** @type {WeakMap<ElevationGrid, Map<number, Contours>>} */
  const contourCache = new WeakMap();
  /** @type {Map<number, Contours>} */
  const sampleContours = new Map();

  /** @param {ElevationGrid} [dataset] @returns {Contours} */
  function contourData(dataset, interval = 10) {
    /** @type {Map<number, Contours>} */
    const cache = dataset ? (contourCache.get(dataset) ?? new Map()) : sampleContours;
    if (dataset) contourCache.set(dataset, cache);
    const saved = cache.get(interval);
    if (saved) return saved;
    const stride = dataset ? Math.ceil(Math.max(dataset.columns, dataset.rows) / 700) : 1;
    const spacing = dataset ? dataset.spacing * stride : 8;
    const bounds = dataset ? { x: 0, y: 0, right: dataset.width, bottom: dataset.height } : extent;
    const originX = bounds.x + (dataset ? dataset.spacing / 2 : 0);
    const originY = bounds.y + (dataset ? dataset.spacing / 2 : 0);
    const cols = Math.floor((bounds.right - originX) / spacing);
    const rows = Math.floor((bounds.bottom - originY) / spacing);
    const values = Array.from({ length: rows + 1 }, (_, row) => Array.from({ length: cols + 1 }, (_, col) => {
      const x = originX + col * spacing;
      const y = originY + row * spacing;
      return !dataset && inGap(x, y) ? NaN : ground(x, y, dataset);
    }));
    /** @type {Map<number, Ring[]>} */
    const levels = new Map();
    for (let row = 0; row < rows; row++) {
      cells: for (let col = 0; col < cols; col++) {
        const x = originX + col * spacing;
        const y = originY + row * spacing;
        const corners = [[x, y], [x + spacing, y], [x + spacing, y + spacing], [x, y + spacing]];
        const cell = [values[row][col], values[row][col + 1], values[row + 1][col + 1], values[row + 1][col]];
        if (!cell.every(Number.isFinite)) continue;
        // A coarse contour cell also needs support between its corners.
        if (dataset && stride > 1) {
          for (let j = 0; j <= stride; j++) {
            const start = (row * stride + j) * dataset.columns + col * stride;
            for (let k = start; k <= start + stride; k++) {
              const z = dataset.elevations[k];
              if (!Number.isFinite(z) || z === (dataset.noData ?? -32768)) continue cells;
            }
          }
        }
        for (let level = Math.ceil(Math.min(...cell) / interval) * interval; level < Math.max(...cell); level += interval) {
          /** @type {Ring} */
          const hits = corners.flatMap(([ax, ay], edge) => {
            const next = (edge + 1) % 4;
            if ((cell[edge] > level) === (cell[next] > level)) return [];
            const fraction = (level - cell[edge]) / (cell[next] - cell[edge]);
            return [[ax + (corners[next][0] - ax) * fraction, ay + (corners[next][1] - ay) * fraction]];
          });
          const segments = levels.get(level) ?? [];
          levels.set(level, segments);
          if (hits.length === 4) {
            const diagonal = (cell[0] - level) * (cell[2] - level) - (cell[1] - level) * (cell[3] - level);
            if (diagonal >= 0) segments.push([hits[0], hits[1]], [hits[2], hits[3]]);
            else segments.push([hits[0], hits[3]], [hits[1], hits[2]]);
          } else if (hits.length === 2) segments.push(hits);
        }
      }
    }

    /** @param {Ring[]} segments */
    function joinSegments(segments) {
      /** @type {Map<string, number[]>} */
      const byEnd = new Map();
      /** @param {XY} point */
      const key = point => point.map(value => value.toFixed(2)).join(",");
      segments.forEach((segment, index) => segment.forEach(point => {
        const id = key(point);
        const indices = byEnd.get(id) ?? [];
        indices.push(index);
        byEnd.set(id, indices);
      }));
      /** @type {Set<number>} */
      const used = new Set();
      return segments.flatMap(([a, b], index) => {
        if (used.has(index)) return [];
        used.add(index);
        const dots = [a, b];
        for (const head of [false, true]) {
          while (true) {
            const id = key(head ? dots[0] : dots[dots.length - 1]);
            const nextIndex = byEnd.get(id)?.find(candidate => !used.has(candidate));
            if (nextIndex === undefined) break;
            used.add(nextIndex);
            const next = segments[nextIndex].find(point => key(point) !== id);
            if (!next) break;
            if (head) dots.unshift(next);
            else dots.push(next);
          }
        }
        return [dots];
      });
    }

    const anchors = dataset
      ? [[.23, .24], [.35, .37], [.47, .22], [.59, .32], [.72, .25], [.28, .55], [.42, .64], [.59, .61], [.72, .53], [.8, .66]].map(([x, y]) => [x * dataset.width, y * dataset.height])
      : [[319, 171], [888, 126], [116, 351], [678, 165], [286, 555], [587, 610], [1071, 325], [912, 585], [106, 560], [722, 351], [535, 268]];
    const byLevel = Array.from(levels, ([level, segments]) => ({ level, lines: joinSegments(segments) }));
    const labels = anchors.flatMap(([x, y]) => {
      const level = Math.round(ground(x, y, dataset) / interval) * interval;
      const dots = byLevel.find(candidate => candidate.level === level)?.lines.flat() ?? [];
      let best;
      let nearest = dataset ? 17500 : 1700;
      for (const point of dots) {
        const distance = sq(point[0] - x) + sq(point[1] - y);
        if (distance < nearest) {
          best = point;
          nearest = distance;
        }
      }
      return best ? [{ x: best[0], y: best[1], level }] : [];
    });
    const result = {
      lines: byLevel,
      spacing,
      paths: byLevel.map(({ level, lines }) => '<path class="map-contour' + (level % (2 * interval) === 0 ? ' index' : '') + '" d="' + lines.map(pathFrom).join(" ") + '"/>').join(""),
      labels: labels.map(({ x, y, level }) => '<text class="map-label" data-elevation-ft="' + level + '" x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '">' + level + '</text>').join("")
    };
    if (cache.size >= 3) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(interval, result);
    return result;
  }

  // Ascending lower bounds in percent grade. The SVG rasters use RGBA8,
  // while the lit 3D surface blends in normalized shader colors.
  const slopeBands = [
    {min:5, map:[230,184,82,75], mesh:[.87,.71,.34,.36]},
    {min:12, map:[191,119,49,100], mesh:[.77,.48,.20,.53]},
    {min:25, map:[170,82,48,144], mesh:[.69,.34,.19,.60]}
  ];
  // Keep the SVG image on the cell-edge footprint. Only very elongated
  // imports need a smaller raster. Mark a reduced pixel missing when any
  // part of its footprint overlaps a void.
  /** @param {ElevationGrid} grid */
  function reliefSize(grid) {
    const columns = Math.min(4096, grid.columns), rows = Math.min(4096, grid.rows);
    return {columns, rows, dx: grid.width / columns, dy: grid.height / rows};
  }

  /** @param {ElevationGrid} [dataset] */
  function terrainRasters(dataset) {
    const canvas = document.createElement("canvas");
    const size = dataset && reliefSize(dataset);
    canvas.width = size?.columns ?? 750;
    canvas.height = size?.rows ?? 684;
    const context = canvas.getContext("2d");
    if (!context) return { hillshade: "", slope: "" };
    const relief = context.createImageData(canvas.width, canvas.height);
    const slope = context.createImageData(canvas.width, canvas.height);
    const noData = dataset ? context.createImageData(canvas.width, canvas.height) : null;
    let missingCells = false;
    const bounds = dataset ? { x: 0, y: 0, right: dataset.width, bottom: dataset.height } : extent;
    const dxStep = size?.dx ?? 3, dyStep = size?.dy ?? 3;
    const reduced = dataset && (dataset.columns !== canvas.width || dataset.rows !== canvas.height);
    const valid = reduced ? new Uint8Array(canvas.width * canvas.height).fill(1) : null;
    if (dataset && valid) {
      const sx = canvas.width / dataset.columns, sy = canvas.height / dataset.rows;
      for (let i = 0; i < dataset.elevations.length; i++) {
        const value = dataset.elevations[i];
        if (Number.isFinite(value) && value !== (dataset.noData ?? -32768)) continue;
        const col = i % dataset.columns, row = Math.floor(i / dataset.columns);
        for (let r = Math.floor(row * sy); r < Math.ceil((row + 1) * sy); r++)
          for (let c = Math.floor(col * sx); c < Math.ceil((col + 1) * sx); c++) valid[r * canvas.width + c] = 0;
      }
    }
    /** @param {number} column @param {number} row */
    function valueAt(column, row) {
      if (!dataset) return NaN;
      const index = row * canvas.width + column;
      if (valid) return valid[index] ? ground((column+.5)*dxStep, (row+.5)*dyStep, dataset) : NaN;
      const value = dataset.elevations[index];
      return value === (dataset.noData ?? -32768) ? NaN : value * (dataset.elevationScale ?? .01);
    }
    for (let row = 0; row < canvas.height; row++) {
      for (let column = 0; column < canvas.width; column++) {
        const x = bounds.x + (bounds.right - bounds.x) * column / (canvas.width - 1);
        const y = bounds.y + (bounds.bottom - bounds.y) * row / (canvas.height - 1);
        const index = (row * canvas.width + column) * 4;
        if (!dataset && inGap(x, y)) continue;
        if (noData && !Number.isFinite(valueAt(column,row))) {
          const stripe = (row + column) % 9 < 3;
          noData.data.set(stripe ? [166, 128, 62, 158] : [239, 228, 197, 227], index);
          missingCells = true;
          continue;
        }
        const l = Math.max(0,column-1), r = Math.min(canvas.width-1,column+1);
        const t = Math.max(0,row-1), b = Math.min(canvas.height-1,row+1);
        const dx = dataset ? (valueAt(r,row)-valueAt(l,row)) / ((r-l)*dxStep)
          : (planningElevation(x+3,y)-planningElevation(x-3,y))/6;
        const dy = dataset ? (valueAt(column,b)-valueAt(column,t)) / ((b-t)*dyStep)
          : (planningElevation(x,y+3)-planningElevation(x,y-3))/6;
        if (!Number.isFinite(dx + dy) || (!dataset &&
            (inGap(x-3,y) || inGap(x+3,y) || inGap(x,y-3) || inGap(x,y+3)))) {
          relief.data.set([230, 233, 211, 255], index);
          continue;
        }
        const light = clamp((.7 * dx + .9 * dy) * (dataset ? 125 : 54), -47, 42);
        const valley = dataset ? 0 : 12 * Math.exp(-sq((y - valleyCenter(x)) / 150));
        const texture = dataset ? 0 : ((Math.sin(column * 27.11 + row * 71.73) * 43758.5453) % 1) * 2.7;
        relief.data.set([231 + light - valley + texture, 236 + light - valley * .62 + texture, 212 + light - valley * .55 + texture, 255], index);
        const grade = 100 * Math.hypot(dx, dy);
        for (let i = slopeBands.length - 1; i >= 0; i--) {
          if (grade < slopeBands[i].min) continue;
          slope.data.set(slopeBands[i].map, index);
          break;
        }
      }
    }
    context.putImageData(relief, 0, 0);
    const hillshade = canvas.toDataURL("image/png");
    context.putImageData(slope, 0, 0);
    const slopeImage = canvas.toDataURL("image/png");
    if (!missingCells || !noData) return { hillshade, slope: slopeImage };
    context.putImageData(noData, 0, 0);
    return { hillshade, slope: slopeImage, noData: canvas.toDataURL("image/png") };
  }

  const woods = [
    "M-120 94 70 56 160 93 222 51 358 57 373 137 290 167 213 186 174 262 65 266 17 333-102 326Z",
    "M766 40 852 73 943 64 1041 103 1130 70 1275 94 1310 291 1220 291 1150 330 1067 281 960 248 866 227 804 164Z",
    "M-100 554 50 545 135 520 235 552 337 588 459 580 540 632 614 635 677 771-100 796Z",
    "M793 631 872 606 970 584 1050 611 1181 581 1269 622 1289 798 783 808Z"
  ];
  const mapping = {
    color: "#dce5d1",
    ink: "#334c33",
    contourInterval: 10,
    model: "Bundled synthetic elevation model",
    grid,
    verticalAccuracy: "Unknown",
    noData: gap
  };

  /** @param {MapGrid} [dataset] */
  function baseLayers(dataset, interval = 10) {
    const contours = contourData(dataset, interval);
    const rasters = terrainRasters(dataset);
    const bounds = dataset ? { x: 0, y: 0, right: dataset.width, bottom: dataset.height } : extent;
    const imageBox = 'x="' + bounds.x + '" y="' + bounds.y + '" width="' + (bounds.right - bounds.x) + '" height="' + (bounds.bottom - bounds.y) + '" preserveAspectRatio="none"';
    /** @param {string} id @param {string} [src] */
    const raster = (id, src) => src ? '<g data-layer="' + id + '"><image ' + imageBox + ' href="' + src + '"/></g>' : "";
    if (dataset) {
      const photo = dataset.aerial ? new URL(dataset.aerial, document.baseURI).href : "";
      const parcels = (dataset.parcels ?? []).map(ring => '<path class="map-parcel" d="' + pathFrom(ring) + 'Z"/>').join("");
      const addressParcel = (dataset.addressParcel ?? []).map(ring => '<path class="map-address-parcel" d="' + pathFrom(ring) + 'Z"/>').join("");
      return '<rect ' + imageBox.replace(' preserveAspectRatio="none"', '') + ' fill="#e5ead7"/>'
        + raster("hillshade", rasters.hillshade) + raster("aerial", photo) + raster("slope", rasters.slope) + raster("noData", rasters.noData)
        + '<g data-layer="contours">' + contours.paths + contours.labels + '</g>'
        + '<g data-layer="parcels">' + parcels + addressParcel + '</g>';
    }
    const treePatterns = woods.map(d => '<path d="' + d + '" fill="#65865b" opacity=".105"/>').join("");
    /** @type {Ring} */
    const streamPoints = Array.from({ length: 40 }, (_, index) => {
      const x = -150 + index * 44;
      return [x, valleyCenter(x) + 9 * Math.sin(x / 35)];
    });
    const stream = pathFrom(streamPoints);
    const road = "M-100 699 C104 667 107 481 256 437 S398 288 472 194 563 87 750 40 S1024 38 1301 -58";
    return '<rect x="' + extent.x + '" y="' + extent.y + '" width="2000" height="1825" fill="#e5ead7"/>'
      + raster("hillshade", rasters.hillshade)
      + '<g data-layer="aerial" style="display:none"><image x="0" y="0" width="1200" height="720" href="' + aerialUrl + '"/></g>'
      + '<g data-layer="landmarks">' + treePatterns
      + '<path d="' + road + '" fill="none" stroke="#a5997a" stroke-width="5.5" opacity=".46"/>'
      + '<path d="' + road + '" fill="none" stroke="#eee9d2" stroke-width="3.1"/>'
      + '<path d="' + stream + '" fill="none" stroke="#82a6aa" stroke-width="6" opacity=".26"/>'
      + '<path d="' + stream + '" fill="none" stroke="#6a98a2" stroke-width="1.8" opacity=".8"/>'
      + '<text class="map-landmark" x="274" y="155">North ridge</text>'
      + '<text class="map-landmark map-stream-label" x="645" y="527" transform="rotate(-6 645 527)">Mill Creek</text>'
      + '<text class="map-landmark" x="310" y="626">Woodlot</text></g>'
      + raster("slope", rasters.slope)
      + '<g data-layer="contours">' + contours.paths + contours.labels + '</g>';
  }

  Object.assign(window, { LandformTerrain: {
    width, height, grid, slopeBands, sample, places, aerialCredit, mapping, pilotBoundary, gap,
    acreage, simplePolygon, inside, inGap, ground, trace, traceLeg, initialHeadings, pathFrom, coordList,
    baseLayers, contourData, reliefSize, clamp
  } });
})();
