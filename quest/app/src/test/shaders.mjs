// Standalone shader compatibility check. Chromium's WebGL2 validates the same GLSL ES 3.00
// source. A real compositor, display gamut and passthrough still require an on-headset test.
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const source = await readFile(new URL("../main/cpp/Renderer.hpp", import.meta.url), "utf8");
const shaders = Object.fromEntries([...source.matchAll(/\*\s*(\w+[VF]S)\s*=\s*R"\(([\s\S]*?)\)";/g)]
  .map(([, name, code]) => [name, code]));
const encoders = [...source.matchAll(/"(vec3 encode\(vec3 v\).*?)\\n"/g)].map(([, fn]) => fn);
if (encoders.length !== 2 || Object.keys(shaders).length !== 13) throw Error("Update GLSL extraction");
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
try {
  await (await browser.newPage()).evaluate(({ shaders, encoders }) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const gl = canvas.getContext("webgl2");
    if (!gl) throw Error("WebGL2 required for shader checks");
    const sample = (x, y) => {
      const pixel = new Uint8Array(4);
      gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      if (gl.getError() !== gl.NO_ERROR) throw Error("Cannot sample test scene");
      return pixel;
    };
    function checkDraw(program, vertex, encode) {
      gl.useProgram(program);
      const slot = (name) => gl.getUniformLocation(program, name);
      const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
      gl.uniformMatrix4fv(slot("view"), false, identity);
      gl.bindVertexArray(gl.createVertexArray());
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enableVertexAttribArray(0);
      if (vertex === "gaussianVS") {
        gl.uniformMatrix4fv(slot("framing"), false, identity);
        gl.uniform1f(slot("tableSigma"), 1);
        // Actual 3-texel layout. A red horizontal Gaussian and a half-opacity
        // blue one in front verify both anisotropy and premultiplied compositing.
        const data = new Float32Array([
          0,0,0,1, .12,0,0,.004, 0,.01,65280,0,
          0,0,0,.5, .12,0,0,.004, 0,.01,0,255,
        ]);
        gl.bufferData(gl.ARRAY_BUFFER, new Uint32Array([0,1]), gl.STREAM_DRAW);
        gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, 0, 0);
        gl.vertexAttribDivisor(0, 1);
        gl.uniform2f(slot("screen"), 32, 32);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        function paint() {
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,6,1,0,gl.RGBA,gl.FLOAT,data);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 2);
        }
        paint();
        const center = sample(16, 16);
        if (center[0] < 110 || center[2] < 110 || center[3] < 230)
          throw Error("Splats must blend back to front");
        if (sample(23,16)[3] < 60 || sample(16,23)[3]) throw Error("Elliptical projection expected");
        // A rotated covariance should tilt the footprint along the diagonal.
        data[7] = data[4] = .06;
        data[5] = .057;
        data[15] = 0;
        paint();
        if (sample(21,21)[3] < 60 || sample(21,10)[3]) throw Error("Lost ellipse orientation");
        gl.uniform1i(slot("table"), 1);
        data[2] = 8;
        paint();
        if (sample(16,16)[3]) throw Error("Distant centers should not cover the table");
        gl.uniform1i(slot("table"), 0);
        const behind = [...identity];
        behind[15] = -.1;
        gl.uniformMatrix4fv(slot("view"), false, behind);
        paint();
        if (sample(16,16)[3]) throw Error("Splat behind eye");
        gl.disable(gl.BLEND);
        gl.bindTexture(gl.TEXTURE_2D, null);
      } else if (vertex === "flowVS") {
        // Real instance layout and two-pass bank, with stations in terrain feet.
        const data = new Float32Array([
          -13.5 / 16, .5 / 16, 0, 14.5 / 16, .5 / 16, 0, .33, .85, 1, 0, 28, 0, 8.5 / 16, 8.5 / 16,
        ]);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        for (let k = 0; k < 5; k++) {
          gl.enableVertexAttribArray(k);
          gl.vertexAttribPointer(k, k === 4 ? 2 : 3, gl.FLOAT, false, 56, k * 12);
          gl.vertexAttribDivisor(k, 1);
        }
        gl.uniform2f(slot("screen"), 32, 32);
        gl.uniform1f(slot("spacing"), 28);
        gl.uniform1f(slot("selected"), -1);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        function paint(phase) {
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.uniform1f(slot("phase"), phase);
          for (const bank of [1, 0]) {
            gl.uniform1i(slot("bank"), bank);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1);
          }
        }
        paint(.25);
        if (sample(9, 16)[0] < 238 || sample(23, 16)[0] > 150 || sample(9, 12)[3])
          throw Error("Runoff crest or bank misplaced");
        paint(.75);
        if (sample(9, 16)[0] > 150 || sample(23, 16)[0] < 238)
          throw Error("Runoff pulse must move downstream");
        gl.uniform1f(slot("selected"), 0);
        paint(.75);
        if (sample(20, 20)[0] < 200 || sample(20, 20)[2] > 100)
          throw Error("Selected reach needs a gold bank");
        gl.uniform1i(slot("lifeSize"), 1);
        gl.uniform1i(slot("field"), 1);
        paint(.75);
        if (sample(23, 24)[0] < 238 || sample(9, 12)[3])
          throw Error("Field ribbons must use saved heights");
        // Behind the near plane the draw must leave passthrough clear.
        const behind = [...identity];
        behind[15] = -.1;
        gl.uniformMatrix4fv(slot("view"), false, behind);
        paint(.75);
        if (sample(23, 24)[3]) throw Error("Runoff behind eye");
        gl.disable(gl.BLEND);
      } else if (vertex === "siteVS") {
        // Same split buffer as the lab, one green point at the image center.
        const data = new Uint8Array(15);
        data[13] = 128;
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 3, gl.UNSIGNED_BYTE, true, 0, 12);
        gl.uniform1f(slot("pointScale"), 12);
        gl.uniform1f(slot("depthRange"), 19);
        gl.drawArrays(gl.POINTS, 0, 1);
        const green = encode.includes("pow") ? 255 * (128 / 255) ** 2.2 : 128;
        if (Math.abs(sample(16, 16)[1] - green) > 1 || sample(10, 10)[3] !== 0)
          throw Error("Site point color or shape");
        gl.enable(gl.DEPTH_TEST);
        gl.uniform1f(slot("depthRange"), 700010);
        const visible = (distance) => {
          const view = [...identity];
          // At the center ray, reproduce a 0.046 m to 2 km eye projection.
          view[14] = ((2000 + .046) * distance - 2 * .046 * 2000) / (2000 - .046);
          view[15] = distance;
          gl.uniformMatrix4fv(slot("view"), false, view);
          gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
          gl.drawArrays(gl.POINTS, 0, 1);
          return sample(16, 16)[3] > 0;
        };
        if (!visible(500000) || visible(.01) || visible(800000)) throw Error("Site camera clipping");
        gl.disable(gl.DEPTH_TEST);
      } else {
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,0, 1,-1,0, 0,1,0]), gl.STATIC_DRAW);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
        gl.vertexAttrib3f(2, .3, 1, 0);
        const shade = (relief) => {
          gl.uniform1f(slot("relief"), relief);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          return sample(16, 16)[1];
        };
        if (!(shade(1) > shade(4))) throw Error("Terrain shading must follow relief");
      }
    }
    for (const encode of encoders) {
      const compile = (id, kind) => {
        const shader = gl.createShader(kind);
        gl.shaderSource(shader, "#version 300 es\nprecision highp float;\n" + encode + "\n" + shaders[id]);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(id + gl.getShaderInfoLog(shader));
        return shader;
      };
      for (const [v, f] of [["surfaceVS", "paintFS"], ["panelVS", "paintFS"], ["lineVS", "lineFS"], ["modelVS", "lineFS"], ["skyVS", "lineFS"], ["siteVS", "siteFS"], ["gaussianVS", "gaussianFS"], ["flowVS", "flowFS"]]) {
        const program = gl.createProgram();
        gl.attachShader(program, compile(v, gl.VERTEX_SHADER));
        gl.attachShader(program, compile(f, gl.FRAGMENT_SHADER));
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(v + gl.getProgramInfoLog(program));
        if (v === "surfaceVS" || v === "siteVS" || v === "gaussianVS" || v === "flowVS") checkDraw(program, v, encode);
      }
    }
  }, { shaders, encoders });
  console.log("Linked all shaders and sampled animated runoff, terrain relief, site points and Gaussian ellipses in both color formats");
} finally {
  await browser.close();
}
