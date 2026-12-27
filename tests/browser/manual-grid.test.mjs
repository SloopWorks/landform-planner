import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";

let browser;
before(async () => { browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] }); });
after(async () => browser?.close());

async function open(t, width = 1366) {
  const page = await browser.newPage({ viewport: { width, height: 850 }, hasTouch: width < 768 });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.goto(process.env.LANDFORM_URL || new URL("../../index.html", import.meta.url).href);
  return { page, id: name => page.locator("#" + name) };
}

test("property grid recalculates geometry, profiles and line inventory from all controls", async t => {
  const { page, id } = await open(t);
  const selectKind = name => page.locator('[data-line-kind="' + name + '"]').click();
  const geometry = kind => page.locator("#map .map-plan-" + kind).first().getAttribute("d");
  const changed = (kind, d) => page.waitForFunction(([kind, d]) =>
    document.querySelector("#map .map-plan-" + kind)?.getAttribute("d") !== d, [kind, d]);

  const scan = await geometry("transects");
  await id("plan-bearing").press("ArrowRight");
  await changed("transects", scan);
  assert.match(await id("bearing-value").textContent(), /91°/);
  await id("plan-bearing").press("ArrowLeft");
  const originalCount = await id("total-transects").innerText();
  await id("plan-spacing").selectOption("60");
  await page.waitForFunction(n => Number(document.querySelector("#total-transects").textContent) > n, Number(originalCount));
  await id("plan-spacing").selectOption("90");

  const guide = await geometry("guides");
  await id("plan-guide-spacing").selectOption("60");
  await changed("guides", guide);
  await id("plan-guide-count").selectOption("0");
  await page.waitForFunction(() => !document.querySelector("#map .map-plan-guides"));
  await selectKind("guides");
  assert.equal(await id("plan-inspect").isDisabled(), true);
  assert.match(await id("plan-line-detail").textContent(), /guides per side/i);
  await id("plan-guide-count").selectOption("1");
  await page.waitForFunction(() => Boolean(document.querySelector("#map .map-plan-guides")));
  await id("plan-limit").selectOption("2");
  await page.waitForFunction(() => Number(document.querySelector("#total-keylines").textContent) <= 2);
  const contourCount = await page.locator("#map .map-contour").count();
  await id("plan-interval").selectOption("2");
  assert.ok(await page.locator("#map .map-contour").count() > contourCount);

  await selectKind("graded");
  assert.equal(await id("plan-inspect").isDisabled(), true);
  await id("plan-line-action").click();
  assert.equal(await id("plan-grade").evaluate(el => el === document.activeElement), true);
  await id("plan-grade").fill("-0.5");
  await page.waitForFunction(() => Boolean(document.querySelector("#map .map-plan-graded")));
  assert.equal(await id("plan-inspect").isEnabled(), true);
  assert.match(await id("plan-line-detail").textContent(), /0\.5% target/);
  assert.ok(await page.locator("#profile .chart-target").count() > 0);
  await id("plan-line-action").click();
  assert.equal(await id("grade-number").inputValue(), "-0.5");
  assert.equal(await page.locator("#map .map-pin.start").count(), 1);
});

test("manual trace controls are available before placement, and layer and grade choices survive editing", async t => {
  const { page, id } = await open(t, 390);
  const pin = page.locator("#map .map-pin.start");
  const at = () => pin.evaluate(el => [el.cx.baseVal.value, el.cy.baseVal.value]);
  const type = name => page.locator('label:has(input[name="line-type"][value="' + name + '"])');

  await id("draw-button").click();
  assert.equal(await id("fixed-grade").isVisible(), true);
  assert.equal(await id("grade-number").isVisible(), false);
  await id("edit-target-grade").click();
  assert.equal(await id("grade-number").isEnabled(), true);
  await id("grade-number").fill("-0.7");
  await id("trace-direction").selectOption("bearing");
  await id("trace-bearing").fill("313");
  await id("layers-button").click();
  await id("atlas-units").selectOption("metric");
  await id("layers-button").click();
  assert.equal(await id("view-terrain").isDisabled(), true);
  await id("map").press("Enter");
  assert.equal(await id("view-terrain").isEnabled(), true);
  assert.equal(await id("trace-bearing").inputValue(), "313");
  assert.equal(await id("grade-range").inputValue(), "-0.7");
  const anchor = await at();
  await type("level").click();
  assert.equal(await id("grade-range").isDisabled(), true);
  assert.equal(await id("trace-bearing").isEnabled(), true);
  assert.deepEqual(await at(), anchor);
  await type("graded").click();
  assert.equal(await id("grade-number").inputValue(), "-0.7");
  await id("move-start").click();
  await id("map").press("ArrowRight");
  await id("map").press("Enter");
  assert.notDeepEqual(await at(), anchor);
  await id("trace-direction").selectOption("destination");
  await id("trace-destination").click();
  await id("map").press("ArrowRight");
  await id("map").press("Enter");
  assert.equal(await page.locator("#map .trace-target-label").count(), 1);
  for (const direction of ["ridge", "valley", "both"]) {
    await id("trace-direction").selectOption(direction);
    assert.equal(await id("trace-bearing-row").isVisible(), false);
    assert.equal(await id("trace-destination").isVisible(), false);
    assert.ok((await id("trace-outcome").textContent()).length > 0);
  }

  await id("layers-button").click();
  await id("layer-manual").uncheck();
  await id("layers-button").click();
  await id("grade-number").fill("0.4");
  assert.equal(await pin.count(), 0);
  await page.locator(".atlas-legend > summary").click();
  assert.doesNotMatch(await id("map-legend").innerText(), /Manual trace/);
  await page.locator(".atlas-legend > summary").click();
  await id("back-to-plan").click();
  await page.locator("[data-line-kind=keylines]").click();
  await id("plan-line-action").click();
  assert.equal(await id("layer-manual").isChecked(), true);
  assert.equal(await pin.count(), 1);
  assert.equal(await type("level").locator("input").isChecked(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
});

test("coarse elevation offers scan geometry while fine bare-earth imports permit manual and candidate design", async t => {
  const { page, id } = await open(t);
  for (const spacing of [10, 3]) {
    await page.locator("#atlas-property-menu > summary").click();
    await id("custom-button").click();
    await id("import-button").click();
    const row = Array.from({length: 16}, (_, x) => 100 + x * 2).join(" ");
    const bytes = "ncols 16\nnrows 16\nxllcorner 0\nyllcorner 0\ncellsize " + spacing + "\nnodata_value -9999\n" + (row + "\n").repeat(16);
    await id("dem-horizontal").selectOption("m");
    await id("dem-vertical").selectOption("m");
    await id("dem-file").setInputFiles({name:"grid-" + spacing + ".asc", mimeType:"text/plain", buffer:Buffer.from(bytes)});
    await id("submit-import").click();
    await page.waitForFunction(name => document.querySelector("#site-title").textContent === name, "grid-" + spacing);
    const coarse = spacing > 3;
    for (const name of ["plan-guide-spacing","plan-guide-count","plan-grade","plan-limit","draw-button"]) {
      assert.equal(await id(name).isDisabled(), coarse, name);
    }
    assert.equal(await id("plan-bearing").isEnabled(), true);
    assert.equal(await id("plan-spacing").isEnabled(), true);
    if (coarse) {
      await page.locator("[data-line-kind=keylines]").click();
      assert.match(await id("plan-line-detail").textContent(), /finer bare-earth/);
    }
  }
});
