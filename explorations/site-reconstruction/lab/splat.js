// A closed, offline viewer. Each scene has its own coordinate frame.
"use strict";
const $ = (id) => document.getElementById(id),
  canvas = $("view"),
  frame = $("frame");
const gl = canvas.getContext("webgl2", {
  antialias: false,
  alpha: false,
  preserveDrawingBuffer: true,
});
const set = (id, key, val) => $(id).setAttribute(key, String(val));
const pressed = (id, val) => set(id, "aria-pressed", val);
const clamp = (x, l, h) => Math.max(l, Math.min(h, x));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => {
  const n = Math.hypot(...a);
  return a.map((v) => v / n);
};
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const blend = (a, b, v) => a.map((p, i) => p + (b[i] - p) * v);
const transpose = (m) => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
const product = (a, b) =>
  a.map((_, i) => {
    let r = 3 * Math.floor(i / 3),
      c = i % 3;
    return a[r] * b[c] + a[r + 1] * b[c + 3] + a[r + 2] * b[c + 6];
  });
const offset = (center, r, dx, dy, dz) => center.map((x, i) => x + dx * r[i] + dy * r[i + 3] + dz * r[i + 6]);
const vertex = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in uint index;
uniform highp sampler2D splats;
uniform vec3 eye;
uniform mat3 rotation;
uniform vec4 lens;
uniform vec2 size;
uniform bool dots;
out vec2 d;
out vec4 rgba;
void main(){
  int b=int(index)*4;
  ivec2 uv=ivec2(b%2048,b/2048);
  vec4 v=texelFetch(splats,uv,0);
  vec3 p=rotation*(v.xyz-eye);
  gl_Position=vec4(2.,2.,2.,1.);
  if(p.z<=0.005)return;
  vec2 c=p.xy/p.z;
  vec2 screen=c*lens.xy+lens.zw;
  vec4 q=normalize(texelFetch(splats,uv+ivec2(1,0),0));
  float w=q.x,x=q.y,y=q.z,z=q.w;
  mat3 m=mat3(1.-2.*(y*y+z*z),2.*(x*y+z*w),2.*(x*z-y*w),
              2.*(x*y-z*w),1.-2.*(x*x+z*z),2.*(y*z+x*w),
              2.*(x*z+y*w),2.*(y*z-x*w),1.-2.*(x*x+y*y));
  vec3 sigma=texelFetch(splats,uv+ivec2(2,0),0).xyz;
  vec3 rgb=texelFetch(splats,uv+ivec2(3,0),0).xyz;
  mat3 T=rotation*m;
  vec2 bound=.65*size/lens.xy;
  vec2 t=clamp(c,-bound,bound);
  vec3 u=(vec3(1.,0.,-t.x)*T)*sigma*(lens.x/p.z);
  vec3 a=(vec3(0.,1.,-t.y)*T)*sigma*(lens.y/p.z);
  float xx=dot(u,u)+.3;
  float xy=dot(u,a);
  float yy=dot(a,a)+.3;
  vec2 extent=3.34*sqrt(vec2(xx,yy));
  if(any(lessThan(screen+extent,vec2(0.)))||any(greaterThan(screen-extent,size)))return;
  // Cholesky factor of screen-space covariance. No artificial volume from single points.
  float first=sqrt(xx);
  float off=xy/first;
  float last=sqrt(max(.001,yy-off*off));
  d=vec2(gl_VertexID%2,gl_VertexID/2)*6.68-3.34;
  vec2 delta=dots?d*.47:mat2(first,off,0.,last)*d;
  rgba=vec4(rgb,dots?.91:v.w);
  gl_Position=vec4((screen+delta)/size*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);
}`;
const fragment = `#version 300 es
precision highp float;
in vec2 d;
in vec4 rgba;
out vec4 outColor;
void main(){
 float weight=min(.999,rgba.w*exp(-.5*dot(d,d)));
 if(weight<1./255.)discard;
 outColor=vec4(rgba.rgb*weight,weight);
}`;
const copyVertex = `#version 300 es
out vec2 uv;
void main(){uv=vec2(gl_VertexID%2,gl_VertexID/2);gl_Position=vec4(uv*2.-1.,0.,1.);}`;
const copyFragment = `#version 300 es
precision highp float;
uniform highp sampler2D pixels;
in vec2 uv;
out vec4 outColor;
void main(){outColor=vec4(texture(pixels,uv).rgb,1.);}`;
function program(vert, frag) {
  const p = gl.createProgram();
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vert],
    [gl.FRAGMENT_SHADER, frag],
  ]) {
    let s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
    gl.deleteShader(s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
  return p;
}
function texture() {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  return t;
}
let draw,
  copy,
  indexBuffer,
  atlas,
  fp,
  fb,
  screen,
  bindings = {},
  screenW = 0,
  screenH = 0;
let centers,
  counts,
  slot,
  order,
  lastDir = null;
let group,
  current = 0,
  samples = [],
  cursor = 0,
  check = -1,
  split = 0.5,
  gliding = false,
  full = false,
  dots = false,
  hand = null,
  dx = 0,
  dy = 0;
let pending = 0,
  ready = false,
  xr = null,
  space,
  layer;
function init() {
  if (!gl) throw Error("WebGL 2 unavailable");
  draw = program(vertex, fragment);
  copy = program(copyVertex, copyFragment);
  for (const key of ["rotation", "eye", "lens", "size", "dots"])
    bindings[key] = gl.getUniformLocation(draw, key);
  indexBuffer = gl.createBuffer();
  atlas = texture();
  screen = texture();
  fb = gl.createFramebuffer();
  fp = !!gl.getExtension("EXT_color_buffer_float");
  gl.disable(gl.DEPTH_TEST);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
}
function unpack(model) {
  const raw = atob(model.payload),
    u8 = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) u8[i] = raw.charCodeAt(i);
  const n = model.count;
  if (raw.length !== 36 * n || n > 500000 || n < 1) throw Error("Invalid Gaussian data");
  const half = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) {
    const e = (i >> 10) & 31,
      m = i & 1023;
    half[i] = (i > 32767 ? -1 : 1) * (e === 0 ? m * 2 ** -24 : (1 + m / 1024) * 2 ** (e - 15));
  }
  centers = new Float32Array(u8.buffer, 0, 3 * n);
  const q = new Uint16Array(u8.buffer, 12 * n),
    rows = Math.ceil(n / 512);
  const values = new Float32Array(2048 * 4 * rows);
  for (let i = 0; i < n; i++) {
    let k = 16 * i,
      j = 12 * i;
    values[k + 3] = 1 / (1 + Math.exp(-half[q[j]]));
    for (let a = 0; a < 4; a++) values[k + 4 + a] = half[q[j + 4 + a]];
    for (let a = 0; a < 3; a++) {
      values[k + a] = centers[3 * i + a];
      values[k + 8 + a] = Math.exp(half[q[j + 8 + a]]);
      values[k + 12 + a] = Math.max(0, 0.5 + 0.28209479177387814 * half[q[j + 1 + a]]);
    }
  }
  gl.bindTexture(gl.TEXTURE_2D, atlas);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 2048, rows, 0, gl.RGBA, gl.FLOAT, values);
  counts = new Uint32Array(65536);
  order = new Uint32Array(n);
  slot = new Uint32Array(n);
  lastDir = null;
}
// Back-to-front counting sort. Translation cancels in pairwise depth differences.
function sort(r) {
  const forward = r.slice(6);
  if (lastDir && dot(forward, lastDir) > 0.99999998) return;
  lastDir = forward;
  const [x, y, z] = forward,
    n = order.length;
  let lo = Infinity,
    hi = -Infinity;
  for (let j = 0; j < 3 * n; j += 3) {
    let d = x * centers[j] + y * centers[j + 1] + z * centers[j + 2];
    lo = Math.min(lo, d);
    hi = Math.max(hi, d);
  }
  const mul = 65535 / Math.max(0.000001, hi - lo);
  counts.fill(0);
  for (let j = 0, i = 0; i < n; j += 3, i++) {
    const d = x * centers[j] + y * centers[j + 1] + z * centers[j + 2];
    const s = ((hi - d) * mul) | 0;
    slot[i] = s;
    counts[s]++;
  }
  for (let i = 0, sum = 0; i < counts.length; i++) {
    const c = counts[i];
    counts[i] = sum;
    sum += c;
  }
  for (let i = 0; i < n; i++) order[counts[slot[i]]++] = i;
  gl.bindBuffer(gl.ARRAY_BUFFER, indexBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, order, gl.DYNAMIC_DRAW);
}
function render(cam, w, h, lens, target = null, x = 0, y = 0) {
  sort(cam.R);
  if (w !== screenW || h !== screenH) {
    screenW = w;
    screenH = h;
    gl.bindTexture(gl.TEXTURE_2D, screen);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    const allocate = () =>
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        fp ? gl.RGBA16F : gl.RGBA8,
        w,
        h,
        0,
        gl.RGBA,
        fp ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE,
        null,
      );
    allocate();
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, screen, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      fp = false;
      allocate();
    }
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND);
  gl.useProgram(draw);
  gl.bindTexture(gl.TEXTURE_2D, atlas);
  gl.uniform3fv(bindings.eye, cam.C);
  gl.uniformMatrix3fv(bindings.rotation, false, transpose(cam.R));
  gl.uniform4fv(bindings.lens, lens);
  gl.uniform2f(bindings.size, w, h);
  gl.uniform1i(bindings.dots, Number(dots));
  gl.bindBuffer(gl.ARRAY_BUFFER, indexBuffer);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, 0, 0);
  gl.vertexAttribDivisor(0, 1);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, order.length);
  gl.disableVertexAttribArray(0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target);
  gl.viewport(x, y, w, h);
  gl.disable(gl.BLEND);
  gl.useProgram(copy);
  gl.bindTexture(gl.TEXTURE_2D, screen);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}
function activeView() {
  return check >= 0 ? checks()[check] : samples[Math.round(cursor)];
}
function camera() {
  // A separately localized test pose may differ from the path interpolation
  // even at exactly the same timestamp. Never substitute one for the other.
  if (check >= 0) return activeView();
  const i = Math.floor(cursor),
    a = samples[i],
    b = samples[Math.min(i + 1, samples.length - 1)],
    fraction = cursor - i;
  // A mixed capture may jump across a site or reverse direction. Cut between
  // distant cameras rather than synthesizing movement through unknown space.
  const angleTrace = a.R.reduce((sum, v, j) => sum + v * b.R[j], 0);
  const gap = Math.hypot(...a.C.map((v, j) => v - b.C[j]));
  const cut =
    angleTrace < 2.4 ||
    gap > 0.35 * Math.min(a.depth, b.depth) ||
    a.width !== b.width ||
    a.height !== b.height;
  const t = cut ? Math.round(fraction) : fraction;
  const r = blend(a.R, b.R, t);
  const x = norm(r.slice(0, 3)),
    z = norm(cross(x, r.slice(3, 6))),
    y = cross(z, x);
  const R = [...x, ...y, ...z];
  const depth = a.depth * (1 - t) + b.depth * t;
  const C = offset(blend(a.C, b.C, t), R, dx * depth * 0.026, dy * depth * 0.026, 0);
  const yaw = dx * 0.19,
    pitch = dy * 0.22,
    c = Math.cos(yaw),
    s = Math.sin(yaw),
    u = Math.cos(pitch),
    v = Math.sin(pitch);
  return {
    ...(t < 0.5 ? a : b),
    C,
    depth,
    R: product([c, 0, -s, -s * v, u, -c * v, s * u, v, c * u], R),
  };
}
function redraw() {
  if (!pending && !xr && ready) pending = requestAnimationFrame(tick);
}
let last = 0,
  fence = null;
function tick(time) {
  pending = 0;
  if (xr || !ready) return;
  // Limit outstanding screen draws on slow software WebGL implementations.
  if (fence) {
    const state = gl.clientWaitSync(fence, 0, 0);
    if (state === gl.TIMEOUT_EXPIRED) {
      redraw();
      return;
    }
    gl.deleteSync(fence);
    fence = null;
  }
  if (gliding) {
    cursor += Math.min(0.06, (time - last) / 1000) * 2.15;
    if (cursor >= samples.length - 1) {
      cursor = samples.length - 1;
      play(false);
    }
    $("step").value = cursor;
    caption();
  }
  last = time;
  const view = activeView();
  if (full && frame.dataset.aspect !== String(view.width / view.height)) {
    resize();
    return;
  }
  const cam = camera(),
    w = canvas.width,
    h = canvas.height;
  const k =
    full || check >= 0 ? Math.min(w / cam.width, h / cam.height) : Math.max(w / cam.width, h / cam.height);
  const shift = full || check >= 0 ? 0 : Math.max(0, cam.height * k - h) * (group.raise || 0);
  render(cam, w, h, [
    k * cam.fx,
    k * cam.fy,
    w * 0.5 + (cam.cx - cam.width * 0.5) * k,
    h * 0.5 + (cam.cy - cam.height * 0.5) * k + shift,
  ]);
  fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  $("loading").hidden = true;
  if (gliding) redraw();
}
function resize() {
  if (!ready || xr) return;
  const a = activeView();
  let w = Math.max(1, $("stage").clientWidth),
    h = Math.max(1, $("stage").clientHeight);
  frame.dataset.aspect = String(a.width / a.height);
  const ratio = full || check >= 0 ? a.width / a.height : Math.min(1.55, w / h);
  w = Math.min(w, h * ratio);
  h = Math.min(h, w / ratio);
  frame.style.width = w + "px";
  frame.style.height = h + "px";
  // At small sizes, downsample the full projection instead of letting
  // the fixed pixel low-pass term overwhelm detail in close comparisons.
  const longEdge = Math.max(w, h);
  const minimum = full || check >= 0 ? group.renderEdge || 768 : 0;
  const scale = Math.min(1152 / longEdge, Math.max(minimum / longEdge, Math.min(1.8, devicePixelRatio)));
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  redraw();
}
function play(on) {
  gliding = on;
  $("play").textContent = on ? "Pause" : "Glide";
  last = performance.now();
  redraw();
}
function caption() {
  const comparing = check >= 0;
  $("state").textContent = comparing
    ? "Splat on left · Recording on right"
    : group.count.toLocaleString("en-US") + " Gaussians · " + group.label;
  $("caption").textContent = comparing
    ? "Withheld view " + (check + 1) + " of " + checks().length
    : group.relative
      ? "Relative view · Appearance only"
      : "Unplaced · Camera space only";
  $("meter").textContent = comparing
    ? Math.round(split * 100) + "%"
    : (cursor + 1).toFixed(1) + " / " + samples.length;
  $("original").style.clipPath = "inset(0 0 0 " + split * 100 + "%)";
  $("divide").style.left = split * 100 + "%";
}
function checks() {
  return group.tests ?? samples.filter((v) => v.original);
}
function resetComparison() {
  check = -1;
  $("original").hidden = $("divide").hidden = $("next").hidden = true;
  $("step").max = samples.length - 1;
  $("step").step = 0.01;
  $("step").value = cursor;
  set("step", "aria-label", "Camera along recorded path");
  $("compare").textContent = "Compare";
  pressed("compare", false);
  $("fit").disabled = $("dots").disabled = false;
  $("play").hidden = false;
  caption();
  resize();
}
function compare(i) {
  play(false);
  check = i % checks().length;
  dx = dy = 0;
  dots = false;
  pressed("dots", false);
  const cam = checks()[check];
  if (!group.tests) cursor = samples.indexOf(cam);
  split = 0.5;
  $("step").max = 1;
  $("step").step = 0.002;
  $("step").value = 0.5;
  set("step", "aria-label", "Share of image showing the splat");
  $("original").src = cam.original;
  $("original").hidden = $("divide").hidden = $("next").hidden = false;
  $("compare").textContent = "Back";
  pressed("compare", true);
  $("fit").disabled = $("dots").disabled = true;
  $("play").hidden = true;
  caption();
  resize();
}
function home() {
  play(false);
  dx = dy = 0;
  cursor = group.start;
  dots = false;
  full = false;
  pressed("fit", false);
  pressed("dots", false);
  resetComparison();
}
let loaded;
function choose(i) {
  current = i;
  group = models[i];
  samples = group.cameras;
  const source = group.shared === undefined ? group : models[group.shared];
  if (loaded !== source) {
    unpack(source);
    loaded = source;
  }
  Array.from($("tabs").children).forEach((b, k) => b.setAttribute("aria-pressed", String(k === i)));
  $("compare").hidden = $("checks").hidden = !checks().length;
  ready = true;
  home();
}
$("step").oninput = (e) => {
  if (check < 0) {
    cursor = +e.target.value;
    play(false);
  } else split = +e.target.value;
  caption();
};
$("play").onclick = () => {
  if (!gliding && cursor >= samples.length - 1) cursor = 0;
  play(!gliding);
};
$("compare").onclick = () => (check < 0 ? compare(0) : resetComparison());
$("next").onclick = () => compare(check + 1);
$("reset").onclick = home;
$("fit").onclick = () => {
  full = !full;
  dx = dy = 0;
  pressed("fit", full);
  resize();
};
$("dots").onclick = () => {
  dots = !dots;
  pressed("dots", dots);
  redraw();
};
$("info").onclick = () => {
  play(false);
  $("help").showModal();
};
$("exit").onclick = () => $("help").close();
canvas.onpointerdown = (e) => {
  canvas.setPointerCapture(e.pointerId);
  hand = [e.clientX, e.clientY, dx, dy, e.pointerId];
  if (check < 0) play(false);
};
canvas.onlostpointercapture = () => (hand = null);
canvas.onpointermove = (e) => {
  if (!hand || hand[4] !== e.pointerId) return;
  if (check >= 0) {
    split = clamp((e.clientX - canvas.getBoundingClientRect().x) / canvas.clientWidth, 0, 1);
    $("step").value = split;
    caption();
  } else {
    dx = clamp(hand[2] - ((e.clientX - hand[0]) / canvas.clientWidth) * 2, -1, 1);
    dy = clamp(hand[3] - ((e.clientY - hand[1]) / canvas.clientHeight) * 2, -1.3, 1.3);
    redraw();
  }
};
window.addEventListener("resize", resize);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) play(false);
});

// WebXR local space looks along -Z. Recovery uses right, down and forward.
// Only a checked registration can establish physical scale. Here the median
// visible depth is placed at an illustrative 3.2 m for a seated inspection.
let tracked = false;
function stereo(time, poseFrame) {
  if (!xr || poseFrame.session !== xr) return;
  xr.requestAnimationFrame(stereo);
  gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  const pose = xr.visibilityState === "visible" && poseFrame.getViewerPose(space);
  tracked = !!pose;
  if (!tracked) return;
  const cam = camera(),
    k = cam.depth / 3.2;
  for (const view of pose.views) {
    const { width: w, height: h, x, y } = layer.getViewport(view);
    const m = view.transform.matrix,
      p = view.projectionMatrix;
    const rot = [m[0], -m[1], -m[2], -m[4], m[5], m[6], -m[8], m[9], m[10]];
    const eye = {
      R: product(rot, cam.R),
      C: offset(cam.C, cam.R, m[12] * k, -m[13] * k, -m[14] * k),
    };
    render(
      eye,
      w,
      h,
      [(p[0] * w) / 2, (p[5] * h) / 2, ((1 - p[8]) * w) / 2, ((1 + p[9]) * h) / 2],
      layer.framebuffer,
      x,
      y,
    );
  }
}
$("vr").onclick = async () => {
  if (xr) return;
  $("vr").disabled = true;
  let session;
  try {
    session = await navigator.xr.requestSession("immersive-vr");
    xr = session;
    tracked = false;
    session.addEventListener("end", () => {
      if (xr !== session) return;
      xr = null;
      tracked = false;
      layer = space = null;
      $("vr").disabled = false;
      resize();
    });
    play(false);
    resetComparison();
    dx = dy = 0;
    if (pending) cancelAnimationFrame(pending);
    pending = 0;
    await gl.makeXRCompatible();
    const ref = await session.requestReferenceSpace("local");
    if (xr !== session) return;
    space = ref;
    layer = new XRWebGLLayer(session, gl, {
      alpha: false,
      antialias: false,
      depth: false,
      framebufferScaleFactor: 0.72,
    });
    session.updateRenderState({ baseLayer: layer });
    session.addEventListener("select", () => {
      if (xr === session && tracked && session.visibilityState === "visible")
        choose((current + 1) % models.length);
    });
    session.requestAnimationFrame(stereo);
  } catch (e) {
    if (session && session === xr) await session.end().catch(() => {});
    $("vr").disabled = false;
    $("state").textContent = "VR unavailable. Continue on screen.";
  }
};
try {
  init();
  models.forEach((model, i) => {
    const button = document.createElement("button");
    button.textContent = model.label;
    button.onclick = () => choose(i);
    $("tabs").appendChild(button);
  });
  const initial = models.findIndex((m) => m.id && "#" + m.id === location.hash);
  choose(Math.max(0, initial));
  new ResizeObserver(resize).observe($("stage"));
  navigator.xr
    ?.isSessionSupported("immersive-vr")
    .then((ok) => {
      $("vr").hidden = !ok;
      resize();
    })
    .catch(() => {});
} catch (e) {
  $("loading").textContent = "The model could not open. Try a browser with WebGL 2.";
  console.error(e);
}
