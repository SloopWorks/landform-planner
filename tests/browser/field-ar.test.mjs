import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
const source = new URL(process.env.LANDFORM_URL || "../../index.html", import.meta.url);
source.hash = "ar";
let browser;
before(async () => {
  browser = await chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-accelerated-2d-canvas"],
  });
});
after(() => browser?.close());

function mockSensors() {
  const counters = (window.counters = { camera: 0, gps: 0, clear: 0 });
  Object.defineProperty(DeviceOrientationEvent, "requestPermission", {
    value: async () => "granted",
  });
  const devices = {
    async getUserMedia(options) {
      counters.camera++;
      if (window.denyCamera) throw new DOMException("camera unavailable", "NotAllowedError");
      if (options.audio !== false || options.video.facingMode.exact !== "environment")
        throw Error("Expected only rear lens");
      const canvas = document.createElement("canvas");
      canvas.width = 360;
      canvas.height = 640;
      const ctx = canvas.getContext("2d");
      const stream = canvas.captureStream(15);
      window.track = stream.getTracks()[0];
      const id = setInterval(() => {
        if (window.track.readyState === "ended") return clearInterval(id);
        ctx.fillStyle = "#144E42";
        ctx.fillRect(0, 0, 360, 640);
      }, 60);
      return stream;
    },
  };
  Object.defineProperty(navigator, "mediaDevices", { value: devices });
  Object.defineProperty(navigator, "geolocation", {
    value: {
      watchPosition(next) {
        counters.gps++;
        window.fix = (accuracy = 3, latitude = 36.16658, longitude = -80.36053) =>
          next({
            timestamp: Date.now(),
            coords: { accuracy, latitude, longitude },
          });
        return 73;
      },
      clearWatch(id) {
        if (id === 73) counters.clear++;
      },
    },
  });
  window.orient = (alpha = 0, beta = 64) =>
    window.dispatchEvent(
      new DeviceOrientationEvent("deviceorientationabsolute", {
        absolute: true,
        alpha,
        beta,
        gamma: 0,
      }),
    );
}
async function start(t) {
  const page = await browser.newPage({
    viewport: { width: 360, height: 804 },
    hasTouch: true,
    isMobile: true,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.addInitScript(mockSensors);
  await page.goto(source.href);
  await page.waitForSelector(".far[data-alignment=preview]");
  await page.waitForFunction(() => document.querySelector("#far-loading")?.textContent.includes("groups"));
  const act = (name) => page.locator('.far [data-act="' + name + '"]:visible').first();
  const tap = (name) => act(name).tap();
  const status = (s) =>
    page.waitForFunction((m) => document.querySelector("#far-msg")?.textContent.includes(m), s);
  return { page, act, tap, status };
}

test("mobile AR preview, surface and vector controls, flag guards and coordinate printout", async (t) => {
  const { page, tap, act } = await start(t);
  const sheet = page.locator(".far-sheet");
  assert.deepEqual(await page.evaluate(() => window.counters), {
    camera: 0,
    gps: 0,
    clear: 0,
  });
  assert.equal(await page.locator("#far-route").inputValue(), "K01");
  await tap("next");
  assert.equal(await page.locator("#far-route").inputValue(), "K02");
  await tap("layers");
  assert.ok(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  assert.ok((await page.locator("#far-layers input").count()) > 13);
  assert.equal(await page.locator('#far-layers label:has([value="contours"]) .lk-line').count(), 1);
  assert.equal(await page.locator('#far-layers label:has([value="keylines"]) .lk-point').count(), 1);
  await tap("water");
  assert.equal(await page.locator("#far-tint").inputValue(), "wetness");
  assert.ok(await page.locator('#far-layers [value="flow"]').isChecked());
  assert.match(await page.locator("#far-key").innerText(), /Terrain wetness index/);
  await page.locator("#far-tint").selectOption("slope");
  await page.locator("#far-key [data-key=slope]").waitFor();
  assert.equal(await page.locator("#far-key .lk-entry").count(), 4);
  await page.locator("#far-tint").selectOption("");
  assert.equal(await page.locator("#far-key .lk-entry").count(), 0);
  await tap("all");
  assert.equal(await page.locator("#far-layers input:not(:checked)").count(), 0);
  await tap("clear");
  assert.equal(await page.locator("#far-layers input:checked").count(), 0);
  await tap("plan");
  await page.locator("#far-tint").selectOption("soil");
  assert.match(await page.locator("#far-legend").innerText(), /Soil drainage/);
  const surfaceKey = page.getByRole("region", { name: "Surface legend" });
  assert.match(await surfaceKey.innerText(), /runoff potential/);
  await page.setViewportSize({ width: 640, height: 320 });
  await page.waitForFunction(() => {
    const key = document.querySelector("#far-key");
    return innerHeight <= 320 && key.scrollHeight > key.clientHeight;
  });
  await surfaceKey.press("End");
  await page.waitForFunction(() => document.querySelector("#far-key").scrollTop > 0);
  await page.setViewportSize({ width: 360, height: 804 });
  await tap("done");
  await tap("flags");
  const first = page.locator("#far-coords input").first();
  const value = await first.inputValue();
  await first.fill("70");
  assert.ok(await act("download").isDisabled());
  await page.locator("#far-coords button").tap();
  assert.ok(await act("align").isDisabled());
  await tap("revert");
  assert.equal(await first.inputValue(), value);
  await tap("in");
  await tap("A");
  const rect = await page.locator("#far-map").boundingBox();
  await page.touchscreen.tap(rect.x + rect.width * 0.57, rect.y + rect.height * 0.6);
  await page.waitForFunction((val) => document.querySelector("#far-coords input").value !== val, value);
  const download = page.waitForEvent("download");
  await tap("download");
  const data = await readFile(await (await download).path(), "utf8");
  assert.equal(data.match(/<main>/g).length, 2);
  await tap("stand");
  assert.ok(await sheet.isHidden());
  await page.setViewportSize({ width: 844, height: 390 });
  await tap("view");
  assert.ok(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.waitForSelector(".far", { state: "detached" });
  await page.locator("#view-ar").tap();
  await page.waitForSelector(".far[data-alignment=preview]");
  assert.equal(await page.evaluate(() => window.counters.camera), 0);
});

test("phone camera projects only after sighting, drops stale orientation and checks GPS before showing a line", async (t) => {
  const { page, tap, status } = await start(t);
  await tap("camera");
  await page.waitForSelector(".far[data-alignment=aim]");
  const glError = () => page.locator(".far-gl").evaluate((el) => el.getContext("webgl").getError());
  await page.waitForFunction(() => document.querySelector(".far video").videoWidth === 360);
  await page.evaluate(() => window.orient());
  await page.waitForFunction(() => !document.querySelector("#far-guidance").textContent.includes("Manual"));
  await tap("confirm");
  await page.waitForSelector(".far[data-alignment=flags]");
  await status("Fixed at A");
  assert.equal(await glError(), 0);
  assert.equal(await page.evaluate(() => counters.gps), 0);
  await page.evaluate(() => window.orient(null, null));
  await page.waitForSelector(".far[data-alignment=aim]");
  await tap("gps");
  await page.evaluate(() => window.fix(75));
  await status("exceeds");
  await page.evaluate(() => window.fix(3, 0, 0));
  await status("outside");
  await page.evaluate(() => {
    window.fix();
    window.orient();
  });
  await status("GPS ±");
  await tap("camera");
  await page.waitForSelector(".far[data-alignment=preview]");
  assert.equal(await page.evaluate(() => window.track.readyState), "ended");
  assert.equal(await page.evaluate(() => window.counters.clear), 1);
  await tap("camera");
  await page.waitForSelector(".far[data-alignment=aim]");
  await tap("confirm");
  await page.waitForSelector(".far[data-alignment=manual]");
  await tap("close");
  assert.equal(await page.evaluate(() => window.track.readyState), "ended");
});

test("permission denial leaves an interactive preview and a local import never looks up study coordinates on AR entry", async (t) => {
  const { page, tap, status } = await start(t);
  await page.evaluate(() => (window.denyCamera = true));
  await tap("camera");
  await status("Camera access is off");
  await tap("close");
  const requests = [];
  await page.route(/^https?:/, (route) => {
    const url = new URL(route.request().url());
    if (url.origin === source.origin && !url.pathname.startsWith("/api/")) return route.continue();
    requests.push(url.pathname);
    return route.abort();
  });
  await page.locator("#atlas-property-menu > summary").click();
  await page.locator("#custom-button").click();
  await page.locator("#import-button").click();
  const row = Array.from({ length: 50 }, (_, i) => 100 + i * 0.11).join(" ");
  const asc = [
    "ncols 50",
    "nrows 50",
    "xllcorner 600000",
    "yllcorner 3940000",
    "cellsize 2",
    "nodata_value -9999",
    ...Array(50).fill(row),
  ].join("\n");
  await page.fill("#dem-crs", "EPSG:32617");
  await page.locator("#dem-file").setInputFiles({
    name: "Local.asc",
    mimeType: "text/plain",
    buffer: Buffer.from(asc),
  });
  await page.locator("#submit-import").click();
  await page.waitForFunction(() => document.querySelector("#site-title").textContent === "Local");
  await page.locator("#view-ar").tap();
  await page.waitForSelector(".far[data-alignment=preview]");
  assert.equal(await page.locator("#far-site").textContent(), "Local");
  await tap("flags");
  await page.waitForSelector("#far-coords");
  assert.match(await page.locator("#far-coords").innerText(), /Latitude/);
  assert.deepEqual(requests, []);
});

// Exercise the shipped dialog and its DOM overlay with a real WebGL context.
// Each frame advances explicitly, independently of the browser's refresh rate.
function mockOverlay() {
  const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const view = {
    projectionMatrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -0.1, 0]),
    transform: { inverse: { matrix: identity } },
  };
  class OverlaySession extends EventTarget {
    visibilityState = "visible";
    environmentBlendMode = "alpha-blend";
    domOverlayState = { type: "screen" };
    enabledFeatures = ["dom-overlay", "plane-detection"];
    async requestReferenceSpace() {
      return new EventTarget();
    }
    updateRenderState() {}
    requestAnimationFrame(cb) {
      this.frame = cb;
      return 1;
    }
    cancelAnimationFrame() {
      this.frame = undefined;
    }
    async end() {
      this.dispatchEvent(new Event("end"));
    }
    step() {
      this.frame(performance.now(), {
        getViewerPose: () => ({
          transform: { matrix: identity },
          views: [view],
        }),
        detectedPlanes: new Set(),
      });
    }
  }
  Object.defineProperty(navigator, "xr", {
    value: {
      isSessionSupported: async (mode) => mode === "immersive-ar",
      requestSession: async () => (window.overlay = new OverlaySession()),
    },
  });
  WebGLRenderingContext.prototype.makeXRCompatible = async () => {};
  window.XRWebGLLayer = class {
    framebuffer = null;
    getViewport() {
      return { x: 0, y: 0, width: 300, height: 150 };
    }
  };
}

test("spatial phone panel moves, resizes, survives reload and rotation, and resets independently", async (t) => {
  const { page, tap } = await start(t);
  await page.addInitScript(mockOverlay);
  const panel = page.locator('.far-xr-panel[aria-label="Spatial AR controls"]');
  const handle = (name) => panel.locator('[data-panel="' + name + '"]');
  async function launch(mode = "table") {
    await page.locator("#far-xr").tap();
    await tap(mode);
    await page.waitForFunction(() => window.overlay?.frame);
    await page.evaluate(() => {
      overlay.step();
      overlay.step();
    });
    await panel.waitFor();
  }
  async function drag(name, dx, dy, cancel = false) {
    const grip = handle(name);
    const box = await grip.boundingBox();
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 5 });
    if (cancel)
      await grip.evaluate((el) => el.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1 })));
    await page.mouse.up();
  }
  await page.reload();
  await page.locator("#far-xr").waitFor();
  await tap("guide");
  await page.getByRole("button", { name: "Place a tabletop" }).tap();
  assert.match(await page.locator("#far-lesson").innerText(), /Low tabletop.*Move or Size/);
  await page.getByRole("button", { name: "Turn and inspect" }).tap();
  assert.match(
    await page.locator("#far-lesson").innerText(),
    /Twist.*push or pull.*gold highlight.*Keep details open.*Pin legend/,
  );
  assert.equal(await page.evaluate(() => !!window.overlay), false);
  await tap("done");
  await launch();
  const menu = page.locator("#far-xr-tools [data-command=menu]");
  await menu.waitFor();
  const original = await panel.boundingBox();
  assert.ok(original.y + original.height < 804 / 2);
  assert.deepEqual(
    await panel.evaluate((el) =>
      [el, el.querySelector("p"), el.parentElement].map((node) =>
        node.dispatchEvent(new Event("beforexrselect", { bubbles: true, cancelable: true })),
      ),
    ),
    [false, false, true],
  );

  await drag("size", -32, 95);
  await drag("move", 12, 160);
  const changed = await panel.boundingBox();
  assert.ok(changed.width < original.width - 24 && changed.height > original.height + 80);
  assert.ok(changed.x > original.x && changed.y > 150);
  await drag("move", 0, -90, true);
  assert.deepEqual(await panel.boundingBox(), changed);
  await menu.tap();
  await page.locator("#far-xr-tools [data-command=Pine]").tap();
  await page.evaluate(() => overlay.step());
  assert.match(await panel.locator("p").textContent(), /Pine/);
  await tap("end");
  await page.reload();
  await launch();
  assert.deepEqual(await panel.boundingBox(), changed);

  await page.setViewportSize({ width: 640, height: 320 });
  await page.waitForFunction(
    () => document.querySelector(".far-xr-panel").getBoundingClientRect().bottom <= 320,
  );
  await handle("move").press("ArrowRight");
  assert.ok((await panel.boundingBox()).x > changed.x);
  await handle("size").press("ArrowRight");
  assert.ok((await panel.boundingBox()).width > changed.width);
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await menu.tap();
  await page.locator("#far-xr-tools [data-command=Black]").tap();
  await handle("reset").tap();
  await page.evaluate(() => overlay.step());
  assert.match(await panel.locator("p").textContent(), /Black/);
  const landscape = await panel.boundingBox();
  assert.ok(landscape.x + landscape.width < 640 / 2);
  await tap("end");
  await page.setViewportSize({ width: 360, height: 804 });
  await launch("surface");
  assert.ok(await menu.isHidden());
  assert.equal((await panel.boundingBox()).y, original.y);
  for (const width of [568, 480, 420]) {
    await page.setViewportSize({ width, height: 320 });
    await page.waitForFunction(() => {
      const el = document.querySelector(".far-xr-panel");
      return el.getBoundingClientRect().right < innerWidth / 2 && el.scrollWidth <= el.clientWidth;
    });
  }
  await tap("end");
  await page.setViewportSize({ width: 360, height: 804 });
  await launch();
  assert.deepEqual(await panel.boundingBox(), original);
  await tap("end");
});

test("spatial touch can turn, zoom and pull the tabletop, then pin and recall the independent legend", async (t) => {
  const { page, tap } = await start(t);
  await page.addInitScript(mockOverlay);
  const tools = page.locator("#far-xr-tools");
  const panel = page.getByRole("region", { name: "Pinned legend" });
  const command = (name) => tools.locator('[data-command="' + name + '"]').tap();
  const step = () => page.evaluate(() => overlay.step());
  const status = () => page.locator("#far-immersive p").innerText();
  // ResizeObserver sets the pinned panel's offsets on the first layout
  // after it becomes visible. Visibility alone can precede those bounds.
  async function waitForLayout() {
    await page.waitForFunction(() => {
      const key = document.querySelector("#far-xr-legend")?.closest(".far-xr-panel");
      return key?.style.top && key.offsetWidth > 0;
    });
  }
  async function launch() {
    await page.reload();
    await page.locator("#far-xr").tap();
    await tap("table");
    await page.waitForFunction(() => window.overlay?.frame);
    await step();
    await tools.waitFor();
  }
  await launch();
  await page.locator(".far-xr-touch").evaluate((surface) => {
    const touch = (type, pointerId, clientX, clientY) =>
      surface.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerType: "touch",
          pointerId,
          clientX,
          clientY,
        }),
      );
    touch("pointerdown", 1, 90, 400);
    touch("pointerdown", 2, 170, 400);
    touch("pointermove", 2, 90, 560);
    touch("pointerup", 2, 90, 560);
    touch("pointerup", 1, 90, 400);
  });
  await step();
  assert.match(await status(), /200% · 90°.*1\.05 m away/);
  await command("menu");
  await command("turn");
  await command("turn-left");
  await command("zoom-out");
  await command("nearer");
  await step();
  assert.match(await status(), /160% · 75°.*0\.90 m away/);
  await command("farther");
  await step();
  assert.match(await status(), /160% · 75°.*1\.05 m away/);
  await command("fit-table");
  await step();
  assert.match(await status(), /100% · 0°.*1\.20 m away/);
  await command("layers");
  await command("legend");
  await command("pin");
  await waitForLayout();
  assert.ok(await panel.locator(".far-key-row").count());
  const original = await panel.boundingBox();
  assert.ok(original.y > 400 && original.y + original.height <= 804);
  await panel.locator("[data-panel=move]").press("Shift+ArrowUp");
  const changed = await panel.boundingBox();
  assert.ok(changed.y < original.y - 24);
  await tap("end");
  await launch();
  await waitForLayout();
  assert.deepEqual(await panel.boundingBox(), changed);
  await panel.locator("[data-panel=reset]").tap();
  assert.deepEqual(await panel.boundingBox(), original);
  await panel.locator("[data-command=pin]").tap();
  assert.ok(await panel.isHidden());
  await tap("end");
});

test("water preview inspects a directed reach at eye height, pauses and returns without starting sensors", async (t) => {
  const { page, tap, act, status } = await start(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await tap("guide");
  await page.getByRole("button", { name: "Follow runoff" }).tap();
  assert.match(await page.locator("#far-lesson").innerText(), /visible segments/);
  await tap("visit-layers");
  await tap("water");
  assert.match(await page.locator("#far-water").innerText(), /Depth and speed are unknown/);
  await tap("inspect-flow");
  const route = page.locator("#far-route");
  assert.match(await route.inputValue(), /^flow-/);
  assert.equal(await act("play-flow").innerText(), "Play flow");
  await tap("play-flow");
  await tap("speed-flow");
  await page.getByRole("button", { name: "Flow animation speed 2×" }).waitFor();
  assert.equal(await act("play-flow").innerText(), "Pause flow");
  await tap("walk-flow");
  await status("Looking downstream");
  assert.equal(await act("walk-flow").innerText(), "Next stop");
  await tap("walk-flow");
  await status("2 /");
  await tap("details");
  const summary = page.locator("#far-summary");
  assert.match(await summary.innerText(), /Net ground fall/);
  assert.match(await summary.innerText(), /Max upstream on reach/);
  assert.match(await summary.getByRole("img").getAttribute("aria-label"), /Ground profile from/);
  assert.ok(await page.locator(".far-sheet").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  const connected = await act("downstream").getAttribute("data-path");
  assert.match(connected, /^flow-/);
  await tap("downstream");
  assert.equal(await route.inputValue(), connected);
  await tap("play-flow");
  await tap("center");
  const preview = await route.inputValue();
  await tap("next");
  assert.match(await route.inputValue(), /^flow-/);
  assert.notEqual(await route.inputValue(), preview);
  await tap("layers");
  await tap("clear");
  await tap("done");
  await page.locator("#far-flow").waitFor({ state: "hidden" });
  assert.equal(await page.locator(".far-gl").evaluate((el) => el.getContext("webgl").getError()), 0);
  assert.deepEqual(await page.evaluate(() => window.counters), {
    camera: 0,
    gps: 0,
    clear: 0,
  });
  await tap("close");
});
