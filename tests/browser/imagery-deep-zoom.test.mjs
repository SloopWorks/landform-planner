import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { mapPixels, openImagery } from "../fixtures/imagery-browser.mjs";
import { colors } from "../fixtures/imagery-service.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-accelerated-2d-canvas"],
  });
});
after(() => browser?.close());

const native = 1200 / 3937 / 4; // CT ECO 2023, three US survey inches
const metresPerFoot = 0.3048;
const nativePitch = pitch => pitch >= native - 1e-6 && pitch <= native * 1.01;

async function openFlight(t, sideMeters, width) {
  const journey = await openImagery(t, browser, { region: "ct", sideMeters, width, hasTouch: width < 400 });
  const { page } = journey;
  await page.click("#atlas-info-tab");
  const disclosure = page.locator("#imagery-review-lookup");
  if (!await disclosure.evaluate(e => e.open)) await disclosure.locator("summary").click();
  await page.selectOption("#imagery-provider", "ct-2023");
  await page.click("#imagery-search");
  await page.selectOption("#satellite-date", "group:ct-2023");
  return journey;
}

// A single burst exercises the camera limit without spending the study's
// budget on intermediate windows under software rendering.
async function zoom(page, terrain) {
  if (terrain) {
    await page.click("#view-terrain");
    await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
  }
  await page.locator("#zoom-in").evaluate(button => {
    for (let i = 0; i < 36; i++) button.click();
  });
  if (terrain) {
    const canvas = page.locator('#terrain-3d[data-lod-status="ready"]');
    await canvas.waitFor();
    return canvas.evaluate((canvas, rgb) => {
      const gl = canvas.getContext("webgl");
      const pixels = new Uint8Array(32 * 32 * 4);
      gl.readPixels(canvas.width / 2 - 16, canvas.height / 2 - 16, 32, 32, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let matches = 0;
      for (let i = 0; i < pixels.length; i += 4)
        if (pixels[i + 3] && rgb.every((c, j) => Math.abs(c - pixels[i + j]) <= 30)) matches++;
      const data = canvas.dataset;
      const [x, y, east, south] = JSON.parse(data.lodImageBounds);
      return { width: +data.lodImageWidth, height: +data.lodImageHeight, dx: east - x, dy: south - y,
        pitch: +data.imagePitch, matches, zoom: +data.lodZoom };
    }, colors[401]);
  }
  const selector = '#map [data-aerial-detail][aria-busy="false"]';
  await page.locator(selector).waitFor();
  const pixels = await mapPixels(page, selector);
  assert.deepEqual(pixels.left, [...colors[401], 255]);
  const bounds = await page.locator(selector).evaluate(image => ({
    dx: +image.getAttribute("width"), dy: +image.getAttribute("height"),
    pitch: +image.ownerSVGElement.dataset.imagePitch,
    screenPitch: image.ownerSVGElement.viewBox.baseVal.width / image.ownerSVGElement.clientWidth,
  }));
  return { ...bounds, width: pixels.width, height: pixels.height };
}

function verifyCrops(crops) {
  assert.ok(crops.length >= 1 && crops.length <= 4);
  for (const url of crops) {
    assert.equal(url.pathname, "/api/imagery/ct-2023/image");
    assert.match(url.searchParams.get("pins"), /^401\./);
    const get = key => +url.searchParams.get(key);
    for (const [low, high, size] of [["west", "east", "columns"], ["south", "north", "rows"]]) {
      assert.ok(get(size) >= 2 && get(size) <= 1024);
      assert.ok(nativePitch((get(high) - get(low)) / get(size)));
    }
  }
}

for (const [side, width] of [[3000, 1280], [12000, 1280], [12000, 360]]) {
  test("CT detail at the center of a " + side + " m property, " + width + " px", async t => {
    const { page, requests } = await openFlight(t, side, width);
    for (const terrain of [false, true]) {
      const before = requests.length;
      const frame = await zoom(page, terrain);
      const crops = requests.slice(before);
      const delivered = Math.max(frame.dx / frame.width, frame.dy / frame.height) * metresPerFoot;
      const view = terrain ? "3D" : "Map";
      t.diagnostic(view + " " + frame.width + " × " + frame.height + ", " + delivered.toFixed(5) + " m, " + crops.length + (crops.length === 1 ? " read" : " reads"));
      assert.ok(nativePitch(delivered), "Expected native sampling, got " + delivered);
      verifyCrops(crops);
      assert.ok(await page.isDisabled("#zoom-in"), view + " should indicate the zoom limit");
      if (terrain) {
        assert.ok(frame.matches > 512 && frame.zoom > 64);
      } else {
        assert.ok(frame.screenPitch * metresPerFoot <= native * 1.01);
      }
      assert.ok(frame.width <= 2048 && frame.height <= 2048);
      assert.ok(Math.abs(frame.pitch * metresPerFoot - delivered) < 1e-6);
      await page.click("#imagery-center");
      assert.match(await page.textContent("#satellite-probe"), /ct-2023:401.*0\.0762 m at source · 0\.076\d+ m delivered/);
      if (process.env.LANDFORM_GEOGRAPHY_SHOTS) await page.screenshot({
        path: join(process.env.LANDFORM_GEOGRAPHY_SHOTS, "ct-" + side + "-" + view + "-" + width + ".png"),
        mask: [page.locator("#location-name")], maskColor: "#dce3de",
      });
    }

    // The 3D control pans 48 CSS pixels. Check the actual ground movement
    // along the foreshortened axis separately from the texture sampling.
    const canvas = page.locator("#terrain-3d");
    const start = await canvas.getAttribute("data-lod-center");
    await canvas.press("Control+ArrowDown");
    await page.waitForFunction(s => document.querySelector("#terrain-3d").dataset.lodCenter !== s, start);
    const end = JSON.parse(await canvas.getAttribute("data-lod-center"));
    const step = Math.hypot(...JSON.parse(start).map((c, i) => c - end[i])) * metresPerFoot / 48;
    assert.ok(step > 0 && step <= native * 1.01);
    await canvas.press("Home");
    await page.locator('#terrain-3d[data-lod-zoom="1"][data-lod-image-width="0"]').waitFor();
    assert.ok(await page.isEnabled("#zoom-in"));
  });
}

test("phone pinch, wheel and saved camera keep the location without restoring a lookup", async t => {
  const { page, requests } = await openFlight(t, 3000, 360);
  const map = page.locator("#map");
  const motion = await map.evaluate(map => {
    const box = map.viewBox.baseVal;
    const rect = map.getBoundingClientRect();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    const fit = box.width;
    const touch = (type, id, dx) => map.dispatchEvent(new PointerEvent("pointer" + type, {
      bubbles: true, pointerType: "touch", pointerId: id, clientX: x + dx, clientY: y,
    }));
    for (let i = 0; i < 3; i++) {
      touch("down", 1, -20);
      touch("down", 2, 20);
      touch("move", 1, -50);
      touch("move", 2, 50);
      touch("up", 1, -50);
      touch("up", 2, 50);
    }
    const pinch = fit / box.width;
    const anchor = () => box.x + box.width / 4;
    const west = anchor();
    map.dispatchEvent(new WheelEvent("wheel", { deltaY: -3000, clientX: x - rect.width / 4, clientY: y }));
    return { pinch, wheel: fit / box.width, drift: Math.abs(anchor() - west) * rect.width / box.width };
  });
  assert.ok(motion.pinch > 12 && motion.wheel > motion.pinch && motion.drift < 1, JSON.stringify(motion));
  await map.press("ArrowRight");
  const center = await map.getAttribute("viewBox");
  await page.locator('#map [data-aerial-detail][aria-busy="false"]').waitFor();
  const count = requests.length;
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#site-title").textContent === "Clover field" &&
    document.querySelector('#map [data-layer="aerial"] image')?.getAttribute("href")?.startsWith("data:image/png"));
  assert.equal(await map.getAttribute("viewBox"), center);
  assert.ok(!requests.slice(count).some(url => url.pathname.includes("/ct-")));
  assert.equal(await page.locator('#satellite-date option[value="group:ct-2023"]').count(), 0);
  await page.locator("#sample-button").evaluate(button => button.click());
  const fit = await map.evaluate(map => map.viewBox.baseVal.width);
  await page.locator("#zoom-in").evaluate(button => { for (let i = 0; i < 20; i++) button.click(); });
  assert.ok(Math.abs(fit / await map.evaluate(map => map.viewBox.baseVal.width) - 12) < .001);
  await page.click("#fit-map");
  assert.equal(await map.evaluate(map => map.viewBox.baseVal.width), fit);
});
