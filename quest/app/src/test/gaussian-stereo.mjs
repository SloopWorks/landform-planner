// Pipe a native upload straight to a pair of fixed-camera WebGL2 draws.
// No project, network service, XR device, scene cache or persisted geometry.
import { execFileSync } from "node:child_process";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { gaussianFixture } from "../../../../tests/fixtures/gaussian.mjs";

const native = fileURLToPath(new URL("../../build/host/site_tests", import.meta.url));
const source = await readFile(new URL("../main/cpp/Renderer.hpp", import.meta.url), "utf8");
const shaders = Object.fromEntries([...source.matchAll(/\*\s*(gaussian[VF]S)\s*=\s*R"\(([\s\S]*?)\)";/g)]
  .map(([, name, code]) => [name, code]));
const backend = process.platform === "darwin" ? "--use-angle=metal" : "--enable-unsafe-swiftshader";
const browser = await chromium.launch({ args: [backend, "--disable-background-networking"] });
const page = await browser.newPage();
await page.route("**/*", route => route.abort());

async function render(input, table, local = false, preview = false) {
  const upload = execFileSync(native, [table ? "--gaussian-table" : "--gaussian-render"], { input, maxBuffer: 28_000_000 });
  const result = await page.evaluate(({ data, shaders, preview, table }) => {
    const buf = Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer;
    const [count, height] = new Uint32Array(buf, 0, 2);
    const eyes = [new Float32Array(buf, 8, 16), new Float32Array(buf, 72, 16)];
    const frame = new Float32Array(buf, 136, 16);
    const [limit] = new Float32Array(buf, 200, 1);
    const ids = new Uint32Array(buf, 204, count);
    const texture = new Float32Array(buf, 204 + count * 4);
    const size = 640, canvas = document.createElement("canvas");
    canvas.width = 2 * size;
    canvas.height = size;
    const gl = canvas.getContext("webgl2", { antialias: false });
    const program = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, shaders.gaussianVS], [gl.FRAGMENT_SHADER, shaders.gaussianFS]]) {
      const id = gl.createShader(type);
      gl.shaderSource(id, "#version 300 es\nprecision highp float;\nvec3 encode(vec3 v){return v;}\n" + src);
      gl.compileShader(id);
      if (!gl.getShaderParameter(id, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(id));
      gl.attachShader(program, id);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.bindVertexArray(gl.createVertexArray());
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, ids, gl.STREAM_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.uniform2f(gl.getUniformLocation(program, "screen"), size, size);
    gl.uniform1f(gl.getUniformLocation(program, "tableSigma"), limit);
    gl.uniform1i(gl.getUniformLocation(program, "table"), table);
    gl.uniformMatrix4fv(gl.getUniformLocation(program, "framing"), false, frame);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,1536,height,0,gl.RGBA,gl.FLOAT,texture);
    const colors = eyes.map((matrix, i) => {
      gl.viewport(i * size, 0, size, size);
      gl.uniformMatrix4fv(gl.getUniformLocation(program, "view"), false, matrix);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      const pixels = new Uint8Array(4 * size * size);
      gl.readPixels(i * size, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      if (gl.getError() !== gl.NO_ERROR) throw Error("Gaussian stereo draw failed");
      return pixels;
    });
    let changed = 0, left = 0, right = 0, red = 0;
    for (let i = 0; i < colors[0].length; i += 4) {
      if (colors[0][i+3] > 32) left++;
      if (colors[1][i+3] > 32) right++;
      if (colors[0][i] > 80 && !colors[0][i+1] && !colors[0][i+2]) red++;
      if (Math.abs(colors[0][i] - colors[1][i]) > 3) changed++;
    }
    return { left, right, red, changed, image: preview ? canvas.toDataURL().split(",")[1] : null };
  }, { data: upload.toString("base64"), shaders, preview, table });
  if (Math.min(result.left, result.right) < 1000 || result.changed < 100 ||
      (!local && result.red < 1000)) throw Error("Expected visible features and stereo disparity");
  console.log(local ? "Local" : "Synthetic", table ? "table" : "camera", "Gaussian stereo passed", {
    left: result.left, right: result.right, changed: result.changed,
  });
  return result.image;
}

try {
  await render(gaussianFixture(), false);
  await render(gaussianFixture(), true);
  if (process.env.LANDFORM_LOCAL_GAUSSIAN) {
    const root = await realpath(new URL("../../../../", import.meta.url));
    const path = await realpath(process.env.LANDFORM_LOCAL_GAUSSIAN);
    if (path.startsWith(root + sep) || (await stat(path)).size > 18_400_020 || !path.endsWith(".lfgauss"))
      throw Error("Use a bounded .lfgauss file outside the checkout");
    const input = await readFile(path);
    for (const table of [false, true]) {
      const preview = process.env.LANDFORM_STEREO_PREVIEW === (table ? "table" : "camera");
      const png = await render(input, table, true, preview);
      const name = path + (table ? ".table.png" : ".stereo.png");
      if (preview) await writeFile(name, Buffer.from(png, "base64"), { mode: 0o600, flag: "wx" });
    }
  }
} finally {
  await browser.close();
}
