import { flowVertex, flowFragment, flowVertices } from "./flow-gl.ts";
import { buildFlowNetwork } from "./flow-network.ts";
import type { FlowTrace } from "./flow-trace.ts";
import type { FlowClock } from "./ar-flow.ts";
import type { PointView } from "./capture-model.ts";
import type { XYZ } from "./ar-xr-fit.ts";
import type { TableLayer } from "./capture-view.ts";
import type { StudyFrame } from "./study-table.ts";
import type { XY } from "./types.ts";
import type { Water } from "./analysis.ts";

type Table = PointView & { frame: StudyFrame };
export interface WaterDisplay {
  water: Water;
  trace: FlowTrace;
  clock: FlowClock;
  surface: "network" | "route" | "basin";
  relief: boolean;
  station: number;
  basinStart?: boolean;
  uniformWidth?: boolean;
}
const local = ({ k, cx, cy, cz }: StudyFrame, x: number, y: number, z: number): XYZ => [
  (x - cx) * k,
  (z - cz) * k,
  (y - cy) * k,
];

// An eye-height stop faces a point ahead on the same uninterrupted route.
// Near its end look back upstream. Never invent an elevation for a stop.
export function stationAt(trace: FlowTrace, i: number, frame: StudyFrame) {
  const { heights, distances, points } = trace;
  const z = heights[i];
  if (z == null || points.length < 2) return;
  const eye = local(frame, ...points[i], z);
  eye[1] += 1.65;
  const dir = i === points.length - 1 ? -1 : 1;
  let j = i + dir;
  while (j > 0 && j < points.length - 1 && Math.abs(distances[j] - distances[i]) * frame.k < 6) j += dir;
  const end = heights[j];
  if (end == null) return;
  const [x, y, s] = local(frame, ...points[j], end);
  const r = Math.hypot(x - eye[0], y - eye[1], s - eye[2]);
  const forward: XYZ = [(x - eye[0]) / r, (y - eye[1]) / r, (s - eye[2]) / r];
  return { eye, forward };
}

export function routeStops(trace: FlowTrace, frame: StudyFrame) {
  const indexes: number[] = [];
  const stations: PointView["stations"] = [];
  for (let i = 0; i < trace.points.length; i++) {
    const stop = stationAt(trace, i, frame);
    if (stop) {
      indexes.push(i);
      stations.push(stop);
    }
  }
  return { indexes, stations };
}

// Use the existing row-major covered samples and their lit colors. A cell
// needs all four corners, so the table never closes a hole with a diagonal.
export function waterMesh(model: Table, cells: XY[], step: number) {
  const { box, k } = model.frame;
  const { columns: w, rows: h, width, height } = box;
  const grid = new Int32Array(w * h).fill(-1);
  const pos = new Float32Array(model.bytes.buffer, model.bytes.byteOffset, 3 * model.count);
  const colors = model.bytes.subarray(12 * model.count);
  const basin = new Uint8Array(w * h);
  for (const [x, y] of cells) {
    const left = Math.max(0, Math.ceil(((x - step / 2 - box.left) * w) / width - 0.5));
    const right = Math.min(w, Math.ceil(((x + step / 2 - box.left) * w) / width - 0.5));
    const top = Math.max(0, Math.ceil(((y - step / 2 - box.top) * h) / height - 0.5));
    const bottom = Math.min(h, Math.ceil(((y + step / 2 - box.top) * h) / height - 0.5));
    if (left < right) for (let j = top; j < bottom; j++) basin.fill(1, j * w + left, j * w + right);
  }
  const data = new Float32Array(7 * model.count);
  let low = Infinity,
    high = -Infinity;
  for (let i = 0; i < model.count; i++) {
    const p = i * 3,
      n = i * 7;
    const col = Math.floor((pos[p] / (width * k) + 0.5) * w);
    const row = Math.floor((pos[p + 2] / (height * k) + 0.5) * h);
    const index = row * w + col;
    grid[index] = i;
    for (let j = 0; j < 3; j++) {
      data[n + j] = pos[p + j];
      data[n + 3 + j] = colors[p + j] / 255;
    }
    data[n + 6] = basin[index];
    low = Math.min(low, pos[p + 1]);
    high = Math.max(high, pos[p + 1]);
  }
  const indices = new Uint32Array(6 * w * h);
  const walls: number[] = [];
  const bottom = low - model.span * 0.036;
  let count = 0;
  function wall(a: number, b: number) {
    for (const v of [a, b, ~a, b, ~a, ~b]) {
      const p = (v < 0 ? ~v : v) * 3;
      walls.push(pos[p], v < 0 ? bottom : pos[p + 1], pos[p + 2], 0.12, 0.23, 0.24, v < 0 ? -2 : -1);
    }
  }
  function valid(i: number) {
    return grid[i] >= 0 && grid[i + 1] >= 0 && grid[i + w] >= 0 && grid[i + w + 1] >= 0;
  }
  for (let j = 0; j < h - 1; j++)
    for (let i = 0; i < w - 1; i++) {
      const p = j * w + i;
      if (!valid(p)) continue;
      const a = grid[p],
        b = grid[p + 1],
        c = grid[p + w],
        d = grid[p + w + 1];
      indices[count++] = a;
      indices[count++] = c;
      indices[count++] = b;
      indices[count++] = b;
      indices[count++] = c;
      indices[count++] = d;
      if (!i || !valid(p - 1)) wall(a, c);
      if (i === w - 2 || !valid(p + 1)) wall(b, d);
      if (!j || !valid(p - w)) wall(a, b);
      if (j === h - 2 || !valid(p + w)) wall(c, d);
    }
  // The renderer uses the NE-SW diagonal. The support and barycentric
  // weights below must match both drawn triangles exactly. In particular a
  // diagonal flow link may need a bend at the center of a field quad.
  function support(x: number, y: number) {
    let i = Math.floor(x),
      j = Math.floor(y);
    if (i < 0 || i >= w - 1 || j < 0 || j >= h - 1 || !valid(j * w + i)) {
      // On a row or column edge either adjacent supported cell can own it.
      if (
        Math.abs(x - Math.round(x)) < 1e-7 &&
        x > 0.5 &&
        j >= 0 &&
        j < h - 1 &&
        x <= w - 1 + 1e-7 &&
        valid(j * w + Math.round(x) - 1)
      )
        i = Math.round(x) - 1;
      else if (
        Math.abs(y - Math.round(y)) < 1e-7 &&
        y > 0.5 &&
        i >= 0 &&
        i < w - 1 &&
        y <= h - 1 + 1e-7 &&
        valid((Math.round(y) - 1) * w + i)
      )
        j = Math.round(y) - 1;
      else return;
    }
    const p = j * w + i;
    const a = pos[3 * grid[p] + 1],
      b = pos[3 * grid[p + 1] + 1],
      c = pos[3 * grid[p + w] + 1],
      d = pos[3 * grid[p + w + 1] + 1];
    return (u: number, v: number): XYZ => {
      const e = u - i,
        s = v - j;
      const y = e + s <= 1 ? a + (b - a) * e + (c - a) * s : d + (b - d) * (1 - s) + (c - d) * (1 - e);
      return [((u + 0.5) / w - 0.5) * width * k, y, ((v + 0.5) / h - 0.5) * height * k];
    };
  }
  const col = (x: number) => ((x - box.left) * w) / width - 0.5,
    row = (y: number) => ((y - box.top) * h) / height - 0.5;
  function onMesh([x, y]: XY) {
    const u = col(x),
      v = row(y);
    return support(u, v)?.(u, v);
  }
  function drape([x, y]: XY, [u, v]: XY, emit: (a: XYZ, b: XYZ, start: number, end: number) => void) {
    const length = Math.hypot(u - x, v - y);
    const a = col(x),
      b = row(y),
      dx = col(u) - a,
      dy = row(v) - b;
    const cuts = [0, 1];
    // The coordinates of each family of triangle edges are integers.
    for (const [origin, delta] of [
      [a, dx],
      [b, dy],
      [a + b, dx + dy],
    ]) {
      const end = origin + delta;
      for (let n = Math.floor(Math.min(origin, end)) + 1; n < Math.max(origin, end); n++)
        cuts.push((n - origin) / delta);
    }
    cuts.sort((r, s) => r - s);
    for (let i = 1; i < cuts.length; i++) {
      const from = cuts[i - 1],
        to = cuts[i],
        mid = (from + to) * 0.5;
      if (to - from < 1e-8) continue;
      const point = support(a + mid * dx, b + mid * dy);
      if (point)
        emit(
          point(a + from * dx, b + from * dy),
          point(a + to * dx, b + to * dy),
          from * length,
          to * length,
        );
    }
    return length;
  }
  return {
    data,
    indices: indices.subarray(0, count),
    walls: new Float32Array(walls),
    low,
    high,
    drape,
    onMesh,
  };
}

type Mesh = ReturnType<typeof waterMesh>;

// Project exactly the spans drawn on the table, including bends at triangle
// edges and gaps where the display mesh has no support. Interpolate within
// each span in perspective before mapping the hit back to the original link.
export function pickFlow(
  drape: Mesh["drape"],
  clip: Float32Array,
  water: Water,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  let closest = 18,
    hit: XY | undefined;
  function screen([a, b, c]: XYZ) {
    const m = (i: number) => clip[i] * a + clip[i + 4] * b + clip[i + 8] * c + clip[i + 12];
    const d = m(3);
    if (d <= 0 || Math.abs(m(2)) > d) return;
    return [((1 + m(0) / d) * w) / 2, ((1 - m(1) / d) * h) / 2, d];
  }
  for (const { a, b } of water.links) {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!length) continue;
    drape(a, b, (from, to, start, end) => {
      const p = screen(from),
        q = screen(to);
      if (!p || !q) return;
      const dx = q[0] - p[0],
        dy = q[1] - p[1];
      const t = Math.max(0, Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(x - p[0] - dx * t, y - p[1] - dy * t);
      if (d >= closest) return;
      closest = d;
      const u = (t * p[2]) / (q[2] * (1 - t) + t * p[2]);
      const f = (start + (end - start) * u) / length;
      hit = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    });
  }
  return hit;
}

export function waterLayer(
  model: Table,
  display: WaterDisplay,
  select: (point: XY) => void,
  step: (index: number) => void,
): TableLayer {
  const { water, trace } = display;
  const mesh = waterMesh(
    model,
    display.surface === "basin" ? (display.basinStart ? trace.cells : trace.endCells) : [],
    water.step,
  );
  return {
    renderer: (gl) => waterRenderer(gl, model, display, mesh),
    playing: () => display.clock.playing,
    pick(clip, x, y, w, h) {
      const hit = pickFlow(mesh.drape, clip, water, x, y, w, h);
      if (hit) select(hit);
    },
    step,
  };
}

const terrainVertex = `
  attribute vec3 position;
  attribute vec4 color;
  uniform mat4 clip;
  uniform vec2 range;
  varying mediump vec4 tint;
  varying mediump float level;
  void main(){
    gl_Position=clip*vec4(position,1.);
    tint=color;
    level=(position.y-range.x)/range.y;
  }`;
const terrainFragment = `
  precision mediump float;
  varying vec4 tint;
  varying float level;
  uniform bool relief;
  void main(){
    vec3 ink=tint.rgb;
    if(tint.a<-.5) {
      float y=2.+tint.a;
      ink*=.42+.65*y;
      ink+=.25*smoothstep(.975,.997,y);
    }else {
      if(relief){
        vec3 slope=mix(vec3(.55,.85,.93),vec3(.95,.92,.79),level);
        ink=ink*slope;
        float line=abs(fract(level*14.+.5)-.5);
        ink*=.82+.18*smoothstep(.0,.045,line);
      }
      ink=mix(ink,vec3(.02,.82,.75)*(.61+.55*ink.g),.63*max(tint.a,0.));
    }
    gl_FragColor=vec4(ink,1.);
  }`;
const pinVertex = `
  uniform mat4 clip;
  uniform vec3 at;
  uniform float size;
  void main(){gl_Position=clip*vec4(at,1.);gl_Position.z-=.00022*gl_Position.w;gl_PointSize=size;}`;
const pinFragment = `
  precision mediump float;
  void main(){
    float d=length(gl_PointCoord-.5);
    if(d>.5)discard;
    vec3 color=d<.17?vec3(1.,.57,.1):d<.32?vec3(.03,.16,.21):vec3(1.);
    gl_FragColor=vec4(color,1.-smoothstep(.42,.5,d));
  }`;

// This pass owns its context inside the study viewer. Upload once per new
// surface or selection. Stereo eyes share geometry, route phase and marker.
function waterRenderer(gl: WebGLRenderingContext, model: Table, display: WaterDisplay, mesh: Mesh) {
  const buffers: WebGLBuffer[] = [],
    programs: WebGLProgram[] = [];
  function destroy() {
    gl.useProgram(null);
    for (const b of buffers) gl.deleteBuffer(b);
    for (const p of programs) gl.deleteProgram(p);
  }
  function program(vertex: string, fragment: string, attributes: string[], names: string[]) {
    const p = gl.createProgram();
    if (!p) throw Error();
    programs.push(p);
    for (const [kind, src] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(kind);
      if (!shader) throw Error();
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      gl.attachShader(p, shader);
      gl.deleteShader(shader);
    }
    attributes.forEach((name, i) => gl.bindAttribLocation(p, i, name));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p) ?? "Shader failed");
    const u = Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)]));
    return { p, u };
  }
  function upload(data: Float32Array | Uint32Array, index = false) {
    const b = gl.createBuffer();
    if (!b) throw Error();
    buffers.push(b);
    const kind = index ? gl.ELEMENT_ARRAY_BUFFER : gl.ARRAY_BUFFER;
    gl.bindBuffer(kind, b);
    gl.bufferData(kind, data, gl.STATIC_DRAW);
    return { b, count: data.length };
  }
  function attribute(i: number, n: number, stride: number, offset: number) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, n, gl.FLOAT, false, 4 * stride, 4 * offset);
  }
  try {
    if (!("drawBuffers" in gl) && !gl.getExtension("OES_element_index_uint")) throw Error();
    const { water, trace, clock } = display;
    const faces = upload(mesh.data),
      index = upload(mesh.indices, true),
      edges = upload(mesh.walls);
    const ground = program(
      terrainVertex,
      terrainFragment,
      ["position", "color"],
      ["clip", "range", "relief"],
    );
    const define = "#define TABLETOP\n";
    const waterProgram = program(
      define + flowVertex,
      define + flowFragment,
      ["aStart", "aEnd", "aShape"],
      ["uCamera", "uExaggeration", "uPixel", "uDepth", "uSpacing", "uTime", "uOutline", "uFocus"],
    );
    const pin = program(pinVertex, pinFragment, [], ["clip", "at", "size"]);
    const network = buildFlowNetwork(water.links);
    const route = buildFlowNetwork(trace.downstream);
    // Keep the same phase and scale where the route overlays a full channel.
    for (const path of route.paths) path.width = Math.log1p(path.acres) / (Math.log1p(network.maxAcres) || 1);
    if (display.uniformWidth) for (const path of [...network.paths, ...route.paths]) path.width = 0.55;
    const channels = upload(flowVertices(network, mesh.drape));
    const focus = upload(flowVertices(route, mesh.drape));
    gl.enable(gl.DEPTH_TEST);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    // The marker's centre moves along the same trace as the profile cursor.
    let phase = 0;
    return {
      destroy,
      clear(target: WebGLFramebuffer | null, transparent: boolean) {
        phase = clock.tick(performance.now());
        gl.bindFramebuffer(gl.FRAMEBUFFER, target);
        if (transparent) gl.clearColor(0, 0, 0, 0);
        else gl.clearColor(0.045, 0.121, 0.162, 1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      },
      draw(clip: Float32Array, x: number, y: number, w: number, h: number, focal: number) {
        gl.viewport(x, y, w, h);
        gl.useProgram(ground.p);
        gl.uniformMatrix4fv(ground.u.clip, false, clip);
        gl.uniform2f(ground.u.range, mesh.low, Math.max(0.01, mesh.high - mesh.low));
        gl.uniform1i(ground.u.relief, +display.relief);
        function surface(b: WebGLBuffer) {
          gl.bindBuffer(gl.ARRAY_BUFFER, b);
          attribute(0, 3, 7, 0);
          attribute(1, 4, 7, 3);
        }
        gl.disableVertexAttribArray(2);
        surface(faces.b);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index.b);
        gl.drawElements(gl.TRIANGLES, index.count, gl.UNSIGNED_INT, 0);
        surface(edges.b);
        gl.drawArrays(gl.TRIANGLES, 0, edges.count / 7);
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        gl.useProgram(waterProgram.p);
        const u = waterProgram.u;
        const scale = Math.max(0.82, Math.min(2, h / 570));
        gl.uniformMatrix4fv(u.uCamera, false, clip);
        gl.uniform1f(u.uExaggeration, 1);
        gl.uniform2f(u.uPixel, (2 * scale) / w, (2 * scale) / h);
        gl.uniform1f(u.uDepth, (0.000025 * model.span * focal) / h);
        gl.uniform1f(u.uSpacing, (model.span * 0.105) / model.frame.k);
        gl.uniform1f(u.uTime, phase);
        function paths(buffer: typeof channels, highlight: boolean) {
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer.b);
          attribute(0, 4, 11, 0);
          attribute(1, 4, 11, 4);
          attribute(2, 3, 11, 8);
          gl.uniform1i(u.uFocus, +highlight);
          for (let pass = 1; pass >= 0; pass--) {
            gl.uniform1i(u.uOutline, pass);
            gl.drawArrays(gl.TRIANGLES, 0, buffer.count / 11);
          }
        }
        paths(channels, false);
        if (display.surface !== "network") {
          paths(focus, true);
          const i = display.station,
            z = trace.heights[i];
          if (z != null) {
            gl.useProgram(pin.p);
            gl.uniformMatrix4fv(pin.u.clip, false, clip);
            gl.uniform3fv(
              pin.u.at,
              mesh.onMesh(trace.points[i]) ?? local(model.frame, ...trace.points[i], z),
            );
            gl.uniform1f(pin.u.size, 23 * scale);
            gl.drawArrays(gl.POINTS, 0, 1);
          }
        }
        gl.disable(gl.BLEND);
        gl.depthMask(true);
      },
    };
  } catch (e) {
    destroy();
    throw e;
  }
}
