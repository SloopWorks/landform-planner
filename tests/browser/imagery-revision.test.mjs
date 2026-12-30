import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { mapPixels, openImagery } from "../fixtures/imagery-browser.mjs";
import { colors } from "../fixtures/imagery-service.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-accelerated-2d-canvas"],
  });
});
after(() => browser?.close());

const february = "2026-02-28", march = "2026-03-02";
const photo = [...colors[301], 255], gap = [0, 0, 0, 0];
const overview = '#map [data-layer="aerial"] image:not([data-aerial-detail])';
const detail = '#map [data-aerial-detail][aria-busy="false"]';
const ncImage = "/api/imagery/nc-2024/image";

async function search(page) {
  await page.click("#imagery-search");
  await page.locator("#imagery-provider:enabled").waitFor({ state: "attached" });
}

async function pick(page, fraction) {
  const box = await page.locator(overview).boundingBox();
  await page.mouse.click(box.x + fraction * box.width, box.y + 0.48 * box.height);
}

async function openPhotos(t, options) {
  const journey = await openImagery(t, browser, options);
  const { page } = journey;
  await page.click("#atlas-info-tab");
  await page.click("#imagery-review-lookup > summary");
  await page.selectOption("#imagery-provider", "nc-2024");
  await search(page);
  return journey;
}

async function openFlight(t, options) {
  const journey = await openPhotos(t, options);
  const { page } = journey;
  await page.selectOption("#satellite-date", february);
  const { left, right } = await mapPixels(page);
  assert.deepEqual([left, right], [photo, gap]);
  await pick(page, 0.38);
  assert.match(await page.textContent("#satellite-probe"), /2026-02-28.*nc-2024:301/);
  // Prime the timeline and a comparison before the correction. The
  // browser must also invalidate a cached listing when one pin goes away.
  if (!await page.isVisible("#open-atlas")) await page.click("#mobile-editor");
  await page.click("#open-atlas");
  await page.click("#view-map");
  await atlas(page, "lens:field").click();
  const labels = await timeline(page);
  assert.ok(labels.includes(february) && labels.includes(march));
  await page.click("#atlas-info-tab");
  return journey;
}

async function zoom(page) {
  await page.locator("#zoom-in").evaluate(button => { button.click(); button.click(); });
}

async function withdrawn(page, requests, selected = february) {
  const date = page.locator("#satellite-date");
  assert.equal(await date.inputValue(), selected);
  assert.match(await date.locator("option:checked").textContent(), /no longer verified/i);
  assert.equal(Number.parseFloat(await page.textContent("#satellite-status")), 0);
  assert.match(await page.textContent("#satellite-probe"), /No eligible sample/);
  assert.ok(await page.isHidden("#map-credit"));
  if (await page.locator(overview).count()) {
    const { left, right } = await mapPixels(page);
    assert.deepEqual([left, right], [gap, gap]);
  }
  assert.equal(await page.locator("#map [data-aerial-detail]").count(), 0);
  const before = requests.length;
  await page.clock.install();
  await zoom(page);
  await page.clock.runFor(300); // Advance past the Map detail debounce.
  assert.equal(await page.locator("#map [data-aerial-detail]").count(), 0);
  assert.equal(requests.length, before);
  await page.click("#fit-map");
}

test("an exact NC photograph requires a new choice when its ID is reused for a different year", async t => {
  let revised = false;
  const { page, requests } = await openPhotos(t, {
    onQuery(delivery, features) {
      if (!revised) return;
      if (delivery === "nc-2024") {
        const tile = features[0].attributes;
        tile.name = tile.name.replace("20260228", "20250228");
        tile.date = Date.UTC(2025, 0, 1);
      }
      if (delivery === "seams")
        features.forEach(({ attributes }, i) => { attributes.imagedate = Date.UTC(2025, 1, 28 + 2 * i); });
    },
  });
  const date = page.locator("#satellite-date"), item = "item:nc-2024:301";
  const pins = () => requests.filter(url => url.pathname === ncImage).map(url => url.searchParams.get("pins"));
  await date.selectOption(item);
  await pick(page, 0.38);
  assert.match(await page.textContent("#satellite-probe"), /2026-02-28.*nc-2024:301/);
  revised = true;
  await search(page);
  const [old, current] = pins();
  assert.match(current, /^301\./);
  assert.notEqual(current, old);
  const before = requests.length;
  const inactive = await date.inputValue();
  assert.notEqual(inactive, item);
  assert.match(await page.textContent("#imagery-selected"), /nc-2024:301.*no longer verified/);
  assert.ok(await date.locator("option:checked[data-withdrawn]").isDisabled());
  assert.equal(await date.locator('option[value="' + item + '"]:enabled').count(), 1);
  await page.selectOption("#imagery-priority", "recent");
  await withdrawn(page, requests, inactive);
  await page.click("#view-terrain");
  const terrain = page.locator("#terrain-3d");
  await terrain.waitFor();
  await page.locator("#zoom-in").evaluate(button => { for (let i = 0; i < 10; i++) button.click(); });
  await page.clock.runFor(400);
  assert.equal(await terrain.getAttribute("data-aerial-status"), "unavailable");
  assert.equal(await terrain.getAttribute("data-lod-image-width"), "0");
  assert.ok(await page.isHidden("#map-credit"));
  await page.click("#fit-map");
  await page.click("#view-map");
  assert.equal(requests.length, before);
  await date.selectOption(item);
  assert.equal(await date.locator("option[data-withdrawn]").count(), 0);
  assert.match(await page.textContent("#satellite-probe"), /2025-02-28.*nc-2024:301/);
  const { left, right } = await mapPixels(page);
  assert.deepEqual([left, right], [photo, photo]);
  assert.equal(requests.length, before);
  await zoom(page);
  await mapPixels(page, detail);
  assert.deepEqual([...new Set(pins().slice(2))], [current]);
});

function atlas(page, name) {
  return page.locator('#landscape-tools [data-atlas="' + name + '"]').first();
}

async function timeline(page) {
  await atlas(page, "id").selectOption("imagery");
  await atlas(page, "compare").click();
  return atlas(page, "pin").locator("option").allTextContents();
}

async function checkTimeline(page, retainsMarch) {
  await page.click("#atlas-landscape-tab");
  assert.doesNotMatch(await page.textContent("#atlas-caption"), /2026-02-28/);
  const labels = await timeline(page);
  assert.ok(labels.some(label => label.includes("2023-06-12")), "Keep unrelated USGS imagery");
  assert.ok(!labels.some(label => label.includes(february)));
  assert.equal(labels.some(label => label.includes(march)), retainsMarch);
}

test("a revised NC footprint replaces the old pin and withdraws its western flight day", async t => {
  let revised = false;
  const { page, requests } = await openFlight(t, {
    onQuery(delivery, features) {
      if (!revised) return;
      if (delivery === "seams") features.shift();
      if (delivery !== "nc-2024") return;
      // The catalog and all subsequent pin checks retain ID 301.
      const ring = features[0].geometry.rings[0];
      const west = ring[0][0], middle = (west + ring[2][0]) / 2;
      for (const point of ring) if (point[0] === west) point[0] = middle;
    },
  });
  const pins = () => requests.filter(u => u.pathname === ncImage).map(u => u.searchParams.get("pins"));
  const [original] = pins();
  revised = true;
  await search(page);
  await withdrawn(page, requests);
  const [, replacement] = pins();
  assert.match(replacement, /^301\./);
  assert.notEqual(replacement, original);
  await page.selectOption("#satellite-date", march);
  assert.equal(await page.locator('#satellite-date option[value="2026-02-28"]').count(), 0);
  const { left, right } = await mapPixels(page);
  assert.deepEqual([left, right], [gap, photo]);
  await pick(page, 0.62);
  assert.match(await page.textContent("#satellite-probe"), /2026-03-02.*nc-2024:301/);
  await zoom(page);
  const crop = await mapPixels(page, detail);
  assert.deepEqual([crop.left, crop.right], [gap, photo]);
  assert.deepEqual([...new Set(pins().slice(2))], [replacement]);
  await page.click("#fit-map");
  await checkTimeline(page, true);
});

test("NC zoom keeps the authorized overview on 503 but removes the pin on a revision conflict", async t => {
  const fail = {};
  let revised = false;
  const { page, requests } = await openFlight(t, {
    fail,
    onQuery(delivery, features) {
      if (revised && delivery === "nc-2024") {
        const tile = features[0].attributes;
        tile.name = tile.name.replace("20260228", "20250228");
        tile.date = Date.UTC(2025, 0, 1);
      }
    },
  });
  async function checkZoom(status) {
    const response = page.waitForResponse(r => new URL(r.url()).pathname === ncImage);
    await zoom(page);
    assert.equal((await response).status(), status);
  }
  fail[301] = 503;
  await checkZoom(503);
  const crop = await mapPixels(page, detail);
  assert.deepEqual([crop.left, crop.right], [photo, gap]);
  assert.match(await page.textContent("#satellite-probe"), /2026-02-28.*nc-2024:301.*fallback/i);
  await page.click("#fit-map");
  await page.locator(detail).waitFor({ state: "detached" });
  delete fail[301];
  revised = true;
  await checkZoom(409);
  // Wait for the conflict to reach the controls or a stale fallback to finish rendering.
  await page.locator('#satellite-date option[data-withdrawn], ' + detail).first().waitFor({ state: "attached" });
  await withdrawn(page, requests);
  // Search history can explain the withdrawal. The live inventory cannot offer it.
  assert.equal(await page.locator("#imagery-evidence h4").filter({ hasText: "nc-2024:301" }).count(), 0);
  assert.equal(await page.locator('#satellite-date option[value="item:nc-2024:301"]').count(), 0);
  await page.selectOption("#satellite-date", "");
  const { left, right } = await mapPixels(page);
  assert.deepEqual([left, right], [[...colors[201], 255], [...colors[202], 255]]);
  await checkTimeline(page, false);
});
