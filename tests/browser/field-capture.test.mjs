import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { chromium } from "playwright";
import { projectDraftSchema } from "../../shared/schema.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const origin = "http://127.0.0.1";

// All permissions, readings and camera frames are synthetic. The position is
// on the public sample. Travel heading deliberately differs from camera aim.
function fieldDevices() {
  const state = (window.field = { gps: 0, stopped: 0, camera: 0, motion: 0 });
  Object.defineProperty(navigator, "mediaDevices", {
    value: {
      async getUserMedia({ audio, video }) {
        state.camera++;
        if (audio !== false || video.facingMode.ideal !== "environment") throw Error("Unexpected request");
        if (state.denyCamera) throw new DOMException("No camera", "NotAllowedError");
        const canvas = document.createElement("canvas");
        canvas.width = 320;
        canvas.height = 240;
        const ctx = canvas.getContext("2d");
        const stream = canvas.captureStream(15);
        const track = (state.track = stream.getVideoTracks()[0]);
        track.getSettings = () => ({ facingMode: "environment" });
        const id = setInterval(() => {
          if (track.readyState !== "live") return clearInterval(id);
          ctx.fillStyle = "#739e60";
          ctx.fillRect(0, 0, 320, 240);
          ctx.fillStyle = "#8bb9c4";
          ctx.fillRect(0, 0, 320, 98);
        }, 66);
        return stream;
      },
    },
  });
  Object.defineProperty(navigator, "geolocation", {
    value: {
      watchPosition(next, fail) {
        state.gps++;
        state.fix = (accuracy) =>
          next({
            timestamp: Date.now(),
            coords: { accuracy, latitude: 36.16658, longitude: -80.36053, heading: 175 },
          });
        if (state.denyGPS) fail({ code: 1 });
        return state.gps;
      },
      clearWatch() {
        state.stopped++;
      },
    },
  });
  Object.defineProperty(DeviceOrientationEvent, "requestPermission", {
    value: async () => {
      state.motion++;
      return "granted";
    },
  });
  // Isolate the feed from Chromium's empty hardware event on subscription.
  const sensor = new EventTarget();
  const listen = window.addEventListener.bind(window);
  window.addEventListener = (type, ...args) =>
    type.startsWith("deviceorientation") ? sensor.addEventListener(type, ...args) : listen(type, ...args);
  state.aim = () =>
    sensor.dispatchEvent(
      new DeviceOrientationEvent("deviceorientationabsolute", {
        absolute: true,
        alpha: 270,
        beta: 70,
        gamma: 0,
      }),
    );
}

test("review a field photo on a phone, keep a private model batch and share only reviewed mark data", async (t) => {
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 810 }, hasTouch: true });
  await page.addInitScript(fieldDevices);
  const user = {
    id: crypto.randomUUID(),
    handle: "willow",
    name: "Willow",
    units: "imperial",
    color: "#254937",
  };
  const project = { id: crypto.randomUUID(), name: "Field sample", role: "owner", updatedAt: 1, revision: 1 };
  const errors = [],
    uploads = [];
  let saved,
    roomRevision = 1;
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname.slice(1) || "index.html";
    if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(path))
      return route.fulfill({ path: join(root, path) });
    const ok = (json) => route.fulfill({ json });
    if (path === "api/v1/me") return ok({ user, loginEnabled: true });
    if (path.startsWith("api/v1/media/")) {
      uploads.push({
        id: path.split("/").at(-1),
        body: request.postDataBuffer(),
        mime: request.headers()["content-type"],
      });
      return ok({ ok: true });
    }
    if (path === "api/v1/projects") {
      if (request.method() === "GET") return ok({ projects: saved ? [project] : [] });
      saved = request.postDataJSON();
      return ok({ project });
    }
    if (path === "api/v1/projects/" + project.id + "/room")
      return ok({
        annotations: saved.drafts.annotations.map((mark) => ({
          ...mark,
          author: user.name,
          authorId: user.id,
          version: 1,
        })),
        layers: [],
        participants: [],
        role: project.role,
        revision: roomRevision,
      });
    return route.abort();
  });
  await page.goto(origin);
  const edit = page.locator("#edit-tools");
  const camera = page.locator("dialog.field-camera");
  const act = (key) => edit.locator('[data-edit="' + key + '"]').click();
  const control = (key) => camera.locator('[data-camera="' + key + '"]');
  const shot = () => control("shutter").click();
  const take = () => edit.locator("form .primary").click();
  await page.click("#atlas-edit-tab");
  if (await page.locator("#view-terrain").isEnabled()) {
    await page.click("#view-terrain");
    await page.locator("#terrain-3d").waitFor();
  }
  assert.deepEqual(await page.evaluate(() => [field.camera, field.gps, field.motion]), [0, 0, 0]);
  await act("camera");
  await control("gps").waitFor();
  assert.deepEqual(await page.evaluate(() => [field.camera, field.gps, field.motion]), [1, 0, 0]);
  await control("gps").click();
  await page.evaluate(() => field.fix(70));
  await control("gps")
    .getByText(/Over ±25/)
    .waitFor();
  await control("direction").click();
  await page.evaluate(() => {
    field.fix(4);
    field.aim();
  });
  await control("gps").getByText(/±4 m/).waitFor();
  await control("direction").getByText("90°").waitFor();
  await shot();
  await control("use").waitFor();
  assert.equal(await camera.locator("[data-camera-bearing]").inputValue(), "90");
  assert.ok(await camera.evaluate((el) => el.scrollWidth <= el.clientWidth));
  assert.deepEqual(await page.evaluate(() => [field.track.readyState, field.stopped]), ["ended", 1]);
  await control("use").click();
  await edit
    .locator("[data-field-summary]")
    .filter({ hasText: /GPS ±4 m/ })
    .waitFor();
  await page.locator("#map").waitFor({ state: "visible" });
  await page.locator("[data-camera-direction]").waitFor({ state: "visible" });
  await edit.locator("[data-field-include]").uncheck();
  assert.equal(await page.locator("[data-camera-direction]").count(), 0);
  await edit.locator("[data-field-include]").check();
  await act("model-add");
  await act("model-batch");
  await page.locator(".field-batch li img").waitFor();
  await page.click('[data-batch="close"]');
  await edit.locator('[name="label"]').fill("Crossing after rain");
  await take();
  await edit.locator(".ed-attachment img").waitFor();
  assert.equal(uploads.length, 0);

  await page.setViewportSize({ width: 1320, height: 850 });
  await page.evaluate(() => {
    field.denyGPS = true;
  });
  await act("camera");
  await control("gps").click();
  await control("gps")
    .getByText(/denied/)
    .waitFor();
  await shot();
  await control("pick").waitFor();
  assert.ok(await control("use").isHidden());
  await camera.locator("[data-camera-bearing]").fill("231");
  await control("pick").click();
  await page.locator("#field-draw-bar").waitFor();
  for (const action of ["locate", "watch"]) {
    assert.ok(await page.locator(`#field-draw-bar [data-${action}]`).isHidden());
  }
  await page.locator("#map").press("Enter");
  await edit
    .locator("[data-field-summary]")
    .filter({ hasText: /231° \(manual\)/ })
    .waitFor();
  await edit.locator('[name="label"]').fill("Track bend");
  await take();
  await edit.locator(".ed-attachment img").waitFor();
  await act("camera");
  await control("gps").waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.hidden;
  });
  await camera.getByText(/Camera paused/).waitFor();
  assert.equal(await page.evaluate(() => field.track.readyState), "ended");
  await control("cancel").click();
  assert.equal(uploads.length, 0);
  await page.click("#project-workspace");
  await page.click(".wp-drawer [data-wp=create]");
  await page.check(".wp-drawer [name=drafts]");
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page
    .locator(".wp-drawer")
    .getByText(/Project saved/)
    .waitFor();
  const { annotations } = projectDraftSchema.parse(saved.drafts);
  assert.equal(annotations.length, 2);
  const file = (label) => annotations.find((mark) => mark.label === label).media[0];
  const gps = file("Crossing after rain"),
    manual = file("Track bend");
  assert.equal(gps.field.placement, "gps");
  assert.equal(gps.field.accuracyM, 4);
  assert.ok(gps.field.capturedAt > 0);
  assert.deepEqual(gps.field.bearing, { degrees: 90, source: "compass" });
  assert.equal(manual.field.placement, "map");
  assert.deepEqual(manual.field.bearing, { degrees: 231, source: "manual" });
  assert.equal(manual.field.accuracyM, undefined);
  assert.doesNotMatch(JSON.stringify(saved.drafts), /36\.16658|-80\.36053|photo\.jpg|landform-field/);
  assert.equal(uploads.length, 2);
  for (const { id, body, mime } of uploads) {
    assert.ok([gps.fileId, manual.fileId].includes(id));
    assert.equal(mime, "image/jpeg");
    assert.equal(body[0], 255);
    assert.ok(!JSON.stringify([saved.scene, saved.snapshot]).includes(id));
  }
  // First save promotes the current study in place. Keep its private selection
  // available without inferring membership from the two uploaded photos.
  await page.click(".wp-drawer [data-wp=layers]");
  await edit.locator("[data-edit=camera]").waitFor();
  await edit.locator("[data-edit=model-batch]").waitFor();
  // Another editor updates the shared study. A stale survey blocks new
  // observations but must not trap this device's selected originals.
  roomRevision++;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await edit.getByText(/property changed/i).waitFor();
  assert.equal(
    await edit.locator("[data-edit=camera]:visible:enabled,[data-tool]:visible:enabled").count(),
    0,
  );
  await act("model-batch");
  const batch = page.locator("dialog.field-batch");
  assert.equal(await batch.locator("li").count(), 1);
  const download = page.waitForEvent("download");
  await batch.locator("[data-batch=download]").click();
  assert.equal((await download).suggestedFilename(), "landform-field.zip");
  const clear = batch.locator("[data-batch=clear]");
  await clear.click();
  assert.ok(await batch.locator("[data-batch=cancel]").isVisible());
  await clear.click();
  await batch.waitFor({ state: "detached" });
  assert.ok(await edit.locator("[data-edit=model-batch]").isHidden());
  assert.equal(await edit.locator(".ed-mark").count(), 2);
  assert.equal(uploads.length, 2);
  assert.deepEqual(errors, []);
});
