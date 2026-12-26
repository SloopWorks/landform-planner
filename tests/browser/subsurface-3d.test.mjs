import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";

const source = new URL(process.env.LANDFORM_URL || "../../index.html", import.meta.url);
source.hash = "subsurface";
let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
});
after(async () => browser?.close());

async function open(t, failShader = false) {
  const page = await browser.newPage({ viewport: { width: 1366, height: 820 } });
  page.setDefaultTimeout(16000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  if (failShader)
    await page.addInitScript(() => {
      const p = WebGLRenderingContext.prototype,
        original = p.shaderSource;
      p.shaderSource = function (shader, src) {
        // Exercise just the optional cutaway fallback, retaining regular terrain.
        return original.call(this, shader, src.includes("uPixelDepth") ? "#error no section shader" : src);
      };
    });
  await page.goto(source.href);
  const canvas = page.locator("#terrain-3d");
  await canvas.waitFor();
  await page.locator("[data-choose='ss-depth']").waitFor();
  return { page, canvas, act: (action) => page.locator('[data-do="' + action + '"]').click() };
}

test("the WebGL cut face is clipped, depth-pickable, and restores ordinary 3D", async (t) => {
  const { page, canvas, act } = await open(t);
  const wait = async (mode, cut) => {
    await page.locator('#terrain-3d[data-subsurface="' + mode + '"][data-cut="' + cut + '"]').waitFor();
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    assert.equal(await canvas.evaluate((c) => c.getContext("webgl").getError()), 0);
  };
  await wait("surface", "left");
  const top = Number(await canvas.getAttribute("data-cut-vertices"));
  assert.ok(top > 0 && Number(await canvas.getAttribute("data-curtain-vertices")) > 0);
  const endpoints = page.locator(".terrain-review-pins[data-section] span");
  assert.deepEqual(await endpoints.allTextContents(), ["A", "B"]);
  // Find the cyan depth trace on the rendered cut face. Inspect below it,
  // away from the probe and endpoints, without assuming a fixed CSS size.
  const point = await canvas.evaluate((c) => {
    const gl = c.getContext("webgl");
    const rect = c.getBoundingClientRect();
    const x = Math.floor(c.width * 0.4);
    const data = new Uint8Array(c.height * 4);
    gl.readPixels(x, 0, 1, c.height, gl.RGBA, gl.UNSIGNED_BYTE, data);
    for (let row = 1; row < c.height - 1; row++) {
      const k = row * 4;
      if (data[k] > 100 && data[k] < 190 && data[k + 1] > 214 && data[k + 2] > 214) {
        return { x: (x / c.width) * rect.width, y: (1 - row / c.height) * rect.height + 10 };
      }
    }
  });
  assert.ok(point, "visible depth trace");
  const original = Number(await canvas.getAttribute("data-section-depth"));
  await canvas.click({ position: point });
  await page.waitForFunction(
    (d) => Number(document.querySelector("#terrain-3d").dataset.sectionDepth) > d,
    original,
  );
  const depth = Number(await canvas.getAttribute("data-section-depth"));
  assert.equal(Number(await page.locator('[data-choose="ss-depth"]').inputValue()), depth);
  await page.locator('[data-section="ss-display"] summary').click();
  await page.locator('[data-choose="ss-side"]').selectOption("right");
  await wait("surface", "right");
  assert.ok(Number(await canvas.getAttribute("data-curtain-vertices")) > 0);
  await act("ss-mode:depth");
  await wait("depth", "off");
  assert.ok(Number(await canvas.getAttribute("data-cut-vertices")) > top);
  await act("ss-mode:level");
  await wait("level", "off");
  await act("mode:land");
  await page.locator("#terrain-3d:not([data-subsurface])").waitFor();
  assert.equal(await endpoints.count(), 0);
  assert.equal(await canvas.evaluate((c) => c.getContext("webgl").getError()), 0);
});

test("a device unable to compile the optional slice shader still offers the profile and terrain", async (t) => {
  const { page, canvas, act } = await open(t, true);
  await page.locator('#terrain-3d[data-subsurface="unavailable"]').waitFor();
  const status = page.locator('#map-stage [role="status"]').filter({ hasText: "3D section is unavailable" });
  await status.waitFor();
  assert.ok(await page.locator("#ss-section").isVisible());
  assert.ok(await canvas.isVisible());
  await act("mode:land");
  await status.waitFor({ state: "detached" });
  assert.equal(await canvas.getAttribute("data-subsurface"), null);
});

test("storm pulses redraw the exposed wall, pause, and stop when the storm has no input", async (t) => {
  const { page, canvas, act } = await open(t);
  const playing = async (state) =>
    page.locator('#terrain-3d[data-section-flow-playing="' + state + '"]').waitFor();
  await act("ss-tab:water");
  const pause = page.locator('[data-choose="ss-water-paused"]');
  await pause.uncheck();
  await playing(true);
  const frameChange = () =>
    canvas.evaluate(async (c) => {
      const gl = c.getContext("webgl");
      const read = () => {
        const bytes = new Uint8Array(c.width * c.height * 4);
        gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        return bytes;
      };
      const before = read();
      await new Promise((r) => setTimeout(r, 340));
      const after = read();
      let diff = 0;
      for (let i = 0; i < after.length; i += 4) if (Math.abs(after[i] - before[i]) > 10) diff++;
      return [diff, gl.getError()];
    });
  const [diff, error] = await frameChange();
  assert.equal(error, 0);
  assert.ok(diff > 10, "moving pixels on the 3D canvas");
  await pause.check();
  await playing(false);
  assert.deepEqual(await frameChange(), [0, 0]);
  await pause.uncheck();
  await playing(true);
  await page.locator("#view-map").click();
  await page.waitForFunction(
    () => document.querySelector("#terrain-3d").dataset.sectionFlowPlaying !== "true",
  );
  await page.locator("#view-terrain").click();
  await playing(true);
  const recovered = await canvas.evaluate((c) => {
    const loss = c.getContext("webgl").getExtension("WEBGL_lose_context");
    if (!loss) return null;
    return new Promise((resolve) => {
      let stopped = false;
      c.addEventListener("webglcontextrestored", () => resolve(stopped), { once: true });
      c.addEventListener(
        "webglcontextlost",
        () => {
          stopped = c.dataset.sectionFlowPlaying !== "true";
          setTimeout(() => loss.restoreContext(), 80);
        },
        { once: true },
      );
      loss.loseContext();
      setTimeout(() => resolve(false), 4000);
    });
  });
  if (recovered !== null) assert.ok(recovered, "stops wall frames during context loss");
  await playing(true);
  await page.locator('[data-choose="ss-water-time"]').evaluate((el) => {
    el.value = "0";
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await playing(false);
  assert.equal(await canvas.evaluate((c) => c.getContext("webgl").getError()), 0);
});
