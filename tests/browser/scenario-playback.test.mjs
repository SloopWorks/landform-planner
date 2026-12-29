import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { chromium } from "playwright";

// The bundled terrain runs offline. Set LANDFORM_URL to run the same user
// journeys through a Worker preview or a deployed release.
const url = process.env.LANDFORM_URL || new URL("../../index.html", import.meta.url).href;
let browser;
before(async () => {
  browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
});
after(async () => browser?.close());

async function openField(t, workflow, viewport = { width: 1366, height: 768 }) {
  const page = await browser.newPage({ viewport, hasTouch: viewport.width < 768 });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(url);
  const timeline = page.locator("#scenario-timeline");
  assert.equal(await timeline.isVisible(), false);
  await page.locator("#atlas-field-tab").click();
  await page.locator("#ft-tab-" + workflow).click();
  const panel = page.locator("#ft-panel-" + workflow);
  const seek = timeline.getByRole("slider");
  return { page, panel, timeline, seek };
}

test("storm scrubbing restores the same map and water budget; leaving the tool pauses it", async t => {
  const { page, panel, timeline, seek } = await openField(t, "drainage");
  await panel.locator('[data-act="analyze"]').click();
  assert.equal(await timeline.isVisible(), false);
  await panel.getByText("Rainfall and surface storage", { exact: true }).click();
  await panel.locator('[data-act="step"]').click();
  await seek.waitFor();
  assert.equal(await seek.inputValue(), "5");
  const budget = () => panel.locator(".ew-output").textContent();
  const waterImage = () => page.locator("#map [data-field-work] image").getAttribute("href");
  const atFive = [await budget(), await waterImage()];
  await seek.press("ArrowRight");
  assert.equal(await seek.inputValue(), "10");
  assert.notEqual(await budget(), atFive[0]);
  await seek.press("Home");
  assert.equal(await seek.inputValue(), "0");
  await seek.press("ArrowRight");
  assert.deepEqual([await budget(), await waterImage()], atFive);
  await timeline.locator("[data-play]").click();
  await page.waitForFunction(() => document.querySelector(".scenario-seek").valueAsNumber > 5);
  await page.locator('#mobile-editor').click();
  assert.equal(await timeline.isVisible(), false);
  await page.locator("#atlas-field-tab").click();
  await seek.waitFor();
  assert.match(await timeline.locator("[data-play]").getAttribute("aria-label"), /^Play /);
  await page.locator("#ft-tab-grading").click();
  assert.equal(await timeline.isVisible(), false);
});

test("the storm strip and wrapping credit leave flow, legend and scale in separate rows", async t => {
  const { page, panel, seek } = await openField(t, "drainage");
  await page.click("#layers-button");
  await page.check("#layer-aerial");
  await page.click("#layers-button");
  await page.locator("#map-credit").waitFor();
  await panel.locator('[data-act="analyze"]').click();
  await panel.getByText("Rainfall and surface storage", { exact: true }).click();
  await panel.locator('[data-act="step"]').click();
  await seek.waitFor();
  await page.locator("#flow-play").waitFor();
  for (const viewport of [{ width: 1366, height: 768 }, { width: 375, height: 790 }]) {
    await page.setViewportSize(viewport);
    const rows = await page.evaluate(() =>
      ["#flow-control", ".atlas-legend", "#live-scale", "#map-credit", "#scenario-timeline"].map(id => {
        const { top, bottom } = document.querySelector(id).getBoundingClientRect();
        return { id, top, bottom };
      })
    );
    for (const [i, row] of rows.entries()) {
      assert.ok(row.bottom > row.top, row.id + " is visible");
      if (i) assert.ok(rows[i - 1].bottom <= row.top, rows[i - 1].id + " overlaps " + row.id);
    }
    await page.locator("#flow-play").click({ trial: true });
  }
});

test("pond fill time scrubs storage and handles the last partial step on a phone", async t => {
  const { page, panel, timeline, seek } = await openField(t, "pond", {width:390, height:844});
  await panel.locator('[data-act="seed"]').click();
  await page.locator("#map").press("Enter");
  assert.equal(await timeline.isVisible(), false);
  await panel.locator('[data-key="fillMinutes"]').fill("103");
  await panel.locator('[data-act="fill"]').click();
  await seek.press("Home");
  const stage = panel.locator('[data-key="stage"]');
  assert.equal(Number(await stage.inputValue()), 0);
  const sliderBounds = await seek.boundingBox();
  await page.touchscreen.tap(sliderBounds.x + sliderBounds.width / 2, sliderBounds.y + sliderBounds.height / 2);
  assert.ok(Number(await seek.inputValue()) >= 45 && Number(await seek.inputValue()) <= 58);
  assert.ok(Number(await stage.inputValue()) > 0 && Number(await stage.inputValue()) < 100);
  await seek.press("End");
  assert.equal(await seek.inputValue(), "103");
  assert.equal(Number(await stage.inputValue()), 100);
  assert.match(await timeline.locator("[data-play]").getAttribute("aria-label"), /^Replay /);
  await seek.press("ArrowLeft");
  assert.ok(Number(await seek.inputValue()) < 103);
  assert.ok(Number(await stage.inputValue()) < 100);
  await timeline.locator("[data-play]").click();
  await page.waitForFunction(() => document.querySelector(".scenario-seek").valueAsNumber === 103);
  assert.match(await timeline.locator("[data-play]").getAttribute("aria-label"), /^Replay /);
  const bounds = await timeline.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 844);
});

test("levee rain and pump seek independently of static fill", async t => {
  const { panel, timeline, seek } = await openField(t, "levees");
  await panel.getByText("Paddy water and spills", {exact:true}).click();
  const mode = panel.locator('[data-field="mode"]');
  const budget = () => panel.locator("[data-ir-flood]").textContent();
  for (const scenario of ["Rain", "Pump"]) {
    await mode.selectOption(scenario);
    await seek.press("Home");
    const dry = await budget();
    await seek.press("End");
    assert.notEqual(await budget(), dry);
    await seek.press("Home");
    assert.equal(await budget(), dry);
  }
  await mode.selectOption("Fill");
  assert.equal(await timeline.isVisible(), false);
  await mode.selectOption("Off");
  assert.equal(await timeline.isVisible(), false);
});

test("tile recovery opens with the scenario, seeks the water comparison and closes with it", async t => {
  const {panel, timeline, seek} = await openField(t, "tile");
  assert.equal(await timeline.isVisible(), false);
  const section = panel.getByText("After a storm", {exact:true});
  await section.click();
  await seek.press("Home");
  const recovery = panel.locator("[data-ir-water]");
  const first = await recovery.textContent();
  await seek.press("End");
  assert.notEqual(await recovery.textContent(), first);
  await seek.press("Home");
  assert.equal(await recovery.textContent(), first);
  await panel.locator('[data-field="recoveryHours"]').fill("1");
  await seek.press("Home");
  await seek.press("ArrowRight");
  assert.equal(await seek.inputValue(), "1");
  assert.equal(await seek.getAttribute("max"), "60");
  await section.click();
  await timeline.waitFor({state:"hidden"});
});

test("terrain views share the cursor and switching properties clears the storm", async t => {
  const { page, panel, timeline, seek } = await openField(t, "drainage");
  await panel.getByText("Rainfall and surface storage", { exact: true }).click();
  await panel.locator('[data-act="step"]').click();
  await page.locator("#view-terrain").click();
  await seek.fill("25");
  assert.match(await panel.locator(".ew-output").textContent(), /25 min/);
  await page.locator("#view-map").click();
  assert.equal(await seek.inputValue(), "25");
  const design = page.getByRole("checkbox", { name: "Show design on atlas" });
  await design.uncheck();
  await timeline.waitFor({ state: "hidden" });
  await panel.locator('[data-act="play"]').click();
  assert.equal(await design.isChecked(), true);
  await page.waitForFunction(() => document.querySelector(".scenario-seek").valueAsNumber > 25);
  await page.locator("#print-button").click();
  await timeline.waitFor({ state: "hidden" });
  await page.locator("#back-from-print").click();
  await seek.waitFor();
  assert.match(await timeline.locator("[data-play]").getAttribute("aria-label"), /^Play /);
  const property = await page.locator("#site-title").textContent();
  await timeline.locator("[data-play]").click();
  await page.locator("#atlas-property-menu summary").click();
  await page.locator("#sample-button").click();
  assert.notEqual(await page.locator("#site-title").textContent(), property);
  await page.locator("#atlas-field-tab").click();
  await page.locator("#ft-tab-drainage").click();
  await timeline.waitFor({ state: "hidden" });
});

test("an incomplete storm edit keeps the last valid forcing and a corrected run pauses", async t => {
  const { page, panel, timeline, seek } = await openField(t, "drainage");
  await panel.getByText("Rainfall and surface storage", { exact: true }).click();
  await panel.locator('[data-act="step"]').click();
  const duration = panel.locator('[data-key="duration"]');
  const rate = panel.locator('[data-key="rain"]');
  const report = panel.locator(".ew-output");
  await seek.fill("25");
  const validReport = await report.textContent();
  await duration.fill("");
  await seek.fill("20");
  assert.match(await report.textContent(), /Rain falling/);
  await rate.fill("3");
  await rate.press("Tab");
  await seek.fill("25");
  assert.equal(await report.textContent(), validReport);
  assert.equal(await seek.getAttribute("max"), "420");
  await duration.fill("15");
  await duration.press("Tab");
  assert.equal(await seek.getAttribute("max"), "375");
  assert.match(await report.textContent(), /Rain ended/);
  await timeline.locator("[data-play]").click();
  await page.waitForFunction(() => document.querySelector(".scenario-seek").valueAsNumber > 25);
  await rate.fill("2");
  await rate.press("Tab");
  assert.match(await timeline.locator("[data-play]").getAttribute("aria-label"), /^Play /);
});

test("removing a drain during a weather draft updates its marker and modeled discharge together", async t => {
  const { page, panel, seek } = await openField(t, "drainage");
  await panel.locator('[data-act="drain"]').click();
  // At the lowest sampled cell the outlet actually receives water during the run.
  const outlet = await page.locator("#map").evaluate(map => {
    const dataset = window.LandformTransou;
    const grid = window.LandformFieldCore.grid({dataset, boundary:dataset.studyArea});
    const lowest = grid.cells.reduce((a, b) => a.z <= b.z ? a : b);
    const point = new DOMPoint(lowest.x, lowest.y).matrixTransform(map.getScreenCTM());
    return {x:point.x, y:point.y};
  });
  await page.mouse.click(outlet.x, outlet.y);
  const marker = page.locator('#map [data-field-work] circle[fill="#31455c"]');
  await marker.waitFor();
  await panel.getByText("Rainfall and surface storage", { exact: true }).click();
  await panel.locator('[data-key="rain"]').fill("12");
  await panel.locator('[data-key="hold"]').check();
  await panel.locator('[data-act="step"]').click();
  await seek.fill("25");
  const report = panel.locator(".ew-output");
  const withDrain = await report.textContent();
  await panel.getByText("Intervention dimensions", { exact: true }).click();
  const duration = panel.locator('[data-key="duration"]');
  await duration.fill("");
  await panel.locator('[data-act="delete"]').click();
  await marker.waitFor({ state: "hidden" });
  const withoutDrain = await report.textContent();
  assert.notEqual(withoutDrain, withDrain);
  await seek.fill("20");
  await seek.fill("25");
  assert.equal(await report.textContent(), withoutDrain);
  await duration.fill("60");
  await duration.press("Tab");
  assert.equal(await report.textContent(), withoutDrain);
});
