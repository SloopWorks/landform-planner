import type { FlowNetwork } from "./flow-network.ts";
import type { Bind, Compile } from "./scene.ts";
import type { XY } from "./types.ts";

export type FlowFrame = { network: FlowNetwork; playing: boolean; speed: number; spacing: number };

type Emit = (a: number[], b: number[], startFt: number, endFt: number) => void;
type Drape = (a: XY, b: XY, emit: Emit) => number;

const corners = [
  [0, -1],
  [0, 1],
  [1, -1],
  [0, 1],
  [1, 1],
  [1, -1],
];
const stride = 11;

/** Each quad follows one ground triangle. Carry distance to the outlet through
 * mesh splits, clipped edges and missing-data holes to keep junctions in phase. */
export function flowVertices(network: FlowNetwork, drape: Drape): Float32Array {
  let vertices = new Float32Array(128 * corners.length * stride);
  let i = 0;
  for (const path of network.paths) {
    let distance = path.start;
    const emit: Emit = (a, b, start, end) => {
      if (i + corners.length * stride > vertices.length) {
        const larger = new Float32Array(2 * vertices.length);
        larger.set(vertices);
        vertices = larger;
      }
      for (const [tip, side] of corners) {
        vertices[i++] = a[0];
        vertices[i++] = a[1];
        vertices[i++] = a[2];
        vertices[i++] = distance + start;
        vertices[i++] = b[0];
        vertices[i++] = b[1];
        vertices[i++] = b[2];
        vertices[i++] = distance + end;
        vertices[i++] = tip;
        vertices[i++] = side;
        // Negative codes keep the partial flag in the existing vertex layout.
        vertices[i++] = path.partial ? -1 - path.width : path.width;
      }
    };
    for (let j = 1; j < path.points.length; j++) {
      distance += drape(path.points[j - 1], path.points[j], emit);
    }
  }
  return vertices.subarray(0, i);
}

export const flowVertex = `
  attribute vec4 aStart;
  attribute vec4 aEnd;
  attribute vec3 aShape;
  uniform mat4 uCamera;
  uniform float uExaggeration;
  uniform vec2 uPixel;
  uniform float uDepth;
  uniform float uSpacing;
  varying highp vec4 vStroke;
  varying highp vec2 vPhase;
  varying highp float vPartial;
  #ifdef TABLETOP
  uniform bool uFocus;
  #endif

  vec4 project(vec3 p) {
    return uCamera * vec4(p.x, p.y*uExaggeration, p.z, 1.0);
  }

  void main() {
    vec4 a = project(aStart.xyz);
    vec4 b = project(aEnd.xyz);
    vec2 station = vec2(aStart.w, aEnd.w);
    #ifdef TABLETOP
    // Clip before expansion at eye level. Otherwise one endpoint behind
    // the wearer can flip a ribbon across the viewport or hide both ends.
    float nearA = a.z+a.w, nearB = b.z+b.w;
    if (nearA < 0. && nearB >= 0.) {
      float t = nearA/(nearA-nearB);
      a = mix(a,b,t);
      station.x = mix(station.x,station.y,t);
    } else if (nearB < 0. && nearA >= 0.) {
      float t = nearB/(nearB-nearA);
      b = mix(b,a,t);
      station.y = mix(station.y,station.x,t);
    }
    #endif
    // The main atlas is orthographic (w=1). The table and eye cameras
    // need screen widths after perspective division, also at grazing angles.
    if (a.w <= .0001 || b.w <= .0001) {
      gl_Position = vec4(0.,0.,2.,1.);
      return;
    }
    vec2 line = (b.xy/b.w - a.xy/a.w) / uPixel;
    float len = max(length(line), .0001);
    vec2 axis = line / len;
    vec2 normal = vec2(-axis.y, axis.x);
    // A narrow canvas has less room to separate nearby tributaries at fit.
    float wide = smoothstep(480., 840., 2. / uPixel.x);
    vPartial = float(aShape.z < 0.);
    float weight = vPartial > .5 ? -1.-aShape.z : aShape.z;
    float radius = mix(1.05 + .35*wide, 1.85 + .75*wide, weight);
    #ifdef TABLETOP
    radius *= uFocus ? 2.05 : 1.24;
    #endif
    float margin = radius + 1.5;
    float cap = (2.0*aShape.x - 1.0) * margin;
    float side = aShape.y * margin;
    vec4 tip = mix(a, b, aShape.x);
    tip.xy += (axis*cap + normal*side) * uPixel * tip.w;
    // Bias the screen-space edges against the ground at grazing camera angles.
    #ifdef TABLETOP
    tip.z -= uDepth + tip.w*.000014;
    #else
    tip.z -= .00004 + (radius + 1.) * uDepth;
    #endif
    gl_Position = tip;
    vStroke = vec4(aShape.x*len + cap, side, len, radius);
    // Wrap in the high precision vertex stage before interpolating on older GPUs.
    float phase = fract(station.x / uSpacing);
    vPhase = vec2(phase, phase + (station.y - station.x) / uSpacing);
  }
`;

export const flowFragment = `
  precision highp float;
  varying highp vec4 vStroke;
  varying highp vec2 vPhase;
  varying highp float vPartial;
  #ifdef TABLETOP
  uniform bool uFocus;
  #endif
  uniform float uTime;
  uniform bool uOutline;

  void main() {
    float x = vStroke.x, y = abs(vStroke.y), len = vStroke.z, radius = vStroke.w;
    float axial = max(0.0, max(-x, x-len));
    float edge = length(vec2(axial, y)) - radius;
    // Draw all banks before any water. The round caps then join without
    // producing dark seams at sharp bends or between short grid steps.
    if (uOutline) {
      float ink = 1.0 - smoothstep(.55, 1.4, edge);
      gl_FragColor = vec4(.015, .13, .235, ink);
      return;
    }
    if (edge > .8) discard;
    float side = y / radius;
    // Continue motion through overlapping caps on short grid steps, but
    // limit extrapolation on segments nearly parallel to the view axis.
    float center = clamp(x, 0., len);
    float along = mix(vPhase.x, vPhase.y, center/len)
                + (x-center)*min(.03, (vPhase.y-vPhase.x)/len);
    // Negative outlet distances increase downstream. The center of each
    // white crest leads the flanks, leaving a tapered turquoise wake.
    float wake = fract(uTime - along + .15) - .15;
    float front = wake + .025 - .095 * side;
    float bow = smoothstep(-.024,.004,front) * (1. - smoothstep(.05,.09,front));
    float plume = (1. - smoothstep(.02,.45,side)) * smoothstep(-.01,.035,wake)
                * (1. - smoothstep(.07,.21,wake));
    float tail = smoothstep(-.05,.032,front) * (1. - smoothstep(.08,.42,wake + .19*side));
    float streak = (1. - smoothstep(0.,.48,side)) * (.5 + .5*cos(12.566* (wake - .06)));
    // A uniform body keeps adjacent short caps from painting scalloped
    // highlights. Widen only the tips slightly so direction reads at phone fit.
    float crest = max(bow, plume);
    vec3 color = mix(vec3(.01,.635,.96), vec3(.04,.95,1.), max(tail, .32*streak));
    if (vPartial > .5) color = mix(vec3(.37,.72,1.), vec3(.68,.9,1.), tail);
    #ifdef TABLETOP
    if (uFocus) color = mix(vec3(.97,.54,.09), vec3(1.,.88,.32), max(tail, .4*streak));
    #endif
    color = mix(color, vec3(.98,1.,1.), crest);
    gl_FragColor = vec4(color, 1. - smoothstep(-.43,.43,edge - .35*crest));
  }
`;

// The terrain context preserves its depth buffer. Reuse the rendered color
// too while only water moves, so idle ticks skip terrain, aerials and objects.
const quadVertex = `
  attribute vec2 aPoint;
  varying highp vec2 vUV;
  void main() {
    gl_Position = vec4(aPoint, 0., 1.);
    vUV = aPoint * .5 + .5;
  }
`;
const quadFragment = `
  precision highp float;
  varying highp vec2 vUV;
  uniform sampler2D uBase;
  void main() { gl_FragColor = texture2D(uBase, vUV); }
`;

export function createFlowRenderer(gl: WebGLRenderingContext, compile: Compile, bind: Bind) {
  const high = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)?.precision;
  const source = (s: string) => (high ? s : s.replaceAll("highp", "mediump"));
  const water = compile(
    gl,
    source(flowVertex),
    source(flowFragment),
    [
      ["aStart", 4, 0],
      ["aEnd", 4, 4],
      ["aShape", 3, 8],
    ],
    ["uCamera", "uExaggeration", "uPixel", "uDepth", "uSpacing", "uTime", "uOutline"],
  );
  const backdrop = compile(gl, source(quadVertex), source(quadFragment), [["aPoint", 2, 0]], ["uBase"]);
  const lines = gl.createBuffer();
  const screen = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, screen);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  let cache: WebGLTexture | null = null;
  let width = 0,
    height = 0;
  let count = 0;
  let lastMesh: object | undefined;
  let lastNetwork: FlowNetwork | undefined;

  function releaseCache() {
    if (!cache) return;
    gl.deleteTexture(cache);
    cache = null;
    width = height = 0;
  }

  return {
    releaseCache,
    update(mesh: object, network: FlowNetwork | undefined, drape: Drape) {
      if (lastMesh !== mesh || lastNetwork !== network) {
        lastMesh = mesh;
        lastNetwork = network;
        const data = network && flowVertices(network, drape);
        gl.bindBuffer(gl.ARRAY_BUFFER, lines);
        if (data?.length) gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        else gl.bufferData(gl.ARRAY_BUFFER, 0, gl.STATIC_DRAW);
        count = (data?.length ?? 0) / stride;
      }
      return count / corners.length;
    },

    capture(enabled: boolean) {
      const w = gl.drawingBufferWidth,
        h = gl.drawingBufferHeight;
      // Limit the extra RGBA backing store to 32 MiB on large displays.
      if (!enabled || w > maxSize || h > maxSize || w * h > 8_388_608) {
        releaseCache();
        return false;
      }
      gl.activeTexture(gl.TEXTURE5);
      if (!cache) {
        cache = gl.createTexture();
        if (!cache) {
          gl.activeTexture(gl.TEXTURE0);
          return false;
        }
        gl.bindTexture(gl.TEXTURE_2D, cache);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      } else gl.bindTexture(gl.TEXTURE_2D, cache);
      if (width !== w || height !== h) {
        gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 0, 0, w, h, 0);
        if (gl.getError() !== gl.NO_ERROR) {
          // Allocation can fail under memory pressure even below MAX_TEXTURE_SIZE.
          releaseCache();
          gl.activeTexture(gl.TEXTURE0);
          return false;
        }
        width = w;
        height = h;
      } else gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, w, h);
      gl.activeTexture(gl.TEXTURE0);
      return true;
    },

    restore() {
      const u = bind(backdrop, screen, 2);
      gl.uniform1i(u.uBase, 5);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
    },

    draw(camera: Float32Array, ex: number, scale: number, depth: number, spacing: number, seconds: number) {
      const u = bind(water, lines, stride);
      gl.uniformMatrix4fv(u.uCamera, false, camera);
      gl.uniform1f(u.uExaggeration, ex);
      gl.uniform2f(u.uPixel, (2 * scale) / gl.drawingBufferWidth, (2 * scale) / gl.drawingBufferHeight);
      gl.uniform1f(u.uDepth, depth);
      gl.uniform1f(u.uSpacing, spacing);
      gl.uniform1f(u.uTime, (seconds * 0.52) % 1);
      gl.uniform1i(u.uOutline, 1);
      gl.drawArrays(gl.TRIANGLES, 0, count);
      gl.uniform1i(u.uOutline, 0);
      gl.drawArrays(gl.TRIANGLES, 0, count);
    },

    destroy() {
      releaseCache();
      gl.deleteProgram(water.handle);
      gl.deleteProgram(backdrop.handle);
      gl.deleteBuffer(lines);
      gl.deleteBuffer(screen);
    },
  };
}
