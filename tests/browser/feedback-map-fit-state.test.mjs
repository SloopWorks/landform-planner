import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";

test("Fit study area shows when the map is fitted and keeps zoom available", async (context) => {
  const browser = await chromium.launch();
  context.after(() => browser.close());
  for (const viewport of [
    { width: 1280, height: 810 },
    { width: 390, height: 844 },
  ]) {
    const mobile = viewport.width === 390;
    const page = await browser.newPage({ viewport, offline: true, hasTouch: mobile });
    await page.goto(new URL("../../index.html", import.meta.url).href);
    await page.locator("#view-map").click();
    const map = await page.locator("#map").boundingBox();
    const outline = page.locator("#map .map-boundary");
    const fit = page.getByRole("button", { name: "Fit study area", exact: true });
    const check = fit.locator('use[href="#i-check"]');
    assert.equal(await fit.getAttribute("aria-current"), "true");
    const middle = map.y + map.height / 2;
    await page.mouse.move(map.x + map.width * 0.35, middle);
    await page.mouse.down();
    await page.mouse.move(map.x + map.width * 0.8, middle, { steps: 5 });
    await page.mouse.up();
    const panned = await outline.boundingBox();
    assert.ok(panned.x + panned.width > map.x + map.width);
    assert.equal(await fit.innerText(), "Fit study area");
    assert.equal(await fit.getAttribute("aria-current"), "false");
    assert.ok(await check.isHidden());

    if (mobile) await fit.tap();
    else await fit.press("Enter");
    const fitted = await outline.boundingBox();
    assert.ok(fitted.x >= map.x && fitted.x + fitted.width <= map.x + map.width);
    assert.ok(fitted.y >= map.y && fitted.y + fitted.height <= map.y + map.height);
    assert.equal(await fit.getAttribute("aria-current"), "true");
    assert.ok(await check.isVisible());

    await page.locator("#zoom-in").click();
    assert.ok((await outline.boundingBox()).width > fitted.width);
    assert.equal(await fit.getAttribute("aria-current"), "false");
    assert.ok(await check.isHidden());
    await page.locator("#zoom-out").click();
    assert.equal((await outline.boundingBox()).width, fitted.width);
    assert.equal(await fit.getAttribute("aria-current"), "true");
    await page.close();
  }
});
