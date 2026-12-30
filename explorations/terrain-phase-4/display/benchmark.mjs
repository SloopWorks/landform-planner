// Run from the Phase 4 worktree. No build, server, provider or data files required.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const baseline = process.argv.includes("--baseline");
const base = "b521b218685a3ac4d298dcdde04d0a0f102e2206";
const sources = ["terrain.js", "engineering-scene.js", "terrain3d.js"].map(name =>
  baseline ? execFileSync("git", ["show", base + ":" + name], { cwd: root, encoding: "utf8" })
    : readFileSync(root + name, "utf8"));

async function exercise({allowUint, baseline}) {
  const check = (ok, reason) => { if (!ok) throw Error(reason); };
  const canvas = document.querySelector("canvas");
  const gl = canvas.getContext("webgl", { preserveDrawingBuffer: true });
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  const backend = gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
  const { getExtension, bufferData, drawElements, uniformMatrix4fv, deleteBuffer } = gl;
  let vertices, indices, matrix, draws = 0, uploads = 0;
  const buffers = new Set();
  gl.getExtension = function (name) {
    return name === "OES_element_index_uint" && !allowUint ? null : getExtension.call(this, name);
  };
  gl.bufferData = function (target, data, usage) {
    if (usage === this.STATIC_DRAW) {
      const elements = target === this.ELEMENT_ARRAY_BUFFER;
      buffers.add(this.getParameter(elements ? this.ELEMENT_ARRAY_BUFFER_BINDING : this.ARRAY_BUFFER_BINDING));
      if (elements) { indices = data; uploads++; }
      else vertices = data;
    }
    return bufferData.apply(this, arguments);
  };
  gl.deleteBuffer = function (buffer) {
    buffers.delete(buffer);
    return deleteBuffer.apply(this, arguments);
  };
  gl.uniformMatrix4fv = function (location, transpose, data) {
    matrix = [...data];
    return uniformMatrix4fv.apply(this, arguments);
  };
  gl.drawElements = function (mode, count, type, offset) {
    check(type === (indices instanceof Uint32Array ? this.UNSIGNED_INT : this.UNSIGNED_SHORT), "draw index width");
    check(count === indices.length && !offset && mode === this.TRIANGLES, "draw extent");
    draws++;
    return drawElements.apply(this, arguments);
  };
  const view = window.LandformTerrain3D.create(canvas);
  const span = 1024, relief = 2, missing = -32768, data = canvas.dataset;
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  async function until(condition, name) {
    const start = performance.now();
    do {
      await frame();
      check(performance.now() - start < 6000, name + " timeout " + JSON.stringify(data));
    } while (!condition());
    await frame();
    check(gl.getError() === gl.NO_ERROR, "WebGL error");
  }
  const fixture = kind => {
    const elevations = new Float32Array(span * span);
    for (let r = 0; r < span; r++) for (let c = 0; c < span; c++) {
      // Move one column every four rows to test 16 different grid phases in the central strip.
      const dx = c - span / 2 - Math.floor((r - span / 2) / 4);
      let z = 100 + c / 32 - r / 64;
      if (kind === "step" && dx >= 0) z += 6;
      if (kind === "ridge") z += Math.max(0, 6 - 2 * Math.abs(dx));
      if (kind === "channel" && dx === 0) z -= 6;
      if (kind === "gap") z = c === 513 ? missing : 100 + .2 * c;
      elevations[r * span + c] = z;
    }
    return { width: span, height: span, columns: span, rows: span, spacing: 1,
      elevationOffset: 0, elevationScale: 1, noData: missing, elevations };
  };
  function render(dataset) {
    view.render({ dataset, boundary: [[0,0],[span,0],[span,span],[0,span]],
      layers: { contours: false, boundary: false, aerial: false }, exaggeration: relief });
  }
  function inspect(dataset, kind) {
    const v = vertices, f = indices, n = v.length / 10;
    const bounds = JSON.parse(data.lodBounds);
    const bytes = v.byteLength + f.byteLength;
    check(n === +data.lodVertices && f.length / 3 === +data.lodTriangles, JSON.stringify({kind,n,tri:f.length/3,data}));
    check(n < 160000 && f.length / 3 < 310000 && bytes < 11 * 1024 ** 2, "detail budget");
    check(n < 65536 || indices instanceof Uint32Array, "16-bit overflow");
    check(allowUint || indices instanceof Uint16Array, "unsupported indices");
    check(v.every(Number.isFinite), "nonfinite vertex");
    const X = i => span * (.5 + v[10*i]);
    const Y = i => span * (.5 + v[10*i+2]);
    let cols = 1;
    while (cols < n && Y(cols) === Y(0)) cols++;
    let surface = 0;
    while (surface < n && v[surface*10+8] <= 0) surface++;
    const rows = surface / cols;
    const xs = Array.from({length:cols}, (_, i) => X(i));
    const ys = Array.from({length:rows}, (_, i) => Y(i*cols));
    check(Number.isInteger(rows) && [xs, ys].every(axis =>
      axis[0] === 0 && axis.at(-1) === span && axis.every((x, i) => !i || x > axis[i-1])), "extent or collapsed edge");
    for (let i = 0; i < 4; i++)
      check((i % 2 ? ys : xs).some(x => Math.abs(x - bounds[i]) < .0001), "window edge missing");
    if (kind === "gap" && !baseline) {
      // Negative flags suppress slope color on faces beside a void. Ordinary
      // ground remains 0 and the vertical rim of the model remains 1.
      const middle = Math.floor(rows/2) * cols;
      const west = xs.findLastIndex(x => x <= 512.5);
      const east = xs.findIndex(x => x >= 514.5);
      for (const c of [west, east]) check(v[10*(middle+c)+8] < 0, "slope tinted beside a gap");
      check(v[10*(middle+west-4)+8] === 0, "valid slope suppressed");
    }
    const cells = new Uint8Array(surface);
    let faces = 0, walls = 0, maxNormalDeg = 0;
    for (let i = 0; i < surface; i++) {
      check(X(i) === xs[i%cols] && Y(i) === ys[Math.floor(i/cols)], "nonconforming row");
      if (kind === "plane" && X(i) > 18 && X(i) < span-18 && Y(i) > 18 && Y(i) < span-18) {
        const x = relief * v[10*i+3], y = v[10*i+4], z = relief * v[10*i+5];
        const cos = (-x/16 + y + z/32) / (Math.hypot(x,y,z) * Math.hypot(-1/16,1,1/32));
        maxNormalDeg = Math.max(maxNormalDeg, Math.acos(Math.min(1, cos)) * 180 / Math.PI);
      }
    }
    // Every pair must reuse exactly the same edge IDs as its four neighbors, including at LOD changes.
    for (let i = 0; i < f.length; i += 6) {
      const a = f[i];
      if (a >= surface) { walls++; continue; }
      check(a % cols < cols-1 && a+cols+1 < surface && !cells[a] &&
        f[i+1] === a+cols && f[i+2] === a+1 && f[i+3] === a+1 &&
        f[i+4] === a+cols && f[i+5] === a+cols+1, "crack, duplicate or wrong diagonal");
      cells[a] = 1;
      faces++;
      if (kind === "gap") check(X(a+1) < 513.5 || X(a) > 513.5, "bridged missing column");
    }
    check(f.every(id => id < n), "out of range index");
    if (kind !== "gap") check(faces === (cols-1)*(rows-1) && walls === 2*(cols+rows-2), "incomplete mesh");
    if (kind === "plane") check(maxNormalDeg < .01, "plane normal");
    const report = { pitch: +data.lodMeshSpacing, bounds, vertices: n, triangles: f.length/3, bytes,
      indexBits: indices.BYTES_PER_ELEMENT*8, maxNormalDeg: kind === "plane" ? maxNormalDeg : undefined };
    if (!["plane","step","ridge","channel","gap"].includes(kind)) return report;
    // Compare actual triangles at loaded centers, after undoing only the renderer's position normalization.
    const low = view.reliefRange()[0], Z = i => low + v[10*i+1]*span;
    const errors = [];
    let voids = 0, sum = 0, squares = 0;
    for (let r = 480; r < 544; r++) for (let c = 496; c < 528; c++) {
      const x = c + .5, y = r + .5;
      let i = xs.findIndex(t => t > x) - 1;
      const j = ys.findIndex(t => t > y) - 1;
      // A center on the west lip of the void still has a triangle ending there.
      if (!cells[i+j*cols] && xs[i] === x && cells[i-1+j*cols]) i--;
      const a = i + j*cols, b = a+1, d = a+cols, e = d+1;
      const truth = dataset.elevations[r*span+c];
      if (!cells[a]) { if (truth === missing) voids++; continue; }
      check(truth !== missing, "triangle on missing center");
      const u = (x-xs[i])/(xs[i+1]-xs[i]), w = (y-ys[j])/(ys[j+1]-ys[j]);
      const z = u+w <= 1 ? (1-u-w)*Z(a)+u*Z(b)+w*Z(d) : (u+w-1)*Z(e)+(1-u)*Z(d)+(1-w)*Z(b);
      const delta = z - truth;
      errors.push(Math.abs(delta));
      sum += delta;
      squares += delta*delta;
    }
    errors.sort((a,b) => a-b);
    const count = errors.length;
    check(kind === "gap" ? voids === 64 && count > 1600 : count === 2048, "unsupported centers");
    if (report.pitch === 1 || kind === "plane") check(errors.at(-1) < .001, "center residual");
    const pxPerFt = relief * Math.hypot(matrix[4]*canvas.width, matrix[5]*canvas.height)/(2*span);
    return { ...report, count, voids, bias: sum/count, rmse: Math.sqrt(squares/count),
      p95: errors[Math.ceil(.95*count)-1], max: errors.at(-1), pxPerFt, maxPx: errors.at(-1)*pxPerFt, matrix };
  }
  const trials = {};
  for (const kind of ["plane","step","ridge","channel","gap"]) {
    const dataset = fixture(kind), before = dataset.elevations.slice();
    render(dataset);
    view.zoom(18);
    await until(() => data.lodStatus === "local" && +data.lodZoom === 18, kind);
    trials[kind] = inspect(dataset, kind);
    if (kind === "plane") {
      const count = uploads;
      view.zoom(1);
      view.pan(.1, .1);
      await new Promise(resolve => setTimeout(resolve, 220));
      check(uploads === count, "small movement rebuilt the same window");
      view.zoom(12/18);
      await until(() => uploads > count && data.lodStatus === "local", "larger window");
      trials.wide = inspect(dataset, "wide");
      for (const edge of [0,span]) {
        view.focusAt([edge,edge]);
        const index = edge ? 2 : 0;
        await until(() => JSON.parse(data.lodBounds)[index] === edge, "clipped window");
        inspect(dataset, "edge");
      }
    }
    if (kind === "channel") {
      view.zoom(64/18);
      await until(() => +data.lodZoom === 64 && +data.lodMeshSpacing === 1 &&
        JSON.parse(data.lodBounds)[2]-JSON.parse(data.lodBounds)[0] < 150, "maximum zoom");
      trials.maximum = inspect(dataset, kind);
    }
    check(dataset.elevations.every((z,i) => z === before[i]), "working survey changed");
  }
  view.destroy();
  check(draws && !buffers.size, "mesh buffers retained");
  return { backend, trials };
}

async function windows() {
  const canvas = document.querySelector("canvas");
  const data = canvas.dataset;
  const view = window.LandformTerrain3D.create(canvas);
  const calls = [];
  const dataset = {
    width: 1024, height: 1024, columns: 256, rows: 256, spacing: 4, elevationOffset: 0, elevationScale: 1,
    elevations: new Float32Array(256*256).fill(100), detailSource: { elevationSpacing: 1 }
  };
  const layers = { contours: false, boundary: false, aerial: false };
  const boundary = [[0,0],[1024,0],[1024,1024],[0,1024]];
  const until = async (test, name) => {
    const start = performance.now();
    do {
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (performance.now()-start > 10000) throw Error(name + " timeout");
    } while (!test());
  };
  let release;
  window.LandformDetail = {
    async request(source, { bounds, pixels, elevation, imagery }, signal) {
      const call = { bounds, signal, closed: 0, valid: source === dataset && elevation && !imagery && pixels === 512 &&
        bounds.every(x => x >= 0 && x <= 1024) };
      calls.push(call);
      if (calls.length === 1) await new Promise(resolve => { release = resolve; });
      return { bounds, elevation: { columns: 128, rows: 128, values: new Float32Array(128*128).fill(102) },
        close() { call.closed++; } };
    }
  };
  let released = 0, previewMismatch = false;
  window.LandformLandscape = { scene: { createRenderer: () => ({
    update() {}, ground() {}, draw() {}, destroy() { released++; }
  }) } };
  canvas.addEventListener("terraindetailchange", () => {
    if (data.lodElevation === "source" && data.lodGroundStatus !== "refined") previewMismatch = true;
  });
  view.render({ dataset, layers, boundary, landscape: {} });
  view.zoom(32);
  await until(() => calls.length, "initial request");
  view.setVisible(false);
  release();
  await until(() => calls[0].closed, "late response");
  const aborted = calls[0].signal.aborted && data.lodElevation !== "source";
  view.setVisible(true);
  await until(() => data.lodStatus === "ready", "reopen");
  async function focus(x) {
    const previous = data.lodBounds;
    view.focusAt([x,512]);
    await until(() => data.lodBounds !== previous && data.lodStatus === "ready", "focus " + x);
  }
  await focus(160);
  await focus(512);
  const reused = calls.length === 3;
  for (const x of [280,400,640,760]) await focus(x);
  const evicted = calls[2].closed === 1 && !calls[1].closed;
  view.setVisible(false);
  view.refreshImagery(true);
  const retired = data.lodElevation === "native" && data.lodStatus === "local" &&
    calls.every(c => c.closed === 1);
  view.reset(true);
  if (!released || view.legendState()?.scene || data.lodElevation) throw Error("prior study retained");
  if (previewMismatch) throw Error("temporary ground lost its preview warning");
  view.setVisible(true);
  view.render({dataset: {...dataset, detailSource: undefined}, layers, boundary});
  await until(() => data.lodElevation === "overview", "replacement");
  view.destroy();
  return { aborted, reused, evicted, retired, requests: calls.length, valid: calls.every(c => c.valid),
    closed: calls.reduce((n, c) => n + c.closed, 0) };
}

const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  console.log({ chromium: browser.version(), source: baseline ? base : "worktree" });
  const lifecycle = !baseline && process.argv.includes("--windows");
  let fallback;
  for (const uint of (baseline || lifecycle) ? [true] : [false,true]) {
    const page = await browser.newPage({ offline: true });
    const failures = [];
    page.on("pageerror", error => failures.push(error.message));
    page.on("request", request => failures.push(request.resourceType()));
    await page.setContent('<base href="http://localhost/"><canvas width="512" height="512"></canvas>');
    for (const content of sources) await page.addScriptTag({ content });
    if (lifecycle) {
      await page.locator("canvas").evaluate(el => { el.width = el.height = 128; });
      const state = await page.evaluate(windows);
      console.log(state);
      assert.deepEqual(state, { aborted: true, reused: true, evicted: true, retired: true, requests: 7, valid: true, closed: 7 });
      assert.deepEqual(failures, []);
      await page.close();
      continue;
    }
    const { backend, trials } = await page.evaluate(exercise, {allowUint: uint, baseline});
    assert.deepEqual(failures, []);
    await page.close();
    console.log(backend, uint ? "extension available" : "extension withheld");
    for (const [kind, {matrix, ...metrics}] of Object.entries(trials)) {
      if (fallback) {
        assert.deepEqual(matrix, fallback[kind].matrix);
        assert.deepEqual(metrics.bounds, fallback[kind].bounds);
      }
      console.log(kind, JSON.stringify(metrics));
    }
    if (baseline || !uint) assert.equal(trials.plane.pitch, 256 / 176);
    assert.equal(trials.maximum.pitch, 1);
    if (!uint) fallback = trials;
    else if (!baseline) {
      assert.equal(trials.wide.indexBits, 32);
      assert.equal(trials.plane.pitch, 1);
      assert.equal(trials.gap.count, 1984);
      assert.ok(trials.wide.pitch < .7 * fallback.wide.pitch);
      assert.ok(trials.channel.rmse < fallback.channel.rmse);
    }
  }
} finally { await browser.close(); }
