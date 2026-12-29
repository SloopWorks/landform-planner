import type { GaussianView } from "../shared/gaussian.ts";

// Clip-space Jacobians support the screen camera and off-axis stereo eyes.
// The center alone is projected as a point. Each quad spans 3.34 standard
// deviations of the projected ellipse, matching the local lab's cutoff.
const vertex = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in uint index;
uniform highp usampler2D atlas;
uniform mat4 clip;
uniform vec2 pixels;
uniform bool miniature;
uniform vec3 tableCenter;
out vec2 d;
out vec4 rgba;
void main(){
  int offset=int(index)*3;
  ivec2 uv=ivec2(offset%1536, offset/1536);
  uvec4 a=texelFetch(atlas,uv,0);
  vec3 position=uintBitsToFloat(a.xyz);
  vec4 center=clip*vec4(position,1.);
  gl_Position=vec4(2.,2.,2.,1.);
  if(center.w <= 0. || abs(center.z)>center.w)return;
  // Bound the miniature to the subject. Large distant background splats
  // otherwise fill the room when the observer looks down on the table.
  if(miniature && (length(position.xz-tableCenter.xz)>3.65 || abs(position.y-tableCenter.y)>2.4))return;
  vec2 ndc=center.xy/center.w;
  if(any(greaterThan(abs(ndc),vec2(4.))))return;

  uvec4 b=texelFetch(atlas,uv+ivec2(1,0),0);
  uvec4 c=texelFetch(atlas,uv+ivec2(2,0),0);
  vec2 dc=unpackHalf2x16(a.w);
  float alpha=1./(1.+exp(-clamp(dc.x,-30.,30.)));
  if(alpha<1./255.)return;
  vec4 q=normalize(vec4(unpackHalf2x16(b.y),unpackHalf2x16(b.z)));
  float w=q.x,x=q.y,y=q.z,z=q.w;
  mat3 R=mat3(1.-2.*(y*y+z*z),2.*(x*y+z*w),2.*(x*z-y*w),
              2.*(x*y-z*w),1.-2.*(x*x+z*z),2.*(y*z+x*w),
              2.*(x*z+y*w),2.*(y*z-x*w),1.-2.*(x*x+y*y));
  vec3 sigma=exp(clamp(vec3(unpackHalf2x16(b.w),unpackHalf2x16(c.x).x),-30.,8.));
  if(miniature && any(greaterThan(sigma,vec3(.5))))return;
  mat4 rows=transpose(clip);
  vec2 t=clamp(ndc,-1.3,1.3);
  vec3 u=((rows[0].xyz-rows[3].xyz*t.x)*R)*sigma*(.5*pixels.x/center.w);
  vec3 v=((rows[1].xyz-rows[3].xyz*t.y)*R)*sigma*(.5*pixels.y/center.w);
  float xx=dot(u,u)+.3, xy=dot(u,v), yy=dot(v,v)+.3;
  vec2 extent=3.34*sqrt(vec2(xx,yy));
  if(any(greaterThan(abs(ndc),vec2(1.)+2.*extent/pixels)))return;
  float left=sqrt(xx);
  float off=xy/left;
  float top=sqrt(max(.001,yy-off*off));
  d=vec2(gl_VertexID%2,gl_VertexID/2)*6.68-3.34;
  vec2 delta=mat2(left,off,0.,top)*d;
  vec3 rgb=max(vec3(0.),.5+.282094792*vec3(dc.y,unpackHalf2x16(b.x)));
  rgba=vec4(rgb,alpha);
  gl_Position=vec4(ndc+delta*2./pixels,0.,1.);
}`;
const fragment = `#version 300 es
precision highp float;
in vec2 d;
in vec4 rgba;
out vec4 color;
void main(){
  float alpha=min(.999,rgba.a*exp(-.5*dot(d,d)));
  if(alpha<1./255.)discard;
  color=vec4(rgba.rgb*alpha,alpha);
}`;

// Sorting by camera depth is invariant to translation. A pair of parallel
// stereo eyes and a zoom can reuse one uploaded order. Binning is O(n+65536).
export function depthOrder(centers: Float32Array) {
  const count = centers.length / 3;
  const counts = new Uint32Array(65536);
  const bins = new Uint16Array(count);
  const order = new Uint32Array(count);
  let lastX = 0,
    lastY = 0,
    lastZ = 0;
  return (clip: Float32Array) => {
    const norm = Math.hypot(clip[3], clip[7], clip[11]);
    if (!norm) return;
    const x = clip[3] / norm,
      y = clip[7] / norm,
      z = clip[11] / norm;
    if (lastX * x + lastY * y + lastZ * z > 0.99999998) return;
    lastX = x;
    lastY = y;
    lastZ = z;
    let lo = Infinity,
      hi = -Infinity;
    for (let j = 0; j < centers.length; j += 3) {
      const d = x * centers[j] + y * centers[j + 1] + z * centers[j + 2];
      lo = Math.min(lo, d);
      hi = Math.max(hi, d);
    }
    const scale = 65535 / Math.max(1e-8, hi - lo);
    counts.fill(0);
    for (let j = 0, i = 0; i < count; j += 3, i++) {
      const d = x * centers[j] + y * centers[j + 1] + z * centers[j + 2];
      const key = ((hi - d) * scale) | 0;
      bins[i] = key;
      counts[key]++;
    }
    let sum = 0;
    for (let i = 0; i < counts.length; i++) {
      const size = counts[i];
      counts[i] = sum;
      sum += size;
    }
    for (let i = 0; i < count; i++) order[counts[bins[i]]++] = i;
    return order;
  };
}

function textureData(model: GaussianView) {
  const { count, gaussian } = model;
  const data = new Uint32Array(gaussian.buffer, gaussian.byteOffset, count * 9);
  const values = new Uint32Array(1536 * 4 * Math.ceil(count / 512));
  // 3 center floats followed by 6 pairs of half floats, packed into 3 texels.
  for (let i = 0; i < count; i++) {
    const j = i * 12;
    for (let a = 0; a < 3; a++) values[j + a] = data[3 * i + a];
    for (let a = 0; a < 6; a++) values[j + 3 + a] = data[count * 3 + 6 * i + a];
  }
  return values;
}

export function gaussianRenderer(
  gl: WebGL2RenderingContext,
  model: GaussianView,
  isTable: () => boolean,
  tableCenter?: [number, number, number],
) {
  const atlas = gl.createTexture(),
    element = gl.createBuffer(),
    program = gl.createProgram();
  function destroy() {
    gl.useProgram(null);
    gl.deleteTexture(atlas);
    gl.deleteBuffer(element);
    gl.deleteProgram(program);
  }
  try {
    if (!atlas || !element || !program) throw Error();
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw Error();
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error();
    const clip = gl.getUniformLocation(program, "clip"),
      miniature = gl.getUniformLocation(program, "miniature"),
      pixels = gl.getUniformLocation(program, "pixels");
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, "atlas"), 0);
    if (tableCenter) gl.uniform3fv(gl.getUniformLocation(program, "tableCenter"), tableCenter);
    gl.bindTexture(gl.TEXTURE_2D, atlas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32UI,
      1536,
      Math.ceil(model.count / 512),
      0,
      gl.RGBA_INTEGER,
      gl.UNSIGNED_INT,
      textureData(model),
    );
    gl.bindBuffer(gl.ARRAY_BUFFER, element);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (gl.getError() !== gl.NO_ERROR) throw Error();
    const sort = depthOrder(new Float32Array(model.bytes.buffer, 0, model.count * 3));
    return {
      destroy,
      clear(target: WebGLFramebuffer | null, transparent: boolean) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, target);
        if (transparent) gl.clearColor(0, 0, 0, 0);
        else if (isTable()) gl.clearColor(0.034, 0.105, 0.125, 1);
        else gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      },
      draw(transform: Float32Array, x: number, y: number, w: number, h: number) {
        // The study runoff pass can use a different program and vertex array.
        gl.useProgram(program);
        gl.bindBuffer(gl.ARRAY_BUFFER, element);
        gl.disable(gl.DEPTH_TEST);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        const indices = sort(transform);
        if (indices) gl.bufferData(gl.ARRAY_BUFFER, indices, gl.DYNAMIC_DRAW);
        gl.viewport(x, y, w, h);
        gl.uniformMatrix4fv(clip, false, transform);
        gl.uniform1i(miniature, Number(isTable()));
        gl.uniform2f(pixels, w, h);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, model.count);
      },
    };
  } catch {
    destroy();
    throw Error("Could not draw the Gaussian view.");
  }
}
