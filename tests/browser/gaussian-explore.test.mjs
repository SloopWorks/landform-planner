import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { gaussianFixture } from "../fixtures/gaussian.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
});
after(() => browser?.close());

// The starter lens looks down -Z from 3.2. Red and green are at depths
// 2.4 and 4.8, vertically separated but at the same horizontal bearing.
// Blue would be visible if the behind-eye or far clipping check regressed.
function targets(x = 0) {
  const data = gaussianFixture();
  if (x) {
    // Roll the second camera of the second visit by 180 degrees.
    data.writeFloatLE(-1, 100 + 3 * 4);
    data.writeFloatLE(-1, 100 + 7 * 4);
  }
  const centers = [
    [x, 0.24, 0.8],
    [x, -0.48, -1.6],
    [0, 0, 5],
    [0, 0, -300],
  ];
  centers.forEach((center, i) => {
    const start = 228 + 24 * i;
    center.forEach((value, j) => {
      data.writeFloatLE(value, 180 + 12 * i + 4 * j);
      data.writeUInt16LE(j === Math.min(i, 2) ? 0x4000 : 0xc000, start + 2 + 2 * j); // SH DC ±2
      data.writeUInt16LE(0xc200, start + 16 + 2 * j); // log sigma -3
    });
  });
  return data;
}

async function openScene(t, phone = false) {
  const viewport = phone ? { width: 360, height: 780 } : { width: 1200, height: 800 };
  const page = await browser.newPage({
    viewport,
    hasTouch: phone,
    isMobile: phone,
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(15000);
  await page.route(/^https?:/, (route) => route.abort());
  // Allow readback after input has stopped without changing the production shaders.
  await page.addInitScript(() => {
    const context = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, options) {
      if (kind === "webgl2" && this.closest(".capture-view"))
        options = { ...options, preserveDrawingBuffer: true };
      return context.call(this, kind, options);
    };
  });
  await page.goto(new URL("../../index.html#model", import.meta.url).href);
  await page.locator("#sm-layer option[value=soil]").waitFor({ state: "attached" });
  await page.click(".site-model nav [data-site=capture]");
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.click(".site-model [data-site=pick]"),
  ]);
  await picker.setFiles([
    {
      name: "Garden.lfgauss",
      mimeType: "application/octet-stream",
      buffer: targets(),
    },
    {
      name: "Pond.lfgauss",
      mimeType: "application/octet-stream",
      buffer: targets(0.2),
    },
  ]);
  await page.waitForSelector("#sm-scene:enabled");
  const view = (id) => page.locator(`.capture-view [data-view="${id}"]`);
  const canvas = page.locator(".capture-view canvas");
  assert.ok(await page.locator(".capture-bearing").isHidden(), "test requires splats, not point fallback");
  assert.equal(await page.locator("#sm-confirm, [data-site=compare]").count(), 0);
  return { page, canvas, view };
}

async function centers(page, frames = 0) {
  // Sample actual output, independently of the viewer's motion and camera code.
  return page.evaluate(async (frames) => {
    for (let i = 0; i < frames; i++) await new Promise(requestAnimationFrame);
    const canvas = document.querySelector(".capture-view canvas");
    const gl = canvas.getContext("webgl2");
    const { width: w, height: h } = canvas;
    const pixels = new Uint8Array(4 * w * h);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    if (gl.getError()) throw Error("WebGL readback failed");
    const sum = [0, 0],
      x = [0, 0],
      y = [0, 0];
    for (let p = 0; p < w * h; p++) {
      if (pixels[4 * p + 2]) throw Error("Blue target outside clip planes appeared");
      for (let c = 0; c < 2; c++) {
        const weight = pixels[4 * p + c];
        x[c] += weight * ((p % w) + 0.5 - w / 2);
        y[c] += weight * (Math.floor(p / w) + 0.5 - h / 2);
        sum[c] += weight;
      }
    }
    if (sum.some((s) => s < 1000)) throw Error("Expected both projected ellipses");
    return {
      near: x[0] / sum[0],
      far: x[1] / sum[1],
      up: y[0] / sum[0],
      down: y[1] / sum[1],
    };
  }, frames);
}

async function stopped(page) {
  const position = await centers(page, 1); // Flush a pending input or resize draw.
  assert.deepEqual(await centers(page, 4), position, "motion continued without active input");
  return position;
}

test("Gaussian exploration moves continuously with inverse-depth parallax and returns to the selected camera", async (t) => {
  const { page, view, canvas } = await openScene(t);
  const initial = await centers(page, 2);
  await view("explore").click();
  assert.ok(await canvas.evaluate((c) => document.activeElement === c));
  const generated = page.locator(".capture-view .explore-label");
  assert.ok(await generated.isVisible());
  assert.match(await generated.innerText(), /generated/i);
  assert.ok(await page.locator(".capture-station").isHidden());
  assert.ok(await page.locator(".capture-view input[type=range]").isHidden());
  assert.ok(await view("vr").isHidden());
  const start = await centers(page, 2);
  await page.keyboard.down("d");
  const moving = await centers(page, 3);
  const further = await centers(page, 3);
  await page.keyboard.up("d");
  const end = await stopped(page);
  assert.ok(moving.near < start.near - 1 && further.near < moving.near - 1);
  const nearShift = end.near - start.near,
    farShift = end.far - start.far;
  assert.ok(
    farShift < -1 && Math.abs(nearShift - 2 * farShift) < 0.5,
    JSON.stringify({ nearShift, farShift }),
  );
  assert.ok(Math.abs(end.up - start.up) < 0.5 && Math.abs(end.down - start.down) < 0.5);
  await page.keyboard.press("Home");
  assert.ok(await generated.isHidden());
  assert.deepEqual(await centers(page, 2), initial);
  await view("next").click();
  const second = await centers(page, 2);
  assert.ok(second.near < initial.near && second.far < initial.far);
  await view("explore").click();
  const origin = await centers(page, 2);
  await page.locator(".capture-view [data-move=left]").hover();
  await page.mouse.down();
  const moved = await centers(page, 3);
  await page.mouse.move(5, 5);
  await page.mouse.up();
  assert.ok((await stopped(page)).near >= moved.near && moved.near > origin.near + 1);
  await view("return").click();
  assert.deepEqual(await centers(page, 2), second);
  await view("table").click();
  await view("camera").click();
  assert.deepEqual(await centers(page, 2), second);
});

test("focus loss, Escape and a scene switch cancel held movement without propagating a viewpoint", async (t) => {
  const { page, view, canvas } = await openScene(t);
  const initial = await centers(page, 2);
  await view("explore").click();
  await page.keyboard.down("a");
  assert.ok((await centers(page, 3)).near > 1);
  await page.locator("#sm-scene").focus();
  const held = await stopped(page);
  await canvas.focus();
  await page.keyboard.down("a"); // A repeat from the still-held key cannot restart movement.
  assert.deepEqual(await stopped(page), held);
  await page.keyboard.up("a");
  await page.keyboard.down("e");
  const raised = await centers(page, 3);
  assert.ok(raised.up < held.up - 1 && raised.down < held.down - 1);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  const interrupted = await stopped(page);
  await page.keyboard.up("e");
  await page.keyboard.down("w");
  assert.ok((await centers(page, 4)).down < interrupted.down);
  await page.keyboard.press("Escape");
  await page.keyboard.up("w");
  assert.ok(await page.locator(".site-model[open]").isVisible());
  assert.deepEqual(await centers(page, 2), initial);

  await view("explore").click();
  await page.keyboard.down("d");
  assert.ok((await centers(page, 3)).near < -1);
  await page.selectOption("#sm-scene", "1");
  await page.waitForSelector("#sm-scene:enabled");
  await view("explore").click();
  await page.keyboard.down("d"); // Repeated keydown belongs to the old scene.
  const replaced = await stopped(page);
  // The second file places red at x=0.2, y=0.24. Both focal lengths are 560.
  assert.ok(Math.abs(replaced.near - replaced.up * (0.2 / 0.24)) < 0.5);
  assert.ok(replaced.near > 1 && Math.abs(replaced.near - 2 * replaced.far) < 0.5);
  await page.keyboard.up("d");
  await view("return").click();
  await view("next").click();
  const rolled = await centers(page, 2);
  assert.ok(rolled.up < 0 && rolled.down > 0);
  await view("explore").click();
  const level = await centers(page, 2);
  assert.ok(level.up > 0 && level.down < 0);
  await page.keyboard.down("d");
  assert.ok((await centers(page, 3)).near < level.near - 1);
  await page.keyboard.up("d");
  await view("return").click();
  assert.deepEqual(await centers(page, 2), rolled);
});

test("modified key releases, interrupted shortcuts and lost pointer capture cannot latch movement", async (t) => {
  const { page, view, canvas } = await openScene(t);
  await view("explore").click();
  await page.keyboard.down("d");
  assert.ok((await centers(page, 3)).near < -1);
  // A changed keyboard layout or Option can alter the character on keyup.
  await canvas.dispatchEvent("keyup", { code: "KeyD", key: "∂", altKey: true });
  await stopped(page);
  await page.keyboard.up("d");
  await page.keyboard.down("a");
  await centers(page, 3);
  await page.keyboard.down("Control");
  await stopped(page);
  await page.keyboard.up("Control");
  await page.keyboard.up("a");
  const pad = page.locator("[data-move=right]");
  await pad.evaluate((b) =>
    b.addEventListener(
      "pointerdown",
      (e) => {
        b.dataset.id = String(e.pointerId);
      },
      { once: true },
    ),
  );
  await pad.hover();
  await page.mouse.down();
  await centers(page, 2);
  await pad.evaluate((b) => b.releasePointerCapture(Number(b.dataset.id)));
  await page.mouse.move(1, 1);
  await stopped(page);
  await page.mouse.up();
});

test("hiding the tab stops movement and context loss returns to the saved camera", async (t) => {
  const { page, view, canvas } = await openScene(t);
  const initial = await centers(page, 2);
  await view("explore").click();
  await page.keyboard.down("d");
  assert.ok((await centers(page, 3)).near < -1);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await stopped(page);
  await page.keyboard.up("d");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.down("s");
  await canvas.evaluate((c) => {
    window.loss = c.getContext("webgl2").getExtension("WEBGL_lose_context");
    window.loss.loseContext();
  });
  await page.locator(".capture-note").filter({ hasText: "3D paused" }).waitFor();
  await page.keyboard.up("s");
  await page.evaluate(() => window.loss.restoreContext());
  await page.waitForSelector("[data-view=explore]:enabled");
  assert.deepEqual(await stopped(page), initial);
});

test("phone movement stops on touch cancellation, drag looks around and Return restores the camera", async (t) => {
  const { page, view, canvas } = await openScene(t, true);
  const initial = await centers(page, 2);
  await view("explore").tap();
  assert.ok(await page.locator(".capture-view").evaluate((c) => c.scrollWidth <= c.clientWidth));
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, ...touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  const center = async (element) => {
    const box = await element.boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
  };
  await touch("touchStart", await center(page.locator(".capture-view [data-move=right]")));
  assert.ok((await centers(page, 4)).near < -1);
  await touch("touchCancel");
  const interrupted = await stopped(page);
  const finger = await center(canvas);
  await touch("touchStart", finger);
  await touch("touchMove", { ...finger, x: finger.x + 20 });
  await touch("touchEnd");
  const turned = await stopped(page);
  assert.ok(Math.abs(turned.far - interrupted.far) > 5);
  await view("return").tap();
  assert.deepEqual(await centers(page, 2), initial);
});
