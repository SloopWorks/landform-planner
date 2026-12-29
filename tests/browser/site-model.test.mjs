import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { stereoSession, launchStereo } from "./fixtures/water-stereo.mjs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { consentPage } from "../../desktop/consent.ts";
import { desktopOrigin } from "../../landscape/vision-contract.ts";
import { gaussianFixture } from "../fixtures/gaussian.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
});
after(() => browser?.close());

const bytes = Buffer.alloc(15 * 4);
[-1, 0.2, -1, 1, 0.2, -1, -1, 0.2, 1, 1, 0.2, 1].forEach((x, i) => bytes.writeFloatLE(x, 4 * i));
bytes.fill(166, 48);
const synthetic = {
  demo: true,
  count: 4,
  span: 2,
  geometry: bytes.toString("base64"),
  checks: 2,
  dense: 0,
  views: 8,
  total: 8,
  maximum: [0.09, 0.03],
  stations: [
    { eye: [0, 1, 2], forward: [0, 0, -1] },
    { eye: [0, 1, -2], forward: [0, 0, 1] },
  ],
};
const file = (data) => ({
  name: "garden.json",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(data)),
});
const entry = new URL("../../index.html#model", import.meta.url).href;

async function setup(t, width = 1200, height = 780) {
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(30000);
  const action = (id) =>
    page
      .locator('[data-site="' + id + '"]')
      .first()
      .click();
  const view = (id) => page.locator('[data-view="' + id + '"]').click();
  const load = (data) => page.locator(".site-model input[type=file]").setInputFiles(file(data));
  return { page, action, view, load, errors };
}

test("study surfaces and vector evidence keep the tabletop viewpoint and carry into the Field AR preview", async (t) => {
  const { page, action, view } = await setup(t);
  await page.goto(entry);
  await page.waitForSelector('#sm-layer [value="soil"]', { state: "attached" });
  await view("camera");
  await view("next");
  const pose = await page.locator(".capture-station").innerText();
  await page.selectOption("#sm-layer", "soil");
  await page.click(".sm-source summary");
  assert.match(await page.innerText(".sm-source"), /Study probe/);
  await page.waitForSelector(".sm-coverage canvas");
  await page.click(".sm-legend summary");
  assert.ok((await page.innerText(".sm-legend div")).length > 10);
  await page.selectOption("#sm-overlay", "flow");
  assert.match(await page.innerText(".sm-source"), /Modeled/);
  assert.match(await page.locator(".sm-caption").innerText(), /Soil drainage groups.*Drainage/);
  assert.equal(await page.locator(".capture-station").innerText(), pose);
  await action("field");
  await page.waitForSelector(".far[data-alignment=preview]");
  assert.equal(await page.inputValue("#far-tint"), "soil");
  assert.ok(await page.locator('#far-layers [value="flow"]').isChecked());
  await page.click('.far [data-act="guide"]');
  await page.getByRole("button", { name: "Review a site model" }).click();
  assert.match(await page.innerText(".far"), /match landmarks to the map/);
  assert.match(await page.innerText(".far"), /Cameras then Explore/);
  await page.click('[data-act="visit-model"]');
  await page.waitForSelector(".site-model[open]");
  assert.equal(await page.inputValue("#sm-overlay"), "flow");
  assert.equal(await page.locator(".far").count(), 0);
});

test("private scene gallery switches one model at a time and survives a failed replacement", async (t) => {
  const { page, action, view } = await setup(t, 360, 800);
  await page.goto(entry);
  await action("capture");
  const local = (name, buffer = gaussianFixture()) => ({
    name: name + ".lfgauss",
    mimeType: "application/octet-stream",
    buffer,
  });
  const pick = page.locator(".site-model input[type=file]");
  await pick.setInputFiles([local("Stone"), local("Yard"), local("Unavailable", Buffer.alloc(32))]);
  await page.waitForSelector("#sm-scene:enabled");
  assert.equal(await page.locator("#sm-scene option").count(), 3);
  assert.match(await page.innerText(".site-model header p"), /No map placement/);
  assert.equal(await page.locator("#sm-confirm").count(), 0);
  await view("overhead");
  await view("table");
  await page.selectOption("#sm-scene", "1");
  await page.waitForSelector("#sm-scene:enabled");
  await page.click(".sm-fields summary");
  await page.waitForSelector(".sm-fields dd");
  assert.match(await page.innerText(".sm-fields"), /Mean opacity/);
  await page.selectOption("#sm-scene", "2");
  await page.waitForSelector("#sm-scene:enabled");
  assert.equal(await page.inputValue("#sm-scene"), "1");
  assert.ok(await page.innerText(".sm-message"));
  await view("camera");
  await action("remove");
  assert.equal(await page.locator("#sm-scene").count(), 0);
  assert.doesNotMatch(await page.innerText(".site-model header p"), /No map placement/);
});

test("narrow offline capture handles replacement errors, guide replay, camera stops and study changes", async (t) => {
  const { page, action, view, load, errors } = await setup(t, 320, 568);
  await page.route(/^https?:/, (r) => {
    errors.push("remote request");
    return r.abort();
  });
  await page.goto(entry);
  await action("capture");
  await load(synthetic);
  await page.getByText("Synthetic capture", { exact: true }).waitFor();
  await view("camera");
  const pose = await page.locator(".capture-station").innerText();
  await view("next");
  assert.notEqual(await page.locator(".capture-station").innerText(), pose);
  await page.locator(".sm-drop").scrollIntoViewIfNeeded();
  await load({ ...synthetic, maximum: [0.3, 0.31] });
  await page.waitForSelector(".sm-message:not(:empty)");
  const bounds = await page.locator(".sm-message").boundingBox();
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 568);
  assert.equal(await page.locator(".capture-view").count(), 1);
  await action("study");
  await action("guide");
  assert.match(await page.locator(".sm-caption").innerText(), /Unplaced/);
  assert.equal(await page.locator("[data-site=ask]").count(), 0);
  await action("show-cameras");
  assert.ok(await page.locator(".capture-view canvas").evaluate((c) => c === document.activeElement));
  assert.ok(await page.locator(".site-model").evaluate((d) => d.scrollWidth <= d.clientWidth));
  await page.keyboard.press("Escape");
  await page.click("#open-site-model");
  await page.getByText("Synthetic capture", { exact: true }).waitFor();
  await action("close");
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.click("#atlas-property-menu > summary");
  await page.click("#sample-button");
  await page.click("#open-site-model");
  await page
    .locator(".sm-caption")
    .filter({ hasText: /Simulated study/ })
    .waitFor();
  await action("capture");
  assert.equal(await page.locator("[data-site=remove]").count(), 0);
});

async function comparisonGrid(page, action, heights) {
  await page.goto(entry);
  await page.waitForSelector('#sm-layer [value="soil"]', { state: "attached" });
  await page.locator(".sm-panel details").filter({ hasText: "Change study area" }).locator("summary").click();
  await action("dem");
  const grid = "ncols 40\nnrows 40\nxllcorner 100\nyllcorner 200\ncellsize 1\n" + heights.join(" ");
  await page
    .locator("#dem-file")
    .setInputFiles({ name: "synthetic.asc", mimeType: "text/plain", buffer: Buffer.from(grid) });
  await page.fill("#dem-crs", "EPSG:26917");
  await page.fill("#dem-datum", "NAVD88");
  await page.click("#submit-import");
  await page.click("#open-site-model");
  await action("capture");
  return {
    format: "landform-study-view-1",
    frame: "EPSG:26917 NW 100 240 m EUS metres absolute up NAVD88",
    accuracy: 0.01,
    centerEUSm: [20, 15.1, 20],
    view: { ...synthetic, demo: false },
  };
}
test("local comparison requires a matching study reference and confirmation, then removes without editing terrain", async (t) => {
  const { page, action, load } = await setup(t);
  const envelope = await comparisonGrid(page, action, Array(1600).fill("15"));
  await load({ ...envelope, frame: "Other datum" });
  await page.click(".sm-registration summary");
  assert.equal(await page.locator("#sm-confirm").count(), 0);
  await load(envelope);
  await page.click(".sm-registration summary");
  assert.ok(await page.locator("[data-site=compare]").isDisabled());
  await page.check("#sm-confirm");
  await action("compare");
  assert.match(await page.innerText(".sm-caption"), /Local comparison/);
  await page.click(".sm-source summary");
  await action("compare-fields");
  assert.match(await page.innerText(".sm-join"), /Matched points\s+4 of 4/);
  await page.click('[data-view="camera"]');
  await page.click('[data-view="next"]');
  const station = await page.innerText(".capture-station");
  await page.uncheck("#sm-visible");
  assert.match(await page.innerText(".sm-caption"), /Capture hidden/);
  assert.equal(await page.innerText(".capture-station"), station);
  await page.check("#sm-visible");
  assert.match(await page.innerText(".sm-caption"), /Local comparison/);
  await action("close");
  await page.click("#open-site-model");
  assert.match(await page.innerText(".sm-caption"), /Unplaced/);
  await page.click(".sm-registration summary");
  assert.ok(await page.locator("[data-site=compare]").isDisabled());
  await page.check("#sm-confirm");
  await action("compare");
  await action("separate");
  await action("remove");
  assert.equal(await page.locator("[data-site=compare]").count(), 0);
  assert.match(await page.innerText(".sm-caption"), /Study/);
});

test("confirmed comparison animates study drainage on a tabletop and from recovered cameras", async (t) => {
  const { page, action, load, view } = await setup(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(stereoSession);
  // Read back only the 3D preview, including its last frame after pausing.
  await page.addInitScript(() => {
    const context = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, options) {
      if (kind.startsWith("webgl") && this.closest(".site-model"))
        options = { ...options, preserveDrawingBuffer: true };
      return context.call(this, kind, options);
    };
  });
  const heights = Array.from(
    { length: 1600 },
    (_, i) => 15 + Math.abs((i % 40) - 20) * 0.045 + (20 - Math.floor(i / 40)) * 0.015,
  );
  const envelope = await comparisonGrid(page, action, heights);
  // Four elevated patches remain distinguishable at miniature stereo scale.
  const count = 4 * 12 * 12;
  const red = Buffer.alloc(15 * count);
  for (let i = 0; i < count; i++) {
    const corner = Math.floor(i / 144);
    red.writeFloatLE((corner & 1 ? 5 : -5) + (i % 12) * 0.06, 12 * i);
    red.writeFloatLE(1, 12 * i + 4);
    red.writeFloatLE((corner & 2 ? 5 : -5) + (Math.floor(i / 12) % 12) * 0.06, 12 * i + 8);
  }
  red.fill(Buffer.from([255, 0, 0]), 12 * count);
  envelope.view = { ...envelope.view, count, span: 11, geometry: red.toString("base64") };
  await load(envelope);
  await page.click(".sm-registration summary");
  const play = page.locator("[data-wf-play]");
  assert.equal(await play.count(), 0);
  await page.check("#sm-confirm");
  await action("compare");
  await page.selectOption("#sm-overlay", "flow");
  assert.match(await page.innerText(".sm-caption"), /Study runoff/);
  assert.equal(await play.getAttribute("aria-label"), "Play water motion");
  assert.equal(await page.locator(".wf-controls").count(), 0);
  const pixels = () =>
    page.locator(".capture-window canvas").evaluate(async (c) => {
      const gl = c.getContext("webgl2") ?? c.getContext("webgl");
      const read = () => {
        const a = new Uint8Array(c.width * c.height * 4);
        gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, a);
        if (gl.getError()) throw Error("Could not read comparison pixels");
        return a;
      };
      const a = read();
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
      const b = read();
      let blue = 0,
        red = 0,
        moved = 0;
      for (let i = 0; i < a.length; i += 4) {
        if (a[i] > 220 && a[i + 1] < 25 && a[i + 2] < 25) red++;
        if (a[i] < 185 && a[i + 1] > 135 && a[i + 2] > 225) {
          blue++;
          if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) > 20) moved++;
        }
      }
      return { blue, red, moved };
    });
  const table = await pixels();
  assert.ok(table.red && table.blue > 80 && !table.moved, JSON.stringify(table));
  await play.click();
  assert.ok((await pixels()).moved > 12);
  for (const eye of await launchStereo(page, "ar"))
    assert.ok(eye.alpha < 256 * 256 && eye.red > 0 && eye.blue > 5, JSON.stringify(eye));
  await page.evaluate(() => waterSession.end());
  await page.locator("[data-wf-speed]").click();
  await view("camera");
  for (const eye of await launchStereo(page, "vr"))
    assert.ok(eye.alpha === 256 * 256 && eye.blue > 5, JSON.stringify(eye));
  await page.evaluate(() => {
    waterSession.dispatchEvent(new Event("select"));
    waterSession.eyes();
    return waterSession.end();
  });
  assert.equal(await page.innerText(".capture-station"), "Camera 2 / 2");
  assert.ok((await pixels()).moved > 12);
  await play.click();
  const pose = await pixels();
  await page.uncheck("#sm-visible");
  assert.equal(await page.innerText(".capture-station"), "Camera 2 / 2");
  assert.equal(await page.innerText("[data-wf-speed]"), "2×");
  assert.deepEqual(await pixels(), { ...pose, red: 0, moved: 0 });
  await page.check("#sm-visible");
  assert.deepEqual(await pixels(), pose);
  await action("separate");
  assert.equal(await play.count(), 0);
  assert.match(await page.innerText(".sm-caption"), /Unplaced/);
  assert.equal((await pixels()).blue, 0);

  const buffer = gaussianFixture();
  const poseFile = {
    format: "landform-gaussian-placement-1",
    frame: envelope.frame,
    accuracy: 0.01,
    maximum: [0.09, 0.03],
    checks: 2,
    sha256: createHash("sha256").update(buffer).digest("hex"),
    originEUSm: envelope.centerEUSm,
    metresPerUnit: 2,
    displayToEUS: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    hullESm: [
      [14, 14],
      [26, 14],
      [26, 26],
      [14, 26],
    ],
  };
  const pair = async (placement) =>
    page.locator(".site-model input[type=file]").setInputFiles([
      { name: "site.lfplace", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(placement)) },
      { name: "site.lfgauss", mimeType: "application/octet-stream", buffer },
    ]);
  await pair({ ...poseFile, sha256: "0".repeat(64) });
  await page.waitForSelector(".sm-message:not(:empty)");
  await page.waitForSelector("[data-site=pick]");
  assert.equal(await page.locator(".sm-fields").count(), 0);
  await pair(poseFile);
  await page.waitForSelector(".sm-fields");
  await view("next");
  const gaussianCamera = await page.innerText(".capture-station");
  await page.click(".sm-registration summary");
  await view("explore");
  assert.equal((await pixels()).blue, 0);
  assert.ok(await page.locator('[data-view="vr"]').isHidden());
  assert.ok(await page.locator('[data-site="compare"]').isDisabled());
  assert.equal(await play.count(), 0);
  await page.check("#sm-confirm");
  await action("compare");
  await page.waitForSelector("#sm-runoff");
  assert.ok(await page.locator(".capture-view.is-exploring").isVisible());
  assert.ok((await pixels()).blue > 0);
  await page.uncheck("#sm-runoff");
  assert.equal((await pixels()).blue, 0);
  await page.check("#sm-runoff");
  assert.ok((await pixels()).blue > 0);
  await view("return");
  assert.equal(await page.innerText(".capture-station"), gaussianCamera);
  assert.match(await page.innerText(".sm-caption"), /Modeled runoff/);
  await page.click(".sm-source summary");
  await page.waitForSelector(".sm-coverage canvas");
  assert.match(await page.innerText(".sm-source"), /White outlines survey control/);
  assert.match(await page.innerText(".sm-source"), /Ground date\s+Unknown/);
  await action("compare-fields");
  assert.match(await page.innerText(".sm-join"), /Matched centers\s+4 of 4/);
  assert.match(await page.innerText(".sm-join"), /Mean mapped canopy\s+Unknown/);
  await view("table");
  const combined = await pixels();
  assert.ok(combined.blue > 50 && combined.red > 0, JSON.stringify(combined));
  await play.click();
  assert.ok((await pixels()).moved > 0);
  for (const eye of await launchStereo(page, "ar"))
    assert.ok(eye.alpha < 256 * 256 && eye.blue > 0 && eye.red > 0, JSON.stringify(eye));
  await page.evaluate(() => waterSession.end());
  await view("overhead");
  await page.uncheck("#sm-runoff");
  assert.equal(await page.getAttribute('[data-view="overhead"]', "aria-pressed"), "true");
  assert.equal((await pixels()).blue, 0);
  await page.check("#sm-runoff");
  await view("camera");
  for (const eye of await launchStereo(page, "vr"))
    assert.ok(eye.alpha === 256 * 256 && eye.blue > 0, JSON.stringify(eye));
  await page.evaluate(() => waterSession.end());
  await action("close");
  await page.click("#open-site-model");
  assert.match(await page.innerText(".sm-caption"), /Unplaced/);
  assert.equal(await play.count(), 0);
});

test("delayed verified access preserves the open model intent, discards guest state and enables consent only for full access", async (t) => {
  const { page, action, load } = await setup(t);
  const origin = "http://127.0.0.1:8789";
  let allow;
  const wait = new Promise((r) => {
    allow = r;
  });
  await page.route("**/*", async (r) => {
    const u = new URL(r.request().url());
    if (u.origin !== origin) return r.abort();
    if (u.pathname === "/api/v1/me") {
      await wait;
      return r.fulfill({
        json: {
          access: "full",
          user: { id: "synthetic", name: "River", handle: "river", units: "imperial" },
        },
      });
    }
    const path = u.pathname.slice(1) || "index.html";
    return /^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(path)
      ? r.fulfill({ path: join(root, path) })
      : r.abort();
  });
  await page.goto(origin + "/#model");
  await action("guide");
  assert.equal(await page.locator("[data-site=ask]").count(), 0);
  await load(synthetic);
  await page
    .locator(".sm-caption")
    .filter({ hasText: /Unplaced/ })
    .waitFor();
  allow();
  await page.waitForSelector("body:not([data-demo])");
  await page.waitForSelector(".site-model[open] #sm-layer");
  await action("guide");
  await page.waitForSelector("[data-site=ask]");
  await action("capture");
  assert.equal(await page.locator("[data-site=remove]").count(), 0);
  // Synthetic input in the shape of a checked, non-demo view. Keep the real
  // consent UI but intercept all companion requests before opening its tab.
  const posts = [];
  await page.context().route("**/*", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== desktopOrigin || url.pathname !== "/guide") return route.abort();
    if (req.method() === "GET")
      return route.fulfill({ contentType: "text/html", body: consentPage("mock", false, true) });
    posts.push(req.postDataJSON());
    return route.fulfill({ json: { lessons: ["headset", "stops", "residuals"] } });
  });
  await load({ ...synthetic, demo: false });
  await page.waitForSelector('[data-site="remove"]');
  await action("guide");
  const [popup] = await Promise.all([page.waitForEvent("popup"), action("ask")]);
  await popup.selectOption("#focus", "headset");
  assert.deepEqual(posts, []);
  await popup.click("#submit");
  await page.getByRole("heading", { name: "AI priorities" }).waitFor();
  assert.deepEqual(posts, [
    {
      version: 1,
      focus: "headset",
      summary: {
        points: 4,
        prepared: 8,
        registered: 8,
        stops: 2,
        detail: "sparse",
        checks: 2,
        horizontalMm: 90,
        verticalMm: 30,
      },
    },
  ]);
  await action("show-cameras");
  assert.equal(await page.innerText(".capture-station"), "Camera 2 / 2");
  await page.click('[data-view="next"]');
  assert.equal(await page.innerText(".capture-station"), "Camera 1 / 2");
  await action("replay");
  await page.getByRole("heading", { name: "Capture guide" }).waitFor();
});
