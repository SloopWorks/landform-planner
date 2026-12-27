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
  Object.defineProperty(DeviceOrientationEvent, "requestPermission", { value: async () => "granted" });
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
          next({ timestamp: Date.now(), coords: { accuracy, latitude, longitude } });
        return 73;
      },
      clearWatch(id) {
        if (id === 73) counters.clear++;
      },
    },
  });
  window.orient = (alpha = 0, beta = 64) =>
    window.dispatchEvent(
      new DeviceOrientationEvent("deviceorientationabsolute", { absolute: true, alpha, beta, gamma: 0 }),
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
  assert.deepEqual(await page.evaluate(() => window.counters), { camera: 0, gps: 0, clear: 0 });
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
  await surfaceKey.press("End");
  await page.waitForFunction(() => document.querySelector("#far-key").scrollTop > 0, null, { timeout: 3000 });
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
  await page
    .locator("#dem-file")
    .setInputFiles({ name: "Local.asc", mimeType: "text/plain", buffer: Buffer.from(asc) });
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
