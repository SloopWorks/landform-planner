import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { openImagery } from "../fixtures/imagery-browser.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
});
after(() => browser?.close());

const draw = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
const day = "2026-02-28";
const other = "2026-03-02";

async function study(t, viewport) {
  const { page, requests } = await openImagery(t, browser, viewport);
  await page.click("#atlas-info-tab");
  await page.click("#imagery-review-lookup > summary");
  await page.selectOption("#imagery-provider", "nc-2024");
  await page.click("#imagery-search");
  await page.waitForFunction(date => [...document.querySelector("#satellite-date").options]
    .some(option => option.value === date), day);
  return { page, requests };
}

async function above(page) {
  await page.click("#view-terrain");
  const canvas = page.locator("#terrain-3d");
  await page.locator("#terrain-3d[data-lod-center]").waitFor();
  const menu = page.locator(".ft-camera summary");
  await menu.click();
  await page.selectOption("#ft-camera-scene", "above");
  await menu.click();
  await draw(page);
  return canvas;
}

async function loseContext(canvas) {
  await canvas.evaluate(c => {
    window.loss = c.getContext("webgl").getExtension("WEBGL_lose_context");
    window.loss.loseContext();
  });
  await canvas.page().locator('#terrain-3d[aria-busy="true"]').waitFor();
}

async function restoreContext(canvas) {
  await canvas.page().evaluate(() => window.loss.restoreContext());
  await canvas.page().locator('#terrain-3d:not([aria-busy])').waitFor();
}

// The synthetic NC flight covers the west half. Check the composited center
// of the actual WebGL view, independently of either imagery probe.
async function centerColor(canvas) {
  const png = await canvas.screenshot();
  return canvas.evaluate(async (_, data) => {
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(image, Math.floor(image.width / 2) - 5, Math.floor(image.height / 2) - 5, 11, 11, 0, 0, 11, 11);
    const rgb = ctx.getImageData(0, 0, 11, 11).data;
    let flight = 0, relief = 0;
    for (let i = 0; i < rgb.length; i += 4) {
      const r = rgb[i], g = rgb[i + 1], b = rgb[i + 2];
      if (r > 115 && r - g > 15 && g - b > 20) flight++;
      if (r > 170 && g > r && b < r) relief++;
    }
    return flight > 60 ? "flight" : relief > 60 ? "relief" : [...rgb.slice(240, 243)];
  }, png.toString("base64"));
}

test("Info inspects the panned 3D camera across an exact flight seam and preserves Map's own center", async t => {
  const { page, requests } = await study(t, { width: 375, height: 812, hasTouch: true });
  await page.selectOption("#satellite-date", day);
  const inspect = page.locator("#imagery-center");
  const probe = page.locator("#satellite-probe");
  await inspect.press("Enter");
  const mapPoint = await probe.textContent();
  const before = requests.length;
  const canvas = await above(page);
  await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
  await canvas.press("Control+ArrowLeft");
  await draw(page);
  assert.equal(await centerColor(canvas), "flight");
  assert.equal(await probe.textContent(), mapPoint);
  await inspect.press("Enter");
  const west = await probe.textContent();
  await canvas.press("Control+ArrowRight");
  await canvas.press("Control+ArrowRight");
  await draw(page);
  assert.equal(await centerColor(canvas), "relief");
  assert.equal(await probe.textContent(), west);
  await inspect.press("Enter");
  const east = await probe.textContent();
  assert.match(west, /2026-02-28.*nc-2024:301/);
  assert.match(east, /No eligible sample/);
  await loseContext(canvas);
  await inspect.press("Enter");
  assert.match(await probe.textContent(), /3D.*unavailable/);
  await restoreContext(canvas);
  await inspect.press("Enter");
  assert.equal(await probe.textContent(), east);
  await page.click("#view-map");
  await inspect.press("Enter");
  assert.equal(await probe.textContent(), mapPoint);
  assert.equal(requests.length, before);
});

test("Atlas inspects both flight days at the new 3D camera center, keeping the last selection on context loss", async t => {
  const { page, requests } = await study(t);
  const key = id => page.locator('#landscape-tools [data-atlas="' + id + '"]').first();
  await page.click("#mobile-editor");
  await page.click("#open-atlas");
  await page.click("#view-map");
  await key("lens:field").click();
  await key("id").selectOption("imagery");
  await key("compare").click();
  const labels = await key("pin").locator("option").allTextContents();
  const indexOf = date => labels.findIndex(label => label.includes(date));
  await key("pin").selectOption(String(indexOf(day)));
  await key("index").evaluate((input, index) => {
    input.value = String(index);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, indexOf(other));
  const before = requests.length;
  const canvas = await above(page);
  const probes = page.locator(".pa-image-probes p");
  await canvas.press("Control+ArrowLeft");
  await key("inspect-center").press("Enter");
  const west = await probes.allTextContents();
  await canvas.press("Control+ArrowRight");
  await canvas.press("Control+ArrowRight");
  await key("inspect-center").press("Enter");
  const east = await probes.allTextContents();
  assert.match(west[0], /Left.*2026-02-28.*nc-2024:301/);
  assert.match(west[1], /Right.*No eligible/);
  assert.match(east[0], /Left.*No eligible/);
  assert.match(east[1], /Right.*2026-03-02.*nc-2024:301/);
  await loseContext(canvas);
  await key("inspect-center").press("Enter");
  const status = page.locator("#landscape-tools .ls-status");
  assert.ok(await status.isVisible());
  assert.match(await status.innerText(), /3D.*unavailable/);
  assert.deepEqual(await probes.allTextContents(), east);
  await restoreContext(canvas);
  await key("inspect-center").press("Enter");
  assert.doesNotMatch(await status.textContent(), /unavailable/);
  assert.deepEqual(await probes.allTextContents(), east);
  assert.equal(requests.length, before);
});

test("3D inspection tracks ground focus in a cropped study and has no hidden or stale fallback", async t => {
  const page = await browser.newPage({ offline: true, serviceWorkers: "block" });
  t.after(() => page.close());
  await page.route(/^https?:/, route => route.abort());
  await page.setContent('<base href="http://127.0.0.1/"><canvas width="400" height="300"></canvas>');
  for (const source of ["terrain.js", "engineering-scene.js", "terrain3d.js"])
    await page.addScriptTag({ path: fileURLToPath(new URL("../../" + source, import.meta.url)) });
  const points = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const view = LandformTerrain3D.create(canvas);
    const seen = [view.groundCenter()];
    view.render({
      dataset: {
        width: 400, height: 300, columns: 100, rows: 75, spacing: 4,
        elevationOffset: 0, elevationScale: 1, elevations: new Float32Array(7500).fill(100)
      },
      boundary: [[50, 60], [250, 60], [250, 160], [50, 160]],
      layers: { contours: false, aerial: false }
    });
    seen.push(view.groundCenter());
    view.focusAt([200, 90]);
    view.rotate(0.2, 0.1);
    seen.push(view.groundCenter());
    view.focusAt([NaN, 80]);
    view.focusAt([399, 80]);
    seen.push(view.groundCenter());
    view.setVisible(false);
    seen.push(view.groundCenter());
    view.destroy();
    seen.push(view.groundCenter());
    return seen;
  });
  assert.deepEqual(points, [undefined, [150, 110], [200, 90], [200, 90], undefined, undefined]);
});
