import { runoff, streamVertex, streamFragment } from "./ar-flow.ts";
import { distance } from "./ar-math.ts";
import type { ARLayer, ARPoint } from "../shared/ar-contract.ts";
import type { Sample } from "./ar-math.ts";
import { paintPanel, type Backdrop, type Menu } from "./ar-xr-menu.ts";
import { panelDepth, type HeadsetPanel } from "./ar-xr-panels.ts";
import { pickIndex, strokeStride, verticesPerStroke, type PickFeature } from "./ar-xr-pick.ts";
import { gridMesh } from "./ar-render.ts";
import { finite, metre, rotation, type XYZ } from "./ar-xr-fit.ts";

export interface SceneSpec {
  a: ARPoint;
  center: ARPoint;
  spanFt: number;
  tabletop: boolean;
  layers: ARLayer[];
  format?: (ft: number) => string;
  focusFlow?: string;
  terrain?: {
    width: number;
    height: number;
    sample: Sample;
    base?: TexImageSource;
    tint?: TexImageSource;
    opacity: number;
  };
}
export interface Eye {
  projectionMatrix: Float32Array;
  transform: { inverse: { matrix: Float32Array } };
}
export interface Surface {
  framebuffer: WebGLFramebuffer | null;
  getViewport(view: Eye): { x: number; y: number; width: number; height: number } | null;
}

export const depthFar = (tabletop: boolean) => (tabletop ? 30 : 350);
const limit = 30_000;
type Pen = (a: XYZ, b: XYZ, tint: string, size: number, station?: number, len?: number) => void;
function ink(color: string) {
  const c = /^#[0-9a-f]{6}$/i.test(color) ? parseInt(color.slice(1), 16) : 0xffbf45;
  return [(c >> 16) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];
}

/** Screen-space stroke quads work on devices where gl.lineWidth only supports one pixel. */
function pack(cap: number, draw: (pen: Pen, vertices: () => number) => void) {
  const data = new Float32Array(cap * verticesPerStroke * strokeStride);
  let offset = 0;
  draw(
    (a, b, tint, size, station = 0, len = 0) => {
      if (!finite(a) || !finite(b) || offset >= data.length) return;
      const rgb = ink(tint);
      function v(x: XYZ, y: XYZ, side: number) {
        data.set(x, offset);
        data.set(y, offset + 3);
        data.set(rgb, offset + 6);
        data[offset + 9] = side;
        data[offset + 10] = x === a ? size : -size;
        data[offset + 11] = station;
        data[offset + 12] = len;
        offset += strokeStride;
      }
      v(a, b, -1);
      v(a, b, 1);
      v(b, a, -1);
      v(a, b, -1);
      v(b, a, -1);
      v(b, a, 1);
    },
    () => offset / strokeStride,
  );
  return data.subarray(0, offset);
}
function cross(pen: Pen, [x, y, z]: XYZ, r: number, color: string) {
  pen([x - r, y, z], [x + r, y, z], color, 3);
  pen([x, y, z - r], [x, y, z + r], color, 3);
}

export function overlayGeometry(spec: SceneSpec) {
  const origin = spec.tabletop ? spec.center : spec.a,
    scale = spec.tabletop ? 1.2 / spec.spanFt : metre;
  // Convert relative offsets before packing Float32s, retaining sub-foot precision at large coordinates.
  const local = (p: ARPoint): XYZ => [
    (p[0] - origin[0]) * scale,
    (p[2] - origin[2]) * scale,
    (p[1] - origin[1]) * scale,
  ];
  const rank = (l: ARLayer) =>
    /keyline/i.test(l.id) ? 3 : l.id === "shared-marks" ? 2 : l.id === "flow" ? 1 : 0;
  const layers = spec.layers.slice().sort((a, b) => rank(b) - rank(a));
  let lines = 0,
    pins = 0;
  for (const layer of layers) {
    for (const path of layer.paths) lines += Math.max(0, path.points.length - 1);
    pins += layer.pins.length;
  }
  const maxPins = 300;
  const truncated = lines > limit || pins > maxPins;
  // The legend follows the same priority, validity and budget decisions
  // as the packed geometry, including partially drawn paths.
  const retained: ARLayer[] = [];
  const features: PickFeature[] = [];
  let priority = 0;
  const geometry = pack(Math.min(lines, limit) + Math.min(pins, maxPins) * 3, (pen, vertices) => {
    let remain = limit,
      left = maxPins;
    for (const layer of layers) {
      const visible: ARLayer = { ...layer, paths: [], pins: [] };
      const weight = Math.max(2, Math.min(8, layer.weight ?? 4));
      const flow = layer.id === "flow";
      const paths =
        flow && spec.focusFlow
          ? layer.paths
              .slice()
              .sort((a, b) => Number(a.id === spec.focusFlow) - Number(b.id === spec.focusFlow))
          : layer.paths;
      for (const path of paths) {
        if (!remain) break;
        const start = vertices();
        const pts = path.points;
        const info = flow ? runoff(path) : undefined;
        const focus = flow && spec.focusFlow === path.id;
        let station = info?.start ?? 0;
        const size = flow ? (focus ? 11 : 4.5 + 4 * (info?.width ?? 0.5)) : weight;
        for (let i = 1; i < pts.length && remain; i++, remain--) {
          const len = flow ? distance(pts[i - 1], pts[i]) : 0;
          pen(
            local(pts[i - 1]),
            local(pts[i]),
            focus ? "#ffd15a" : (path.color ?? layer.color),
            size,
            station,
            len,
          );
          station += len;
        }
        if (vertices() > start) {
          visible.paths.push(path);
          features.push({
            first: start,
            count: vertices() - start,
            layer,
            path,
          });
        }
      }
      for (const pin of layer.pins) {
        if (!left) break;
        left--;
        const start = vertices();
        const p = local(pin.point),
          h = spec.tabletop ? 0.045 : 0.57,
          color = pin.color ?? layer.color;
        const tip: XYZ = [p[0], p[1] + h, p[2]];
        pen(p, tip, color, 4);
        cross(pen, tip, h * 0.22, color);
        if (vertices() > start) {
          visible.pins.push(pin);
          features.push({
            first: start,
            count: vertices() - start,
            layer,
            pin,
          });
        }
      }
      if (visible.paths.length || visible.pins.length) retained.push(visible);
      if (rank(layer)) priority = vertices();
    }
  });
  const format = spec.format ?? ((ft: number) => Math.round(ft) + " ft");
  const pick = pickIndex(geometry, features, format, depthFar(spec.tabletop), priority);
  return { geometry, priority, truncated, retained, pick };
}

function target(tint: string, flag: boolean, table: boolean) {
  const r = table ? 0.045 : 0.1;
  return pack(36, (pen) => {
    const at = (t: number): XYZ => [
      r * Math.cos((t * Math.PI) / 16),
      0.005,
      r * Math.sin((t * Math.PI) / 16),
    ];
    for (let i = 0; i < 32; i++) pen(at(i), at(i + 1), tint, 4);
    cross(pen, [0, 0.005, 0], r * 0.6, tint);
    if (flag) pen([0, 0, 0], [0, 0.32, 0], tint, 5);
  });
}

const lineVertex =
  streamVertex +
  `
attribute vec3 a,b,rgb;
attribute vec2 stroke;
uniform vec2 screen;
uniform float focus;
uniform mat4 model, eye, projection;
varying vec3 paint;
varying float side;
void main(){
 vec4 v=eye*model*vec4(a,1.),w=eye*model*vec4(b,1.);
 paint=mix(rgb,vec3(1.,.86,.18),focus); side=stroke.x*sign(stroke.y);
 // Clip the segment in eye space before dividing by w. A segment that
 // crosses behind the eye must not flip the ribbon across the screen.
 if(v.z>-.05 && w.z>-.05){gl_Position=vec4(2.,2.,2.,1.);pulse=vec2(-1.);return;}
 float t=v.z>-.05?(-.05-v.z)/(w.z-v.z):0.;
 current(stroke.y>0.?t:1.-t,side);
 if(v.z>-.05)v=mix(v,w,t);
 if(w.z>-.05)w=mix(w,v,(-.05-w.z)/(v.z-w.z));
 vec4 p=projection*v,q=projection*w;
 vec2 d=(p.xy/p.w-q.xy/q.w)*screen;
 vec2 n=vec2(-d.y,d.x)/max(.001,length(d));
 // Overlap the ends of successive water quads to conceal cracks at bends.
 vec2 cap=pulse.x>=0.?vec2(n.y,-n.x)*.31:vec2(0.);
 p.xy+=(n*stroke.x+cap)*(abs(stroke.y)+focus*6.)*clamp(min(screen.x,screen.y)/570.,.95,3.5)*p.w/screen;
 gl_Position=p;
}`;
const lineFragment = `
precision mediump float;
varying vec3 paint;
varying float side;
${streamFragment}
void main(){
 vec3 c=mix(currentColor(paint),vec3(.03,.12,.16),smoothstep(.60,.83,abs(side)));
 gl_FragColor=vec4(c,1.);
}`;

const signVertex = `
attribute vec2 uv;
uniform vec4 bounds;
uniform mat4 model, eye, projection;
varying vec2 pixel;
void main(){
 pixel=uv;
 gl_Position=projection*eye*model*vec4((uv.x-.5)*bounds.x,bounds.z-uv.y*bounds.y,-bounds.w,1.);
}`;
const signFragment = `
precision mediump float;
uniform sampler2D label;
varying vec2 pixel;
void main(){gl_FragColor=texture2D(label,pixel);}`;

function program(gl: WebGLRenderingContext, vertex: string, fragment: string) {
  const p = gl.createProgram();
  if (!p) throw Error("Cannot allocate the WebXR renderer.");
  for (const [source, kind] of [
    [vertex, gl.VERTEX_SHADER],
    [fragment, gl.FRAGMENT_SHADER],
  ] as const) {
    const shader = gl.createShader(kind);
    if (!shader) throw Error("Cannot compile the WebXR display.");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(p, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    gl.deleteProgram(p);
    throw Error("Cannot draw the WebXR display on this device.");
  }
  return {
    p,
    model: gl.getUniformLocation(p, "model"),
    eye: gl.getUniformLocation(p, "eye"),
    projection: gl.getUniformLocation(p, "projection"),
  };
}

function texture(gl: WebGLRenderingContext) {
  const t = gl.createTexture();
  if (!t) throw Error("Cannot allocate WebXR textures.");
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

// Use the handheld display mesh and UV convention. In the field preserve passthrough,
// even at maximum tint opacity. The miniature can show the full shaded basemap.
function xrGround(gl: WebGLRenderingContext, spec: SceneSpec) {
  const t = spec.terrain;
  if (!t || (!spec.tabletop && (!t.tint || !(t.opacity > 0)))) return;
  if (![t.width, t.height].every((n) => n > 0 && Number.isFinite(n))) return;
  // A small study may occupy only part of a much larger DEM. Sample the
  // tabletop footprint at full mesh density, then restore full DEM UVs.
  const radius = spec.tabletop ? spec.spanFt / 2 : Infinity;
  const west = Math.max(0, spec.center[0] - radius),
    north = Math.max(0, spec.center[1] - radius);
  const width = Math.min(t.width, spec.center[0] + radius) - west;
  const height = Math.min(t.height, spec.center[1] + radius) - north;
  if (!(width > 0 && height > 0)) return;
  const { vertices, indices } = gridMesh(width, height, (x, y) => t.sample(x + west, y + north));
  if (!indices.length) return;
  if (west || north) {
    for (let n = 0; n < vertices.length; n += 4) {
      vertices[n] += west;
      vertices[n + 1] += north;
    }
  }
  const ground = program(
    gl,
    `
    attribute vec4 survey;
    uniform mat4 model, eye, projection;
    uniform vec3 origin;
    uniform vec2 span;
    uniform float scale;
    varying vec2 uv;
    varying float light, depth;
    void main(){
      vec3 delta=(survey.xyz-origin)*scale;
      vec4 v=eye*model*vec4(delta.xzy,1.);
      gl_Position=projection*v;
      uv=survey.xy/span;
      light=survey.w;
      depth=-v.z;
    }`,
    `
    precision mediump float;
    uniform sampler2D base,tint;
    uniform float opacity,mini;
    varying vec2 uv;
    varying float light,depth;
    void main(){
      vec4 over=texture2D(tint,uv);
      if(mini>.5){
        vec3 relief=texture2D(base,uv).rgb*light;
        gl_FragColor=vec4(mix(relief,over.rgb,over.a*opacity),1.);
      }else{
        float fade=1.-smoothstep(8.,45.,depth);
        gl_FragColor=vec4(over.rgb,over.a*min(.45,opacity)*fade);
      }
    }`,
  );
  const v = gl.createBuffer(),
    i = gl.createBuffer();
  if (!v || !i) throw Error("Cannot allocate the WebXR terrain.");
  gl.bindBuffer(gl.ARRAY_BUFFER, v);
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, i);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  const survey = gl.getAttribLocation(ground.p, "survey");
  const uniform = (name: string) => gl.getUniformLocation(ground.p, name);
  gl.useProgram(ground.p);
  gl.uniform3fv(uniform("origin"), spec.tabletop ? spec.center : spec.a);
  gl.uniform2f(uniform("span"), t.width, t.height);
  gl.uniform1f(uniform("scale"), spec.tabletop ? 1.2 / spec.spanFt : metre);
  gl.uniform1f(uniform("mini"), spec.tabletop ? 1 : 0);
  gl.uniform1f(uniform("opacity"), Math.max(0, Math.min(1, t.opacity)));
  const images = [spec.tabletop ? t.base : undefined, t.tint].map((image, unit) => {
    gl.uniform1i(uniform(unit ? "tint" : "base"), unit);
    const tex = texture(gl);
    if (image) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    else
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        1,
        1,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        new Uint8Array(unit ? [0, 0, 0, 0] : [141, 163, 116, 255]),
      );
    return tex;
  });
  return {
    draw(model: Float32Array, view: Eye) {
      gl.useProgram(ground.p);
      gl.uniformMatrix4fv(ground.model, false, model);
      gl.uniformMatrix4fv(ground.eye, false, view.transform.inverse.matrix);
      gl.uniformMatrix4fv(ground.projection, false, view.projectionMatrix);
      images.forEach((tex, unit) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, tex);
      });
      gl.activeTexture(gl.TEXTURE0);
      gl.bindBuffer(gl.ARRAY_BUFFER, v);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, i);
      gl.enableVertexAttribArray(survey);
      gl.vertexAttribPointer(survey, 4, gl.FLOAT, false, 0, 0);
      gl.enable(gl.DEPTH_TEST);
      gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0);
      gl.disable(gl.DEPTH_TEST);
      gl.disableVertexAttribArray(survey);
    },
    destroy() {
      gl.deleteProgram(ground.p);
      gl.deleteBuffer(v);
      gl.deleteBuffer(i);
      for (const tex of images) gl.deleteTexture(tex);
    },
  };
}

export interface DrawState {
  panel?: HeadsetPanel;
  flags: XYZ[];
  hit?: XYZ;
  overlay?: Float32Array;
  message: string;
  backdrop?: Backdrop;
  menu?: Menu;
  legend?: Menu;
  feature?: PickFeature;
  hint?: string;
  phase?: number;
}
export function xrRenderer(gl: WebGLRenderingContext, spec: SceneSpec, dom: boolean) {
  const lines = program(gl, lineVertex, lineFragment);
  const screen = gl.getUniformLocation(lines.p, "screen");
  const focus = gl.getUniformLocation(lines.p, "focus");
  const phase = gl.getUniformLocation(lines.p, "phase");
  gl.useProgram(lines.p);
  gl.uniform1f(
    gl.getUniformLocation(lines.p, "spacing"),
    spec.tabletop ? Math.max(1, spec.spanFt * 0.1) : 23,
  );
  const inputs = ["a", "b", "rgb", "stroke", "travel"].map((k) => gl.getAttribLocation(lines.p, k));
  const buffers: WebGLBuffer[] = [];
  function buffer(data: Float32Array) {
    const v = gl.createBuffer();
    if (!v) throw Error("Cannot allocate WebXR geometry.");
    buffers.push(v);
    gl.bindBuffer(gl.ARRAY_BUFFER, v);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return { v, n: data.length / strokeStride };
  }
  const initial = overlayGeometry(spec);
  let { priority, truncated, retained, pick } = initial;
  const ground = xrGround(gl, spec);
  if (!initial.geometry.length && !ground)
    throw Error("Select a visible line, pin or overlay before starting spatial AR.");
  const overlay = buffer(initial.geometry),
    marker = buffer(target("#ffffff", false, spec.tabletop));
  const flags = ["#ffc044", "#45ecf5"].map((c) => buffer(target(c, true, false)));
  function makeGuide() {
    const sign = program(gl, signVertex, signFragment);
    const strip = buffer(new Float32Array([0, 0, 0, 1, 1, 0, 1, 1]));
    const uv = gl.getAttribLocation(sign.p, "uv");
    const bounds = gl.getUniformLocation(sign.p, "bounds");
    function panelTexture() {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      const label = texture(gl);
      if (!ctx) throw Error("Cannot show headset alignment guidance.");
      let last = "";
      let lastMenu: Menu | undefined;
      function show(panel: HeadsetPanel | undefined, view: Eye, menu?: Menu, message = "", hint?: string) {
        if (!ctx || !panel) return;
        gl.useProgram(sign.p);
        gl.bindTexture(gl.TEXTURE_2D, label);
        const { width, height, hover, dragging } = panel;
        gl.uniform4f(bounds, width, height, height / 2, panelDepth);
        const stamp = dragging ? "drag-" + dragging : [width, height, message, hint, hover].join("|");
        if (stamp !== last || menu !== lastMenu) {
          last = stamp;
          lastMenu = menu;
          // Stretch the cached texture during a drag. Redraw at the new aspect
          // ratio on release so type and symbols retain their proportions.
          if (canvas.width !== Math.round(width * 1000)) canvas.width = Math.round(width * 1000);
          if (canvas.height !== Math.round(height * 1000)) canvas.height = Math.round(height * 1000);
          paintPanel(ctx, panel, menu, message, hint);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
        }
        gl.uniformMatrix4fv(sign.eye, false, view.transform.inverse.matrix);
        gl.uniformMatrix4fv(sign.projection, false, view.projectionMatrix);
        gl.uniformMatrix4fv(sign.model, false, panel.pose);
        gl.bindBuffer(gl.ARRAY_BUFFER, strip.v);
        gl.enableVertexAttribArray(uv);
        gl.vertexAttribPointer(uv, 2, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.disableVertexAttribArray(uv);
      }
      return { show, label };
    }
    const main = panelTexture();
    const legend = panelTexture();
    return {
      show(state: DrawState, view: Eye) {
        // Menu text is fixed until the page changes. Updating a table's
        // distance or heading behind it should not re-upload the texture.
        if (state.menu) main.show(state.panel, view, state.menu);
        else main.show(state.panel, view, undefined, state.message, state.hint);
        legend.show(state.panel?.legend, view, state.legend);
      },
      destroy() {
        gl.deleteTexture(main.label);
        gl.deleteTexture(legend.label);
        gl.deleteProgram(sign.p);
      },
    };
  }
  const guide = dom ? undefined : makeGuide();
  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  function clear(surface: Surface, backdrop: Backdrop = "Room") {
    gl.bindFramebuffer(gl.FRAMEBUFFER, surface.framebuffer);
    if (spec.tabletop && backdrop === "Black") gl.clearColor(0, 0, 0, 1);
    else if (spec.tabletop && backdrop === "Pine") gl.clearColor(0.04, 0.16, 0.14, 1);
    else gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  }
  function stroke(data: ReturnType<typeof buffer>, model: Float32Array, top = 0) {
    gl.bindBuffer(gl.ARRAY_BUFFER, data.v);
    inputs.forEach((loc, i) => {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, i >= 3 ? 2 : 3, gl.FLOAT, false, strokeStride * 4, i === 4 ? 44 : i * 12);
    });
    gl.uniformMatrix4fv(lines.model, false, model);
    // Allocate keylines first but paint them last so coincident contours stay behind them.
    if (data.n > top) gl.drawArrays(gl.TRIANGLES, top, data.n - top);
    if (top) gl.drawArrays(gl.TRIANGLES, 0, top);
  }
  function draw(surface: Surface, eyes: Eye[], state: DrawState) {
    clear(surface, state.overlay ? state.backdrop : "Room");
    for (const view of eyes) {
      const viewport = surface.getViewport(view);
      if (!viewport) continue;
      gl.viewport(viewport.x, viewport.y, viewport.width, viewport.height);
      if (state.overlay) ground?.draw(state.overlay, view);
      gl.useProgram(lines.p);
      gl.uniform2f(screen, viewport.width, viewport.height);
      gl.uniform1f(phase, state.phase ?? 0);
      gl.uniformMatrix4fv(lines.eye, false, view.transform.inverse.matrix);
      gl.uniformMatrix4fv(lines.projection, false, view.projectionMatrix);
      if (state.overlay) {
        stroke(overlay, state.overlay, priority);
        if (state.feature) {
          // Reuse the exact retained stroke range. A gold outline preserves
          // the original color and symbol inside the highlighted line.
          const { first, count } = state.feature;
          gl.uniform1f(focus, 1);
          gl.drawArrays(gl.TRIANGLES, first, count);
          gl.uniform1f(focus, 0);
          gl.drawArrays(gl.TRIANGLES, first, count);
        }
      }
      state.flags.forEach((p, i) => stroke(flags[i], rotation(p)));
      if (state.hit) stroke(marker, rotation(state.hit));
      for (const loc of inputs) gl.disableVertexAttribArray(loc);
      guide?.show(state, view);
    }
  }
  function destroy() {
    for (const v of buffers) gl.deleteBuffer(v);
    gl.deleteProgram(lines.p);
    ground?.destroy();
    guide?.destroy();
  }
  function setLayers(layers: ARLayer[], focusFlow?: string) {
    const next = overlayGeometry({ ...spec, layers, focusFlow });
    gl.bindBuffer(gl.ARRAY_BUFFER, overlay.v);
    gl.bufferData(gl.ARRAY_BUFFER, next.geometry, gl.STATIC_DRAW);
    overlay.n = next.geometry.length / strokeStride;
    priority = next.priority;
    truncated = next.truncated;
    retained = next.retained;
    pick = next.pick;
  }
  return {
    clear,
    draw,
    destroy,
    setLayers,
    hasTint: Boolean(ground && spec.terrain?.tint && spec.terrain.opacity > 0),
    get pick() {
      return pick;
    },
    get retained() {
      return retained;
    },
    get truncated() {
      return truncated;
    },
  };
}
