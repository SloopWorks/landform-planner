import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";

const url = process.env.LANDFORM_URL || new URL("../../index.html", import.meta.url).href;

// Compare the actual rendered layer, independent of aerial imagery and storm depth.
async function readFlow(canvas) {
  await new Promise(resolve => {
    const start = performance.now();
    function tick(now) {
      if (now - start >= 100) resolve();
      else requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  });
  const {width, height} = canvas;
  const pixels = canvas.getContext("2d").getImageData(0, 0, width, height).data;
  let count = 0, color = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (!pixels[i+3]) continue;
    count++;
    color = (Math.imul(color, 31) + pixels[i]) | 0;
  }
  return {count, color};
}

test("field drainage and storm transfers follow detail, design visibility and the selected study", async t => {
  const browser = await chromium.launch({
    args:["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-accelerated-2d-canvas"],
  });
  const errors = [];
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
  });
  const page = await browser.newPage({viewport:{width:1320,height:900}, reducedMotion:"no-preference"});
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(url);
  const panel = page.locator("#ft-panel-drainage");
  const design = page.getByLabel("Show design on atlas");
  const control = page.locator("#flow-control");
  const canvas = page.locator("#flow-map");
  const source = async name => {
    await page.locator('#flow-control[data-source="' + name + '"]').waitFor();
    await canvas.waitFor();
  };
  const action = name => panel.locator('[data-act="' + name + '"]').click();
  const slider = page.locator("#scenario-timeline").getByRole("slider");
  const raster = page.locator("#map [data-field-work] image");
  await page.locator("#atlas-field-tab").click();
  await page.locator("#ft-tab-drainage").click();
  await design.uncheck();
  await action("analyze");
  await source("field");
  assert.ok(await design.isChecked());
  assert.equal(await page.locator('#map [data-field-work] path[stroke="#007aab"]').count(),0);
  const detail = panel.getByLabel("Flow detail");
  const normal = await canvas.evaluate(readFlow);
  await detail.selectOption({label:"Fine"});
  const fine = await canvas.evaluate(readFlow);
  await detail.selectOption({label:"Main channels"});
  const main = await canvas.evaluate(readFlow);
  assert.ok(fine.count > normal.count && normal.count > main.count && main.count > 0);
  await detail.selectOption({label:"Normal"});

  await page.locator("#ft-tab-profile").click();
  await control.waitFor({state:"hidden"});
  await page.locator("#ft-tab-drainage").click();
  await source("field");
  await page.locator("#atlas-landscape-tab").click();
  await page.locator('[data-do="mode:water"]').click();
  await source("study");
  await page.locator('[data-do="storm"]').click();
  await source("field");
  await panel.locator("[data-storm-controls][open]").waitFor();
  await design.uncheck();
  await control.waitFor({state:"hidden"});
  await raster.waitFor({state:"hidden"});
  await action("step");
  await source("storm");
  assert.ok(await design.isChecked());
  assert.equal(await slider.inputValue(),"5");
  assert.equal(await control.getAttribute("data-playing"), "true");
  const first = await canvas.evaluate(readFlow);
  assert.notEqual((await canvas.evaluate(readFlow)).color, first.color);
  await page.locator("#flow-play").click();
  const paused = await canvas.evaluate(readFlow);
  assert.deepEqual(await canvas.evaluate(readFlow), paused);
  assert.equal(await slider.inputValue(),"5", "animation must not advance storm time");
  await page.locator("#flow-play").click();
  await action("reset");
  assert.equal(await slider.inputValue(),"0");
  await control.waitFor({state:"hidden"});
  await canvas.waitFor({state:"hidden"});
  await action("step");
  await source("storm");
  const frame = await raster.getAttribute("href");

  await page.locator("#atlas-landscape-tab").click();
  await source("study");
  await raster.waitFor({state:"hidden"});
  await page.locator('[data-do="storm"]').click();
  await source("storm");
  assert.ok(await design.isChecked());
  assert.equal(await slider.inputValue(),"5");
  assert.ok((await raster.getAttribute("href")) === frame, "restore the selected storm frame");
  await design.uncheck();
  await control.waitFor({state:"hidden"});
  await slider.waitFor({state:"hidden"});
  await design.check();
  await source("storm");
  assert.equal(await slider.inputValue(), "5");
  await slider.press("Home");
  await control.waitFor({state:"hidden"}); // A dry storm must not fall back to the study.
  await slider.press("ArrowRight");
  await source("storm");
  await action("3d");
  const terrain = page.locator("#terrain-3d");
  await terrain.waitFor();
  await canvas.waitFor({state:"hidden"});
  await page.waitForFunction(() => {
    const {flowSegments,flowPlaying} = document.getElementById("terrain-3d").dataset;
    return Number(flowSegments) > 0 && flowPlaying === "true";
  });
  await slider.press("Home");
  await page.waitForFunction(() => document.getElementById("terrain-3d").dataset.flowSegments === "0");
});
