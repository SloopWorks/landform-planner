import test from "node:test";
import assert from "node:assert/strict";
import { cameraHeading, cameraPosition, currentHeading, degrees } from "../landscape/field-sensors.ts";
import { fieldFiles } from "./fixtures/mark-media.mjs";

test("capture readings require a recent precise fix and north-referenced rear optical axis", () => {
  const fix = { lon: 147, lat: -32, accuracyM: 7.2, timestamp: 11000 };
  const projection = () => ({ point: [42, 54, 102], correction: -2 });
  assert.deepEqual(cameraPosition(projection, fix, 11001), { ...projection(), accuracyM: 8 });
  for (const invalid of [
    { lon: 181 },
    { lat: -91 },
    { accuracyM: 26 },
    { accuracyM: 0 },
    { timestamp: 27000 },
    { lat: NaN },
  ])
    assert.equal(cameraPosition(projection, { ...fix, ...invalid }, 11001), undefined);
  assert.equal(cameraPosition(projection, fix, 26000), undefined);
  assert.equal(
    cameraPosition(() => undefined, fix, 11001),
    undefined,
  );
  assert.equal(
    cameraPosition(() => ({ point: [1, 2, NaN], correction: 0 }), fix, 11001),
    undefined,
  );
  const pose = { absolute: true, alpha: 270, beta: 90, gamma: 0 };
  assert.equal(cameraHeading(pose, 90), 90);
  assert.equal(cameraHeading({ ...pose, absolute: false }, 0), undefined);
  assert.equal(cameraHeading({ ...pose, beta: 0 }, 0), undefined);
  assert.equal(currentHeading({ bearing: 0, at: 11 }, 3010), 0);
  assert.equal(currentHeading({ bearing: 0, at: 11 }, 3011), undefined);
  assert.equal(currentHeading({ bearing: 0, at: 11 }, 10), undefined);
  assert.equal(degrees(359.7), 0);
  assert.equal(degrees(-2.1), 358);
});

test(
  "camera review freezes readings and releases hardware through retakes, interruptions and fallback",
  {
    skip: process.env.LANDFORM_OFFLINE_BROWSER !== "1" && "Set LANDFORM_OFFLINE_BROWSER=1 for Playwright",
  },
  async (t) => {
    const { build } = await import("esbuild");
    const { chromium } = await import("playwright");
    const { outputFiles } = await build({
      entryPoints: ["landscape/field-camera.ts"],
      bundle: true,
      globalName: "FieldCamera",
      write: false,
    });
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 360, height: 690 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("https://field.test/", (route) =>
      route.fulfill({ contentType: "text/html", body: "<html lang='en'><body></body></html>" }),
    );
    await page.goto("https://field.test/");
    await page.addStyleTag({ path: "styles.css" });
    await page.addStyleTag({ path: "field-camera.css" });
    await page.addScriptTag({ content: outputFiles[0].text });
    await page.evaluate(() => {
      const calls = (window.calls = { gps: 0, motion: 0, cleared: 0, camera: 0 });
      const canvas = document.createElement("canvas");
      canvas.width = 360;
      canvas.height = 480;
      const paint = canvas.getContext("2d");
      let step = 0;
      window.setInterval(() => {
        paint.fillStyle = "#4C745F";
        paint.fillRect(0, 0, 360, 480);
        paint.fillStyle = "#FAD68C";
        paint.fillRect(10 + (step++ % 300), 55, 60, 140);
      }, 50);
      Object.defineProperty(navigator, "mediaDevices", {
        value: {
          async getUserMedia(options) {
            calls.camera++;
            if (options.audio || options.video.facingMode.ideal !== "environment")
              throw Error("unexpected camera request");
            if (window.deny) throw new DOMException("Denied", "NotAllowedError");
            if (window.delay) await new Promise((resolve) => (window.unblock = resolve));
            const stream = canvas.captureStream(20);
            const track = (window.track = stream.getVideoTracks()[0]);
            track.getSettings = () => ({ facingMode: "environment" });
            return stream;
          },
        },
      });
      Object.defineProperty(navigator, "geolocation", {
        value: {
          watchPosition(accept, fail) {
            calls.gps++;
            window.newFix = () =>
              accept({
                coords: { latitude: -32, longitude: 147, accuracy: 7.2, heading: 280 },
                timestamp: Date.now(),
              });
            if (window.denyGPS) fail({ code: 1 });
            else window.newFix();
            return 17;
          },
          clearWatch(id) {
            if (id === 17) calls.cleared++;
          },
        },
      });
      Object.defineProperty(window, "DeviceOrientationEvent", {
        value: {
          async requestPermission() {
            calls.motion++;
            return "granted";
          },
        },
      });
      // Keep Chromium's own empty hardware events out of the synthetic feed.
      const orientation = new EventTarget();
      const listen = window.addEventListener.bind(window);
      window.addEventListener = (type, ...args) =>
        type.startsWith("deviceorientation")
          ? orientation.addEventListener(type, ...args)
          : listen(type, ...args);
      window.aim = (alpha) =>
        orientation.dispatchEvent(
          Object.assign(new Event("deviceorientationabsolute"), {
            alpha,
            beta: 90,
            gamma: 0,
            absolute: true,
          }),
        );
      window.start = (existing = false) => {
        window.session = new AbortController();
        window.shot = FieldCamera.captureField({
          signal: session.signal,
          availableBytes: () => window.capacity ?? Infinity,
          addToBatch: (file) => {
            if (window.batchFull) throw Error("Clear the current batch.");
            window.batch = [...(window.batch ?? []), file.type];
          },
          existing,
          project: (fix) => (window.outside ? undefined : { point: [10, 20, 7], correction: -2 }),
        });
      };
    });
    const by = (action) => page.locator('[data-camera="' + action + '"]');
    const tap = (action) => by(action).click({ timeout: 9000 });
    const verifySize = async () => {
      assert.equal(
        await page
          .locator(".field-camera")
          .evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
        true,
      );
    };
    const result = () =>
      page.evaluate(async () => {
        const shot = await window.shot;
        return shot && { ...shot, file: shot.file.type };
      });
    const ready = () => page.waitForSelector("[data-camera=shutter]:enabled", { timeout: 10000 });
    const begin = async (existing = false) => {
      await page.evaluate((value) => window.start(value), existing);
      await ready();
    };
    await begin();
    assert.deepEqual(await page.evaluate(() => window.calls), { camera: 1, gps: 0, motion: 0, cleared: 0 });
    await tap("gps");
    await tap("direction");
    await page.evaluate(() => window.aim(270));
    await verifySize();
    await tap("shutter");
    await by("use").waitFor();
    await verifySize();
    assert.equal(await page.evaluate(() => window.track.readyState), "ended");
    assert.equal(await page.evaluate(() => window.calls.cleared), 1);
    assert.match(await page.locator("#fc-reference").textContent(), /88° on grid/);
    await page.evaluate(() => {
      window.aim(90);
      window.newFix();
    });
    await tap("use");
    const { capturedAt, ...shot } = await result();
    assert.ok(capturedAt > 0);
    assert.deepEqual(shot, {
      file: "image/jpeg",
      point: [10, 20, 7],
      accuracyM: 8,
      bearing: 90,
      source: "compass",
    });

    await begin();
    await page.evaluate(() => (window.denyGPS = true));
    await tap("gps");
    assert.match(await by("gps").textContent(), /denied/);
    await tap("shutter");
    await tap("retake");
    await ready();
    await page.evaluate(() => {
      window.denyGPS = false;
      window.outside = true;
    });
    await tap("gps");
    await tap("shutter");
    await by("pick").waitFor();
    assert.equal(await by("use").isVisible(), false);
    await page.fill("[data-camera-bearing]", "360");
    await tap("pick");
    assert.equal(await by("pick").isVisible(), true);
    await page.fill("[data-camera-bearing]", "0");
    await tap("pick");
    const manual = await result();
    assert.equal(manual.bearing, 0);
    assert.equal(manual.source, "manual");
    assert.equal("point" in manual || "accuracyM" in manual, false);

    await page.setViewportSize({ width: 844, height: 390 });
    await begin(true);
    assert.equal(await by("gps").isVisible(), false);
    await tap("direction");
    await page.evaluate(() => window.aim(180));
    await tap("video");
    await tap("shutter");
    await page.evaluate(() => window.aim(270));
    await page.waitForTimeout(1100);
    await tap("shutter");
    await by("use").waitFor();
    await verifySize();
    assert.equal(await by("batch").isVisible(), false);
    assert.match(await by("download").getAttribute("download"), /^field-video\.(mp4|webm)$/);
    await page.locator("[data-camera-preview] video").evaluate(async (video) => {
      video.muted = true;
      await video.play();
    });
    await tap("use");
    const video = await result();
    assert.match(video.file, /^video\/(mp4|webm)$/);
    assert.equal(video.bearing, 180);
    assert.equal("point" in video, false);
    await begin();
    await tap("gps");
    await tap("video");
    await tap("shutter");
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { value: true, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
      delete document.hidden;
    });
    await by("retry").waitFor();
    assert.equal(await page.evaluate(() => window.track.readyState), "ended");
    await page.keyboard.press("Escape");
    assert.equal(await result(), undefined);

    await page.setViewportSize({ width: 375, height: 680 });
    await begin();
    await tap("shutter");
    await by("pick").waitFor();
    await page.evaluate(() => {
      window.capacity = 0;
      window.batchFull = true;
    });
    await tap("pick");
    assert.equal(await by("pick").isDisabled(), true);
    assert.match(await page.locator(".fc-full").textContent(), /Download/);
    await tap("batch");
    assert.match(await page.locator(".fc-batch-note").textContent(), /Clear the current batch/);
    await page.evaluate(() => (window.batchFull = false));
    await tap("batch");
    assert.equal(await by("batch").isDisabled(), true);
    await by("batch").dispatchEvent("click");
    assert.deepEqual(await page.evaluate(() => window.batch), ["image/jpeg"]);
    await verifySize();
    const [download] = await Promise.all([page.waitForEvent("download"), tap("download")]);
    assert.equal(download.suggestedFilename(), "field-photo.jpeg");
    assert.equal(await download.failure(), null);
    await tap("retake");
    await ready();
    await tap("shutter");
    await by("pick").waitFor();
    assert.equal(await by("pick").isDisabled(), true);
    assert.equal(await by("batch").isEnabled(), true);
    await tap("cancel");
    assert.equal(await result(), undefined);
    await page.evaluate(() => {
      window.capacity = undefined;
      window.delay = true;
      window.start();
    });
    await page.evaluate(() => {
      window.session.abort();
      window.unblock();
    });
    assert.equal(await result(), undefined);
    assert.equal(await page.evaluate(() => window.track.readyState), "ended");
    await page.evaluate(() => {
      window.delay = false;
      window.deny = true;
      window.start();
    });
    await by("retry").waitFor();
    const [picker] = await Promise.all([page.waitForEvent("filechooser"), tap("native")]);
    await page.locator("[data-camera-file]").dispatchEvent("cancel", { bubbles: true });
    assert.equal(await by("retry").isVisible(), true);
    const [image] = await fieldFiles(page);
    await picker.setFiles(image);
    await tap("pick");
    assert.deepEqual(await result(), { file: "image/png" });
    assert.deepEqual(errors, []);
  },
);
