import type { liveStudy } from "./live-study.ts";
import type { StudyFrame } from "./study-table.ts";
import type { photoReview } from "./photo-review.ts";
import { axes, clamp, rad, wrap } from "./ar-math.ts";
import { size } from "./ar-render.ts";
import { position, rotation, tableHeading } from "./ar-xr-fit.ts";
import type { Eye, Surface } from "./ar-xr-gl.ts";
import type { PointView } from "./capture-model.ts";
import type { GaussianView } from "./gaussian.ts";
import { gaussianRenderer } from "./gaussian-gl.ts";
import { exploreInput, movePad } from "./explore-input.ts";
import type { ExploreOffset } from "./explore-motion.ts";
import { markRenderer } from "./gaussian-marks-gl.ts";
import type { GaussianMarks } from "./gaussian-marks.ts";
import type { FlowClock } from "./ar-flow.ts";
import { flowVertex, flowFragment } from "./flow-gl.ts";
export type { PointView } from "./capture-model.ts";

type Mode = "table" | "camera";
export interface Orbit {
  focus?: [number, number];
  relief?: number;
  overhead?: boolean;
  // Temporary screen pose for a repaint of this scene only. Never a camera observation.
  offset?: ExploreOffset;
  mode: Mode;
  station: number;
  heading: number;
  pitch: number;
  distance: number;
}

function multiply(a: Float32Array, b: Float32Array, r = new Float32Array(16)) {
  for (let j = 0; j < 16; j += 4)
    for (let i = 0; i < 4; i++)
      r[j + i] = a[i] * b[j] + a[i + 4] * b[j + 1] + a[i + 8] * b[j + 2] + a[i + 12] * b[j + 3];
  return r;
}

function flatCamera(model: PointView, view: Orbit, aspect: number, terrain = false, scene?: GaussianView) {
  const f = 1.76,
    far = 24 * model.span;
  // Keep depth precision as we switch from a garden to a regional survey.
  const near = model.span * (view.mode === "table" ? 0.005 : 0.0001);
  // prettier-ignore
  const projection = new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) / (near - far), -1,
    0, 0, (2 * far * near) / (near - far), 0,
  ]);
  // At a recovered stop, keep the calibrated lens and original camera roll.
  // A screen with a different aspect shows a crop from the same viewpoint.
  let roll = 0;
  if (scene && view.mode === "camera") {
    const station = scene.stations[view.station];
    const [fx, fy, cx, cy, width, height] = station.lens;
    const k = Math.max(aspect / width, 1 / height);
    projection[0] = (2 * k * fx) / aspect;
    projection[5] = 2 * k * fy;
    projection[8] = ((width - 2 * cx) * k) / aspect;
    projection[9] = (2 * cy - height) * k;
    const [x, y, z] = station.forward;
    const base = axes({
      heading: Math.atan2(x, -z) / rad,
      pitch: Math.asin(clamp(y, -1, 1)) / rad,
      roll: 0,
    });
    const [a, b, c] = station.right;
    const dot = (p: number[]) => a * p[0] + b * p[2] + c * p[1];
    // Explore strafes in the scene XZ plane. Level the screen in that same
    // local frame even when a source camera rolled sideways or upside down.
    if (!view.offset) roll = Math.atan2(-dot(base.up), dot(base.right)) / rad;
  }
  // Reuse Field AR's camera convention, swapping planner south/up to up/south.
  const { forward, up, right } = axes({ ...view, roll });
  // prettier-ignore
  const orientation = new Float32Array([
    right[0], up[0], -forward[0], 0,
    right[2], up[2], -forward[2], 0,
    right[1], up[1], -forward[1], 0,
    0, 0, 0, 1,
  ]);
  // A relief table occupies more of the near half of a perspective
  // frustum. Shift the screen framing, never the model or XR eye pose.
  if (terrain && view.mode === "table")
    projection[9] = -0.29 * Math.cos(view.pitch * rad) * Math.min(1, aspect);
  const d = view.distance / Math.min(1, aspect);
  const [x, y, z] =
    view.mode === "camera"
      ? model.stations[view.station].eye
      : [-d * forward[0], -d * forward[2], -d * forward[1]];
  const [dx, dy, dz] = view.offset ?? [0, 0, 0];
  return {
    clip: multiply(projection, multiply(orientation, rotation([-x - dx, -y - dy, -z - dz]))),
    f,
  };
}

interface ComparisonFlow {
  vertices: Float32Array;
  spacing: number;
  clock: FlowClock;
}
interface CaptureRenderer {
  destroy(): void;
  clearMarks?(): void;
  clear(target: WebGLFramebuffer | null, transparent: boolean): void;
  draw(clip: Float32Array, x: number, y: number, width: number, height: number, focal: number): void;
}

/** One static GPU upload, shared by orbit, recovered cameras and stereo.
 * Soft edges reduce shimmer. The depth test still separates individual returns. */
function renderer(
  gl: WebGLRenderingContext,
  model: PointView | GaussianView,
  flow?: ComparisonFlow,
  isTable?: () => boolean,
  marks?: GaussianMarks,
  tableCenter?: [number, number, number],
): CaptureRenderer {
  const programs: WebGLProgram[] = [],
    buffers: WebGLBuffer[] = [];
  let symbols: ReturnType<typeof markRenderer> | undefined;
  function clearMarks() {
    symbols?.destroy();
    symbols = undefined;
  }
  function destroy() {
    clearMarks();
    gl.useProgram(null);
    for (const buffer of buffers) gl.deleteBuffer(buffer);
    for (const program of programs) gl.deleteProgram(program);
  }
  function upload(data: Uint8Array | Float32Array) {
    const buffer = gl.createBuffer();
    if (!buffer) throw Error();
    buffers.push(buffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return buffer;
  }
  function compile(vertex: string, fragment: string, attributes: string[]) {
    const program = gl.createProgram();
    if (!program) throw Error();
    programs.push(program);
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw Error();
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    attributes.forEach((name, i) => gl.bindAttribLocation(program, i, name));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error();
    return program;
  }
  function overlay({ vertices, spacing, clock }: ComparisonFlow) {
    const define = "#define TABLETOP\n";
    const program = compile(define + flowVertex, define + flowFragment, ["aStart", "aEnd", "aShape"]);
    const buffer = upload(vertices);
    const u = (name: string) => gl.getUniformLocation(program, name);
    const camera = u("uCamera"),
      pixel = u("uPixel"),
      time = u("uTime"),
      outline = u("uOutline");
    gl.useProgram(program);
    gl.uniform1f(u("uExaggeration"), 1);
    gl.uniform1f(u("uSpacing"), spacing);
    let phase = 0;
    return {
      tick() {
        phase = clock.tick(performance.now());
      },
      draw(transform: Float32Array, w: number, h: number) {
        // A visual comparison, not a surface reconstructed from points.
        // Keep the survey overlay legible through the local point cloud.
        gl.disable(gl.DEPTH_TEST);
        gl.useProgram(program);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 44, 0);
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 44, 16);
        gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 44, 32);
        gl.uniformMatrix4fv(camera, false, transform);
        const scale = clamp(h / 570, 0.82, 2);
        gl.uniform2f(pixel, (2 * scale) / w, (2 * scale) / h);
        gl.uniform1f(time, phase);
        for (let pass = 1; pass >= 0; pass--) {
          gl.uniform1i(outline, pass);
          gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 11);
        }
        gl.disableVertexAttribArray(2);
        gl.enable(gl.DEPTH_TEST);
      },
    };
  }
  try {
    if ("gaussian" in model && marks) symbols = markRenderer(gl, marks, compile);
    if ("gaussian" in model && "drawArraysInstanced" in gl && isTable) {
      const gpu = gl as WebGL2RenderingContext;
      const water = flow && overlay(flow);
      const splats = gaussianRenderer(gpu, model, isTable, tableCenter);
      if (!water && !symbols) return splats;
      // Keep the instanced integer attribute on the scene VAO. The moving
      // overlay uses non-instanced floats and a straight alpha blend.
      const lines = water && gpu.createVertexArray();
      if (water && !lines) {
        splats.destroy();
        throw Error();
      }
      return {
        clearMarks,
        destroy() {
          if (lines) gpu.deleteVertexArray(lines);
          splats.destroy();
          destroy();
        },
        clear(target: WebGLFramebuffer | null, transparent: boolean) {
          water?.tick();
          splats.clear(target, transparent);
        },
        draw(transform: Float32Array, x: number, y: number, w: number, h: number) {
          splats.draw(transform, x, y, w, h);
          if (water && lines) {
            gpu.bindVertexArray(lines);
            gpu.enableVertexAttribArray(0);
            gpu.enableVertexAttribArray(1);
            gpu.blendFuncSeparate(gpu.SRC_ALPHA, gpu.ONE_MINUS_SRC_ALPHA, gpu.ONE, gpu.ONE_MINUS_SRC_ALPHA);
            water.draw(transform, w, h);
            gpu.bindVertexArray(null);
          }
          symbols?.draw(transform, w, h);
        },
      };
    }
    const vertex = `
      attribute vec3 position, color;
      uniform mat4 clip;
      uniform float diameter;
      varying mediump vec3 tint;
      varying mediump float side;
      void main() {
        gl_Position = clip * vec4(position,1.);
        side = clamp(diameter / max(1.e-10, gl_Position.w), 1.6, 16.);
        gl_PointSize = side;
        tint = color;
      }`;
    const fragment = `
      precision mediump float;
      varying vec3 tint;
      varying float side;
      void main() {
        float edge = (0.5 - length(gl_PointCoord - 0.5)) * side;
        if (edge <= 0.) discard;
        gl_FragColor = vec4(tint, smoothstep(0., 0.65, edge));
      }`;
    const program = compile(vertex, fragment, ["position", "color"]);
    const buffer = upload(model.bytes);
    const water = flow && overlay(flow);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (gl.getError() !== gl.NO_ERROR) throw Error();
    const clip = gl.getUniformLocation(program, "clip"),
      diameter = gl.getUniformLocation(program, "diameter");
    const footprint = (2.15 * model.span) / Math.sqrt(model.count);
    return {
      destroy,
      clearMarks,
      clear(target: WebGLFramebuffer | null, transparent: boolean) {
        water?.tick();
        gl.bindFramebuffer(gl.FRAMEBUFFER, target);
        if (transparent) gl.clearColor(0, 0, 0, 0);
        else gl.clearColor(0.06, 0.17, 0.2, 1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      },
      draw(transform: Float32Array, x: number, y: number, w: number, h: number, focal: number) {
        gl.viewport(x, y, w, h);
        gl.useProgram(program);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
        gl.vertexAttribPointer(1, 3, gl.UNSIGNED_BYTE, true, 0, 12 * model.count);
        gl.uniformMatrix4fv(clip, false, transform);
        gl.uniform1f(diameter, footprint * focal);
        gl.drawArrays(gl.POINTS, 0, model.count);
        water?.draw(transform, w, h);
        symbols?.draw(transform, w, h);
      },
    };
  } catch {
    destroy();
    throw Error("Could not draw the 3D view. Try another WebGL browser.");
  }
}

type Experience = "immersive-ar" | "immersive-vr";
interface Frame {
  getViewerPose(space: EventTarget): {
    emulatedPosition?: boolean;
    transform: { matrix: Float32Array };
    views: Eye[];
  } | null;
}
interface Session extends EventTarget {
  visibilityState: string;
  environmentBlendMode?: string;
  requestReferenceSpace(kind: "local"): Promise<EventTarget>;
  updateRenderState(state: { baseLayer: Surface; depthNear: number; depthFar: number }): void;
  requestAnimationFrame(callback: (time: number, frame: Frame) => void): number;
  end(): Promise<void>;
}
interface XRHost {
  navigator: {
    xr?: {
      isSessionSupported(mode: Experience): Promise<boolean>;
      requestSession(mode: Experience): Promise<Session>;
    };
  };
  XRWebGLLayer?: new (session: Session, gl: WebGLRenderingContext, init: { alpha: boolean }) => Surface;
}

/** The miniature is fixed relative to the room. Full-scale VR starts from
 * an explicit viewpoint with an upright horizon and preserves head motion. */
export function roomPlacement(viewer: Float32Array, model: PointView, view: Orbit) {
  const heading = tableHeading(viewer);
  if (!heading) return;
  const [cos, sin] = heading;
  const turn = Math.atan2(sin, cos) - view.heading * rad;
  const origin = position(viewer);
  const miniature = view.mode === "table";
  if (miniature) {
    origin[0] += 1.35 * sin;
    origin[1] -= 0.4;
    origin[2] -= 1.35 * cos;
  }
  const placement = rotation(origin, Math.cos(turn), Math.sin(turn));
  const scale = miniature ? 1.1 / model.span : 1;
  for (let i = 0; i < 12; i++) placement[i] *= scale;
  const [x, y, z] = miniature ? [0, 0, 0] : model.stations[view.station].eye;
  return { matrix: multiply(placement, rotation([-x, -y, -z])), scale };
}

export interface TableLayer {
  renderer(gl: WebGLRenderingContext): ReturnType<typeof renderer>;
  playing(): boolean;
  pick(clip: Float32Array, x: number, y: number, w: number, h: number): void;
  step?(index: number): void;
}
export function mountCaptureView(
  host: HTMLElement,
  model: PointView | GaussianView,
  options?: {
    study?: boolean;
    live?: { controls: ReturnType<typeof liveStudy>; frame: StudyFrame };
    pose?: Orbit;
    layer?: TableLayer;
    flow?: ComparisonFlow;
    marks?: GaussianMarks;
    inspection?: ReturnType<typeof photoReview>;
    onStation?: (index: number | undefined) => void;
    recovered?: boolean;
  },
) {
  const layer = options?.layer;
  const scene = "gaussian" in model ? model : undefined;
  let marks = scene ? options?.marks : undefined;
  // Keep only one reference for context restoration. Revocation drops it
  // even if the browser temporarily loses the WebGL context.
  if (options?.marks) options = { ...options, marks: undefined };
  const inspection = scene ? options?.inspection : undefined;
  const station = options?.study && !options.recovered ? "viewpoint" : "camera";
  const root = document.createElement("div");
  root.className = "capture-view";
  root.innerHTML = `
    <div class="capture-toolbar" role="group" aria-label="View mode">
      <button type="button" data-view="table">Tabletop</button>
      ${scene ? '<button type="button" data-view="overhead">Overhead</button>' : ""}
      <button type="button" data-view="camera">${scene ? "Cameras" : "First person"}</button>
      <button type="button" data-view="reset" aria-label="Reset view" title="Reset view (Home)">↺</button>
      ${scene ? '<button type="button" data-view="return" title="Return to camera (Home)"></button><span class="explore-label" role="status">Generated view</span>' : ""}
    </div>
    <div class="capture-window">
      <canvas tabindex="0" aria-label="3D points. Use arrows to turn, plus and minus to zoom, Home to reset."></canvas>
      <span class="capture-bearing"></span>
      <div class="capture-note" role="status"></div>
    </div>
    <div class="capture-toolbar">
      <div class="capture-step">
        <button type="button" data-view="minus" aria-label="Zoom out">−</button>
        <button type="button" data-view="plus" aria-label="Zoom in">+</button>
      </div>
      <div class="capture-step" hidden>
        <button type="button" data-view="prev" aria-label="Previous ${station}">‹</button>
        <span class="capture-station" aria-live="polite"></span>
        <button type="button" data-view="next" aria-label="Next ${station}">›</button>
      </div>
      ${scene ? '<button type="button" data-view="explore">Explore</button>' + movePad : ""}
      <div class="capture-xr">
        <button type="button" data-view="ar" hidden>AR table</button>
        <button type="button" data-view="vr" hidden>Enter VR</button>
      </div>
    </div>
    ${scene ? '<input type="range" min="0" step="1" aria-label="Camera position" style="width:calc(100% - 24px);margin:0 12px 8px">' : ""}
    <div class="capture-tip"></div>`;
  host.replaceChildren(root);
  const canvas = root.querySelector("canvas")!;
  const label = root.querySelector<HTMLElement>(".capture-station")!;
  const note = root.querySelector<HTMLElement>(".capture-note")!;
  const hint = root.querySelector<HTMLElement>(".capture-tip")!;
  const bearing = root.querySelector<HTMLElement>(".capture-bearing")!;
  const button = (name: string) => root.querySelector<HTMLButtonElement>(`[data-view="${name}"]`)!;
  const scrub = root.querySelector<HTMLInputElement>('input[type="range"]');
  if (scrub) scrub.max = String(model.stations.length - 1);
  const gl =
    canvas.getContext("webgl2", { alpha: true, antialias: !scene }) ??
    canvas.getContext("webgl", { alpha: true });
  const view: Orbit = {
    mode: "table",
    station: scene?.start ?? (options?.study ? 0 : Math.floor(model.stations.length / 2)),
    heading: 0,
    pitch: 0,
    distance: 0,
  };
  const live = options?.study && !options.recovered && !scene ? options.live : undefined;
  const fit = model.span * (layer ? 1.19 : options?.study ? 1.11 : scene ? 0.9 : 1.21);
  const output = live && {
    canvas,
    orbit: view,
    fit,
    frame: live.frame,
    redraw: screen,
    points: new Float32Array(model.bytes.buffer, model.bytes.byteOffset, model.count * 3),
  };
  const pointers = new Map<number, [number, number]>();
  let tap: [number, number] | undefined;
  let motion: ReturnType<typeof exploreInput> | undefined;
  function cancelLook() {
    pointers.clear();
    tap = undefined;
  }
  let gpu: ReturnType<typeof renderer> | undefined;
  let closed = false,
    arAvailable = false;
  let active: AbortController | undefined;
  let overhead = false,
    centersOnly = false;
  if (scene) {
    root.style.gridTemplateRows = "auto minmax(0, 1fr) auto auto auto";
    canvas.setAttribute("aria-label", "Local Gaussian scene. Use arrows to look around, Home to reset.");
  }

  // Fold the crop center into the final view projection. Keep the original
  // scene, camera stops and room anchor untouched, including between eyes.
  function frameTable(clip: Float32Array) {
    if (output && view.mode === "table" && !active) live!.controls.frame(output, clip);
    const c = inspection?.center;
    if (!c || view.mode !== "table") return;
    for (let i = 0; i < 4; i++) clip[12 + i] -= clip[i] * c[0] + clip[4 + i] * c[1] + clip[8 + i] * c[2];
  }
  let animation = 0;
  function requestDraw() {
    if (!animation && !closed && !active && gpu && !document.hidden)
      animation = requestAnimationFrame(screen);
  }
  function screen() {
    if (animation) cancelAnimationFrame(animation);
    animation = 0;
    if (closed || active || !gpu || !canvas.clientWidth || !canvas.clientHeight) return;
    const ratio = scene
      ? Math.min(window.devicePixelRatio || 1, 2, 1280 / Math.max(canvas.clientWidth, canvas.clientHeight))
      : undefined;
    size(canvas, canvas.clientWidth, canvas.clientHeight, ratio);
    const { width, height } = canvas;
    if (scene && motion && view.offset && !document.hidden)
      view.offset = motion.advance(view.offset, view.heading, view.pitch, scene.stations[view.station].depth);
    if (output && view.mode === "table") live!.controls.prepare(output);
    const { clip, f } = flatCamera(model, view, width / height, !!layer, scene);
    frameTable(clip);
    gpu.clear(null, false);
    gpu.draw(clip, 0, 0, width, height, (f * height) / 2);
    if (!view.offset)
      inspection?.frame(canvas.parentElement!, clip, view.mode === "table" ? undefined : view.station);
    bearing.hidden = !!scene && !centersOnly;
    bearing.textContent = scene ? "Centers only" : wrap(Math.round(view.heading)) + "° grid";
    if (layer?.playing() || options?.flow?.clock.playing) requestDraw();
  }
  function describe() {
    const subject = layer
      ? "Water flow on study terrain. Tap a channel to trace."
      : options?.flow
        ? "Survey runoff overlay on comparison."
        : scene
          ? "Gaussian scene."
          : "3D points.";
    const shared = marks ? " Shared ground marks are visible through the scene." : "";
    const help = view.offset
      ? " Generated view. WASD to move, Q and E to lower and rise. Arrows turn. Home returns to the camera."
      : " Arrows rotate, plus and minus zoom, Home resets.";
    canvas.setAttribute("aria-label", subject + shared + help);
  }
  describe();
  if (layer || options?.flow) document.addEventListener("visibilitychange", screen);
  function controls() {
    const table = view.mode === "table";
    const exploring = !!view.offset;
    if (!table || active) live?.controls.suspend();
    root.classList.toggle("is-exploring", exploring);
    if (scene) {
      button("explore").hidden = table || exploring;
      button("return").textContent = "← Camera " + (view.station + 1);
      button("return").setAttribute("aria-label", "Return to camera " + (view.station + 1));
      if (inspection) inspection.card.hidden = exploring;
      describe();
    }
    button("ar").hidden = !arAvailable || !table;
    button("table").setAttribute("aria-pressed", String(table && !overhead));
    if (scene) button("overhead").setAttribute("aria-pressed", String(overhead));
    button("camera").setAttribute("aria-pressed", String(!table));
    button("minus").parentElement!.hidden = !table;
    label.parentElement!.hidden = table || exploring;
    options?.onStation?.(table || exploring ? undefined : view.station);
    label.textContent =
      (station === "viewpoint" ? "Viewpoint " : "Camera ") +
      (view.station + 1) +
      " / " +
      model.stations.length;
    for (const btn of root.querySelectorAll("button")) btn.disabled = !!active || !gpu;
    button("next").disabled = button("prev").disabled = !!active || !gpu || model.stations.length < 2;
    if (scrub) {
      scrub.hidden = table || exploring || model.stations.length < 2;
      scrub.disabled = !!active || !gpu;
      scrub.value = String(view.station);
      scrub.setAttribute("aria-valuetext", label.textContent);
    }
    if (exploring) {
      hint.textContent = "Drag to look. Hold to move. Gaps may appear.";
      return;
    }
    hint.textContent = table ? "Drag to orbit. Pinch or scroll to zoom." : "Drag to look around.";
    if (table && layer) hint.textContent += " Tap a channel to trace.";
    if (!table && model.stations.length > 1)
      hint.textContent += scene ? " Scrub to change camera." : " Step between " + station + "s.";
    if (scene && table) hint.textContent += " Cropped near the subject. Use Cameras for more detail.";
    if (table && (arAvailable || !button("vr").hidden)) hint.textContent += " Tap or select in XR to turn.";
    if (!table && !button("vr").hidden && model.stations.length > 1)
      hint.textContent += " Select in VR to advance.";
  }
  function leaveExplore() {
    motion?.destroy();
    motion = undefined;
    delete view.offset;
  }
  function returnToCamera() {
    if (!view.offset) return false;
    reset("camera");
    canvas.focus({ preventScroll: true });
    return true;
  }
  function explore(offset: ExploreOffset = [0, 0, 0]) {
    if (!scene || closed || active || motion || view.mode !== "camera") return;
    cancelLook();
    inspection?.clear();
    view.offset = offset;
    motion = exploreInput(root, canvas, requestDraw, cancelLook, returnToCamera);
  }
  function reset(target: Mode, top = false) {
    if (gpu) {
      live?.controls.explore();
      live?.controls.cancel();
    }
    delete view.focus;
    delete view.relief;
    leaveExplore();
    overhead = top;
    view.mode = target;
    const [x, y, z] = model.stations[view.station].forward;
    view.heading = target === "camera" ? Math.atan2(x, -z) / rad : top ? 0 : scene ? -10 : -22;
    view.pitch =
      target === "camera" ? Math.asin(clamp(y, -1, 1)) / rad : top ? -90 : options?.study ? -41 : -30;
    view.distance = fit;
    controls();
    screen();
  }
  function mode(target: Mode) {
    if (closed || active || !gpu) return;
    note.textContent = "";
    reset(target);
  }
  function step(delta: number) {
    view.station = (view.station + delta + model.stations.length) % model.stations.length;
    layer?.step?.(view.station);
    reset("camera");
  }
  function zoom(factor: number) {
    if (view.mode !== "table") return;
    view.distance = clamp(
      view.distance * factor,
      live ? fit / 8 : model.span * 0.25,
      live ? fit * 4 : model.span * 5,
    );
    screen();
    live?.controls.explore();
  }
  function turn(dx: number, dy: number) {
    if (overhead) {
      overhead = false;
      controls();
    }
    view.heading = wrap(view.heading + dx);
    view.pitch = clamp(view.pitch + dy, -89, 89);
    if (motion) requestDraw();
    else screen();
    live?.controls.explore();
  }
  button("table").onclick = () => mode("table");
  button("camera").onclick = () => mode("camera");
  if (scene) {
    button("overhead").onclick = () => reset("table", true);
    button("explore").onclick = () => {
      if (!gpu) return;
      explore();
      controls();
      screen();
      canvas.focus({ preventScroll: true });
    };
    button("return").onclick = returnToCamera;
  }
  if (scrub) scrub.oninput = () => stationView(scrub.valueAsNumber);
  button("reset").onclick = () => reset(view.mode, overhead);
  button("prev").onclick = () => step(-1);
  button("next").onclick = () => step(1);
  button("minus").onclick = () => zoom(1.25);
  button("plus").onclick = () => zoom(0.8);
  canvas.onkeydown = (e) => {
    if (active || e.ctrlKey || e.altKey || e.metaKey) return;
    if (live?.controls.keyboard(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    switch (e.key) {
      case "Home":
        reset(view.mode, overhead);
        break;
      case "ArrowLeft":
        turn(-10, 0);
        break;
      case "ArrowRight":
        turn(10, 0);
        break;
      case "ArrowUp":
        turn(0, 8);
        break;
      case "ArrowDown":
        turn(0, -8);
        break;
      case "=":
      case "+":
        zoom(0.8);
        break;
      case "-":
        zoom(1.25);
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };
  canvas.onwheel = (e) => {
    if (!active && !e.ctrlKey && view.mode === "table") {
      e.preventDefault();
      zoom(Math.exp(clamp(e.deltaY * 0.001, -0.5, 0.5)));
    }
  };
  canvas.onpointerup = (e) => {
    if (!gpu || !tap || active || motion || !pointers.has(e.pointerId)) return;
    if (inspection) {
      const b = canvas.getBoundingClientRect();
      if (Math.hypot(e.clientX - tap[0], e.clientY - tap[1]) < 5)
        inspection.selectAt(e.clientX - b.left, e.clientY - b.top, b.width, b.height);
      tap = undefined;
      return;
    }
    if (live?.controls.pointer(e, false)) {
      tap = undefined;
      return;
    }
    if (!layer || view.mode !== "table") return;
    tap = undefined;
    const { left, top, width, height } = canvas.getBoundingClientRect();
    const { clip } = flatCamera(model, view, width / height, !!layer);
    frameTable(clip);
    layer.pick(clip, e.clientX - left, e.clientY - top, width, height);
  };
  canvas.onpointerdown = (e) => {
    if (active || e.button !== 0 || pointers.size >= 2) return;
    if (pointers.size) live?.controls.cancel();
    tap =
      (layer || live?.controls.armed() || (inspection && !motion)) && pointers.size === 0
        ? [e.clientX, e.clientY]
        : undefined;
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
  };
  canvas.onlostpointercapture = (e) => pointers.delete(e.pointerId);
  canvas.onpointercancel = () => {
    live?.controls.cancel();
    cancelLook();
    motion?.stop();
  };
  canvas.onpointermove = (e) => {
    const old = pointers.get(e.pointerId);
    if (active || !old) return;
    if (live?.controls.pointer(e, true)) return;
    if (tap) {
      if (Math.hypot(tap[0] - e.clientX, tap[1] - e.clientY) < 5) return;
      tap = undefined;
    }
    const other = [...pointers].find(([id]) => id !== e.pointerId)?.[1];
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (other) {
      const gap = (x: number, y: number) => Math.max(1, Math.hypot(x - other[0], y - other[1]));
      zoom(gap(...old) / gap(e.clientX, e.clientY));
    } else turn((old[0] - e.clientX) * 0.33, (e.clientY - old[1]) * 0.33);
  };

  const {
    navigator: { xr },
    XRWebGLLayer,
  } = globalThis as unknown as XRHost;
  async function launch(kind: Experience) {
    if (!xr || !XRWebGLLayer || !gpu || !gl || closed || active || view.offset) return;
    const ar = kind === "immersive-ar";
    const task = (active = new AbortController());
    const { signal } = task;
    pointers.clear();
    note.textContent = ar ? "Starting AR…" : "Starting VR…";
    controls();
    let anchor: ReturnType<typeof roomPlacement>;
    function finish(error = "") {
      if (active !== task) return;
      active = undefined;
      task.abort();
      if (!closed) {
        note.textContent = error;
        controls();
        screen();
      }
    }
    const failed = () => finish("Could not start the immersive view. Use the screen controls.");
    const untrack = () => {
      anchor = undefined;
    };
    try {
      const current = await xr.requestSession(kind);
      if (signal.aborted) {
        await current.end();
        return;
      }
      let ended = false;
      current.addEventListener(
        "end",
        () => {
          ended = true;
          finish();
        },
        { signal },
      );
      signal.addEventListener(
        "abort",
        () => {
          if (!ended) void Promise.resolve(current.end()).catch(() => {});
        },
        { once: true },
      );
      if (ar && current.environmentBlendMode === "opaque") throw Error();
      await (gl as WebGLRenderingContext & { makeXRCompatible?: () => Promise<void> }).makeXRCompatible?.();
      if (signal.aborted) return;
      const space = await current.requestReferenceSpace("local");
      if (signal.aborted) return;
      if (ar && view.mode !== "table") reset("table");
      note.textContent = "Use system controls to exit.";
      const layer = new XRWebGLLayer(current, gl, { alpha: true });
      const table = view.mode === "table";
      current.updateRenderState({
        baseLayer: layer,
        depthNear: table ? 0.03 : Math.max(0.03, model.span * 0.0001),
        depthFar: table ? 25 : Math.max(25, model.span * 10),
      });
      const eyeModel = new Float32Array(16),
        clip = new Float32Array(16);
      space.addEventListener("reset", untrack, { signal });
      current.addEventListener("visibilitychange", untrack, { signal });
      current.addEventListener(
        "select",
        () => {
          if (!anchor || current.visibilityState !== "visible") return;
          if (view.mode === "camera") {
            if (model.stations.length < 2) return;
            step(1);
            untrack();
          } else {
            // Rotate about the existing centre, even after the wearer moves.
            turn(22.5, 0);
            const stepAngle = -22.5 * rad;
            anchor.matrix = multiply(
              anchor.matrix,
              rotation([0, 0, 0], Math.cos(stepAngle), Math.sin(stepAngle)),
            );
          }
        },
        { signal },
      );
      function tick(_: number, frame: Frame) {
        if (signal.aborted || !gpu) return;
        try {
          current.requestAnimationFrame(tick);
          gpu.clear(layer.framebuffer, ar);
          const pose = frame.getViewerPose(space);
          if (
            !pose ||
            pose.emulatedPosition ||
            current.visibilityState !== "visible" ||
            !pose.transform.matrix.every(Number.isFinite)
          )
            return untrack();
          anchor ??= roomPlacement(pose.transform.matrix, model, view);
          if (!anchor) return;
          for (const eye of pose.views) {
            const r = layer.getViewport(eye);
            if (!r) continue;
            const projection = eye.projectionMatrix;
            multiply(eye.transform.inverse.matrix, anchor.matrix, eyeModel);
            multiply(projection, eyeModel, clip);
            frameTable(clip);
            gpu.draw(clip, r.x, r.y, r.width, r.height, anchor.scale * r.height * projection[5] * 0.5);
          }
        } catch {
          failed();
        }
      }
      current.requestAnimationFrame(tick);
    } catch {
      if (!signal.aborted) failed();
    }
  }
  async function enable(name: string, kind: Experience) {
    if (!globalThis.isSecureContext || !xr || !XRWebGLLayer) return;
    const b = button(name);
    b.onclick = () => launch(kind);
    try {
      if ((await xr.isSessionSupported(kind)) && !closed) {
        if (name === "ar") arAvailable = true;
        b.hidden = false;
        controls();
      }
    } catch {
      /* Keep the local controls usable if detection is denied. */
    }
  }
  function setup() {
    if (closed) return;
    try {
      if (!gl) throw Error();
      centersOnly = !!scene && !("drawArraysInstanced" in gl);
      gpu = layer
        ? layer.renderer(gl)
        : renderer(gl, model, options?.flow, () => view.mode === "table", marks, inspection?.center);
      note.textContent = "";
    } catch {
      live?.controls.suspend();
      note.textContent = "3D is unavailable. Enable WebGL or try another browser.";
    }
    controls();
    screen();
  }
  canvas.addEventListener("webglcontextlost", (e) => {
    if (closed) return;
    e.preventDefault();
    gpu = undefined;
    live?.controls.suspend();
    active?.abort();
    active = undefined;
    if (view.offset) reset("camera");
    else controls();
    cancelLook();
    inspection?.clear();
    note.textContent = "3D paused. Reopen the view if it does not recover.";
  });
  canvas.addEventListener("webglcontextrestored", setup);
  const observer = new ResizeObserver(screen);
  observer.observe(canvas);
  if (options?.pose && model.stations[options.pose.station]) {
    // A surface repaint at this extent keeps its view. Never restore a room pose.
    Object.assign(view, options.pose);
    overhead = !!scene && !!options.pose.overhead;
    if (view.offset) explore(view.offset);
  } else reset(scene ? "camera" : "table");
  setup();
  enable("ar", "immersive-ar");
  enable("vr", "immersive-vr");
  function destroy() {
    if (closed) return;
    closed = true;
    leaveExplore();
    if (animation) cancelAnimationFrame(animation);
    if (layer || options?.flow) document.removeEventListener("visibilitychange", screen);
    active?.abort();
    observer.disconnect();
    inspection?.clear();
    marks = undefined;
    gpu?.destroy();
    gpu = undefined;
    // Surface changes replace the canvas. Release its context now to avoid
    // evicting the planner's live map or field context before the next GC.
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    root.remove();
  }
  function stationView(index: number, lookAt?: [number, number, number]) {
    if (active || closed || !model.stations[index]) return;
    leaveExplore();
    view.station = index;
    if (lookAt && scene && gpu) {
      // Turn in place. This never changes the camera's eye or stored lens.
      const eye = scene.stations[index].eye;
      const [x, y, z] = lookAt.map((n, i) => n - eye[i]);
      if (Math.hypot(x, y, z) > 1e-8) {
        view.mode = "camera";
        overhead = false;
        view.heading = Math.atan2(x, -z) / rad;
        view.pitch = Math.atan2(y, Math.hypot(x, z)) / rad;
        note.textContent = "";
        controls();
        screen();
        return;
      }
    }
    mode("camera");
  }
  return {
    mode,
    returnToCamera,
    stationView,
    screen,
    destroy,
    clearMarks() {
      if (!marks || closed) return;
      marks = undefined;
      gpu?.clearMarks?.();
      describe();
      screen();
    },
    pose: (): Orbit => ({ ...view, overhead }),
  };
}
