import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { openImagery } from "../fixtures/imagery-browser.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-accelerated-2d-canvas"],
  });
});
after(() => browser?.close());

const catalog = "/api/imagery/nc-2024/catalog";
const delivered = probe => Number(/([\d.]+) m delivered/.exec(probe)?.[1]);

for (const view of ["Map", "3D"]) test(view + " keeps a sharper NC crop when a lookup changes no evidence", async t => {
  const map = view === "Map";
  let reply;
  const { page, requests } = await openImagery(t, browser, {
    sideMeters: 180,
    intercept: url => url.pathname === catalog ? reply : undefined,
  });
  const search = async () => {
    await page.click("#imagery-search");
    await page.locator("#imagery-provider:enabled").waitFor({ state: "attached" });
  };
  await page.click("#atlas-info-tab");
  await page.click("#imagery-review-lookup > summary");
  await page.selectOption("#imagery-provider", "nc-2024");
  await search();
  await page.selectOption("#satellite-date", "item:nc-2024:301");
  if (!map) {
    await page.click("#view-terrain");
    await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
  }
  await page.click("#imagery-center");
  const overview = await page.textContent("#satellite-probe");
  const start = requests.length;
  await page.locator("#zoom-in").evaluate(button => { for (let i = 0; i < 12; i++) button.click(); });
  if (map) await page.locator('#map [data-aerial-detail][aria-busy="false"]').evaluate(image => image.decode());
  else await page.locator('#terrain-3d[data-lod-status="ready"]:not([data-lod-image-width="0"])').waitFor();
  await page.click("#imagery-center");
  const snapshot = () => page.evaluate(map => {
    const surface = document.querySelector(map ? "#map" : "#terrain-3d");
    return {
      crop: map ? surface.querySelector("[data-aerial-detail]")?.getAttribute("href") : surface.dataset.lodImageBounds,
      pitch: surface.dataset.imagePitch,
      probe: document.querySelector("#satellite-probe").textContent,
      budget: document.querySelector("#imagery-budget").textContent.split("Zoom · ")[1],
    };
  }, map);
  const sharp = await snapshot();
  assert.ok(sharp.crop && +sharp.pitch > 0 && sharp.budget);
  assert.match(sharp.probe, /nc-2024:301/);
  assert.ok(delivered(sharp.probe) < delivered(overview));
  assert.ok(requests.slice(start).some(url => url.pathname === "/api/imagery/nc-2024/image"));
  await page.clock.install();
  async function preserved(before) {
    await page.clock.runFor(300); // Past both renderers' 140 ms detail debounce.
    assert.deepEqual(requests.slice(before).map(url => url.pathname), [catalog]);
    assert.deepEqual(await snapshot(), sharp);
  }
  if (map) {
    const hold = Promise.withResolvers();
    const before = requests.length;
    reply = hold.promise;
    try {
      const sent = page.waitForRequest(request => new URL(request.url()).pathname === catalog);
      await page.click("#imagery-search");
      await sent;
      assert.deepEqual(await snapshot(), sharp);
      await page.click("#imagery-cancel");
      assert.match(await page.textContent("#imagery-notice"), /cancelled/i);
    } finally {
      hold.resolve(new Response(null, { status: 204 }));
    }
    await preserved(before);
    await page.click("#imagery-review-lookup > summary");
  }
  for (const failed of [false, true]) {
    const before = requests.length;
    reply = failed ? new Response(null, { status: 503 }) : undefined;
    await search();
    const notice = await page.textContent("#imagery-notice");
    assert.match(notice, failed ? /unavailable/i : /Checked 1 of 1/);
    if (!failed) assert.equal(await page.locator("#imagery-evidence p").filter({ hasText: notice }).count(), 2);
    await preserved(before);
  }
});
