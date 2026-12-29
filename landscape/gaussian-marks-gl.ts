import type { GaussianMarks } from "./gaussian-marks.ts";

// Expand after projection to hold a consistent screen width in each eye.
// Crop at the near plane first. A segment crossing the camera must never
// grow a reflected tail on the opposite side of the screen.
const vertex = `
attribute vec3 start, finish, ink;
attribute vec2 corner;
uniform mat4 clip;
uniform vec2 pixel;
uniform bool pin;
varying highp vec3 stroke;
varying mediump vec3 tint;
void main() {
  gl_Position=vec4(2.,2.,2.,1.);
  vec4 a=clip*vec4(start,1.);
  vec4 b=clip*vec4(finish,1.);
  float na=a.z+a.w, nb=b.z+b.w;
  if(na<0. && nb<0.)return;
  if(na<0.)a=mix(a,b,na/(na-nb));
  else if(nb<0.)b=mix(b,a,nb/(nb-na));
  float fa=a.w-a.z, fb=b.w-b.z;
  if(fa<0. && fb<0.)return;
  if(fa<0.)a=mix(a,b,fa/(fa-fb));
  else if(fb<0.)b=mix(b,a,fb/(fb-fa));
  if(a.w<=0. || b.w<=0.)return;
  vec2 p=a.xy/a.w/pixel;
  vec2 delta=b.xy/b.w/pixel-p;
  float span=length(delta);
  vec2 dir=span>.001?delta/span:vec2(1.,0.);
  float radius=pin?9.:4.;
  vec2 local=vec2(corner.x*(span+2.*radius)-radius,corner.y*radius);
  stroke=vec3(local,span);
  tint=ink;
  gl_Position=vec4((p+dir*local.x+vec2(-dir.y,dir.x)*local.y)*pixel,0.,1.);
}`;
const fragment = `
precision highp float;
uniform bool pin, outline;
varying highp vec3 stroke;
varying mediump vec3 tint;
void main() {
  float d=length(vec2(stroke.x-clamp(stroke.x,0.,stroke.z),stroke.y));
  float r=pin ? (outline?8.:6.) : (outline?3.3:1.8);
  float alpha=1.-smoothstep(r-.5,r+.5,d);
  vec3 rgb=outline ? vec3(.063,.169,.2) : tint;
  gl_FragColor=vec4(rgb,alpha);
}`;

type Compile = (vertex: string, fragment: string, attributes: string[]) => WebGLProgram;

/** Static geometry, drawn last, over both appearance and optional runoff.
 * No frame-time ground sampling or annotation processing. */
export function markRenderer(
  gl: WebGLRenderingContext,
  { rows, segments, pins }: GaussianMarks,
  compile: Compile,
) {
  const program = compile(vertex, fragment, ["start", "finish", "ink", "corner"]);
  const gpu = "createVertexArray" in gl ? (gl as WebGL2RenderingContext) : undefined;
  const vao = gpu?.createVertexArray();
  const buffer = gl.createBuffer();
  const corners = gpu?.createBuffer();
  function destroy() {
    if (vao) gpu?.deleteVertexArray(vao);
    if (corners) gl.deleteBuffer(corners);
    gl.deleteBuffer(buffer);
  }
  const camera = gl.getUniformLocation(program, "clip");
  const pixel = gl.getUniformLocation(program, "pixel");
  const pin = gl.getUniformLocation(program, "pin");
  const outline = gl.getUniformLocation(program, "outline");
  const quad = [0, -1, 1, -1, 0, 1, 1, 1];
  try {
    if (!buffer || (gpu && (!vao || !corners))) throw Error();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    if (gpu && vao && corners) {
      gl.bufferData(gl.ARRAY_BUFFER, rows, gl.STATIC_DRAW);
      gpu.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, corners);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(quad), gl.STATIC_DRAW);
      gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 0, 0);
      for (let i = 0; i < 4; i++) {
        gl.enableVertexAttribArray(i);
        if (i < 3) gpu.vertexAttribDivisor(i, 1);
      }
      gpu.bindVertexArray(null);
    } else {
      // Center-only WebGL 1 fallback has no guaranteed instancing or VAO.
      const data = new Float32Array((pins + segments) * 6 * 11);
      let i = 0;
      for (let j = 0; j < rows.length; j += 9) {
        const row = rows.subarray(j, j + 9);
        for (const k of [0, 2, 4, 4, 2, 6]) {
          data.set(row, i);
          i += 9;
          data[i++] = quad[k];
          data[i++] = quad[k + 1];
        }
      }
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    }
    if (gl.getError() !== gl.NO_ERROR) throw Error();
  } catch {
    destroy();
    throw Error("Could not draw the shared marks.");
  }
  function pass(isPin: boolean, offset: number, count: number) {
    if (!count) return;
    gl.uniform1i(pin, Number(isPin));
    for (let i = 0; i < 3; i++)
      gl.vertexAttribPointer(i, 3, gl.FLOAT, false, gpu ? 36 : 44, (gpu ? 36 * offset : 0) + i * 12);
    // Draw all outlines before their fills to keep joins continuous.
    for (let i = 1; i >= 0; i--) {
      gl.uniform1i(outline, i);
      if (gpu) gpu.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      else gl.drawArrays(gl.TRIANGLES, 6 * offset, 6 * count);
    }
  }
  return {
    destroy,
    draw(matrix: Float32Array, width: number, height: number) {
      if (gpu && vao) gpu.bindVertexArray(vao);
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      if (!gpu) {
        gl.enableVertexAttribArray(2);
        gl.enableVertexAttribArray(3);
        gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 44, 36);
      }
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniformMatrix4fv(camera, false, matrix);
      const scale = Math.max(0.85, Math.min(2.5, height / 560));
      gl.uniform2f(pixel, (2 * scale) / width, (2 * scale) / height);
      pass(false, 0, segments);
      pass(true, segments, pins);
      if (gpu) gpu.bindVertexArray(null);
      else {
        gl.disableVertexAttribArray(2);
        gl.disableVertexAttribArray(3);
        gl.enable(gl.DEPTH_TEST);
      }
    },
  };
}
