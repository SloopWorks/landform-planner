import type { Bind, Compile } from "./scene.ts";
import type { GroundwaterScene, WellMarker } from "./types.ts";

interface Mesh {
  span: number;
  drape(x: number, y: number, lift: number): number[] | null;
}
interface Bore extends WellMarker {
  ground: number[];
}

// Only collars anchored to supported terrain can contribute to the
// legend. Scene identity changes with the current study state.
const rendered = new WeakMap<GroundwaterScene, readonly WellMarker[]>();
export const displayedWells = (scene: GroundwaterScene) => rendered.get(scene);
export function wellIntervals(depth: number | null, casing: number | null, water: number | null) {
  const depthFt = positive(depth);
  const within = (v: number | null) =>
    v != null && Number.isFinite(v) && (depthFt == null || v <= depthFt) ? v : null;
  return { depthFt, casingFt: within(positive(casing)), waterFt: within(water) };
}

/** The only interpolated position is the collar on the same triangle as the terrain.
 * Each recorded value can stand alone. Never turn a water level into a bore depth. */
export function anchorWells(mesh: Mesh, wells: WellMarker[]): Bore[] {
  const bores: Bore[] = [];
  for (const well of wells) {
    if (!well.point.every(Number.isFinite)) continue;
    const ground = mesh.drape(...well.point, 0);
    if (!ground?.every(Number.isFinite)) continue;
    bores.push({ ...well, ground, ...wellIntervals(well.depthFt, well.casingFt, well.waterFt) });
  }
  return bores;
}
const positive = (n: number | null) => (n != null && n > 0 && Number.isFinite(n) ? n : null);
const deepest = (b: Bore) => Math.max(b.depthFt ?? 0, b.casingFt ?? 0, b.waterFt ?? 0);

/** Extend the existing orthographic frame only where the projected ends need room.
 * Use the actual well coordinates, not a property-wide slab of maximum depth. */
export function wellFrame(
  bores: Bore[],
  depth: number,
  ex: number,
  center: number,
  radius: number,
  azimuth: number,
  elevation: number,
) {
  const up = Math.cos(elevation);
  const east = Math.sin(elevation) * Math.sin(azimuth);
  const south = Math.sin(elevation) * Math.cos(azimuth);
  let top = radius,
    bottom = -radius,
    reach = 0;
  for (const bore of bores) {
    const [x, y, z] = bore.ground;
    const offset = (y * ex - center) * up - x * east - z * south;
    const high = Math.max(0, -(bore.waterFt ?? 0)) * depth;
    const low = deepest(bore) * depth;
    top = Math.max(top, offset + high * up);
    bottom = Math.min(bottom, offset - low * up);
    reach = Math.max(reach, high, low);
  }
  return { radius: (top - bottom) / 2, shift: (top + bottom) / (2 * up), reach };
}

// The collar follows terrain exaggeration, while a measured interval has its
// own absolute scale in mesh units per foot. Widths are glyphs in CSS pixels.
const vertex = `
  attribute vec4 aBore;
  attribute vec4 aShape;
  attribute vec3 aColor;
  uniform mat4 uCamera;
  uniform vec2 uPixel;
  uniform float uEx;
  uniform float uDepth;
  varying lowp vec3 vColor;
  varying mediump vec2 vCircle;
  void main() {
    gl_Position = uCamera * vec4(aBore.x, aBore.y*uEx-aBore.w*uDepth, aBore.z, 1.0);
    gl_Position.xy += aShape.xy * uPixel;
    vColor = aColor;
    vCircle = aShape.zw;
  }
`;
const fragment = `
  precision mediump float;
  varying lowp vec3 vColor;
  varying mediump vec2 vCircle;
  void main() {
    if (dot(vCircle,vCircle) > 1.0) discard;
    gl_FragColor = vec4(vColor, 1.0);
  }
`;

const navy = [0.04, 0.17, 0.25],
  white = [1, 1, 0.97],
  brass = [1, 0.74, 0.24],
  cyan = [0.16, 0.91, 1];
const stride = 11;
const corners = [
  [-1, 1],
  [1, 1],
  [-1, -1],
  [-1, -1],
  [1, 1],
  [1, -1],
];
export function wellGeometry(bores: Bore[], selected: string | undefined, xray: boolean) {
  const vertices: number[] = [];
  function draw(b: Bore) {
    const active = b.id === selected,
      accent = active ? brass : white;
    const [x, y, z] = b.ground;
    function quad(from: number, to: number, width: number, height: number, color: number[], circle = false) {
      for (const [i, j] of corners)
        vertices.push(
          x,
          y,
          z,
          j > 0 ? from : to,
          i * width,
          j * height,
          circle ? i : 0,
          circle ? j : 0,
          ...color,
        );
    }
    function dot(d: number, r: number, color: number[]) {
      quad(d, d, r, r, color, true);
    }
    if (xray) {
      if (b.depthFt !== null) {
        const d = b.depthFt;
        quad(0, d, active ? 5 : 3.5, 0, accent);
        quad(0, d, active ? 3.5 : 2.25, 0, navy);
        quad(0, d, 1, 0, [0.25, 0.53, 0.67]);
        quad(d, d, 7, 3, accent);
        quad(d, d, 6, 2, navy);
      }
      if (b.casingFt !== null) {
        const d = b.casingFt;
        quad(0, d, 6, 0, navy);
        quad(0, d, 4.5, 0, [0.51, 0.67, 0.73]);
        quad(0, d, 2.5, 0, white);
        quad(d, d, 7, 1.5, navy);
      }
      if (b.waterFt !== null) {
        const d = b.waterFt;
        quad(d, d, 13, 3, navy);
        quad(d, d, 12, 1.5, cyan);
        dot(d, 5.5, navy);
        dot(d, 3.5, cyan);
      }
    }
    dot(0, active ? 9 : 7, white);
    dot(0, active ? 7.5 : 6, navy);
    dot(0, active ? 5 : 3, accent);
  }
  for (const b of bores) if (b.id !== selected) draw(b);
  const focused = bores.find((b) => b.id === selected);
  if (focused) draw(focused);
  return new Float32Array(vertices);
}

interface Hit {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Projected {
  b: Bore;
  x: number;
  y: number;
}
type Tag = "pin" | "depth" | "water" | "casing";

/** Keep exact positions and draw every record. Collapse only labels of nearby
 * collars, letting a tap cycle through even identically located wells. */
export function pinGroups(visible: Projected[], selected?: string) {
  const groups: Projected[][] = [];
  for (const p of visible) {
    const group = groups.find(([first]) => Math.hypot(p.x - first.x, p.y - first.y) < 18);
    if (group) group.push(p);
    else groups.push([p]);
  }
  return groups
    .map((group) => {
      const index = group.findIndex((p) => p.b.id === selected);
      const pin = group[Math.max(index, 0)],
        next = group[(index + 1) % group.length];
      return { pin, next, count: group.length, first: group[0].b.id };
    })
    .sort((a, b) => Number(b.pin.b.id === selected) - Number(a.pin.b.id === selected));
}

function labels(canvas: HTMLCanvasElement) {
  let layer: HTMLElement | undefined;
  const nodes = new Map<string, { label: HTMLElement; line: HTMLElement }>();
  const hits: Hit[] = [];
  function clear() {
    layer?.remove();
    layer = undefined;
    nodes.clear();
    hits.length = 0;
  }
  function update(
    bores: Bore[],
    spec: GroundwaterScene,
    matrix: Float32Array,
    ex: number,
    depth: number,
    width: number,
    height: number,
  ) {
    if (!bores.length) return clear();
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "terrain-review-pins";
      layer.dataset.wellLabels = "";
      layer.setAttribute("role", "group");
      layer.setAttribute("aria-label", "Wells on terrain");
      canvas.after(layer);
    }
    const compact = width < 540 || height < 360;
    const textSize = compact ? 11 : 12,
      h = compact ? 21 : 24;
    const perFoot = (depth * matrix[5] * height) / 2;
    const visible: Projected[] = [];
    const used = new Set<string>();
    const boxes: Hit[] = [];
    hits.length = 0;
    for (const b of bores) {
      const [i, j, k] = b.ground;
      const project = (a: number) =>
        i * matrix[a] + j * ex * matrix[a + 4] + k * matrix[a + 8] + matrix[a + 12];
      const x = ((1 + project(0)) * width) / 2;
      const y = ((1 - project(1)) * height) / 2;
      const low = y + deepest(b) * perFoot;
      const high = y + Math.min(0, b.waterFt ?? 0) * perFoot;
      if (x < 0 || x > width || high > height || low < 0) continue;
      const hit = { id: b.id, x, y: (low + high) / 2, width: 14, height: low - high + 14 };
      boxes.push(hit);
      const shaft = (b.depthFt ?? b.casingFt ?? 0) * perFoot;
      hits.push({ id: b.id, x, y: y + shaft / 2, width: 0, height: shaft });
      if (spec.xray && b.waterFt !== null)
        hits.push({ id: b.id, x, y: y + b.waterFt * perFoot, width: 24, height: 0 });
      visible.push({ b, x, y });
    }
    const unit = (ft: number) =>
      spec.metric ? (ft * 0.3048).toFixed(1) + " m" : Number(ft.toFixed(2)) + " ft";
    function place(p: Projected, tag: Tag, d: number, text: string, next = p, count = 1, key = tag + p.b.id) {
      const { b, x } = p;
      const y = p.y + d * perFoot;
      if (y < 0 || y > height || used.size >= (compact ? 14 : 32)) return;
      const w = Math.max(32, Math.ceil(text.length * textSize * 0.61) + 14);
      const above = -h / 2 - 11,
        side = w / 2 + (tag === "water" ? 16 : 11);
      const offsets = [
        [side, 0],
        [-side, 0],
      ];
      if (tag === "pin") offsets.unshift([0, above]);
      if (tag === "depth") offsets.unshift([0, -above]);
      for (const dy of [above, -above]) offsets.push([side, dy], [-side, dy]);
      if (tag === "pin") offsets.push([0, above - h - 5]);
      for (const dy of [0, above, -above]) offsets.push([side + 24, dy], [-side - 24, dy]);
      for (const [dx, dy] of offsets) {
        const cx = x + dx,
          cy = y + dy;
        if (
          cx < w / 2 + 3 ||
          cx > width - w / 2 - 3 ||
          cy < h / 2 + 3 ||
          cy > height - h / 2 - 3 ||
          boxes.some(
            (r) => Math.abs(cx - r.x) < (r.width + w) / 2 + 3 && Math.abs(cy - r.y) < (r.height + h) / 2 + 3,
          )
        )
          continue;
        const hit = { id: next.b.id, x: cx, y: cy, width: w, height: h };
        boxes.push(hit);
        hits.unshift(hit);
        used.add(key);
        let item = nodes.get(key);
        if (!item) {
          const label = document.createElement(tag === "pin" ? "button" : "div");
          const line = document.createElement("i");
          if (tag === "pin") label.setAttribute("type", "button");
          item = { label, line };
          nodes.set(key, item);
          layer!.append(line, label);
        }
        const { label: node, line } = item;
        node.setAttribute("data-well-" + tag, b.id);
        const length = Math.hypot(dx, dy) - (tag === "pin" ? 8 : 6);
        line.style.cssText = `position:absolute;left:0;top:0;width:${length}px;height:1.5px;background:#103548;
          box-shadow:0 0 0 .7px #fff9;transform-origin:0 50%;transform:translate(${cx}px,${cy}px) rotate(${Math.atan2(-dy, -dx)}rad)`;
        if (node.textContent !== text) node.textContent = text;
        const selected = spec.selected === b.id;
        if (tag === "pin") {
          node.onclick = () => spec.onPick(next.b.id);
          node.setAttribute("aria-pressed", String(selected));
          node.setAttribute(
            "aria-label",
            "Well " +
              b.label +
              ", " +
              (b.depthFt === null ? "depth unknown" : unit(b.depthFt) + " deep") +
              (count > 1 ? ". " + count + " nearby wells. Select " + next.b.label + "." : ""),
          );
        }
        const bg =
          tag === "pin"
            ? selected
              ? "#ffca57"
              : "#fbfdf8"
            : tag === "water"
              ? "#63edff"
              : tag === "casing"
                ? "#d8e8ea"
                : "#103548";
        node.style.cssText = `position:absolute;top:0;left:0;z-index:1;box-sizing:border-box;pointer-events:none;white-space:nowrap;padding:0;min-height:0;
          width:${w}px;height:${h}px;transform:translate(${Math.round(cx - w / 2)}px,${Math.round(cy - h / 2)}px);
          display:grid;place-items:center;font:700 ${textSize}px/1 var(--body,system-ui);font-variant-numeric:tabular-nums;
          background:${bg};color:${tag === "depth" ? "white" : "#0b2f41"};
          border:1.5px solid ${tag === "depth" ? (selected ? "#ffca57" : "#fff") : "#103548"};border-radius:${tag === "pin" ? h : 5}px;
          box-shadow:0 1px 4px #0b223643`;
        return;
      }
    }
    // Give the selected observations first choice of space. A crowded group
    // can lose some labels at this zoom but the underlying points never move.
    const groups = pinGroups(visible, spec.selected);
    for (const { pin, next, count, first } of groups) {
      const { b } = pin;
      place(pin, "pin", 0, b.label + (count > 1 ? " +" + (count - 1) : ""), next, count, "pin" + first);
      if (b.id !== spec.selected || !spec.xray) continue;
      if (b.depthFt !== null) place(pin, "depth", b.depthFt, unit(b.depthFt));
      if (b.waterFt !== null) place(pin, "water", b.waterFt, "Level " + unit(b.waterFt));
      if (b.casingFt !== null) place(pin, "casing", b.casingFt, "Casing " + unit(b.casingFt));
    }
    if (spec.xray && visible.length <= (compact ? 4 : 8))
      for (const { pin: p, count } of groups)
        if (count === 1 && p.b.depthFt !== null && p.b.id !== spec.selected)
          place(p, "depth", p.b.depthFt, unit(p.b.depthFt));
    for (const [key, { label, line }] of nodes)
      if (!used.has(key)) {
        label.remove();
        line.remove();
        nodes.delete(key);
      }
  }
  function pick(x: number, y: number, touch: boolean) {
    let best = touch ? 22 : 12,
      id: string | undefined;
    for (const r of hits) {
      const delta = Math.hypot(
        Math.max(0, Math.abs(r.x - x) - r.width / 2),
        Math.max(0, Math.abs(r.y - y) - r.height / 2),
      );
      if (delta < best) {
        best = delta;
        id = r.id;
      }
    }
    return id;
  }
  return { clear, update, pick };
}

export function createGroundwaterRenderer(gl: WebGLRenderingContext, compile: Compile, bind: Bind) {
  const canvas = gl.canvas as HTMLCanvasElement;
  const shader = compile(
    gl,
    vertex,
    fragment,
    [
      ["aBore", 4, 0],
      ["aShape", 4, 4],
      ["aColor", 3, 8],
    ],
    ["uCamera", "uPixel", "uEx", "uDepth"],
  );
  const buffer = gl.createBuffer();
  const tags = labels(canvas);
  let source: Mesh | undefined, spec: GroundwaterScene;
  let bores: Bore[] = [],
    key = "",
    count = 0,
    depth = 0;
  function update(mesh: Mesh, next: GroundwaterScene) {
    spec = next;
    const scale = positive(spec.depthScale) ?? 1;
    depth = spec.xray ? scale / mesh.span : 0;
    const signature = JSON.stringify([spec.wells, spec.selected, spec.xray]);
    if (source !== mesh || signature !== key) {
      source = mesh;
      key = signature;
      bores = anchorWells(mesh, spec.wells);
      const data = wellGeometry(bores, spec.selected, spec.xray);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      count = data.length / stride;
      canvas.dataset.wellCount = String(bores.length);
      canvas.dataset.wellShafts = String(spec.xray ? bores.filter((b) => b.depthFt !== null).length : 0);
      canvas.dataset.wellXray = String(spec.xray);
    }
    rendered.set(spec, bores);
    canvas.dataset.wellScale = String(scale);
  }
  function draw(matrix: Float32Array, ex: number, rect: DOMRect) {
    if (!count) return;
    const u = bind(shader, buffer, stride);
    gl.uniformMatrix4fv(u.uCamera, false, matrix);
    gl.uniform1f(u.uEx, ex);
    gl.uniform1f(u.uDepth, depth);
    gl.uniform2f(u.uPixel, 2 / rect.width, 2 / rect.height);
    // Render only the recorded symbols through the ground. The aerial,
    // contour lines and terrain depth buffer stay intact for other layers.
    gl.disable(gl.DEPTH_TEST);
    gl.drawArrays(gl.TRIANGLES, 0, count);
    gl.enable(gl.DEPTH_TEST);
  }
  function destroy() {
    tags.clear();
    gl.deleteBuffer(buffer);
    gl.deleteProgram(shader.handle);
    delete canvas.dataset.wellCount;
    delete canvas.dataset.wellShafts;
    delete canvas.dataset.wellXray;
    delete canvas.dataset.wellScale;
  }
  return {
    update,
    draw,
    destroy,
    frame: (ex: number, center: number, radius: number, azimuth: number, elevation: number) =>
      wellFrame(bores, depth, ex, center, radius, azimuth, elevation),
    labels: (matrix: Float32Array, ex: number, rect: DOMRect) =>
      tags.update(bores, spec, matrix, ex, depth, rect.width, rect.height),
    hide: tags.clear,
    pick: tags.pick,
  };
}
