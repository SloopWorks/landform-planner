import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";

let browser;
before(async () => {
  browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-accelerated-2d-canvas"],
  });
});
after(() => browser.close());

async function open(t, mobile = false) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1230, height: 820 },
    hasTouch: mobile,
    reducedMotion: mobile ? "reduce" : "no-preference",
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  const url = new URL(process.env.LANDFORM_URL || "../../index.html", import.meta.url);
  url.hash = "water";
  await page.goto(url.href);
  await page.locator('[data-do="mode:water"][aria-pressed="true"]').waitFor();
  await page.locator("#ls-save:enabled").waitFor();
  await page.locator('#flow-control[data-source="study"]').waitFor();
  return page;
}

// Inspect actual GPU or Canvas pixels. Only count changes involving blue
// water, so a loading aerial tile or an unrelated label cannot pass this test.
async function sample(canvas) {
  const w = canvas.width,
    h = canvas.height;
  const gl = canvas.id === "terrain-3d" && canvas.getContext("webgl");
  function read() {
    if (!gl) return canvas.getContext("2d").getImageData(0, 0, w, h).data;
    const bytes = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    return bytes;
  }
  const a = read();
  await new Promise((resolve) => {
    const then = performance.now();
    function tick(now) {
      if (now - then > 285) resolve();
      else requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  });
  const b = read();
  let blue = 0,
    moved = 0,
    gold = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i + 3] > 180 && a[i + 2] > 190 && a[i + 1] > 120 && a[i] < 65) {
      blue++;
      if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) > 40) moved++;
    }
    if (a[i] > 240 && a[i + 1] > 155 && a[i + 1] < 200 && a[i + 2] < 55) gold++;
  }
  return { blue, moved, gold };
}

test("Water animates on real 3D ground and the map, with play, zoom, thresholds, print and layer controls", async (t) => {
  const page = await open(t);
  const terrain = page.locator("#terrain-3d");
  const control = page.locator("#flow-control");
  const flat = page.locator("#flow-map");
  const play = page.locator("#flow-play");
  const threshold = page.locator('[data-choose="threshold"]');
  await page.locator('#terrain-3d[data-flow-playing="true"]').waitFor();
  const original = Number(await terrain.getAttribute("data-flow-segments"));
  assert.ok(original > 500);
  const moving = await terrain.evaluate(sample);
  assert.ok(moving.blue > 1000 && moving.moved > 60 && moving.gold > 5, JSON.stringify(moving));
  await page.getByLabel("Flow animation speed").selectOption("2");
  await page.getByRole("button", { name: "Pause flow animation" }).click();
  await page.locator('#terrain-3d[data-flow-playing="false"]').waitFor();
  assert.equal((await terrain.evaluate(sample)).moved, 0);
  await page.locator("#zoom-in").click();
  await terrain.press("ArrowRight");
  await page.locator("#view-map").click();
  await flat.waitFor();
  const paused = await flat.evaluate(sample);
  assert.ok(paused.blue > 1000 && paused.gold > 5 && paused.moved === 0, JSON.stringify(paused));
  assert.equal(await page.locator("#flow-speed").inputValue(), "2");
  await play.click();
  assert.ok((await flat.evaluate(sample)).moved > 50);
  await page.locator("#zoom-in").click();
  assert.ok((await flat.evaluate(sample)).blue > 1000);
  await page.locator('[data-toggle="flow"]').uncheck();
  await flat.waitFor({ state: "hidden" });
  assert.ok(await control.isHidden());
  await threshold.selectOption("500");
  assert.match(await page.locator(".ls-flow-guide").innerText(), /No paths/);
  assert.ok(await control.isHidden());
  await threshold.selectOption("0.25");
  await flat.waitFor();
  await page.locator("#print-button").click();
  await page.locator("#sheet-map [data-landscape]").waitFor();
  assert.ok(
    await page.evaluate(
      () =>
        document.querySelector("#sheet-map [data-landscape]").getAttribute("href") !==
        document.querySelector("#map [data-landscape]").getAttribute("href"),
    ),
  );
  await page.locator("#back-from-print").click();
  await flat.waitFor();
  await page.locator("#view-terrain").click();
  await page.locator('#terrain-3d[data-flow-playing="true"]').waitFor();
  await page.locator("#fit-map").click();
  await page.waitForFunction(
    (n) => +document.getElementById("terrain-3d").dataset.flowSegments > n,
    original,
  );
  assert.ok(await flat.isHidden());
  await page.locator("#layers-button").click();
  await page.locator("#hide-all-layers").click();
  await page.locator('#terrain-3d[data-flow-segments="0"]').waitFor();
  assert.ok(await control.isHidden());
  assert.equal((await terrain.evaluate(sample)).moved, 0);
});

test("reduced motion starts with visible stationary water and allows explicit playback on a phone", async (t) => {
  const page = await open(t, true);
  const terrain = page.locator("#terrain-3d");
  await page.locator('#terrain-3d[data-flow-playing="false"]').waitFor();
  const paused = await terrain.evaluate(sample);
  assert.ok(paused.blue > 300 && paused.moved === 0, JSON.stringify(paused));
  const start = page.getByRole("button", { name: "Play flow animation" });
  await start.tap();
  await page.locator('#terrain-3d[data-flow-playing="true"]').waitFor();
  assert.ok((await terrain.evaluate(sample)).moved > 12);
  await page.locator("#view-map").tap();
  assert.ok((await page.locator("#flow-map").evaluate(sample)).moved > 12);
  // Deliver the first media change before requesting the opposite setting.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await start.waitFor();
  assert.equal((await page.locator("#flow-map").evaluate(sample)).moved, 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test("without WebGL the Water link opens a working animated 2D map", async (t) => {
  const page = await browser.newPage({ reducedMotion: "no-preference" });
  t.after(() => page.close());
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
      return kind.startsWith("webgl") ? null : get.call(this, kind, ...rest);
    };
  });
  const url = new URL(process.env.LANDFORM_URL || "../../index.html", import.meta.url);
  url.hash = "water";
  await page.goto(url.href);
  await page.locator("#flow-map").waitFor();
  assert.ok(await page.locator("#view-terrain").isDisabled());
  assert.ok((await page.locator("#flow-map").evaluate(sample)).moved > 50);
  await page.locator("#flow-play").click();
  assert.equal((await page.locator("#flow-map").evaluate(sample)).moved, 0);
});
