import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright";

test("grading sheets print four pages with matching design stake IDs in either unit system", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(process.env.LANDFORM_URL || new URL("../../index.html", import.meta.url).href);
    await page.locator("#layers-button").click();
    await page.locator("#atlas-units").selectOption("metric");
    await page.locator("#layers-button").click();
    assert.match(await page.locator("#area-label").innerText(), / ha /);
    assert.match(await page.locator("#live-scale-label").innerText(), / m$/);
    const contourLabel = page.locator("#map [data-elevation-ft]").first();
    const altitude = Number(await contourLabel.getAttribute("data-elevation-ft"));
    assert.equal(
      await contourLabel.textContent(),
      (altitude * 0.3048).toLocaleString("en-US", { maximumFractionDigits: 1 }),
    );
    for (let preview = 0; preview < 2; preview++) {
      await page.locator("#print-button").click();
      const printed = page.locator("#sheet-map [data-elevation-ft]").first();
      assert.equal(await printed.textContent(), await contourLabel.textContent());
      await page.locator("#back-from-print").click();
    }
    await page.locator("#atlas-field-tab").click();
    await page.locator("#ft-tab-grading").click();
    const panel = page.locator("#ft-panel-grading");
    await panel.locator('[data-act="fit"]').click();
    await panel.locator('[data-act="report"]').click();
    const pages = page.locator(".grades-page");
    assert.deepEqual(await pages.locator("h1").allTextContents(), [
      "Existing ground",
      "Design elevations",
      "Cut and fill",
      "Stake map",
    ]);
    assert.match(await pages.first().innerText(), /Contour interval [\d.]+ m/);
    const ids = await pages.last().locator("svg text").allTextContents();
    const stakes = ids.filter((t) => /^P\d+$/.test(t));
    assert.ok(stakes.length >= 8);
    assert.ok((await pages.first().locator("path").count()) > 20);
    const pdf = await page.pdf({
      preferCSSPageSize: true,
      printBackground: true,
      ...(process.env.LANDFORM_GRADE_PDF ? { path: process.env.LANDFORM_GRADE_PDF } : {}),
    });
    assert.equal([...pdf.toString("latin1").matchAll(/\/Type\s*\/Page\b/g)].length, 4);
    await page.getByRole("button", { name: "Back to planner" }).click();
    const download = page.waitForEvent("download");
    await panel.locator('[data-act="design"]').click();
    const csv = await readFile(await (await download).path(), "utf8");
    const rows = new Set(
      csv
        .split(/\r?\n/)
        .slice(1)
        .map((l) => l.split(",")[0]),
    );
    assert.ok(stakes.every((id) => rows.has(id)));
    await page.locator("#ft-units").selectOption("imperial");
    assert.match(await page.locator("#area-label").innerText(), / acres /);
    assert.match(await page.locator("#live-scale-label").innerText(), / ft$/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
