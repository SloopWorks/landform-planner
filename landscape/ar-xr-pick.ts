import { sharedMarkId } from "./ar-layers.ts";
import { liveTable } from "./live-table.ts";
import type { ARLayer, ARPath, ARPin } from "../shared/ar-contract.ts";
import { clamp, lineMeasurements } from "./ar-math.ts";
import { finite } from "./ar-xr-fit.ts";

// Each stroke is two triangles. The first vertex holds both local XYZ endpoints.
export const strokeStride = 13;
export const verticesPerStroke = 6;
const step = strokeStride * verticesPerStroke;
const near = 0.05;
const tolerance = Math.tan((0.8 * Math.PI) / 180);

export interface PickFeature {
  first: number;
  count: number;
  layer: ARLayer;
  path?: ARPath;
  pin?: ARPin;
}

export interface PickResult extends PickFeature {
  title: string;
  summary: string;
  details: string[];
}

function describe(feature: PickFeature, format: (ft: number) => string): PickResult {
  const { layer, path, pin } = feature;
  const name = pin?.label || path?.label || path?.id;
  const longMark = layer.id === "shared-marks" && name && name.length > 40;
  const title = name && !longMark && name !== layer.title ? layer.title + " · " + name : layer.title;
  const details: string[] = [];
  if (longMark) details.push(name);
  if(layer.id==="shared-marks" && (pin||path)){
    const id=sharedMarkId((pin||path)!);
    const mark=id&&liveTable.detail(id);
    if(mark){
      details.push(mark.layer+" · "+mark.author);
      if(mark.note)details.push(mark.note.replace(/https?:\/\/\S+/gi,"[link]").replace(/[*_]/g,"").slice(0,160));
      if(mark.resources)details.push(mark.resources+" · Open this mark in Edit on the web.");
    }
  }
  let summary = "";
  if (pin && finite(pin.point)) {
    const [east, south, elevation] = pin.point;
    summary = "Ground elevation " + format(elevation);
    details.push("From grid origin · " + format(east) + " east · " + format(south) + " south");
  } else if (path) {
    const measured = lineMeasurements(path.points, feature.count / verticesPerStroke);
    if (measured) {
      const { length, low, high, relief } = measured;
      summary = "Horizontal length " + format(length);
      details.push("Ground elevation " + format(low) + (low === high ? "" : " – " + format(high)));
      details.push("Relief along line " + format(relief));
    }
    if (feature.count / verticesPerStroke < path.points.length - 1)
      details.push("Only the visible segments are measured.");
  }
  if (layer.note) details.push(layer.note);
  return { ...feature, title, summary, details };
}

// Consecutive strokes usually follow one path. Bound short runs in model space
// once per layer change, so rotation and scaling never require rebuilding the index.
function bounds(geometry: Float32Array) {
  const blocks = [];
  for (let from = 0; from < geometry.length; from += 16 * step) {
    const to = Math.min(from + 16 * step, geometry.length);
    let x0 = Infinity,
      y0 = Infinity,
      z0 = Infinity;
    let x1 = -Infinity,
      y1 = -Infinity,
      z1 = -Infinity;
    for (let i = from; i < to; i += step) {
      x0 = Math.min(x0, geometry[i], geometry[i + 3]);
      x1 = Math.max(x1, geometry[i], geometry[i + 3]);
      y0 = Math.min(y0, geometry[i + 1], geometry[i + 4]);
      y1 = Math.max(y1, geometry[i + 1], geometry[i + 4]);
      z0 = Math.min(z0, geometry[i + 2], geometry[i + 5]);
      z1 = Math.max(z1, geometry[i + 2], geometry[i + 5]);
    }
    blocks.push({
      from,
      to,
      x: (x0 + x1) / 2,
      y: (y0 + y1) / 2,
      z: (z0 + z1) / 2,
      radius: Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2,
    });
  }
  return blocks;
}

// Compose one row of inverse(viewer) * model. Positive depth points forward.
function axis(viewer: Float32Array, model: Float32Array, offset: number) {
  const sign = offset === 8 ? -1 : 1;
  const a = sign * viewer[offset],
    b = sign * viewer[offset + 1],
    c = sign * viewer[offset + 2];
  const x = a * model[0] + b * model[1] + c * model[2];
  const y = a * model[4] + b * model[5] + c * model[6];
  const z = a * model[8] + b * model[9] + c * model[10];
  const t = a * (model[12] - viewer[12]) + b * (model[13] - viewer[13]) + c * (model[14] - viewer[14]);
  return (i: number, j: number, k: number) => x * i + y * j + z * k + t;
}

// Squared distance to the centre of the view in the unit-depth image plane.
// Clip before dividing by depth, as the stroke shader does for lines behind us.
function miss(x: number, y: number, z: number, u: number, v: number, w: number, far: number) {
  if (z > w) return miss(u, v, w, x, y, z, far);
  if (w < near || z > far) return Infinity;
  if (z < near) {
    const t = (near - z) / (w - z);
    x += (u - x) * t;
    y += (v - y) * t;
    z = near;
  }
  if (w > far) {
    const t = (far - z) / (w - z);
    u = x + (u - x) * t;
    v = y + (v - y) * t;
    w = far;
  }
  x /= z;
  y /= z;
  const dx = u / w - x,
    dy = v / w - y;
  const length2 = dx * dx + dy * dy;
  if (!length2) return Infinity; // No ribbon area in this view.
  const t = clamp(-(x * dx + y * dy) / length2, 0, 1);
  return (x + t * dx) ** 2 + (y + t * dy) ** 2;
}

export function pickIndex(
  geometry: Float32Array,
  features: PickFeature[],
  format: (ft: number) => string,
  far = 350,
  priority = 0,
) {
  const blocks = bounds(geometry);
  const owners = new Array<PickFeature>(geometry.length / step);
  const results = new Map<PickFeature, PickResult>();
  for (const feature of features) {
    owners.fill(
      feature,
      feature.first / verticesPerStroke,
      (feature.first + feature.count) / verticesPerStroke,
    );
    // Measure very long paths during packing. Short features can wait until
    // first hover, keeping both startup formatting and frame work bounded.
    if (feature.path && feature.path.points.length > 128) results.set(feature, describe(feature, format));
  }

  return (viewer: Float32Array, model: Float32Array): PickResult | undefined => {
    const right = axis(viewer, model, 0),
      up = axis(viewer, model, 4),
      depth = axis(viewer, model, 8);
    const scale = Math.hypot(model[0], model[1], model[2]);
    let best = tolerance * tolerance;
    let chosen: PickFeature | undefined;
    for (const block of blocks) {
      const { x, y, z } = block;
      const radius = block.radius * scale;
      const d = depth(x, y, z);
      if (d + radius < near || d - radius > far) continue;
      const reach = radius + (d + radius) * tolerance;
      if (right(x, y, z) ** 2 + up(x, y, z) ** 2 > reach * reach) continue;
      for (let i = block.from; i < block.to; i += step) {
        const a = geometry[i],
          b = geometry[i + 1],
          c = geometry[i + 2];
        const e = geometry[i + 3],
          f = geometry[i + 4],
          g = geometry[i + 5];
        const score = miss(
          right(a, b, c),
          up(a, b, c),
          depth(a, b, c),
          right(e, f, g),
          up(e, f, g),
          depth(e, f, g),
          far,
        );
        if (!(score <= best)) continue;
        const feature = owners[i / step];
        if (!feature) continue;
        // The renderer draws the priority range last without a depth test.
        if (score === best && chosen && chosen.first < priority && feature.first >= priority) continue;
        chosen = feature;
        best = score;
      }
    }
    if (!chosen) return;
    if (!results.has(chosen)) results.set(chosen, describe(chosen, format));
    return results.get(chosen);
  };
}
