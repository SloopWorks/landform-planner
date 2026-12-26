import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";

test("numbered checks stay upright through orbit and resize, pick exact points and hide with the scene", async (t) => {
  const browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-accelerated-2d-canvas"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1270, height: 900 }, hasTouch: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const url = new URL(process.env.LANDFORM_URL || "../../index.html", import.meta.url);
  url.hash = "online";
  await page.goto(url.href);
  const canvas = page.locator("#terrain-3d");
  const pins = page.locator("[data-review-pin]");
  const second = page.locator('[data-review-pin="2"]');
  const hit = (i) => page.locator(`[data-do="vision-hit:${i}"][aria-pressed=true]`);
  await pins.nth(5).waitFor();
  assert.deepEqual(await pins.allTextContents(), ["1", "2", "3", "4", "5", "6"]);
  const start = await second.boundingBox();
  assert.equal(await second.evaluate((el) => getComputedStyle(el).pointerEvents), "none");
  // Deliberately click off center. A normal mesh pick would miss this exact check.
  await page.mouse.click(start.x + start.width / 2 + 5, start.y + start.height / 2);
  await hit(1).waitFor();
  await canvas.press("ArrowRight");
  await page.waitForFunction((x) => {
    const marker = document.querySelector('[data-review-pin="2"]');
    return marker && Math.abs(marker.getBoundingClientRect().x - x) > 1;
  }, start.x);
  assert.equal(Math.round((await second.boundingBox()).width), Math.round(start.width));
  await canvas.press("Home");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => {
    const pins = document.querySelectorAll("[data-review-pin]");
    return (
      pins.length === 6 &&
      Array.from(pins).every((pin) => {
        const { x, y, width, height } = pin.getBoundingClientRect();
        return document.elementFromPoint(x + width / 2, y + height / 2)?.id === "terrain-3d";
      })
    );
  });
  const third = await pins.nth(2).boundingBox();
  assert.ok(third.width < start.width);
  await page.touchscreen.tap(third.x + third.width / 2, third.y + third.height / 2);
  await hit(2).waitFor();
  await page.locator("#view-map").tap();
  await pins.first().waitFor({ state: "detached" });
  await page.locator("#view-terrain").tap();
  await pins.first().waitFor();
  await page.locator('[data-do="mode:soil"]').tap();
  await pins.first().waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
});
