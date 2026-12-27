import clip from "polygon-clipping";
import earcut, { flatten } from "earcut";
import type { XY, Ring } from "./types.ts";
import type { Bind, Compile } from "./scene.ts";
import { contains } from "./model.ts";

export interface SubsurfaceScene {
  section: [XY, XY];
  /** Retained side looking from A to B. Local Y increases southward. */
  cut: "left" | "right" | "off";
  depthCm: number;
  maxDepthCm: number;
  /** Absolute vertical scale of soil thickness, independent of relief. */
  exaggeration: number;
  mode: "surface" | "depth" | "level";
  levelFt: number;
  sample: (x: number, y: number, depthCm: number) => string | null;
  /** Optional unit indicator on a terrain-following plan, never a wall color. */
  samplePlan?: (x: number, y: number, depthCm: number) => string | null;
  /** Modeled downward transfer at this horizon in mm/h. */
  waterFlux?: (x: number, y: number, depthCm: number) => number | null;
  paused?: boolean;
  probe: XY;
  logs?: { xy: XY; topCm: number; bottomCm: number; color: string }[];
  onPick?: (x: number, y: number, depthCm: number) => void;
}

interface Mesh {
  low: number;
  span: number;
  bounds: number[];
  vertices: Float32Array;
  invalid: Uint8Array;
  xs: number[];
  ys: number[];
  drape(x: number, y: number, lift: number): number[] | null;
}
type Drape = (a: XY, b: XY, emit: (a: number[], b: number[]) => void) => number;
const CM = 30.48;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const center = ({ bounds: b }: Mesh): XY => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];

// Clip once in property coordinates. The half-plane extends past both
// endpoints. An arbitrary cut through a concave field can retain islands.
export function retained(
  boundary: Ring,
  { section: [a, b], cut }: Pick<SubsurfaceScene, "section" | "cut">,
): Ring[][] {
  if (boundary.length < 3) return [];
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    len = Math.hypot(dx, dy);
  if (cut === "off" || !(len > 0)) return [[boundary]];
  let pad = 1;
  for (const [x, y] of boundary) pad = Math.max(pad, Math.hypot(x - a[0], y - a[1]) * 2);
  const tx = (dx / len) * pad,
    ty = (dy / len) * pad,
    side = cut === "left" ? 1 : -1;
  const p = (i: number, j: number): XY => [a[0] + i * tx + j * side * ty, a[1] + i * ty - j * side * tx];
  return clip.intersection([boundary], [[p(-1, 0), p(1, 0), p(1, 1), p(-1, 1)]]);
}

// Sutherland-Hodgman clipping against each crossed grid row, column and
// triangle diagonal. This preserves the aerial UVs, all survey vertices,
// and all holes in the camera's adaptive terrain mesh at arbitrary zoom.
function trim(ring: Ring, value: (p: XY) => number): Ring {
  const out: Ring = [];
  let a = ring.at(-1);
  if (!a) return out;
  let va = value(a);
  for (const b of ring) {
    const vb = value(b);
    if (va * vb < 0) {
      const f = va / (va - vb);
      out.push([a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])]);
    }
    if (vb >= 0) out.push(b);
    a = b;
    va = vb;
  }
  return out;
}

function strips(ring: Ring, axis: number[], index: 0 | 1, visit: (i: number, p: Ring) => void) {
  if (ring.length < 3) return;
  let left = Infinity,
    right = -Infinity;
  for (const p of ring) {
    left = Math.min(left, p[index]);
    right = Math.max(right, p[index]);
  }
  let lo = 0,
    hi = axis.length - 1;
  while (hi - lo > 1) {
    const i = (lo + hi) >> 1;
    if (axis[i] <= left) lo = i;
    else hi = i;
  }
  for (let i = lo; i < axis.length - 1 && axis[i] < right; i++) {
    const p = left >= axis[i] ? ring : trim(ring, (v) => v[index] - axis[i]);
    visit(i, right <= axis[i + 1] ? p : trim(p, (v) => axis[i + 1] - v[index]));
  }
}

export function clippedSurface(mesh: Mesh, shape: Ring[][]): Float32Array {
  const { vertices: v, xs, ys, invalid } = mesh;
  const cols = xs.length;
  const limit = 9000000; // 300,000 triangles, even for irregular outlines
  let out = new Float32Array(Math.min(limit, Math.max(1024, 60 * (cols - 1) * (ys.length - 1))));
  let next = 0;
  function face(i: number, j: number, cell: Ring) {
    if (cell.length < 3 || invalid[j * (cols - 1) + i]) return;
    const nw = j * cols + i,
      se = nw + cols + 1;
    const u = ([x]: XY) => (x - xs[i]) / (xs[i + 1] - xs[i]);
    const w = ([, y]: XY) => (y - ys[j]) / (ys[j + 1] - ys[j]);
    const s = (p: XY) => 1 - u(p) - w(p);
    function emit(p: Ring, upper: boolean) {
      const a = (upper ? nw : se) * 10,
        b = (nw + 1) * 10,
        c = (nw + cols) * 10;
      for (let k = 2; k < p.length; k++) {
        if (next + 30 > limit) throw new Error("The cutaway exceeds the terrain vertex budget.");
        if (next + 30 > out.length) {
          const expanded = new Float32Array(Math.min(limit, out.length * 2));
          expanded.set(out);
          out = expanded;
        }
        for (const point of [p[0], p[k - 1], p[k]]) {
          const fb = upper ? u(point) : 1 - w(point);
          const fc = upper ? w(point) : 1 - u(point);
          for (let t = 0; t < 10; t++) out[next++] = (1 - fb - fc) * v[a + t] + fb * v[b + t] + fc * v[c + t];
        }
      }
    }
    emit(trim(cell, s), true);
    emit(
      trim(cell, (p) => -s(p)),
      false,
    );
  }
  for (const rings of shape) {
    const f = flatten(rings);
    const tris = earcut(f.vertices, f.holes);
    for (let t = 0; t < tris.length; t += 3) {
      const points: Ring = [];
      for (let n = t; n < t + 3; n++) points.push([f.vertices[2 * tris[n]], f.vertices[2 * tris[n] + 1]]);
      strips(points, ys, 1, (j, row) => strips(row, xs, 0, (i, cell) => face(i, j, cell)));
    }
  }
  return out.subarray(0, next);
}

interface Edge {
  a: number[];
  b: number[];
  start: number;
  end: number;
  nx: number;
  ny: number;
  cut: boolean;
}
interface Section {
  edges: Edge[];
  length: number;
}
function distance(p: XY, [a, b]: [XY, XY]) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  return Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / Math.hypot(dx, dy);
}

export function sectionEdges(shape: Ring[][], spec: SubsurfaceScene, mesh: Mesh, drape: Drape): Section {
  let length = 0;
  const edges: Edge[] = [];
  for (const rings of shape)
    for (const [i, ring] of rings.entries()) {
      // The sampling normal points just inside the property, even when
      // the locator treats south and east perimeter points as outside.
      let area = 0;
      for (let j = 0, q = ring.length - 1; j < ring.length; q = j++)
        area += ring[q][0] * ring[j][1] - ring[q][1] * ring[j][0];
      const sign = Math.sign(area) * (i === 0 ? 1 : -1);
      for (let j = 0, q = ring.length - 1; j < ring.length; q = j++) {
        const p = ring[q],
          r = ring[j];
        const dx = r[0] - p[0],
          dy = r[1] - p[1],
          span = Math.hypot(dx, dy);
        if (!span) continue;
        const nx = (-dy / span) * sign,
          ny = (dx / span) * sign;
        const cut =
          spec.cut !== "off" &&
          Math.max(distance(p, spec.section), distance(r, spec.section)) < mesh.span * 1e-7;
        drape(p, r, (a, b) => {
          const start = length;
          length += Math.hypot(b[0] - a[0], b[2] - a[2]);
          if (length > start) edges.push({ a, b, start, end: length, nx, ny, cut });
        });
      }
    }
  return { edges, length };
}

function mix(a: number, b: number, f: number) {
  return a + (b - a) * f;
}
function rgba(out: Uint8Array, k: number, color: string | null) {
  if (!color || !/^#[A-Fa-f0-9]{6}$/.test(color)) return;
  const n = parseInt(color.slice(1), 16);
  out[k] = n >> 16;
  out[k + 1] = (n >> 8) & 255;
  out[k + 2] = n & 255;
  out[k + 3] = 255;
}

interface Texture {
  width: number;
  height: number;
  pixels: Uint8Array;
}
interface FlowLimits {
  deepestCm: number;
  lowestFt: number;
}
export function hasVisibleFlux(spec: SubsurfaceScene, limits: FlowLimits) {
  if (!spec.waterFlux || spec.paused) return false;
  if (spec.mode === "level") return spec.levelFt > limits.lowestFt;
  return limits.deepestCm > (spec.mode === "depth" ? spec.depthCm : 0);
}

export function wallImage(
  { edges, length }: Section,
  mesh: Mesh,
  spec: SubsurfaceScene,
): Texture & FlowLimits {
  let deepestCm = 0,
    lowestFt = Infinity;
  const width = 1024,
    height = 128;
  // Reserve the first half of rows for the upper three metres.
  // A 100 m field log window must not erase a 6 cm survey restriction.
  const split = Math.min(300, spec.maxDepthCm * 0.5);
  const pixels = new Uint8Array(width * height * 4);
  if (edges.length) {
    const [cx, cy] = center(mesh);
    let j = 0;
    for (let i = 0; i < width; i++) {
      const s = ((i + 0.5) / width) * length;
      while (j < edges.length - 1 && s >= edges[j].end) j++;
      const { a, b, start, end, nx, ny } = edges[j];
      const f = (s - start) / (end - start);
      const x = cx + mesh.span * (mix(a[0], b[0], f) + nx * 1e-6);
      const y = cy + mesh.span * (mix(a[2], b[2], f) + ny * 1e-6);
      const surfaceFt = mesh.low + mix(a[1], b[1], f) * mesh.span;
      for (let k = 0; k < height; k++) {
        const f = (k + 0.5) / height;
        const cm = f < 0.5 ? 2 * split * f : mix(split, spec.maxDepthCm, 2 * f - 1);
        const index = 4 * (k * width + i);
        rgba(pixels, index, spec.sample(x, y, cm));
        // This opaque wall uses alpha as metadata. 0 is unknown, 255 is
        // static. Reserve 128–254 for positive flow on a valid horizon.
        if (!spec.waterFlux || !pixels[index + 3]) continue;
        const flux = spec.waterFlux(x, y, cm);
        if (flux == null || !Number.isFinite(flux) || flux <= 0) continue;
        pixels[index + 3] = 255 - clamp(Math.round((127 * Math.log1p(flux)) / Math.log(101)), 1, 127);
        deepestCm = Math.max(deepestCm, cm);
        lowestFt = Math.min(lowestFt, surfaceFt - cm / CM);
      }
    }
  }
  return { width, height, pixels, deepestCm, lowestFt };
}

export function sliceImage(
  mesh: Mesh,
  spec: SubsurfaceScene,
  frame = { x: 0, y: 0, width: 1, height: 1 },
): Texture {
  const sample = spec.mode === "depth" && spec.samplePlan ? spec.samplePlan : spec.sample;
  const width = 384,
    height = 384;
  const bounds = (c: number, extent: number, size: number) => [
    Math.max(0, Math.floor((c + 0.5 - extent / 2) * size) - 1),
    Math.min(size, Math.ceil((c + 0.5 + extent / 2) * size) + 1),
  ];
  const [i0, i1] = bounds(frame.x, frame.width, width);
  const [j0, j1] = bounds(frame.y, frame.height, height);
  const [cx, cy] = center(mesh);
  const pixels = new Uint8Array(width * height * 4);
  for (let j = j0; j < j1; j++)
    for (let i = i0; i < i1; i++) {
      const x = cx + ((i + 0.5) / width - 0.5) * mesh.span,
        y = cy + ((j + 0.5) / height - 0.5) * mesh.span;
      let depth = spec.depthCm;
      if (spec.mode === "level") {
        const p = mesh.drape(x, y, 0);
        if (!p) continue;
        depth = (mesh.low + mesh.span * p[1] - spec.levelFt) * CM;
      }
      if (depth >= 0 && depth <= spec.maxDepthCm) rgba(pixels, (j * width + i) * 4, sample(x, y, depth));
    }
  return { width, height, pixels };
}

export function cutDepth(y: number, mesh: Mesh, spec: SubsurfaceScene) {
  if (spec.mode === "depth") return spec.depthCm;
  return spec.mode === "level" ? Math.max(0, (mesh.low + y * mesh.span - spec.levelFt) * CM) : 0;
}

// A wall quad follows one terrain triangle. At a horizontal level cut,
// split again where the plane meets the top and bottom of the soil column.
// Anchor the remaining thickness to the clipped top before exaggeration.
export function curtain({ edges, length }: Section, mesh: Mesh, spec: SubsurfaceScene) {
  const out: number[] = [];
  const level = (spec.levelFt - mesh.low) / mesh.span;
  const max = spec.maxDepthCm;
  for (const edge of edges) {
    const { a, b, start, end, nx, ny } = edge;
    const light = edge.cut ? 1 : 0.86 + 0.1 * nx - 0.07 * ny;
    const stops = [0, 1];
    if (spec.mode === "level" && b[1] !== a[1]) {
      for (const y of [level, level + max / (CM * mesh.span)]) {
        const f = (y - a[1]) / (b[1] - a[1]);
        if (f > 0 && f < 1) stops.push(f);
      }
      stops.sort((a, b) => a - b);
    }
    function emit(f: number, bottom: boolean) {
      const y = mix(a[1], b[1], f);
      const d = clamp(cutDepth(y, mesh, spec) / max, 0, 1);
      const offset = spec.mode === "level" ? d : 0;
      out.push(
        mix(a[0], b[0], f),
        spec.mode === "level" ? Math.min(y, level) : y,
        mix(a[2], b[2], f),
        (bottom ? 1 : d) - offset,
        mix(start, end, f) / length,
        bottom ? 1 : d,
        light,
        edge.cut ? 1 : 0,
        nx,
        ny,
      );
    }
    for (let k = 1; k < stops.length; k++) {
      const u = stops[k - 1],
        v = stops[k];
      if (cutDepth(mix(a[1], b[1], (u + v) / 2), mesh, spec) >= max) continue;
      emit(u, false);
      emit(v, false);
      emit(u, true);
      emit(v, false);
      emit(v, true);
      emit(u, true);
    }
  }
  return Float32Array.from(out);
}

// Match orthographic GPU interpolation on the retained, clipped triangles.
// Test both the ground and level cap in level mode, rejecting each fragment
// according to the same plane equation as the shaders.
export function pickSection(
  mesh: Mesh,
  spec: SubsurfaceScene,
  top: Float32Array,
  sides: Float32Array,
  m: Float32Array,
  ex: number,
  x: number,
  y: number,
): [number, number, number] | null {
  const [cx, cy] = center(mesh);
  const level = (spec.levelFt - mesh.low) / mesh.span;
  const scale = spec.exaggeration / (CM * mesh.span);
  let closest = Infinity;
  let hit: [number, number, number] | null = null;
  function intersect(v: Float32Array, pass: "ground" | "cap" | "walls") {
    const projected = new Float64Array(9);
    for (let offset = 0; offset < v.length; offset += 30) {
      for (let n = 0, k = offset; n < 9; n += 3, k += 10) {
        const a = v[k],
          c = v[k + 2];
        let b = v[k + 1] * ex;
        if (pass === "walls") b -= v[k + 3] * scale * spec.maxDepthCm;
        if (pass === "cap") b = spec.mode === "level" ? level * ex : b - spec.depthCm * scale;
        projected[n] = a * m[0] + b * m[4] + c * m[8] + m[12] - x;
        projected[n + 1] = a * m[1] + b * m[5] + c * m[9] + m[13] - y;
        projected[n + 2] = a * m[2] + b * m[6] + c * m[10] + m[14];
      }
      const ax = projected[0],
        ay = projected[1],
        bx = projected[3],
        by = projected[4],
        dx = projected[6],
        dy = projected[7];
      if (
        Math.min(ax, bx, dx) > 0 ||
        Math.max(ax, bx, dx) < 0 ||
        Math.min(ay, by, dy) > 0 ||
        Math.max(ay, by, dy) < 0
      )
        continue;
      const wa = bx * dy - by * dx,
        wb = dx * ay - dy * ax,
        wc = ax * by - ay * bx;
      if (Math.min(wa, wb, wc) < 0 && Math.max(wa, wb, wc) > 0) continue;
      const sum = wa + wb + wc;
      if (!sum) continue;
      const distance = (wa * projected[2] + wb * projected[5] + wc * projected[8]) / sum;
      if (distance >= closest || distance < -1 || distance > 1) continue;
      const at = (i: number) =>
        (wa * v[offset + i] + wb * v[offset + 10 + i] + wc * v[offset + 20 + i]) / sum;
      const wall = pass === "walls";
      const d = wall ? at(5) * spec.maxDepthCm : cutDepth(at(1), mesh, spec);
      if (!wall && spec.mode === "level" && (pass === "cap") !== d > 0) continue;
      closest = distance;
      hit = [
        cx + (at(0) + (wall ? v[offset + 8] * 1e-6 : 0)) * mesh.span,
        cy + (at(2) + (wall ? v[offset + 9] * 1e-6 : 0)) * mesh.span,
        d,
      ];
    }
  }
  if (spec.mode !== "depth") intersect(top, "ground");
  if (spec.mode !== "surface") intersect(top, "cap");
  intersect(sides, "walls");
  return hit;
}

const shaderVertex = `
  attribute vec4 aPosition;
  attribute vec4 aDetail;
  uniform mat4 uCamera;
  uniform float uEx;
  uniform float uThickness;
  uniform highp float uLevel;
  uniform highp float uDepth;
  uniform mediump int uPass;
  varying highp vec2 uv;
  varying highp float vHeight;
  varying mediump vec2 lighting;
  void main(){
    vec3 p=aPosition.xyz;
    vHeight=p.y;
    p.y*=uEx;
    uv=p.xz+0.5;
    lighting=vec2(.99,0.);
    if(uPass==0){
      p.y-=uThickness*aPosition.w;
      uv=aDetail.xy;
      lighting=aDetail.zw;
    }else if(uPass==1){
      p.y-=uThickness*uDepth;
      lighting.x=.86+.14*dot(normalize(vec3(aPosition.w*uEx,aDetail.x,aDetail.y*uEx)),vec3(-.35,.85,-.36));
    }else{
      p.y=uLevel*uEx;
    }
    gl_Position=uCamera*vec4(p,1.0);
  }`;

const shaderFragment = `
  precision highp float;
  uniform sampler2D uImage;
  uniform mediump int uPass;
  uniform highp float uLevel;
  uniform highp float uDepth;
  uniform float uPixelDepth;
  uniform float uSplit;
  uniform vec2 uFlow;
  varying highp vec2 uv;
  varying highp float vHeight;
  varying mediump vec2 lighting;
  void main(){
    if(uPass==2 && vHeight<=uLevel) discard;
    vec2 lookup=uv;
    if(uPass==0)
      lookup.y=uv.y < uSplit ? .5*uv.y/uSplit : .5+.5*(uv.y-uSplit)/(1.-uSplit);
    vec4 data=texture2D(uImage,lookup);
    vec3 color=data.rgb;
    if(data.a<.5){
      // Restrict hatching to data gaps, including cuts below the survey.
      float stripe=step(0.72, fract((gl_FragCoord.x+gl_FragCoord.y)*.105));
      color=mix(vec3(.51,.55,.56),vec3(.68,.71,.72),stripe);
    }
    color*=lighting.x;
    if(uPass==0){
      color*=1.0-.13*uv.y;
      float px=clamp(uPixelDepth,.0002,.08);
      if(uFlow.x>=0. && data.a>=.5 && data.a<.999){
        // Depth increases downward. Keep speed illustrative and vary
        // brightness and width with modeled flux. The cyan ruler draws last.
        float amount=clamp((1.-data.a)*2.,0.,1.);
        float lane=uv.x*uFlow.y;
        float lateral=abs(fract(lane)-.5);
        float spacing=clamp(1./(px*34.),1.4,18.);
        float phase=fract(uv.y*spacing-uFlow.x+fract(floor(lane)*.61803));
        float plume=(1.-smoothstep(.0,.46,abs(phase-.5)))*
          (1.-smoothstep(.018,.066+.06*amount,lateral));
        float tip=length(vec2(lateral*1.3,phase-.68+lateral*.8));
        float pulse=max(plume,1.-smoothstep(.048,.175,tip));
        color=mix(color,vec3(.015,.32,.59),pulse*.83);
        color=mix(color,vec3(.78,1.,1.),pulse*pulse*(.61+.39*amount));
      }
      float d=abs(uv.y-uDepth)/px;
      float glow=1.-smoothstep(1.1,2.6,d);
      float core=1.-smoothstep(.38,1.,d);
      color=mix(color,vec3(.09,.24,.27),glow*.9);
      color=mix(color,vec3(.65,1.,1.),core);
      float toe=smoothstep(1.-px*1.6,1.,uv.y);
      color=mix(color,vec3(.17,.17,.13),toe*.68);
      float edge=(1.-smoothstep(.0,px*1.5,uv.y))*lighting.y;
      color=mix(color,vec3(.99,.89,.61),edge*.89);
    }
    gl_FragColor=vec4(color,1.);
  }`;

type GuidePoint = [number, number, number, number];
const guideVertex = `
  attribute vec4 aStart;
  attribute vec4 aEnd;
  attribute vec3 aShape;
  attribute vec3 aColor;
  uniform mat4 uCamera;
  uniform float uEx;
  uniform float uThickness;
  uniform vec2 uPixel;
  varying lowp vec3 vColor;
  vec4 project(vec4 p) {
    return uCamera*vec4(p.x,p.y*uEx-p.w*uThickness,p.z,1.);
  }
  void main(){
    vec4 first=project(aStart);
    vec4 last=project(aEnd);
    vec2 axis=(last.xy-first.xy)/uPixel;
    vec2 line=length(axis)<.001?vec2(1.,0.):normalize(axis);
    vec4 p=mix(first,last,aShape.x);
    vec2 offset=vec2(-line.y,line.x)*aShape.y+line*(2.*aShape.x-1.);
    p.xy+=offset*aShape.z*uPixel;
    p.z-=.0001;
    gl_Position=p;
    vColor=aColor;
  }`;

const guideFragment = `
  precision mediump float;
  varying lowp vec3 vColor;
  void main(){gl_FragColor=vec4(vColor,1.);}
`;

// The same log can be visible in one cut and completely removed in the
// next. Keep the visible guide symbols with this particular scene only.
interface SectionMarks {
  logs: Set<string>;
  probe: boolean;
  trace: boolean;
  flux: boolean;
}
const sectionMarks = new WeakMap<SubsurfaceScene, SectionMarks>();
export const displayedSection = (spec: SubsurfaceScene) => sectionMarks.get(spec);

export function guides(
  mesh: Mesh,
  shape: Ring[][],
  spec: SubsurfaceScene,
  drape: Drape,
  endpoints?: GuidePoint[],
  visible?: SectionMarks,
) {
  const out: number[] = [];
  const max = spec.maxDepthCm;
  const level = (spec.levelFt - mesh.low) / mesh.span;
  function point(base: number[], d: number): GuidePoint {
    const horizontal = spec.mode === "level";
    const offset = horizontal ? cutDepth(base[1], mesh, spec) : 0;
    return [base[0], horizontal ? Math.min(level, base[1]) : base[1], base[2], (d - offset) / max];
  }
  function line(a: GuidePoint, b: GuidePoint, color: string, weight: number) {
    if (!/^#[0-9a-f]{6}$/i.test(color)) return;
    const n = parseInt(color.slice(1), 16);
    for (const code of [0, 1, 2, 2, 1, 3]) {
      out.push(
        ...a,
        ...b,
        code >> 1,
        code & 1 ? 1 : -1,
        weight,
        (n >> 16) / 255,
        ((n >> 8) & 255) / 255,
        (n & 255) / 255,
      );
    }
  }
  const inside = (xy: XY) => shape.some((rings) => contains(xy, rings));
  const [a, b] = spec.section;
  const len = Math.hypot(a[0] - b[0], a[1] - b[1]);
  const trace: [GuidePoint, GuidePoint][] = [];
  if (len) {
    // Split the straight transect by property intersections so it never
    // spans the gaps of a concave parcel. The cut edge itself is retained.
    const tx = (b[0] - a[0]) / len,
      ty = (b[1] - a[1]) / len;
    const pointAt = (s: number): XY => [a[0] + tx * s, a[1] + ty * s];
    const breaks = [0, len];
    for (const rings of shape)
      for (const ring of rings)
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const p = ring[i],
            q = ring[j];
          const signed = ([x, y]: XY) => (x - a[0]) * ty - (y - a[1]) * tx;
          const u = signed(p),
            v = signed(q);
          const along = ([x, y]: XY) => (x - a[0]) * tx + (y - a[1]) * ty;
          if (Math.abs(u) < mesh.span * 1e-7) breaks.push(clamp(along(p), 0, len));
          if (u * v < 0) breaks.push(clamp(mix(along(p), along(q), u / (u - v)), 0, len));
        }
    breaks.sort((x, y) => x - y);
    const shift = spec.cut === "off" ? 0 : mesh.span * (spec.cut === "left" ? 1e-6 : -1e-6);
    for (let i = 1; i < breaks.length; i++) {
      const s = breaks[i - 1],
        t = breaks[i];
      if (t - s < 1e-8) continue;
      const mid = pointAt((s + t) / 2);
      if (!inside([mid[0] + ty * shift, mid[1] - tx * shift])) continue;
      drape(pointAt(s), pointAt(t), (a, b) => {
        const u = point(a, cutDepth(a[1], mesh, spec)),
          v = point(b, cutDepth(b[1], mesh, spec));
        if (spec.mode === "level" && (a[1] - level) * (b[1] - level) < 0) {
          const f = (level - a[1]) / (b[1] - a[1]);
          const middle: GuidePoint = [mix(a[0], b[0], f), level, mix(a[2], b[2], f), 0];
          trace.push([u, middle], [middle, v]);
        } else trace.push([u, v]);
      });
    }
  }
  if (visible) visible.trace = trace.length > 0;
  if (trace.length) endpoints?.push(trace[0][0], trace[trace.length - 1][1]);
  // Complete the underlay first, otherwise every mesh join draws a dark cap.
  for (const [u, v] of trace) line(u, v, "#26332d", 2);
  for (const [u, v] of trace) line(u, v, "#ffda79", 1.1);
  for (const log of (spec.logs ?? []).slice(0, 1024)) {
    if (!inside(log.xy) && (spec.cut === "off" || distance(log.xy, spec.section) > mesh.span * 1e-6))
      continue;
    const p = mesh.drape(...log.xy, 0);
    if (!p) continue;
    const from = Math.max(log.topCm, cutDepth(p[1], mesh, spec), 0);
    const to = Math.min(max, log.bottomCm);
    if (!(from < to)) continue;
    line(point(p, from), point(p, to), "#183129", 3.5);
    line(point(p, from), point(p, to), log.color, 2.2);
    visible?.logs.add(log.color);
  }
  const p = mesh.drape(...spec.probe, 0);
  if (
    p &&
    (inside(spec.probe) || (spec.cut !== "off" && distance(spec.probe, spec.section) < mesh.span * 1e-5))
  ) {
    if (visible) visible.probe = true;
    const start = cutDepth(p[1], mesh, spec);
    const x = point(p, start);
    const y = point(p, Math.max(start, spec.depthCm));
    line(x, y, "#13313a", 1.9);
    line(x, y, "#d6ffff", 0.8);
    for (const [t, k] of [
      [x, 3],
      [y, 4],
    ] as const) {
      line(t, t, "#123942", k + 1.25);
      line(t, t, "#8bffff", k);
    }
  }
  return Float32Array.from(out);
}

export function createSubsurfaceRenderer(gl: WebGLRenderingContext, compile: Compile, bind: Bind) {
  const canvas = gl.canvas as HTMLCanvasElement;
  const precision = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)?.precision;
  const high = (s: string) => (precision ? s : s.replaceAll("highp", "mediump"));
  const strata = compile(
    gl,
    high(shaderVertex),
    high(shaderFragment),
    [
      ["aPosition", 4, 0],
      ["aDetail", 4, 4],
    ],
    ["uCamera", "uEx", "uThickness", "uLevel", "uDepth", "uPass", "uImage", "uPixelDepth", "uSplit", "uFlow"],
  );
  const guide = compile(
    gl,
    guideVertex,
    guideFragment,
    [
      ["aStart", 4, 0],
      ["aEnd", 4, 4],
      ["aShape", 3, 8],
      ["aColor", 3, 11],
    ],
    ["uCamera", "uEx", "uThickness", "uPixel"],
  );
  const endpoints: GuidePoint[] = [];
  const terrain = gl.createBuffer(),
    walls = gl.createBuffer(),
    markers = gl.createBuffer();
  const bands = gl.createTexture(),
    cap = gl.createTexture();
  let surface: Float32Array = new Float32Array(),
    sides: Float32Array = new Float32Array();
  let section: Section = { edges: [], length: 0 },
    shape: Ring[][] = [];
  let previous: SubsurfaceScene | undefined, source: Mesh | undefined;
  let frame = { x: 0, y: 0, width: 1, height: 1 };
  let flow: FlowLimits = { deepestCm: 0, lowestFt: Infinity };
  let geometryKey = "",
    sliceKey = "",
    markerCount = 0;
  function upload(buffer: WebGLBuffer | null, data: Float32Array) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
  }
  function paint(texture: WebGLTexture | null, image: Texture) {
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      image.width,
      image.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      image.pixels,
    );
    gl.activeTexture(gl.TEXTURE0);
  }
  function update(mesh: Mesh, boundary: Ring, spec: SubsurfaceScene, drape: Drape) {
    const key = JSON.stringify([boundary, spec.cut, spec.cut === "off" ? null : spec.section]);
    const geometryChanged = mesh !== source || geometryKey !== key;
    if (geometryChanged) {
      shape = retained(boundary, spec);
      surface = clippedSurface(mesh, shape);
      section = sectionEdges(shape, spec, mesh, drape);
      let left = Infinity,
        top = Infinity,
        right = -Infinity,
        bottom = -Infinity;
      for (let i = 0; i < surface.length; i += 10) {
        left = Math.min(left, surface[i]);
        right = Math.max(right, surface[i]);
        top = Math.min(top, surface[i + 2]);
        bottom = Math.max(bottom, surface[i + 2]);
      }
      if (surface.length)
        frame = { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top };
      upload(terrain, surface);
      geometryKey = key;
    }
    const colorsChanged =
      geometryChanged || spec.sample !== previous?.sample || spec.maxDepthCm !== previous.maxDepthCm;
    if (colorsChanged || spec.waterFlux !== previous?.waterFlux) {
      const image = wallImage(section, mesh, spec);
      paint(bands, image);
      flow = { deepestCm: image.deepestCm, lowestFt: image.lowestFt };
    }
    const mode = spec.mode,
      slice = mode + ":" + (mode === "level" ? spec.levelFt : mode === "depth" ? spec.depthCm : "");
    if (geometryChanged || slice !== sliceKey || spec.maxDepthCm !== previous?.maxDepthCm) {
      sides = curtain(section, mesh, spec);
      upload(walls, sides);
    }
    const planChanged = mode === "depth" && spec.samplePlan !== previous?.samplePlan;
    if (mode !== "surface" && (colorsChanged || planChanged || slice !== sliceKey))
      paint(cap, sliceImage(mesh, spec, frame));
    endpoints.length = 0;
    const visible: SectionMarks = {
      logs: new Set(), trace: false, probe: false, flux: sides.length > 0 && hasVisibleFlux(spec, flow),
    };
    const pins = guides(mesh, shape, spec, drape, endpoints, visible);
    sectionMarks.set(spec, visible);
    markerCount = pins.length / 14;
    upload(markers, pins);
    sliceKey = slice;
    previous = spec;
    source = mesh;
    canvas.dataset.subsurface = mode;
    canvas.dataset.cut = spec.cut;
    canvas.dataset.cutVertices = String(surface.length / 10);
    canvas.dataset.curtainVertices = String(sides.length / 10);
    canvas.dataset.sectionDepth = String(spec.depthCm);
    canvas.dataset.sectionLogs = String(spec.logs?.length || 0);
  }
  function draw(
    matrix: Float32Array,
    ex: number,
    unitsPerPixel: number,
    elevation: number,
    width: number,
    height: number,
    density: number,
    drawTerrain: (buffer: WebGLBuffer | null, count: number, limit: number) => void,
  ) {
    if (!source || !previous || !surface.length) return;
    const spec = previous;
    const level = (spec.levelFt - source.low) / source.span;
    const thick = (spec.maxDepthCm * spec.exaggeration) / (CM * source.span);
    if (spec.mode !== "depth")
      drawTerrain(terrain, surface.length / 10, spec.mode === "level" ? level : 16384);
    const animating = sides.length > 0 && hasVisibleFlux(spec, flow);
    function drawPart(
      buffer: WebGLBuffer | null,
      count: number,
      image: WebGLTexture | null,
      pass: number,
      now = -1,
    ) {
      if (!count) return;
      const u = bind(strata, buffer, 10);
      gl.uniformMatrix4fv(u.uCamera, false, matrix);
      gl.uniform1f(u.uEx, ex);
      gl.uniform1f(u.uThickness, thick);
      gl.uniform1f(u.uDepth, spec.depthCm / spec.maxDepthCm);
      gl.uniform1f(u.uLevel, level);
      gl.uniform1i(u.uPass, pass);
      gl.uniform1f(u.uSplit, Math.min(0.5, 300 / spec.maxDepthCm));
      gl.uniform2f(
        u.uFlow,
        now < 0 ? -1 : (now % 1600) / 1600,
        Math.min(256, section.length / (unitsPerPixel * 22)),
      );
      gl.uniform1f(u.uPixelDepth, unitsPerPixel / Math.max(0.00001, thick * Math.cos(elevation)));
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, image);
      gl.uniform1i(u.uImage, 5);
      gl.drawArrays(gl.TRIANGLES, 0, count);
      gl.activeTexture(gl.TEXTURE0);
    }
    if (spec.mode !== "surface") drawPart(terrain, surface.length / 10, cap, spec.mode === "depth" ? 1 : 2);
    // The context preserves the opaque top and the depth buffer. A pulse
    // frame only resubmits the wall and its guides, without resampling.
    function drawWalls(now: number) {
      drawPart(walls, sides.length / 10, bands, 0, now);
      if (markerCount) {
        const u = bind(guide, markers, 14);
        gl.uniformMatrix4fv(u.uCamera, false, matrix);
        gl.uniform1f(u.uThickness, thick);
        gl.uniform1f(u.uEx, ex);
        gl.uniform2f(u.uPixel, (2 * density) / width, (2 * density) / height);
        // The probe and explicit observations are inspection guides. Keep
        // them visible through overburden, including on the oblique view.
        gl.disable(gl.DEPTH_TEST);
        gl.drawArrays(gl.TRIANGLES, 0, markerCount);
        gl.enable(gl.DEPTH_TEST);
      }
    }
    drawWalls(animating ? performance.now() : -1);
    return animating ? drawWalls : undefined;
  }
  function destroy() {
    for (const b of [terrain, walls, markers]) gl.deleteBuffer(b);
    for (const t of [bands, cap]) gl.deleteTexture(t);
    gl.deleteProgram(strata.handle);
    gl.deleteProgram(guide.handle);
    for (const key of [
      "subsurface",
      "cut",
      "cutVertices",
      "curtainVertices",
      "sectionDepth",
      "sectionLogs",
      "sectionFlowPlaying",
    ])
      delete canvas.dataset[key];
  }
  return {
    draw,
    update,
    destroy,
    frame: () => frame,
    empty: () => !surface.length,
    endpoints: () => endpoints,
    pick: (matrix: Float32Array, ex: number, x: number, y: number) =>
      source && previous ? pickSection(source, previous, surface, sides, matrix, ex, x, y) : null,
  };
}
