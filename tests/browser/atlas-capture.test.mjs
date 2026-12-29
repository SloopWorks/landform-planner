import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { writeArrayBuffer } from "geotiff";
import { chromium } from "playwright";

function landCover(url) {
  const [west, south, east, north] = url.searchParams.get("bbox").split(",").map(Number);
  const grid = writeArrayBuffer(Uint8Array.of(41, 81, 81, 41), {
    width: 2,
    height: 2,
    GeographicTypeGeoKey: 4326,
    GTModelTypeGeoKey: 2,
    GTRasterTypeGeoKey: 1,
    ModelPixelScale: [(east - west) / 2, (north - south) / 2, 0],
    ModelTiepoint: [0, 0, 0, west, north, 0],
  });
  return {
    body: Buffer.from(grid),
    contentType: "image/tiff",
    headers: { "X-Landform-Annual-Year": "2023", "X-Landform-Annual-Item": "43" },
  };
}

test("A live Atlas grid stops 3D recording and blocks capture until redraw", async (t) => {
  const browser = await chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-accelerated-2d-canvas"],
  });
  const release = Promise.withResolvers();
  const errors = [];
  t.after(async () => {
    release.resolve();
    await browser.close();
    assert.deepEqual(errors, []);
  });
  const page = await browser.newPage({
    offline: true,
    serviceWorkers: "block",
    viewport: { width: 1440, height: 900 },
  });
  page.on("pageerror", (e) => errors.push(e.message));
  const origin = "https://planner.test";
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const file = url.pathname.slice(1) || "index.html";
    if (file === "api/v1/me")
      return route.fulfill({
        json: { access: "full", user: { id: "river", name: "River", handle: "river", units: "imperial" } },
      });
    if (file === "api/atlas/crops/nlcd/2023") {
      await release.promise;
      return route.fulfill(landCover(url));
    }
    if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file))
      return route.fulfill({ path: fileURLToPath(new URL("../../" + file, import.meta.url)) });
    return route.abort();
  });
  await page.goto(origin + "/#atlas");
  await page.locator("body:not([data-demo]) #ls-save:enabled").waitFor();
  const panel = page.locator("#landscape-tools .pa");
  const control = (key) => panel.locator('[data-atlas="' + key + '"]').first();
  const camera = page.locator("#ft-snapshot, #ft-record");
  const disabled = () => camera.evaluateAll((buttons) => buttons.map((b) => b.disabled));
  await control("lens:field").click();
  await control("id").selectOption("nlcd");
  await page.click("#view-terrain");
  await page.selectOption("#terrain-surface", "relief");
  await control("nlcdYear").selectOption("2023");
  await control("load:nlcd").click();
  await control("cancel").waitFor();
  await page.click(".ft-camera summary");
  assert.deepEqual(await disabled(), [false, false], "The packaged layer permits capture");
  await page.click("#ft-record");
  assert.equal(await page.textContent("#ft-record"), "Finish video");
  release.resolve();
  await control("history").waitFor();
  assert.match(await panel.locator(".pa-annual").innerText(), /2023 · \d+ of \d+ classified samples/);
  assert.deepEqual(await disabled(), [true, true], "Live land cover over hillshade must block both captures");
  await page.locator("#ft-record-pause[hidden]").waitFor({ state: "attached" });
  assert.equal(await page.textContent("#ft-record"), "Record video");
  assert.ok(await page.locator("#ft-replay").evaluate((button) => button.hidden));

  await control("layers").click();
  const layer = panel.locator('[data-section="pa-layers"] [data-atlas="layer:nlcd"]');
  assert.ok(await layer.isChecked());
  // Observe the controls after mutation observers run, before the next WebGL draw.
  const pending = await layer.evaluate(async (box) => {
    box.click();
    await Promise.resolve();
    return [...document.querySelectorAll("#ft-snapshot, #ft-record")].map((b) => b.disabled);
  });
  assert.deepEqual(pending, [true, true], "The previous frame still contains live pixels");
  await page.locator("#ft-snapshot:enabled").waitFor({ state: "attached" });
  assert.deepEqual(await disabled(), [false, false]);

  // A restricted grid still counts when a different source owns the timeline.
  await control("id").selectOption("cdl");
  await control("layers").click();
  await layer.check();
  assert.equal(await control("id").inputValue(), "cdl");
  assert.deepEqual(await disabled(), [true, true]);
  await layer.uncheck();
  await page.click(".ft-camera summary");
  await page.locator("#ft-snapshot:enabled").waitFor();
  assert.deepEqual(await disabled(), [false, false]);
  const [photo] = await Promise.all([page.waitForEvent("download"), page.click("#ft-snapshot")]);
  assert.match(photo.suggestedFilename(), /\.png$/);
  await photo.delete();
});
