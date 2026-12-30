import earcut, { deviation, flatten } from "earcut";
import clip from "polygon-clipping";
import type { Building, Grid, ProposedTree, Ring, XY, Scene } from "./types.ts";

/** Coordinates are normalized about the current mesh center, with +Y up. */
interface Surface {
  low: number;
  span: number;
  bounds: readonly number[];
  drape(x: number, y: number, lift: number): number[] | null;
}
interface PickMesh extends Surface {
  vertices: Float32Array;
  triangles: Uint16Array | Uint32Array;
}
type Mask = (x: number, y: number) => boolean;

const MAX_CROWNS = 16_384;
const MAX_SAMPLES = 100_000;
const MAX_BUILDING_NODES = 24_000;
const SHADOW_SIZE = 512;
export const otherReturnTint = [0.78, 0.86, 0.92];
export const returnTints: Record<number, number[]> = {
  2: [0.84, 0.66, 0.49], // terrain
  3: [0.86, 0.94, 0.49],
  4: [0.69, 0.9, 0.46],
  5: [0.44, 0.8, 0.5],
  6: [1, 0.72, 0.21],
  13: [0.75, 0.69, 1],
};

/** Per-vertex layout is normalized ground XYZ, unscaled lift, then RGB.
 * Relief exaggeration affects terrain only. At 1×, returns keep their surveyed
 * elevation even where the coarse display mesh approximates the ground. */
export function returns(mesh: Surface, cloud: Float32Array, inside: Mask): Float32Array {
  const n = Math.floor(cloud.length / 4);
  const stride = Math.max(1, Math.ceil(n / MAX_SAMPLES));
  const result = new Float32Array(Math.ceil(n / stride) * 7);
  let offset = 0;
  for (let i = 0; i < n; i += stride) {
    const x = cloud[i * 4],
      y = cloud[i * 4 + 1],
      z = cloud[i * 4 + 2];
    if (!Number.isFinite(x + y + z) || !inside(x, y)) continue;
    const base = mesh.drape(x, y, 0);
    if (!base) continue;
    const color = returnTints[cloud[i * 4 + 3]] ?? otherReturnTint;
    result.set(base, offset);
    result[offset + 3] = (z - mesh.low) / mesh.span - base[1];
    result.set(color, offset + 4);
    offset += 7;
  }
  return result.subarray(0, offset);
}

interface Footprint {
  vertices: number[];
  holes: number[];
  faces: number[];
  height: number;
  estimated: boolean;
}

/** Clip once per study edit. Camera refinement only reanchors the geometry. */
export function footprints(buildings: Building[], boundary: Ring): Footprint[] {
  const parts: Footprint[] = [];
  let budget = MAX_BUILDING_NODES;
  for (const { rings, heightFt, estimated } of buildings) {
    if (heightFt == null || !Number.isFinite(heightFt) || heightFt <= 0 || !rings.length) continue;
    if (rings.some((ring) => ring.length < 3 || ring.some(([x, y]) => !Number.isFinite(x + y)))) continue;
    if (rings.reduce((sum, r) => sum + r.length, 0) > 4096) continue;
    let clipped: Ring[][];
    try {
      clipped = clip.intersection(rings, [boundary]);
    } catch {
      // A malformed source footprint must not take down the terrain renderer.
      continue;
    }
    for (const shape of clipped) {
      // polygon-clipping closes each ring. Earcut uses implicit closure.
      const { vertices, holes } = flatten(shape.map((r) => r.slice(0, -1)));
      budget -= vertices.length / 2;
      if (budget < 0) return parts;
      const faces = earcut(vertices, holes);
      if (!faces.length || !(deviation(vertices, holes, 2, faces) < 1e-6)) continue;
      parts.push({ vertices, holes, faces, height: heightFt, estimated: !!estimated });
    }
  }
  return parts;
}

export function buildings(mesh: Surface, parts: Footprint[]) {
  const vertices: number[] = [];
  let count = 0;
  nextPart: for (const part of parts) {
    const { vertices: xy, holes, faces, height, estimated } = part;
    const base: number[][] = [];
    for (let i = 0; i < xy.length; i += 2) {
      const p = mesh.drape(xy[i], xy[i + 1], 0);
      if (!p) continue nextPart;
      base.push(p);
    }
    // Reject roofs with unsupported interior triangles instead of inventing a base.
    for (let j = 0; j < faces.length; j += 3) {
      const a = faces[j] * 2,
        b = faces[j + 1] * 2,
        d = faces[j + 2] * 2;
      if (!mesh.drape((xy[a] + xy[b] + xy[d]) / 3, (xy[a + 1] + xy[b + 1] + xy[d + 1]) / 3, 0))
        continue nextPart;
    }
    count++;
    const bottom = Math.min(...base.map((p) => p[1])) - 0.5 / mesh.span;
    const top = Math.max(...base.map((p) => p[1]));
    const rise = height / mesh.span;
    const color = estimated ? [0.83, 0.86, 0.86] : [1, 0.95, 0.79];
    const vertex = (i: number, roof: boolean, light: number) => {
      const p = base[i];
      vertices.push(
        p[0],
        roof ? top : bottom,
        p[2],
        roof ? rise : 0,
        color[0] * light,
        color[1] * light,
        color[2] * light,
      );
    };
    for (const i of faces) vertex(i, true, 1);
    let start = 0;
    for (const end of [...holes, base.length]) {
      for (let i = start; i < end; i++) {
        const k = i + 1 === end ? start : i + 1;
        const dx = base[k][0] - base[i][0],
          dy = base[k][2] - base[i][2];
        const light = 0.71 + (0.24 * (0.59 * dx - 0.81 * dy)) / Math.hypot(dx, dy);
        vertex(i, false, light * 0.81);
        vertex(k, false, light * 0.81);
        vertex(i, true, light);
        vertex(k, false, light * 0.81);
        vertex(k, true, light);
        vertex(i, true, light);
      }
      start = end;
    }
  }
  return { geometry: new Float32Array(vertices), count };
}

// Deterministic crown variation. Panning, LOD changes and redraws must not cause
// the canopy to dance or turn a collection of raster cells into a tree census.
function noise(key: number) {
  let n = Math.imul(key ^ (key >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

/** Each instance contains base XYZ, height, radius, hue, rotation and aspect.
 * Sample one supported return cell per stratum, including sparse field edges. */
export function crowns(mesh: Surface, grid: Grid, inside: Mask, max = MAX_CROWNS) {
  const { left, top, width, height, columns, rows, values } = grid;
  const dx = width / columns,
    dy = height / rows;
  // One symbol for a cluster of closely spaced raster cells. In sparse canopy
  // never move the symbol onto an unsupported pixel or across the boundary.
  const minimumSpacing = 10;
  const block = Math.sqrt((columns * rows) / max);
  const sx = Math.max(1, Math.ceil(block), Math.round(minimumSpacing / dx));
  const sy = Math.max(1, Math.ceil(block), Math.round(minimumSpacing / dy));
  const instances = new Float32Array(max * 8);
  let offset = 0;
  for (let j = 0; j < rows && offset < instances.length; j += sy) {
    for (let i = 0; i < columns && offset < instances.length; i += sx) {
      let best = -1,
        seed = 0;
      for (let b = j; b < Math.min(j + sy, rows); b++) {
        for (let a = i; a < Math.min(i + sx, columns); a++) {
          const id = a + b * columns;
          if (!(values[id] > 0) || !Number.isFinite(values[id])) continue;
          const rank = noise(id + 1);
          if (rank > best) {
            best = rank;
            seed = id;
          }
        }
      }
      if (best < 0) continue;
      const x = left + dx * ((seed % columns) + 0.25 + 0.5 * noise(seed + 213));
      const y = top + dy * (Math.floor(seed / columns) + 0.25 + 0.5 * noise(seed + 349));
      if (!inside(x, y)) continue;
      const p = mesh.drape(x, y, 0);
      if (!p) continue;
      const h = values[seed];
      const radius = Math.min(21, Math.max(h * 0.32, 5)) * (0.81 + 0.38 * noise(seed + 101));
      instances.set(p, offset);
      instances[offset + 3] = h / mesh.span;
      instances[offset + 4] = radius / mesh.span;
      instances[offset + 5] = noise(seed + 827);
      instances[offset + 6] = noise(seed + 997) * 2 * Math.PI;
      instances[offset + 7] = 0.78 + 0.32 * noise(seed + 561);
      offset += 8;
    }
  }
  return instances.subarray(0, offset);
}

// Negative hue selects the proposal palette in both the instanced and fallback
// shader paths. Preserve exact planting centers and dimensions across mesh LODs.
export function proposedCrowns(mesh: Surface, trees: ProposedTree[], inside: Mask) {
  const count = Math.min(trees.length, 512);
  const batch = new Float32Array(count * 8);
  let n = 0;
  for (let i = 0; i < count; i++) {
    const {
      point: [x, y],
      heightFt,
      radiusFt,
    } = trees[i];
    if (!Number.isFinite(x + y + heightFt + radiusFt) || heightFt <= 0 || radiusFt <= 0 || !inside(x, y))
      continue;
    const p = mesh.drape(x, y, 0);
    if (!p) continue;
    batch.set(p, n);
    batch[n + 3] = heightFt / mesh.span;
    batch[n + 4] = radiusFt / mesh.span;
    batch[n + 5] = -1 - noise(i + 89);
    batch[n + 6] = noise(i + 367) * 2 * Math.PI;
    batch[n + 7] = 1;
    n += 8;
  }
  return batch.subarray(0, n);
}

/** Low-frequency contact shade, registered to the model bounds. Drawn as part
 * of the ground shader so it follows slopes and never floats across a gap. */
export function shade(mesh: Surface, instances: Float32Array) {
  const size = SHADOW_SIZE;
  const data = new Uint8Array(size * size);
  const [left, top, right, bottom] = mesh.bounds;
  const dx = (size * mesh.span) / (right - left),
    dy = (size * mesh.span) / (bottom - top);
  for (let i = 0; i < instances.length; i += 8) {
    const h = instances[i + 3],
      r = instances[i + 4];
    const x = (instances[i] + h * 0.14) * dx + size / 2,
      y = (instances[i + 2] + h * 0.1) * dy + size / 2;
    const rx = Math.max(1, 1.55 * r * dx),
      ry = Math.max(1, 1.55 * r * dy);
    for (let v = Math.max(0, Math.floor(y - ry)); v < Math.min(size, y + ry); v++) {
      for (let u = Math.max(0, Math.floor(x - rx)); u < Math.min(size, x + rx); u++) {
        const intensity = 1 - ((u + 0.5 - x) / rx) ** 2 - ((v + 0.5 - y) / ry) ** 2;
        if (intensity > 0) {
          const k = u + v * size;
          data[k] += Math.round((255 - data[k]) * intensity * 0.78);
        }
      }
    }
  }
  return { data, size };
}

/** Facets use a single small template for all instances. The fourth coordinate
 * encodes per-face sunlight and distinguishes shaded wood from leaves. */
export function template() {
  const vertices: number[] = [];
  function ring(count: number, y: number, r: number, phase: number) {
    return Array.from({ length: count }, (_, i) => {
      const angle = phase + (Math.PI * 2 * i) / count;
      return [r * Math.cos(angle), y, r * Math.sin(angle)];
    });
  }
  function add(a: number[], b: number[], d: number[], light: number) {
    for (const p of [a, b, d]) vertices.push(...p, light);
  }
  const belt = ring(6, 0.51, 1, 0),
    cap = ring(6, 0.78, 0.82, 0.52);
  for (let i = 0; i < belt.length; i++) {
    const k = (i + 1) % belt.length;
    const side = 0.12 * (-belt[i][0] - 0.7 * belt[i][2]);
    add([0.03, 0.26, 0], belt[i], belt[k], 0.62 + side);
    add(belt[i], belt[k], cap[i], 0.79 + side);
    add(cap[i], cap[k], belt[k], 0.93 + side);
    add([0.05, 1, 0.08], cap[i], cap[k], 1.12 + side);
  }
  const roots = ring(4, 0, 0.09, 0),
    trunk = ring(4, 0.4, 0.05, 0);
  for (let i = 0; i < 4; i++) {
    const k = (i + 1) % 4;
    add(roots[i], roots[k], trunk[i], -0.7 - i * 0.09);
    add(trunk[i], trunk[k], roots[k], -0.7 - i * 0.09);
  }
  return new Float32Array(vertices);
}

/** Fallback for hardware without ANGLE_instanced_arrays. */
export function expanded(instances: Float32Array, shape: Float32Array) {
  const vertices = new Float32Array((((instances.length / 8) * shape.length) / 4) * 12);
  let offset = 0;
  for (let i = 0; i < instances.length; i += 8) {
    const instance = instances.subarray(i, i + 8);
    for (let j = 0; j < shape.length; j += 4) {
      vertices.set(instance, offset);
      vertices.set(shape.subarray(j, j + 4), offset + 8);
      offset += 12;
    }
  }
  return vertices;
}

/** Orthographic picking on the exact rendered triangles. Barycentric screen
 * weights are linear for the atlas camera. Nearest visible depth wins. Ignore
 * vegetation and points so probes reach the ground or an underlying building. */
export function pick(
  mesh: PickMesh,
  buildings: Float32Array,
  m: Float32Array,
  ex: number,
  x: number,
  y: number,
): XY | null {
  let hit: XY | null = null;
  let closest = Infinity;
  const centerX = (mesh.bounds[0] + mesh.bounds[2]) / 2;
  const centerY = (mesh.bounds[1] + mesh.bounds[3]) / 2;
  function test(v: Float32Array, step: number, indices?: PickMesh["triangles"]) {
    const projected = new Float32Array((v.length / step) * 3);
    for (let i = 0, p = 0; i < v.length; i += step, p += 3) {
      const a = v[i],
        b = v[i + 1] * ex + (indices ? 0 : v[i + 3]),
        d = v[i + 2];
      projected[p] = a * m[0] + b * m[4] + d * m[8] + m[12] - x;
      projected[p + 1] = a * m[1] + b * m[5] + d * m[9] + m[13] - y;
      projected[p + 2] = a * m[2] + b * m[6] + d * m[10] + m[14];
    }
    for (let i = 0; i < (indices?.length ?? v.length / step); i += 3) {
      const a = indices ? indices[i] : i,
        b = indices ? indices[i + 1] : i + 1,
        d = indices ? indices[i + 2] : i + 2;
      const ax = projected[a * 3],
        ay = projected[a * 3 + 1];
      const bx = projected[b * 3],
        by = projected[b * 3 + 1];
      const dx = projected[d * 3],
        dy = projected[d * 3 + 1];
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
      const depth =
        (wa * projected[a * 3 + 2] + wb * projected[b * 3 + 2] + wc * projected[d * 3 + 2]) / sum;
      if (depth >= closest || depth < -1 || depth > 1) continue;
      closest = depth;
      if (indices && v[a * step + 8] > 0) {
        hit = null;
        continue;
      } // cut face blocks the surface behind it
      hit = [
        centerX + (mesh.span * (wa * v[a * step] + wb * v[b * step] + wc * v[d * step])) / sum,
        centerY + (mesh.span * (wa * v[a * step + 2] + wb * v[b * step + 2] + wc * v[d * step + 2])) / sum,
      ];
    }
  }
  test(mesh.vertices, 10, mesh.triangles);
  if (buildings.length) test(buildings, 7);
  return hit;
}

// The ground shader and camera stay owned by terrain3d.js. Reusing its program
// compiler and attribute binder also keeps WebGL's global attribute state in
// sync when alternating between instanced scenery and engineering overlays.
interface Program {
  handle: WebGLProgram;
  attrs: [number, number, number][];
  uniforms: Record<string, WebGLUniformLocation | null>;
}
export type Compile = (
  gl: WebGLRenderingContext,
  vertex: string,
  fragment: string,
  attributes: [string, number, number][],
  uniforms: string[],
) => Program;
export type Bind = (program: Program, buffer: WebGLBuffer | null, stride: number) => Program["uniforms"];

const vertexShader = `
  attribute vec4 aBase;
  attribute vec3 aColor;
  uniform mat4 uCamera;
  uniform float uExaggeration;
  uniform mediump float uSize;
  varying lowp vec3 vColor;
  void main() {
    gl_Position=uCamera*vec4(aBase.x,aBase.y*uExaggeration+aBase.w,aBase.z,1.0);
    gl_PointSize=max(1.0,uSize);
    if(uSize>0.0) gl_Position.z-=.0002;
    vColor=aColor;
  }
`;
const crownShader = `
  attribute vec4 aShape;
  attribute vec4 aBase;
  attribute vec4 aSize;
  uniform mat4 uCamera;
  uniform float uExaggeration;
  varying lowp vec3 vColor;
  void main() {
    float c=cos(aSize.z),s=sin(aSize.z);
    vec2 local=vec2(aShape.x,aShape.z*aSize.w)*aSize.x;
    vec2 p=aBase.xz+mat2(c,s,-s,c)*local;
    gl_Position=uCamera*vec4(p.x,aBase.y*uExaggeration+aBase.w*aShape.y,p.y,1.0);
    vec3 leaves=mix(vec3(.18,.34,.25),vec3(.47,.55,.28),aSize.y);
    if(aSize.y<0.0) leaves=mix(vec3(.18,.82,.78),vec3(.61,.96,.65),-aSize.y-1.0);
    vColor=(aShape.w<0.0?vec3(.34,.25,.17):leaves)*abs(aShape.w);
  }
`;
const fragmentShader = `
  precision mediump float;
  uniform float uSize;
  varying lowp vec3 vColor;
  void main() {
    if(uSize>0.0 && distance(gl_PointCoord,vec2(.5))>.49) discard;
    gl_FragColor=vec4(vColor,1.0);
  }
`;

export function createRenderer(gl: WebGLRenderingContext, compile: Compile, bind: Bind) {
  const instancing = gl.getExtension("ANGLE_instanced_arrays");
  const body = compile(
    gl,
    vertexShader,
    fragmentShader,
    [
      ["aBase", 4, 0],
      ["aColor", 3, 4],
    ],
    ["uCamera", "uExaggeration", "uSize"],
  );
  const tree = compile(
    gl,
    crownShader,
    fragmentShader,
    [
      ["aShape", 4, 8],
      ["aBase", 4, 0],
      ["aSize", 4, 4],
    ],
    ["uCamera", "uExaggeration", "uSize"],
  );
  const shape = template();
  const shapeBuffer = gl.createBuffer(),
    trees = gl.createBuffer(),
    houses = gl.createBuffer(),
    laser = gl.createBuffer();
  const texture = gl.createTexture();
  const canvas = gl.canvas as HTMLCanvasElement;
  let source: PickMesh | undefined;
  let outline: Ring | undefined;
  let previous: Scene = {};
  let existing: Float32Array = new Float32Array();
  let treeCount = 0,
    houseCount = 0,
    returnCount = 0;
  let parts: Footprint[] = [];
  let geometry = new Float32Array(0);
  const upload = (buffer: WebGLBuffer | null, values: Float32Array) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, values, gl.DYNAMIC_DRAW);
  };
  if (instancing) upload(shapeBuffer, shape);

  function update(mesh: PickMesh, boundary: Ring, scene: Scene | null | undefined, inside: Mask) {
    const needsClip = outline !== boundary;
    const moved = needsClip || source !== mesh;
    if (moved || previous.canopy !== scene?.canopy) {
      existing = scene?.canopy
        ? crowns(mesh, scene.canopy, inside, instancing ? MAX_CROWNS : 2048)
        : new Float32Array();
    }
    if (moved || previous.canopy !== scene?.canopy || previous.proposal !== scene?.proposal) {
      let batch = existing;
      if (scene?.proposal?.length) {
        const planted = proposedCrowns(mesh, scene.proposal, inside);
        batch = new Float32Array(existing.length + planted.length);
        batch.set(existing);
        batch.set(planted, existing.length);
      }
      treeCount = batch.length / 8;
      upload(trees, instancing ? batch : expanded(batch, shape));
      if (treeCount) {
        const { size, data } = shade(mesh, batch);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, size, size, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, data);
        gl.activeTexture(gl.TEXTURE0);
      }
    }
    if (moved || previous.buildings !== scene?.buildings) {
      if (needsClip || previous.buildings !== scene?.buildings) {
        parts = scene?.buildings?.length ? footprints(scene.buildings, boundary) : [];
      }
      const blocks = buildings(mesh, parts);
      geometry = blocks.geometry;
      houseCount = blocks.count;
      upload(houses, geometry);
    }
    if (moved || previous.points !== scene?.points) {
      const packet = scene?.points ? returns(mesh, scene.points, inside) : new Float32Array();
      returnCount = packet.length / 7;
      upload(laser, packet);
    }
    source = mesh;
    outline = boundary;
    previous = {
      canopy: scene?.canopy,
      proposal: scene?.proposal,
      buildings: scene?.buildings,
      points: scene?.points,
    };
    canvas.dataset.landscapeCrowns = String(existing.length / 8);
    canvas.dataset.proposedCrowns = String(treeCount - existing.length / 8);
    canvas.dataset.landscapeBuildings = String(houseCount);
    canvas.dataset.landscapeReturns = String(returnCount);
  }

  function ground(uniforms: Program["uniforms"]) {
    gl.uniform1i(uniforms.uCanopy, treeCount > 0 ? 1 : 0);
    gl.uniform1i(uniforms.uCloud, returnCount > 0 ? 1 : 0);
    if (!treeCount || !source) return;
    gl.uniform1i(uniforms.uShade, 3);
    const [l, t, r, b] = source.bounds;
    gl.uniform2f(uniforms.uShadeScale, source.span / (r - l), source.span / (b - t));
  }

  function draw(matrix: Float32Array, ex: number, size: number) {
    function use(shader: Program, buffer: WebGLBuffer | null, stride: number, pointSize = 0) {
      const u = bind(shader, buffer, stride);
      gl.uniformMatrix4fv(u.uCamera, false, matrix);
      gl.uniform1f(u.uExaggeration, ex);
      gl.uniform1f(u.uSize, pointSize);
    }
    if (houseCount) {
      use(body, houses, 7);
      gl.drawArrays(gl.TRIANGLES, 0, geometry.length / 7);
    }
    if (treeCount) {
      use(tree, trees, instancing ? 8 : 12);
      if (instancing) {
        const [[form], [anchor], [radius]] = tree.attrs;
        gl.bindBuffer(gl.ARRAY_BUFFER, shapeBuffer);
        gl.vertexAttribPointer(form, 4, gl.FLOAT, false, 16, 0);
        instancing.vertexAttribDivisorANGLE(anchor, 1);
        instancing.vertexAttribDivisorANGLE(radius, 1);
        instancing.drawArraysInstancedANGLE(gl.TRIANGLES, 0, shape.length / 4, treeCount);
        instancing.vertexAttribDivisorANGLE(anchor, 0);
        instancing.vertexAttribDivisorANGLE(radius, 0);
      } else gl.drawArrays(gl.TRIANGLES, 0, (treeCount * shape.length) / 4);
    }
    if (returnCount) {
      use(body, laser, 7, size);
      gl.drawArrays(gl.POINTS, 0, returnCount);
    }
  }

  function destroy() {
    for (const buffer of [shapeBuffer, trees, houses, laser]) gl.deleteBuffer(buffer);
    gl.deleteTexture(texture);
    for (const info of [tree, body]) gl.deleteProgram(info.handle);
  }

  return {
    update,
    ground,
    draw,
    destroy,
    pick: (m: Float32Array, ex: number, x: number, y: number) =>
      source ? pick(source, geometry, m, ex, x, y) : null,
  };
}

export {createSubsurfaceRenderer} from "./subsurface-3d.ts";
export { createGroundwaterRenderer } from "./groundwater-3d.ts";
