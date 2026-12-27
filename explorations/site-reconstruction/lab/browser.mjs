// Run against a fresh, local lab. All inputs are synthetic.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1230, height: 800 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (e) => {
  if (e.type() === "error" && !e.text().includes("422")) errors.push(e.text());
});
page.on("request", (r) => {
  if (!r.url().startsWith("http://127.0.0.1:8846/") && !r.url().startsWith("blob:"))
    errors.push("Unexpected network request");
});
const player = page.frameLocator("iframe");
const shot = async (name) => {
  if (process.env.CAPTURE_SHOTS)
    await page.screenshot({ path: process.env.CAPTURE_SHOTS + "/" + name + ".png", fullPage: true });
};
try {
  await page.goto("http://127.0.0.1:8846");
  await shot("index");
  await page.locator("#demo").click();
  await page.waitForSelector("#solve:enabled");
  await page.waitForSelector("#photo:visible");
  await shot("marks");
  await page.locator("#editor details summary").click();
  const targetsDownload = page.waitForEvent("download");
  await page.locator("#targets").click();
  const reference = JSON.parse(await readFile(await (await targetsDownload).path()));
  assert.deepEqual(reference.targets.G, [2, 1.5, -0.9]);
  assert.equal(reference.format, "landform-lab-eus-m-1");
  await page.locator("#editor details summary").click();
  await page.locator("#marks button").nth(6).click();
  await page.locator("#xyz input").nth(1).fill("3");
  await page.locator("#solve").click();
  await page.locator("#status").filter({ hasText: "Failed check" }).waitFor({ timeout: 90000 });
  assert.ok(await page.locator("#result").isHidden());
  await page.locator("#xyz input").nth(1).fill("1.5");
  await page.locator("#solve").click();
  await player.locator("#table").waitFor({ timeout: 30000 });
  await shot("result");
  if (process.env.TEST_BRUSH === "1") {
    // Optional local GPU journey. The server chooses its executable at startup.
    const saved = page.waitForEvent("download", { timeout: 1850000 });
    await page.locator("#render").click();
    const file = await saved;
    assert.equal(file.suggestedFilename(), "private-splats.html");
    const source = await file.path();
    const html = await readFile(source, "utf8");
    assert.ok(!/eyeEUS|timestampNs|addToTrainingCoordinates|observations/.test(html));
    const viewer = await browser.newPage({ viewport: { width: 390, height: 844 } });
    viewer.on("pageerror", (e) => errors.push(e.message));
    viewer.on("request", (r) => {
      if (/^https?:/.test(r.url())) errors.push("Unexpected viewer network request");
    });
    // Playwright stores downloads under an extensionless ID. Use the actual HTML extension.
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "synthetic-viewer-"));
    try {
      const target = join(dir, "synthetic.html");
      await file.saveAs(target);
      await viewer.goto(pathToFileURL(target).href);
      await viewer.locator("#loading").waitFor({ state: "hidden" });
      assert.equal(await viewer.evaluate(() => document.documentElement.scrollWidth), 390);
      assert.ok(await viewer.locator("#compare").isHidden());
      const visible = await viewer.locator("canvas").evaluate((canvas) => {
        const gl = canvas.getContext("webgl2");
        const rgb = new Uint8Array(64 * 64 * 4);
        gl.readPixels(50, 60, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, rgb);
        return gl.getError() === 0 && rgb.filter((x, i) => i % 4 === 0 && x > 24).length > 500;
      });
      assert.ok(visible);
      await viewer.locator("#fit").click();
      await viewer.locator("#dots").click();
      await viewer.locator("#step").press("End");
      await viewer.locator("#reset").click();
      await viewer.locator("#info").click();
      await viewer.locator("#exit").click();
      console.log("Local Brush training, download and offline phone-sized viewer passed");
    } finally {
      await viewer.close();
      await rm(dir, { force: true, recursive: true });
    }
  }
  const dl = page.waitForEvent("download");
  await page.locator("#save").click();
  const buffer = await readFile(await (await dl).path());
  const json = JSON.parse(buffer);
  assert.ok(json.demo && json.count > 10000 && json.maximum[0] < 0.02);
  assert.ok(!buffer.includes("observations") && !buffer.includes("datum"));
  await player.locator("#walk").click();
  const station = await player.locator("#station").textContent();
  await player.locator("#next").click();
  assert.notEqual(await player.locator("#station").textContent(), station);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot("phone");
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 390);
  await page.locator("#clear").click();
  await page.waitForSelector("#entry");
  await page
    .locator("#files")
    .setInputFiles([{ name: "wrong.json", mimeType: "application/json", buffer: Buffer.from("{}") }]);
  await page.locator("#status").filter({ hasText: "target JSON" }).waitFor();
  // Synthetic WebXR with two independent viewports in a real WebGL context.
  await page.addInitScript(() => {
    const eye = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const projection = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -0.06, 0]);
    const eyes = [0, 1].map((i) => {
      const matrix = eye.slice();
      matrix[12] = i === 0 ? 0.03 : -0.03;
      return { i, projectionMatrix: projection, transform: { inverse: { matrix } } };
    });
    class TestSession extends EventTarget {
      visibilityState = "visible";
      constructor(options) {
        super();
        this.optionalFeatures = options.optionalFeatures;
      }
      async requestReferenceSpace() {
        return (this.space = new EventTarget());
      }
      input(type, inputSource) {
        this.dispatchEvent(Object.assign(new Event(type), { inputSource }));
      }
      // Read the model in the last eye's actual clip matrix. This fixture
      // has unit focal lengths, no head rotation and only an eye X offset.
      model() {
        const gl = this.renderState.baseLayer.gl;
        const program = gl.getParameter(gl.CURRENT_PROGRAM);
        const m = gl.getUniform(program, gl.getUniformLocation(program, "clip"));
        return {
          scale: m[5],
          turn: Math.atan2(m[8], m[0]),
          center: [m[12], m[13], m[15]],
        };
      }
      updateRenderState(s) {
        this.renderState = s;
      }
      requestAnimationFrame(fn) {
        this.fn = fn;
      }
      end() {
        this.dispatchEvent(new Event("end"));
      }
      tick(tracked = true) {
        const pose = { transform: { matrix: eye }, views: eyes };
        const locate = (grip) => {
          if (!grip.position) return null;
          const matrix = eye.slice();
          matrix.set(grip.position, 12);
          return { transform: { matrix }, emulatedPosition: grip.emulated };
        };
        this.fn(1, {
          session: this,
          getViewerPose: () => (tracked ? pose : null),
          getPose: locate,
          getJointPose: locate,
        });
        const gl = this.renderState.baseLayer.gl;
        return eyes.map(({ i }) => {
          const rgba = new Uint8Array(144 * 144 * 4);
          gl.readPixels(144 * i, 0, 144, 144, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
          return rgba.filter((x, j) => j % 4 === 0 && x > 60).length;
        });
      }
    }
    Object.defineProperty(navigator, "xr", {
      value: {
        isSessionSupported: async () => true,
        requestSession: async (_, options) => (window.sim = new TestSession(options)),
      },
    });
    WebGL2RenderingContext.prototype.makeXRCompatible = async () => {};
    window.XRWebGLLayer = class {
      constructor(s, gl) {
        this.gl = gl;
        this.framebuffer = null;
      }
      getViewport(v) {
        return { x: v.i * 144, y: 0, width: 144, height: 144 };
      }
    };
  });
  await page.goto("http://127.0.0.1:8846/player.html");
  const load = (payload) =>
    page
      .locator("#file")
      .setInputFiles({ name: "sample.json", mimeType: "application/json", buffer: payload });
  await load(Buffer.from(JSON.stringify({ ...json, maximum: [0, 1] })));
  await page.locator("#message").filter({ hasText: "Cannot read" }).waitFor();
  await load(buffer);
  await page.waitForSelector("#table");
  await page.locator("#table").click();
  await shot("standalone");
  for (const mode of ["table", "walk"]) {
    await page.locator("#" + mode).click();
    await page.locator("#vr").click();
    await page.waitForFunction(() => window.sim?.fn);
    const pixels = await page.evaluate((mode) => {
      const s = window.sim;
      const result = [s.tick()];
      const initial = s.model();
      result.push(s.tick(false));
      result.push(s.tick());
      const sample = () => {
        s.tick();
        return s.model();
      };
      const left = { position: [-0.2, 0, -0.5] };
      const right = { position: [0.2, 0, -0.5] };
      const controllers = [left, right].map((gripSpace) => ({ gripSpace }));
      const hands = [left, right].map((tip) => ({
        hand: new Map([["index-finger-tip", tip]]),
      }));
      function begin(pair) {
        for (const source of pair) s.input("selectstart", source);
        s.tick();
      }
      function end([a, b]) {
        s.tick();
        // Exercise both release orders. Neither source should turn a step.
        s.input("select", a);
        s.input("selectend", a);
        s.input("selectend", b);
        s.input("select", b);
        return sample();
      }
      const checks = { result, initial, optionalFeatures: s.optionalFeatures };
      begin(controllers);
      right.position = [-0.2, 0.6, 0.3]; // +90° in XZ and double the distance. Ignore lift.
      checks.spread = sample();
      if (mode === "table") {
        checks.released = end(controllers);
        begin(hands);
        right.position = [0.2, 0, -0.5]; // Return by pinching with tracked fingertips.
        checks.pinch = end(hands);
        for (const loss of ["joint", "head", "reset", "removed"]) {
          begin(hands);
          if (loss === "joint") {
            right.position = null;
            s.tick();
          } else if (loss === "head") s.tick(false);
          else if (loss === "reset") s.space.dispatchEvent(new Event("reset"));
          else
            s.dispatchEvent(
              Object.assign(new Event("inputsourceschange"), {
                removed: [hands[0]],
              }),
            );
          right.position = [-0.2, 0, 0.3];
          checks[loss] = end(hands);
          right.position = [0.2, 0, -0.5];
        }
      }
      const before = document.querySelector("#station").textContent;
      const [source] = controllers;
      s.input("selectstart", source);
      s.input("select", source);
      s.input("selectend", source);
      checks.single = sample();
      checks.advanced = document.querySelector("#station").textContent !== before;
      s.end();
      return checks;
    }, mode);
    const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, a + " != " + b);
    const { initial, spread, single } = pixels;
    if (mode === "table") {
      assert.ok(pixels.optionalFeatures.includes("hand-tracking"));
      close(initial.center[1], -0.9);
      close(initial.center[2], 1.2);
      close(spread.scale, 2 * initial.scale);
      close(spread.turn, initial.turn - Math.PI / 2);
      assert.deepEqual(spread.center, initial.center);
      assert.deepEqual(pixels.released, spread);
      for (const key of ["pinch", "joint", "head", "reset", "removed"]) {
        close(pixels[key].scale, initial.scale);
        close(pixels[key].turn, initial.turn);
        assert.deepEqual(pixels[key].center, initial.center);
      }
      close(single.turn, initial.turn + Math.PI / 8);
      assert.equal(pixels.advanced, false);
    } else {
      assert.deepEqual(spread, initial);
      assert.equal(pixels.advanced, true);
      close(initial.scale, 1);
      close(single.scale, 1);
    }
    assert.ok(pixels.result[0].every((n) => n > 30));
    assert.deepEqual(pixels.result[1], [0, 0]);
    assert.ok(pixels.result[2].every((n) => n > 30));
  }
  assert.deepEqual(errors, []);
  console.log(
    "Desktop and phone player, export reopen, stereo, paired VR gestures and tracking recovery passed.",
  );
} finally {
  if (await page.locator("#clear").isVisible()) await page.locator("#clear").click();
  await browser.close();
}
