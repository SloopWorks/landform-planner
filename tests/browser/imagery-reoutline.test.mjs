import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { openImagery } from "../fixtures/imagery-browser.mjs";

let browser;
before(async () => { browser = await chromium.launch({ args: ["--disable-webgl"] }); });
after(() => browser?.close());

function calendar(id) {
  return {
    id, scope: "regional", evidence: "observed", credit: "GBIF", date: "2021–2025",
    summary: "3 regional records.", note: id === "gbif" ? "GBIF limited requests. Some group rows are unavailable." : "",
    series: [{
      label: id === "gbif" ? "All groups" : "Research grade", unit: "records",
      dates: "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" "),
      values: [null, null, 3, null, null, null, null, null, null, null, null, null],
    }],
  };
}

for (const status of [200, 410]) {
  test("adjusting the outline preserves the GBIF " + (status === 200 ? "partial calendar wait" : "retirement"), async t => {
    const { page } = await openImagery(t, browser, { sideMeters: 180, waitForRefinement: false });
    await page.clock.install();
    const reads = [];
    await page.route(/\/api\/atlas\/life\/(gbif|inat|bees)\?/, route => {
      const id = new URL(route.request().url()).pathname.split("/").at(-1);
      reads.push(id);
      if (id === "gbif" && status === 410) return route.fulfill({ status });
      return route.fulfill({ json: calendar(id), headers: id === "gbif" ? { "Retry-After": "120" } : {} });
    });
    const panel = page.locator("#landscape-tools .pa");
    async function load(id) {
      await page.selectOption('[data-atlas="id"]', id);
      await page.click('[data-atlas="load:' + id + '"]');
      await panel.locator('[data-atlas="cancel"]').waitFor({ state: "detached" });
    }
    await page.click("#open-atlas");
    await page.click('[data-atlas="lens:wildlife"]');
    await load("gbif");
    assert.deepEqual(reads, ["gbif"]);
    if (status === 200) assert.match(await panel.locator(".pa-calendar").innerText(), /All groups/);
    else assert.match(await panel.getByRole("alert").innerText(), /no longer available/);

    await page.click("#atlas-property-menu > summary");
    await page.click("#custom-button");
    await page.click("#adjust-area");
    const corner = page.locator('#map [data-vertex-index="0"]');
    const original = await corner.getAttribute("transform");
    await corner.press("ArrowRight");
    assert.notEqual(await corner.getAttribute("transform"), original);
    await page.click("#finish-area");
    await page.click("#load-terrain");
    await page.locator("#site-setup").waitFor({ state: "hidden" });
    await page.click("#open-atlas");
    await page.click('[data-atlas="lens:wildlife"]');
    await page.clock.fastForward(61_000);
    await load("inat");
    assert.deepEqual(reads, ["gbif"]);
    assert.match(await panel.getByRole("alert").innerText(), status === 200 ? /Retry after/ : /no longer available/);
    await page.clock.fastForward(60_000);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.deepEqual(reads, ["gbif"], "expiry must not trigger an automatic retry");
    await load("inat");
    if (status === 410) assert.deepEqual(reads, ["gbif"]);
    else {
      assert.deepEqual(reads, ["gbif", "inat"]);
      assert.match(await panel.locator(".pa-calendar").innerText(), /Research grade/);
    }
  });
}
