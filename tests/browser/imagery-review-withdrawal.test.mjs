import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { writeArrayBuffer } from "geotiff";
import { chromium } from "playwright";
import { visionJob } from "../../landscape/vision-contract.ts";
import { openImagery } from "../fixtures/imagery-browser.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
});
after(() => browser?.close());

function pasture(url) {
  const [west, south, east, north] = new URL(url).searchParams.get("bbox").split(",").map(Number);
  return Buffer.from(writeArrayBuffer(new Uint8Array(4).fill(176), {
    width: 2, height: 2, GeographicTypeGeoKey: 4326, GTModelTypeGeoKey: 2, GTRasterTypeGeoKey: 1,
    ModelPixelScale: [(east - west) / 2, (north - south) / 2, 0],
    ModelTiepoint: [0, 0, 0, west, north, 0],
  }));
}

for (const status of [403, 410]) {
  test("a CDL refresh returning " + status + " withdraws a hidden review with included summaries", async t => {
    const { page } = await openImagery(t, browser);
    const path = "**/api/atlas/crops/cdl/*";
    const release = Promise.withResolvers();
    t.after(() => release.resolve());
    let refreshing = false;
    await page.route(path, async route => {
      if (!refreshing) return route.fulfill({ contentType: "image/tiff", body: pasture(route.request().url()) });
      await release.promise;
      return route.fulfill({ status });
    });

    const act = key => page.locator('[data-do="' + key + '"]');
    const load = page.locator('[data-atlas="load:cdl"]');
    await page.click("#open-atlas");
    await page.click('[data-atlas="lens:field"]');
    await load.click();
    await page.click('[data-section="pa-credit-cdl"] summary');
    refreshing = true;
    await Promise.all([page.waitForRequest(path), load.click()]);

    await act("mode:land").click();
    await act("mode:online").click();
    await act("vision:prepare").click();
    await act("vision:atlas").click();
    assert.equal(await act("vision:atlas").getAttribute("aria-pressed"), "true");
    const online = page.locator(".ls-online");
    assert.match(await online.textContent(), /USDA CDL · 2025 · 100% grass or pasture/);
    const preview = await online.locator(".ls-preview").getAttribute("src");
    assert.ok(await act("vision-job").isVisible());

    await page.click("#atlas-info-tab");
    assert.ok(await online.isHidden());
    assert.equal(await online.locator(".ls-preview").count(), 1);
    // The Atlas clears its last caption when it processes the refusal, even while hidden.
    assert.match(await page.textContent("#atlas-caption"), /Crop history/);
    const reply = page.waitForResponse(path);
    release.resolve();
    assert.equal((await reply).status(), status);
    await page.locator("#atlas-caption:empty").waitFor({ state: "attached" });
    assert.deepEqual({
      preview: await page.locator(".ls-preview").count(),
      exportJob: await act("vision-job").count(),
      includeAtlas: await act("vision:atlas").count(),
      cropSummary: await online.filter({ hasText: "USDA CDL" }).count(),
    }, { preview: 0, exportJob: 0, includeAtlas: 0, cropSummary: 0 });

    await page.click("#atlas-landscape-tab");
    await act("vision:prepare").click();
    const [file] = await Promise.all([page.waitForEvent("download"), act("vision-job").click()]);
    const job = visionJob.parse(JSON.parse(await readFile(await file.path(), "utf8")));
    await file.delete();
    assert.ok(job.image === preview, "The original numbered aerial is still available");
    assert.equal(job.atlas, undefined);
    assert.equal(await act("vision:atlas").count(), 0);
    assert.doesNotMatch(await online.textContent(), /USDA CDL/);
  });
}
