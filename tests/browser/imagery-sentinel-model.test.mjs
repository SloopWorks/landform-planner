import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright";
import { makeArea } from "../../live-terrain.mjs";
import { fingerprint, visionJob } from "../../landscape/vision-contract.ts";
import { openImagery } from "../fixtures/imagery-browser.mjs";
import { pyramid, tiff } from "../fixtures/sentinel-scenes.mjs";

for (const viewer of ["Field AR", "Site model"]) {
  test("a new Sentinel gap clears hidden reviews and the active estimate in " + viewer, async (t) => {
    const browser = await chromium.launch({
      args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-accelerated-2d-canvas"],
    });
    t.after(() => browser.close());
    // Register the 12 km pyramid over the fixture study. Both the local
    // estimate and the numbered review sample near the middle of this tile.
    const area = makeArea({ lat: 39.57, lon: 2.65 });
    const [x, y] = area.toProjected(area.lon, area.lat);
    const registration = { ProjectedCSTypeGeoKey: area.epsg, ModelTiepoint: [0, 0, 0, x - 6000, y + 6000, 0] };
    const mask = tiff(true, 4, 1200, registration);
    const color = pyramid(true, 601 * 1200 + 601, registration);
    let outage = false,
      hold = false;
    const release = Promise.withResolvers();
    t.after(() => release.resolve());
    const { page } = await openImagery(t, browser, {
      region: "ib",
      sideMeters: 10200,
      async intercept(url, _, request) {
        if (!url.pathname.startsWith("/api/global/sentinel/")) return;
        const bytes = url.pathname.endsWith("SCL.tif") ? mask : color;
        if (outage && bytes === color) return new Response(null, { status: 503 });
        if (hold && bytes === color) await release.promise;
        const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(request.headers().range);
        const last = Math.min(+to, bytes.byteLength - 1);
        return new Response(bytes.slice(+from, last + 1), {
          status: 206,
          headers: {
            "Content-Type": "image/tiff",
            "Content-Range": "bytes " + from + "-" + last + "/" + bytes.byteLength,
          },
        });
      },
    });
    const act = (key) => page.locator('[data-do="' + key + '"]');
    await page.click("#atlas-info-tab");
    await page.click("#imagery-original");
    await page.click("#atlas-landscape-tab");
    await act("mode:cover").click();
    if (!(await act("draw").isVisible())) await page.click('[data-section="edits"] summary');
    const box = await page.locator("#map").boundingBox();
    for (const [kind, side] of [
      ["grass", -1],
      ["water", 1],
    ]) {
      await page.selectOption('[data-choose="material"]', kind);
      await act("draw").click();
      for (const [dx, dy] of [
        [30, -60],
        [120, -60],
        [120, 30],
        [30, 30],
      ])
        await page.mouse.click(box.x + box.width / 2 + side * dx, box.y + box.height / 2 + dy);
      await page.click("#field-draw-bar [data-finish]");
    }
    await act("mode:ai").click();
    await act("analyze").click();
    await page.locator(".ls-review, #landscape-tools [role=alert]").first().waitFor();
    assert.match(await page.innerText("#landscape-tools"), /Local random forest/);
    await act("mode:online").click();
    outage = true;
    await act("vision:prepare").click();
    await act("vision-job").waitFor();
    assert.match(await page.innerText(".ls-online"), /Sentinel-2 · overview/);
    const [file] = await Promise.all([page.waitForEvent("download"), act("vision-job").click()]);
    const job = visionJob.parse(JSON.parse(await readFile(await file.path(), "utf8")));
    await file.delete();
    await page.locator("#ls-import-review").setInputFiles({
      name: "result.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          version: 1,
          digest: await fingerprint(job),
          engine: "Codex",
          model: "fixture",
          created: "2026-01-03T00:00:00Z",
          prediction: { labels: [], checks: [], summary: "Synthetic review", limits: "Synthetic" },
        }),
      ),
    });
    await act("vision-reset").waitFor();
    await act("vision:prepare").click();
    await act("vision-job").waitFor();
    await page.click("#mobile-editor");
    const overlay = page.locator("#map [data-landscape]");
    const prior = await overlay.getAttribute("href");
    assert.ok(prior.startsWith("data:image/png"));
    outage = false;
    hold = true;
    const started = page.waitForRequest("**/TCI.tif");
    await page.locator("#zoom-in").evaluate((button) => {
      for (let i = 0; i < 5; i++) button.click();
    });
    await started;
    const field = viewer === "Field AR";
    if (field) {
      await page.click("#view-ar");
      await page.locator('.far [data-act="layers"]:visible').first().click();
      await page.selectOption("#far-tint", "ai");
    } else {
      await page.click("#open-site-model");
      await page.selectOption("#sm-layer", "online");
    }
    const surface = page.locator(field ? "#far-legend" : ".sm-caption");
    await surface.filter({ hasText: field ? "Image AI" : "Image review" }).waitFor();
    assert.equal(await page.locator(".ls-preview").count(), 1);
    release.resolve();
    await page.locator('#map [data-aerial-detail][aria-busy="false"]').waitFor({ state: "attached" });
    assert.equal(await page.locator("dialog.far,dialog.site-model").count(), 0);
    assert.equal(await page.locator('.ls-preview,#ls-pixels,[data-do="vision-job"]').count(), 0);
    assert.ok(
      await overlay.evaluateAll((els, old) => els.every((el) => el.getAttribute("href") !== old), prior),
    );
    await page.click("#atlas-landscape-tab");
    assert.doesNotMatch(await page.innerText(".ls-online"), /Synthetic review/);
    await act("mode:ai").click();
    assert.equal(await act("analyze").innerText(), "Analyze this image");
    assert.equal(await page.locator(".ls-review").count(), 0);
    await act("mode:online").click();
    await act("vision:prepare").click();
    await act("vision-job").waitFor();
  });
}
