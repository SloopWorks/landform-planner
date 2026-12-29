import { runoff, streamVertex, streamFragment } from "./ar-flow.ts";
import type { ARLayer, ARPoint, ARPath } from "../shared/ar-contract.ts";
import { axes, clamp, distance, projector, type Camera, type Sample } from "./ar-math.ts";

// Reserve more vertices near a ground-level observer. Sample coordinates, including
// texture coordinates, stay in the original DEM frame even as the spacing changes.
function meshAxis(span: number, n: number, focus?: number) {
  if (focus === undefined) return Array.from({ length: n }, (_, i) => (i * span) / (n - 1));
  const radius = 40;
  const a = Math.asinh(-focus / radius),
    b = Math.asinh((span - focus) / radius);
  return Array.from({ length: n }, (_, i) =>
    i === 0 ? 0 : i === n - 1 ? span : focus + radius * Math.sinh(a + ((b - a) * i) / (n - 1)),
  );
}
/** Missing elevations never form triangles. The original DEM stays authoritative for lines. */
export function gridMesh(width: number, height: number, sample: Sample, focus?: ARPoint) {
  const step = Math.max(width, height) / 252;
  const cols = focus ? 253 : Math.ceil(width / step) + 1,
    rows = focus ? 253 : Math.ceil(height / step) + 1;
  const xs = meshAxis(width, cols, focus?.[0]),
    ys = meshAxis(height, rows, focus?.[1]);
  const vertices = new Float32Array(cols * rows * 4);
  const indices: number[] = [];
  const z = (n: number) => vertices[n * 4 + 2];
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const x = xs[i],
        y = ys[j],
        n = j * cols + i;
      const elev = sample(x, y)?.[2] ?? NaN;
      vertices.set([x, y, elev, 1], n * 4);
      if (i && j && [elev, z(n - cols - 1), z(n - cols), z(n - 1)].every(Number.isFinite)) {
        indices.push(n - cols - 1, n - cols, n, n - cols - 1, n, n - 1);
        vertices[n * 4 + 3] = clamp(
          1 + (0.68 * (elev - z(n - 1))) / (x - xs[i - 1]) + (0.42 * (elev - z(n - cols))) / (y - ys[j - 1]),
          0.66,
          1.23,
        );
      }
    }
  return { vertices, indices: Uint16Array.from(indices) };
}
export function size(
  c: HTMLCanvasElement,
  w: number,
  h: number,
  dpr = Math.min(window.devicePixelRatio || 1, 2),
) {
  const cw = Math.max(1, Math.round(w * dpr)),
    ch = Math.max(1, Math.round(h * dpr));
  if (c.width !== cw || c.height !== ch) {
    c.width = cw;
    c.height = ch;
  }
  return dpr;
}
const common = `uniform vec3 eye,rightward,skyward,facing;
uniform vec2 screen;
uniform float focus,reach;
vec3 toCamera(vec3 v){
 vec3 d=v-eye;
 return vec3(dot(d,rightward),dot(d,skyward),dot(d,facing));
}
vec4 project(vec3 v){
 float nearZ=0.65;
 return vec4(2.*focus*v.xy/screen, ((reach+nearZ)*v.z-2.*reach*nearZ)/(reach-nearZ),v.z);
}`;
const groundVert =
  common +
  `
attribute vec4 survey;
varying mediump vec2 uv;
varying mediump float light,depth;
uniform vec2 span;
void main(){
 vec3 p=toCamera(survey.xyz);
 gl_Position=project(p);
 depth=p.z;
 light=survey.w;
 uv=survey.xy/span;
}`;
const groundFrag = `precision mediump float;
varying mediump vec2 uv;
varying mediump float light,depth;
uniform float live,opacity,haze;
uniform sampler2D base,tint;
void main(){
 vec4 extra=texture2D(tint,uv);
 float fade=smoothstep(.14,1.,depth/haze);
 vec3 ground=mix(texture2D(base,uv).rgb*light,vec3(.88,.92,.88),fade*.76);
 float alpha=opacity*extra.a;
 if(live>.5)gl_FragColor=vec4(extra.rgb,alpha*(1.-fade));
 else gl_FragColor=vec4(mix(ground,extra.rgb,alpha),1.);
}`;
const lineVert =
  common +
  streamVertex +
  `
attribute vec3 start,end;
attribute vec2 corner;
attribute vec4 ink;
attribute float weight;
varying mediump vec4 color;
uniform mediump float halo;
void main(){
 vec3 a=toCamera(start),b=toCamera(end);
 float minZ=.66;
 if(a.z<minZ&&b.z<minZ){gl_Position=vec4(2.,2.,2.,1.);color=vec4(0.);pulse=vec2(-1.);return;}
 float t0=a.z<minZ?(minZ-a.z)/(b.z-a.z):0.;
 float t1=b.z<minZ?(minZ-a.z)/(b.z-a.z):1.;
 current(mix(t0,t1,corner.x),corner.y);
 if(a.z<minZ)a=mix(a,b,t0);
 if(b.z<minZ)b=mix(a,b,t1);
 vec2 diff=b.xy/b.z-a.xy/a.z;
 vec2 v=diff/max(.000001,length(diff));
 vec3 p=mix(a,b,corner.x);
 vec4 q=project(p);
 vec2 shift=vec2(-v.y,v.x)*corner.y+v*(corner.x*2.-1.)*.45;
 q.xy+=shift*(weight+halo*2.)*q.w/screen;
 // Bias depth alone to keep lines legible over the coarser mesh.
 q.z=max(-q.w,q.z-(.000004+.95/(p.z*p.z))*q.w);
 gl_Position=q;
 color=vec4(mix(ink.rgb,vec3(.02,.11,.12),halo),ink.a*(1.-.45*halo)*(1.-smoothstep(.80,1.,p.z/reach)));
}`;
const lineFrag = `precision mediump float;
varying mediump vec4 color;
uniform mediump float halo;
${streamFragment}
void main(){gl_FragColor=vec4(halo>.5?color.rgb:currentColor(color.rgb),color.a);}`;
export interface Drawing {
  layers: (layers: ARLayer[], selected?: ARPath) => void;
  texture: (image: TexImageSource | undefined, overlay: boolean) => void;
  draw: (cam: Camera | undefined, live: boolean, opacity: number, phase: number, spacing: number) => void;
  destroy: () => void;
}
export function createDrawing(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  sample: Sample,
): Drawing | undefined {
  const gl = canvas.getContext("webgl", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: true,
    depth: true,
  });
  if (!gl) return;
  const dispose: (() => void)[] = [];
  function shader(type: number, source: string) {
    const s = gl!.createShader(type)!;
    gl!.shaderSource(s, source);
    gl!.compileShader(s);
    if (!gl!.getShaderParameter(s, gl!.COMPILE_STATUS)) throw Error(gl!.getShaderInfoLog(s) ?? "GL shader");
    return s;
  }
  function program(vertex: string, fragment: string) {
    const p = gl!.createProgram()!;
    dispose.push(() => gl!.deleteProgram(p));
    for (const s of [shader(gl!.VERTEX_SHADER, vertex), shader(gl!.FRAGMENT_SHADER, fragment)]) {
      gl!.attachShader(p, s);
      gl!.deleteShader(s);
    }
    gl!.linkProgram(p);
    if (!gl!.getProgramParameter(p, gl!.LINK_STATUS)) throw Error(gl!.getProgramInfoLog(p) ?? "GL program");
    return p;
  }
  const buf = () => {
    const b = gl.createBuffer()!;
    dispose.push(() => gl.deleteBuffer(b));
    return b;
  };
  const ground = program(groundVert, groundFrag),
    lines = program(lineVert, lineFrag);
  const grid = buf(),
    tri = buf(),
    segments = buf();
  let meshCenter: ARPoint | undefined,
    indexCount = 0;
  function terrain(eye?: ARPoint) {
    if (indexCount && ((!eye && !meshCenter) || (eye && meshCenter && distance(meshCenter, eye) < 24)))
      return;
    meshCenter = eye;
    const { vertices, indices } = gridMesh(width, height, sample, eye);
    indexCount = indices.length;
    gl!.bindBuffer(gl!.ARRAY_BUFFER, grid);
    gl!.bufferData(gl!.ARRAY_BUFFER, vertices, gl!.STATIC_DRAW);
    gl!.bindBuffer(gl!.ELEMENT_ARRAY_BUFFER, tri);
    gl!.bufferData(gl!.ELEMENT_ARRAY_BUFFER, indices, gl!.STATIC_DRAW);
  }
  const textures = [gl.createTexture(), gl.createTexture()];
  function texture(image: TexImageSource | undefined, overlay: boolean) {
    const i = +overlay;
    gl!.activeTexture(gl!.TEXTURE0 + i);
    gl!.bindTexture(gl!.TEXTURE_2D, textures[i]);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR);
    if (image) gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, image);
    else
      gl!.texImage2D(
        gl!.TEXTURE_2D,
        0,
        gl!.RGBA,
        1,
        1,
        0,
        gl!.RGBA,
        gl!.UNSIGNED_BYTE,
        new Uint8Array(overlay ? [0, 0, 0, 0] : [141, 163, 116, 255]),
      );
  }
  texture(undefined, false);
  texture(undefined, true);
  const layout = [0, -1, 1, -1, 1, 1, 0, -1, 1, 1, 0, 1];
  let count = 0;
  function layers(set: ARLayer[], selected?: ARPath) {
    const all = set
      .flatMap((layer) => layer.paths.map((p) => ({ p, layer })))
      .sort((a, b) => Number(a.p === selected) - Number(b.p === selected));
    const stride = 15;
    const data = new Float32Array(
      all.reduce((n, { p }) => n + Math.max(0, p.points.length - 1), 0) * stride * 6,
    );
    let pos = 0;
    for (const { p, layer } of all) {
      const focus = p === selected,
        hex = Number.parseInt((focus ? "#ffd15a" : p.color || layer.color).slice(1), 16);
      const flow = layer.id === "flow";
      const info = flow ? runoff(p) : undefined;
      let station = info?.start ?? 0;
      const w = flow
        ? focus
          ? 9
          : 3.4 + 3 * (info?.width ?? 0.5)
        : focus
          ? 5
          : layer.id === "contours"
            ? 1.25
            : clamp(layer.weight ?? 2.4, 1.25, 4);
      const alpha = focus ? 1 : layer.id === "contours" ? 0.47 : layer.id === "guides" ? 0.82 : 0.96;
      for (let i = 1; i < p.points.length; i++) {
        const a = p.points[i - 1],
          b = p.points[i],
          len = flow ? distance(a, b) : 0;
        for (let j = 0; j < 12; j += 2) {
          data[pos++] = a[0];
          data[pos++] = a[1];
          data[pos++] = a[2];
          data[pos++] = b[0];
          data[pos++] = b[1];
          data[pos++] = b[2];
          data[pos++] = layout[j];
          data[pos++] = layout[j + 1];
          data[pos++] = ((hex >> 16) & 255) / 255;
          data[pos++] = ((hex >> 8) & 255) / 255;
          data[pos++] = (hex & 255) / 255;
          data[pos++] = alpha;
          data[pos++] = w;
          data[pos++] = station;
          data[pos++] = len;
        }
        station += len;
      }
    }
    count = pos / stride;
    gl!.bindBuffer(gl!.ARRAY_BUFFER, segments);
    gl!.bufferData(gl!.ARRAY_BUFFER, data, gl!.STATIC_DRAW);
  }
  function draw(cam: Camera | undefined, live: boolean, opacity: number, phase = 0, spacing = 23) {
    if (!gl || gl.isContextLost()) return;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!cam) return;
    const groundZ = sample(cam.eye[0], cam.eye[1])?.[2];
    terrain(
      (live || (groundZ !== undefined && cam.eye[2] - groundZ < 12)) && Math.max(width, height) > 600
        ? cam.eye
        : undefined,
    );
    const { right, up, forward } = axes(cam);
    const bind = (p: WebGLProgram, buf: WebGLBuffer, stride: number, attrs: Record<string, number>) => {
      gl.useProgram(p);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      let offset = 0;
      for (const [a, n] of Object.entries(attrs)) {
        const loc = gl.getAttribLocation(p, a);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, n, gl.FLOAT, false, stride * 4, offset * 4);
        offset += n;
      }
      const u = (s: string) => gl.getUniformLocation(p, s);
      gl.uniform3fv(u("eye"), cam.eye);
      gl.uniform3fv(u("rightward"), right);
      gl.uniform3fv(u("skyward"), up);
      gl.uniform3fv(u("facing"), forward);
      gl.uniform2f(u("screen"), cam.width, cam.height);
      gl.uniform1f(u("focus"), cam.focal);
      gl.uniform1f(u("reach"), cam.range);
      return u;
    };
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const u = bind(ground, grid, 4, { survey: 4 });
    gl.uniform2f(u("span"), width, height);
    gl.uniform1i(u("base"), 0);
    gl.uniform1i(u("tint"), 1);
    gl.uniform1f(u("live"), +live);
    gl.uniform1f(u("opacity"), live ? Math.min(0.45, opacity) : opacity);
    gl.uniform1f(u("haze"), live ? cam.range : Math.min(cam.range, Math.max(width, height) * 0.64));
    gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);
    if (!count) return;
    gl.depthMask(false);
    const v = bind(lines, segments, 15, { start: 3, end: 3, corner: 2, ink: 4, weight: 1, travel: 2 });
    gl.uniform1f(v("phase"), phase);
    gl.uniform1f(v("spacing"), spacing);
    for (const halo of [1, 0]) {
      gl.uniform1f(v("halo"), halo);
      gl.drawArrays(gl.TRIANGLES, 0, count);
    }
    for (let i = 0; i < 6; i++) gl.disableVertexAttribArray(i);
  }
  return {
    draw,
    texture,
    layers,
    destroy() {
      dispose.forEach((f) => f());
      textures.forEach((t) => gl.deleteTexture(t));
    },
  };
}
export function fallback(
  c: CanvasRenderingContext2D,
  cam: Camera,
  layers: ARLayer[],
  active?: ARPath,
  phase = 0,
) {
  const project = projector(cam);
  for (const layer of layers)
    for (const path of layer.paths) {
      c.beginPath();
      let first = true;
      for (const pt of path.points) {
        const p = project(pt);
        if (!p) {
          first = true;
          continue;
        }
        if (first) c.moveTo(p.x, p.y);
        else c.lineTo(p.x, p.y);
        first = false;
      }
      c.lineWidth = path === active ? 5 : 2;
      c.strokeStyle = path === active ? "#ffd15a" : (path.color ?? layer.color);
      c.stroke();
      if (layer.id === "flow") {
        c.save();
        c.strokeStyle = "#fff";
        c.lineWidth = 2;
        c.setLineDash([8, 42]);
        c.lineDashOffset = -phase * 50;
        c.stroke();
        c.restore();
      }
    }
}
export function labelVisible(eye: ARPoint, point: ARPoint, sample: Sample) {
  for (let i = 1; i < 28; i++) {
    const t = i / 28;
    const z = sample(eye[0] + (point[0] - eye[0]) * t, eye[1] + (point[1] - eye[1]) * t)?.[2];
    if (z != null && z > eye[2] + (point[2] - eye[2]) * t + 1.25) return false;
  }
  return true;
}
