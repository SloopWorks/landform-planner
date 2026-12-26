// Standalone shader compatibility check. Chromium's WebGL2 validates the same GLSL ES 3.00
// source. A real compositor, display gamut and passthrough still require an on-headset test.
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const source = await readFile(new URL("../main/cpp/Renderer.hpp", import.meta.url), "utf8");
const shaders = Object.fromEntries([...source.matchAll(/\*\s*(\w+[VF]S)\s*=\s*R"\(([\s\S]*?)\)";/g)]
  .map(([, name, code]) => [name, code]));
const encoders = [...source.matchAll(/"(vec3 encode\(vec3 v\).*?)\\n"/g)].map(([, fn]) => fn);
if (encoders.length !== 2 || Object.keys(shaders).length !== 7) throw Error("Update GLSL extraction");
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
try {
  await (await browser.newPage()).evaluate(({ shaders, encoders }) => {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) throw Error("WebGL2 required for shader checks");
    for (const encode of encoders) {
      const compile = (id, kind) => {
        const shader = gl.createShader(kind);
        gl.shaderSource(shader, "#version 300 es\nprecision highp float;\n" + encode + "\n" + shaders[id]);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(id + gl.getShaderInfoLog(shader));
        return shader;
      };
      for (const [v, f] of [["surfaceVS", "paintFS"], ["panelVS", "paintFS"], ["lineVS", "lineFS"], ["modelVS", "lineFS"], ["skyVS", "lineFS"]]) {
        const program = gl.createProgram();
        gl.attachShader(program, compile(v, gl.VERTEX_SHADER));
        gl.attachShader(program, compile(f, gl.FRAGMENT_SHADER));
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(v + gl.getProgramInfoLog(program));
      }
    }
  }, { shaders, encoders });
  console.log("Linked terrain, cover, sky, panel and line shaders for both color formats");
} finally {
  await browser.close();
}
