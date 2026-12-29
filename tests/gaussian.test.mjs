import test from "node:test";
import assert from "node:assert/strict";
import { gaussianFixture } from "./fixtures/gaussian.mjs";
import { parseGaussian } from "../shared/gaussian.ts";
import { readGaussian, half, maxGaussianBytes } from "../landscape/gaussian.ts";
import { depthOrder } from "../landscape/gaussian-gl.ts";
import { stereoSession, launchStereo } from "./browser/fixtures/water-stereo.mjs";

test("local Gaussian file keeps relative cameras and packed centers separate from verified data", async () => {
  const file = gaussianFixture();
  const scene = await readGaussian(new File([file], "garden.lfgauss"));
  assert.equal(scene.count, 4);
  assert.equal(scene.stations.length, 2);
  assert.equal(scene.stations[1].seconds, 1.25);
  assert.equal(scene.stations[0].seconds, undefined);
  assert.equal(scene.gaussian.length, 4 * 36);
  assert.deepEqual(scene.bytes.slice(0, 48), scene.gaussian.slice(0, 48));
  assert.deepEqual([...scene.bytes.slice(48, 51)], [255, 0, 0]);
  assert.equal(scene.origin, undefined);
  assert.equal(half(0xc000), -2);
  assert.equal(half(1), 2 ** -24);
  await assert.rejects(readGaussian(new File([file], "garden.json")));
  await assert.rejects(readGaussian({ name: "garden.lfgauss", size: maxGaussianBytes + 1 }));
});

test("reject trailing or invalid geometry, cameras, reflected bases and malformed coefficients", () => {
  const bad = gaussianFixture();
  assert.throws(() => parseGaussian(new ArrayBuffer(4)));
  assert.throws(() => parseGaussian(bad.buffer.slice(0, -1)));
  assert.throws(() => parseGaussian(new Uint8Array(bad.length + 1).buffer));
  for (const [offset, val, method] of [
    [7, 0, "writeUInt8"],
    [8, 500001],
    [12, 0],
    [16, 2],
    [20, 100, "writeFloatLE"],
    [32, -1, "writeFloatLE"],
    [44, 1, "writeFloatLE"],
    [80, NaN, "writeFloatLE"],
    [96, -0.5, "writeFloatLE"],
    [180, Infinity, "writeFloatLE"],
    [228, 0x7c00, "writeUInt16LE"],
    [236, 0, "writeUInt16LE"],
    [244, 0x5400, "writeUInt16LE"],
    [250, 1, "writeUInt16LE"],
  ]) {
    const bytes = gaussianFixture();
    bytes[method ?? "writeUInt32LE"](val, offset);
    assert.throws(() => parseGaussian(bytes.buffer), "offset " + offset);
  }
});

test("Gaussian counting sort is back-to-front and reuses translated and scaled stereo order", () => {
  const sort = depthOrder(Float32Array.of(0, 0, -3, 0, 0, 1, 0, 0, -4, 0, 0, -3));
  const clip = new Float32Array(16);
  clip[11] = -1;
  assert.deepEqual([...sort(clip)], [2, 0, 3, 1]);
  clip[15] = 2;
  clip[11] = -0.5;
  assert.equal(sort(clip), undefined);
  clip[11] = 1;
  assert.deepEqual([...sort(clip)], [1, 0, 3, 2]);
});

test(
  "WebGL renders local ellipses on screen and in both eyes with tracking loss",
  {
    skip: process.env.LANDFORM_OFFLINE_BROWSER !== "1",
  },
  async () => {
    const { chromium } = await import("playwright");
    const { build } = await import("esbuild");
    const { outputFiles } = await build({
      stdin: {
        contents:
          'export { mountCaptureView } from "./landscape/capture-view.ts";export { parseGaussian } from "./shared/gaussian.ts";',
        resolveDir: process.cwd(),
      },
      bundle: true,
      write: false,
      format: "iife",
      globalName: "Viewer",
      target: "es2022",
    });
    const browser = await chromium.launch({
      args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
    });
    try {
      const page = await browser.newPage({ viewport: { width: 680, height: 540 } });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(6000);
      await page.route("**/*", (route) =>
        route.fulfill({ contentType: "text/html", body: '<main style="width:640px;height:500px"></main>' }),
      );
      await page.goto("http://127.0.0.1/");
      await page.addStyleTag({ path: "capture-view.css" });
      await page.addScriptTag({ content: outputFiles[0].text });
      await page.evaluate(stereoSession);
      const result = await page.evaluate(
        (bytes) => {
          window.scene = Viewer.parseGaussian(new Uint8Array(bytes).buffer);
          window.view = Viewer.mountCaptureView(document.querySelector("main"), scene);
          const gl = document.querySelector("canvas").getContext("webgl2");
          const w = gl.drawingBufferWidth,
            h = gl.drawingBufferHeight;
          const pixels = new Uint8Array(w * h * 4);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          return { error: gl.getError(), red: pixels.filter((v, j) => j % 4 === 0 && v > 180).length };
        },
        [...gaussianFixture()],
      );
      assert.equal(result.error, 0);
      assert.ok(result.red > 2000, JSON.stringify(result));
      const action = (id) => page.locator('[data-view="' + id + '"]');
      await page.locator('[type="range"]').press("ArrowRight");
      assert.match(await page.locator(".capture-station").innerText(), /2 \/ 2/);
      await action("overhead").click();
      assert.equal(await page.evaluate(() => view.pose().pitch), -90);
      await action("table").click();
      const ar = await launchStereo(page, "ar");
      for (const eye of ar) assert.ok(eye.red > 0 && eye.alpha < 65536, JSON.stringify(ar));
      for (const eye of await page.evaluate(() => waterSession.eyes(false))) assert.equal(eye.alpha, 0);
      await page.evaluate(() => waterSession.end());
      await action("camera").click();
      for (const eye of await launchStereo(page, "vr")) assert.ok(eye.red > 20);
      await page.evaluate(() => view.destroy());
      assert.equal(await page.locator("canvas").count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  },
);
