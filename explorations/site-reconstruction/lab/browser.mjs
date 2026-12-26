// Run against a fresh, local lab. All inputs are synthetic.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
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
      async requestReferenceSpace() {
        return new EventTarget();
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
        this.fn(1, { session: this, getViewerPose: () => (tracked ? pose : null) });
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
        requestSession: async () => (window.sim = new TestSession()),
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
    const pixels = await page.evaluate(() => {
      const s = window.sim;
      const result = [s.tick(), s.tick(false)];
      s.dispatchEvent(new Event("select"));
      result.push(s.tick());
      s.end();
      return result;
    });
    assert.ok(pixels[0].every((n) => n > 30));
    assert.deepEqual(pixels[1], [0, 0]);
    assert.ok(pixels[2].every((n) => n > 30));
  }
  assert.deepEqual(errors, []);
  console.log(
    "Desktop and phone-sized player, failed check, correction, export reopen and simulated stereo passed.",
  );
} finally {
  if (await page.locator("#clear").isVisible()) await page.locator("#clear").click();
  await browser.close();
}
