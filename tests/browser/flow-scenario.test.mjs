import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";

const url = process.env.LANDFORM_URL || new URL("../../index.html", import.meta.url).href;

test("the field tabletop uses only the selected drainage or storm frame and preserves the paused timeline", async (t) => {
  const browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-accelerated-2d-canvas"],
  });
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(url);
  await page.locator("#atlas-field-tab").click();
  await page.locator("#ft-tab-drainage").click();
  const panel = page.locator("#ft-panel-drainage");
  const action = (id) => panel.locator('[data-act="' + id + '"]').click();
  const dialog = page.locator(".ew-flow-frame[open]");
  const stage = dialog.locator(".sm-stage canvas");
  const caption = dialog.locator(".sm-caption");
  const seek = page.locator("#scenario-timeline").getByRole("slider");
  const fieldResult = () => panel.locator(".ew-output").innerText();
  const raster = () => page.locator("#map [data-field-work] image").getAttribute("href");
  await action("analyze");
  await action("tabletop");
  await stage.waitFor();
  assert.equal(await dialog.locator(".capture-note").textContent(), "");
  assert.match(await caption.innerText(), /modeled ground.*upstream/);
  assert.match(await dialog.innerText(), /Water depth is unknown/);
  await dialog.getByRole("button", { name: "Play water motion" }).waitFor();
  await dialog.locator('[data-view="camera"]').click();
  const start = await caption.innerText();
  await dialog.locator('[data-view="next"]').click();
  assert.notEqual(await caption.innerText(), start);
  await page.keyboard.press("Escape");
  await page.locator(".ew-flow-frame").waitFor({ state: "detached" });

  await panel.locator("[data-storm-controls] summary").click();
  await action("step");
  await seek.waitFor();
  assert.equal(await seek.inputValue(), "5");
  const before = [await fieldResult(), await raster()];
  await action("tabletop");
  await dialog.getByText("Water budget at 5 min").waitFor();
  assert.match(await caption.innerText(), /simulated depth/);
  assert.match(await dialog.innerText(), /last simulated minute/);
  const volumes = await dialog.locator(".sm-panel > dl dd").allTextContents();
  const total = await dialog.locator(".sm-panel > p strong").nth(1).textContent();
  assert.match(total, /ac-ft$/);
  assert.ok(parseFloat(total) > 0);
  assert.ok(Math.abs(volumes.reduce((sum, v) => sum + parseFloat(v), 0) - parseFloat(total)) < 0.0003);
  await dialog.getByRole("button", { name: "Play water motion" }).click();
  const frame = await stage.screenshot();
  await page.waitForTimeout(235);
  assert.equal((await stage.screenshot()).equals(frame), false);
  await dialog.getByRole("button", { name: "Pause water motion" }).click();
  const paused = await stage.screenshot();
  await page.waitForTimeout(235);
  assert.ok((await stage.screenshot()).equals(paused));
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await seek.waitFor();
  assert.equal(await seek.inputValue(), "5");
  assert.deepEqual([await fieldResult(), await raster()], before);
  await seek.press("Home");
  await action("tabletop");
  await dialog.getByText("Water budget at 0 min").waitFor();
  assert.match(await caption.innerText(), /No visible surface transfers/);
  assert.equal(await dialog.locator("[data-wf-play]").count(), 0);
  assert.equal(await dialog.locator(".sm-panel > dl dd").first().innerText(), "0 ac-ft");
  await page.keyboard.press("Escape");
  await seek.waitFor();
  assert.equal(await seek.inputValue(), "0");

  await page.setViewportSize({ width: 375, height: 812 });
  await page.evaluate(() => localStorage.setItem("landform-field-units", "metric"));
  await page.reload();
  await page.locator("#atlas-field-tab").click();
  await page.locator("#ft-tab-drainage").click();
  if (!(await panel.locator("[data-storm-controls]").evaluate((el) => el.open)))
    await panel.locator("[data-storm-controls] summary").click();
  await action("step");
  await action("tabletop");
  await dialog.getByText("Water budget at 5 min").waitFor();
  assert.match(await dialog.innerText(), /m³/);
  assert.match(await caption.innerText(), /mm simulated depth/);
  assert.ok(
    await dialog.evaluate(
      (d) => d.scrollWidth <= d.clientWidth && d.querySelector(".sm-body").scrollWidth <= d.clientWidth,
    ),
  );
});
