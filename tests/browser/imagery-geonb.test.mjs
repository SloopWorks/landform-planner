import assert from "node:assert/strict";
import { join } from "node:path";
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

const overviewHosts = ["datacube.services.geo.ca", "earth-search.aws.element84.com", "sentinel-cogs.s3.us-west-2.amazonaws.com"];
const rgba = id => [...colors[id], 255];

async function search({ page, requests }, year, { id, disconnected } = {}) {
  const count = requests.length;
  const review = page.locator("#imagery-review-lookup");
  if (!await review.evaluate(el => el.open)) await review.locator("summary").click();
  const key = "nb-" + year;
  await page.selectOption("#imagery-provider", key);
  const disclosure = await page.innerText("#imagery-disclosure");
  assert.match(disclosure, /projected rectangle.*Service New Brunswick.*Zoom/);
  assert.ok(disclosure.includes(year + "-01-01 to " + year + "-12-31"));
  assert.equal(await page.innerText("#imagery-search"), "Search Service New Brunswick");
  assert.equal(requests.length, count, "No search before review");
  await page.click("#imagery-search");
  await page.locator("#imagery-provider:enabled").waitFor({ state: "attached" });
  const prefix = "/api/imagery/" + key + "/";
  const expected = id || disconnected ? [prefix + "catalog", prefix + "image"] : [prefix + "catalog"];
  assert.deepEqual(requests.slice(count).map(u => u.pathname), expected);
  await review.locator("summary").click();
  if (!id) {
    assert.match(await page.textContent("#imagery-notice"), disconnected ? /1 unavailable or rejected/ : /No matching tiles returned/);
    assert.equal(await page.locator('#satellite-date option[value*="' + key + '"]').count(), 0);
    return;
  }
  const item = page.locator('#satellite-date option[value="item:' + key + ':' + id + '"]');
  assert.equal(await item.count(), 1, await page.textContent("#imagery-notice"));
  assert.match(await item.textContent(), /day unknown/);
  assert.equal(await page.locator('#satellite-date option[value^="' + year + '-"]').count(), 0, "No invented acquisition day");
}

async function checkCredit(credit) {
  assert.match(await credit.innerText(), /Service New Brunswick · Contains information licensed under the Open Government Licence – New Brunswick/);
  assert.deepEqual(await credit.locator("a[rel~=noreferrer]").evaluateAll(links => links.map(a => a.href)), [
    "https://www.gnb.ca/en/campaign/geonb/data-catalogue/orthoimagery.html",
    "https://www.gnb.ca/en/campaign/geonb/open-government-license.html",
  ]);
}

// The WebGL surface has a lighting pass. Verify the photograph across a
// central patch without relying on either the label or the selected option.
async function matchingTerrainPixels(page, id) {
  return page.locator("#terrain-3d").evaluate((canvas, rgb) => {
    const gl = canvas.getContext("webgl");
    const pixels = new Uint8Array(32 * 32 * 4);
    gl.readPixels(canvas.width / 2 - 16, canvas.height / 2 - 16, 32, 32, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let matches = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] && rgb.every((v, k) => Math.abs(v - pixels[i + k]) <= 30)) matches++;
    }
    return matches;
  }, colors[id]);
}

async function capture(page, name) {
  if (process.env.LANDFORM_GEOGRAPHY_SHOTS)
    await page.screenshot({
      path: join(process.env.LANDFORM_GEOGRAPHY_SHOTS, "nb-" + name + "-" + page.viewportSize().width + ".png"),
      mask: [page.locator("#location-name")], maskColor: "#dce3de",
    });
}

async function zoom({ page, requests }, year, id, native, map) {
  if (!map) {
    await page.click("#view-terrain");
    await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
  }
  const start = requests.length;
  const button = page.locator("#zoom-in");
  if (page.viewportSize().width < 400) await button.tap();
  else await button.click();
  await button.evaluate((b, n) => { for (let i = 0; i < n; i++) b.click(); }, map ? 8 : 11);
  const target = map ? "#map" : "#terrain-3d";
  await page.waitForFunction(key => Number(document.querySelector(key).dataset.imagePitch) > 0, target);
  const pitch = Number(await page.getAttribute(target, "data-image-pitch")) * 0.3048;
  assert.ok(pitch >= native - 1e-6 && pitch < native * 1.01, "Unexpected zoom pitch " + pitch);
  const crops = requests.slice(start);
  assert.ok(crops.length > 0);
  assert.ok(crops.every(u => u.pathname === "/api/imagery/nb-" + year + "/image" && u.searchParams.get("pins").startsWith(id + ".")));
  if (map) {
    const tile = await mapPixels(page, '#map [data-aerial-detail][aria-busy="false"]');
    assert.deepEqual(tile.left, rgba(id));
    assert.deepEqual(tile.right, tile.left);
  } else {
    const count = await matchingTerrainPixels(page, id);
    assert.ok(count > 512, "Expected the selected edition at the center of the 3D view, got " + count + " of 1024 samples");
  }
  assert.ok((await page.innerText("#map-mode-label")).includes(String(year)));
  await checkCredit(page.locator("#map-credit"));
  await capture(page, year + (map ? "-map" : "-terrain"));
  return pitch;
}

for (const [width, year, id, native] of [[1280, 2014, 814, 0.075], [375, 2025, 825, 0.15]])
test("GeoNB selects year-only editions and clears detail after refusal at " + width, async t => {
  const fail = {};
  let disconnected = true;
  const journey = await openImagery(t, browser, {
    region: "nb", width, hasTouch: width < 400, fail,
    delay: async tile => {
      if (tile === 817 && disconnected) throw new TypeError("Synthetic disconnect");
    },
  });
  const { page, requests, hosts } = journey;
  assert.deepEqual([...new Set(hosts)].sort(), overviewHosts);
  await page.click("#atlas-info-tab");
  const providers = await page.locator("#imagery-provider option").evaluateAll(list => list.map(o => o.value).sort());
  assert.deepEqual(providers, ["nb-2014", "nb-2015", "nb-2016", "nb-2017", "nb-2025", "sentinel-2"]);
  const original = await mapPixels(page);
  assert.deepEqual(original.left, [120, 120, 120, 255]);
  await search(journey, 2015);
  assert.deepEqual(await mapPixels(page), original);
  await search(journey, 2025, { id: 825 });
  const newest = await mapPixels(page);
  assert.deepEqual(newest.left, rgba(825));
  await page.click("#imagery-why > summary");
  await checkCredit(page.locator("#imagery-evidence"));
  assert.match(await page.innerText("#imagery-evidence"), /0\.15 m at source.*Acquisition year only. Day and leaf stage unknown/);
  await page.click("#imagery-why > summary");
  await search(journey, 2017, { disconnected: true });
  assert.deepEqual(await mapPixels(page), newest, "A disconnected provider leaves the authorized view intact");
  disconnected = false;
  await search(journey, 2017, { id: 817 });
  const mixed = await mapPixels(page);
  assert.deepEqual(mixed.left, rgba(817));
  assert.deepEqual(mixed.right, rgba(825));
  await page.click("#imagery-why > summary");
  const evidence = page.locator("#imagery-evidence");
  assert.match(await evidence.innerText(), /Finer native sampling/);
  const first = width < 400 ? "nb-2017" : "nb-2025";
  await evidence.locator("h4").filter({ hasText: first }).evaluate(el => el.scrollIntoView({ block: "start" }));
  await capture(page, "2017-2025");
  await page.click("#imagery-why > summary");
  await search(journey, 2014, { id: 814 });
  assert.deepEqual((await mapPixels(page)).right, rgba(814));
  const before = requests.length;
  const date = page.locator("#satellite-date");
  await date.selectOption("group:nb-2017");
  const partial = await mapPixels(page);
  assert.deepEqual(partial.left, mixed.left);
  assert.equal(partial.right[3], 0, "No other flight or satellite fills a selected year's gap");
  await date.selectOption("item:nb-" + year + ":" + id);
  await page.click("#imagery-center");
  const probe = await page.innerText("#satellite-probe");
  assert.ok(probe.includes(year + " · " + year + "-01-01 to " + year + "-12-31 · day unknown"), probe);
  assert.ok(probe.includes(native + " m at source"), probe);
  assert.equal(requests.length, before, "Switching loaded acquisitions stays local");
  assert.ok(await page.locator("#map-credit").evaluate(el => el.scrollWidth <= el.clientWidth &&
    el.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth));
  const mapPitch = await zoom(journey, year, id, native, true);
  const terrainPitch = await zoom(journey, year, id, native, false);
  t.diagnostic("Delivered m per sample · Map " + mapPitch + " · 3D " + terrainPitch);

  fail[id] = 403;
  await page.locator("#zoom-in").evaluate(b => { for (let i = 0; i < 4; i++) b.click(); });
  await page.waitForFunction(() => document.querySelector("#satellite-review").hidden);
  const stopped = requests.length;
  assert.match(await page.innerText("#terrain-context"), /access ended/i);
  assert.equal(await date.locator("option").count(), 0);
  assert.equal(await page.textContent("#satellite-probe"), "");
  assert.equal(await page.getAttribute("#terrain-3d", "data-lod-image-width"), "0");
  assert.equal(await matchingTerrainPixels(page, id), 0);
  assert.ok(await page.isHidden("#map-credit"));
  assert.equal(await page.locator("#map-credit a").count(), 0);
  await page.click("#view-map");
  await page.click("#zoom-out");
  assert.equal(await page.locator('#map [data-layer="aerial"] image').count(), 0);
  assert.equal(requests.length, stopped);
  assert.deepEqual([...new Set(hosts)].sort(), [...overviewHosts, "geonb.snb.ca"].sort());
  assert.ok(!requests.some(url => url.pathname.startsWith("/api/us/")));
});
