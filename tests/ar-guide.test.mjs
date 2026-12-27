import test from "node:test";
import assert from "node:assert/strict";
import { fieldSurvey } from "../landscape/ar-math.ts";
import { xrMenu } from "../landscape/ar-xr-menu.ts";
import { headsetPanels } from "../landscape/ar-xr-panels.ts";
import { rotation } from "../landscape/ar-xr-fit.ts";

test("field eligibility follows the same survey restrictions as the exported spatial model", () => {
  assert.equal(fieldSurvey(undefined), false);
  assert.equal(fieldSurvey({ planningAllowed: false, crs: "EPSG:6543" }), false);
  assert.equal(fieldSurvey({ localImport: true, planningAllowed: true, spacing: 50 }), false);
  assert.equal(fieldSurvey({ localImport: true, planningAllowed: true, spacing: 2 }), true);
});

test("headset menu pages include every layer and keep the field transparent", () => {
  const layers = Array.from({ length: 11 }, (_, i) => ({ id: String(i), title: "Layer " + i }));
  const shown = new Set(["2"]);
  const pages = [0, 1, 2].map((n) => xrMenu(layers, shown, undefined, n));
  const controls = pages.flatMap((p) => p.controls).filter((c) => c.id.startsWith("layer-"));
  assert.equal(controls.length, layers.length);
  assert.ok(controls[2].pressed);
  assert.equal(
    pages[0].rows.some((b) => b.id === "Black"),
    false,
  );
  const pose = rotation([1, 2, 3]);
  const panels = headsetPanels("guest");
  panels.frame(pose, pages[0]);
  assert.equal(panels.frame(rotation([1, 2, 3], -1, 0), pages[0]).hover, undefined);
  assert.ok(panels.frame(rotation([1, 2, 1.8], 1, 0), pages[0]).hover.startsWith("layer-"));
});

test(
  "phone intro dismisses once, guide replays on demand, layer search and line details use this study",
  {
    skip:
      process.env.LANDFORM_OFFLINE_BROWSER !== "1" &&
      "Run with LANDFORM_OFFLINE_BROWSER=1 after npm run build",
  },
  async (t) => {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({
      args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
    });
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 360, height: 804 },
      hasTouch: true,
      isMobile: true,
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route(/^https?:/, (route) => route.abort());
    const tap = (key) =>
      page
        .locator('.far [data-act="' + key + '"]:visible')
        .first()
        .tap();
    await page.goto(new URL("../index.html#ar", import.meta.url).href);
    await page.waitForFunction(() => document.querySelector("#far-layers [value='soil']"));
    await tap("tour");
    assert.match(await page.locator("#far-lesson").innerText(), /Find your bearings/);
    await tap("advance");
    assert.match(await page.locator("#far-lesson").innerText(), /Read the land/);
    await tap("visit-layers");
    await page.locator("#far-find").fill("soil map");
    assert.equal(await page.locator("#far-layers label:visible").count(), 1);
    await page.locator("#far-layers [value='soil']").check();
    await tap("visible");
    assert.equal(await page.locator("#far-layers label:visible").count(), 1);
    await tap("done");
    await tap("next");
    await tap("details");
    assert.match(await page.locator("#far-summary").innerText(), /K02/);
    assert.match(await page.locator("#far-summary").innerText(), /Ground elevation/);
    await tap("done");
    await tap("close");
    await page.locator("#view-ar").tap();
    await page.waitForSelector(".far[data-alignment=preview]");
    assert.ok(await page.locator("#far-intro").isHidden());
    await tap("guide");
    await page.getByRole("button", { name: "About Field AR" }).tap();
    assert.match(await page.locator("#far-lesson").innerText(), /Camera frames/);
    assert.deepEqual(errors, []);
  },
);
