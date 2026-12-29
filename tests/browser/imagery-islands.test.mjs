import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { mapPixels, openImagery } from "../fixtures/imagery-browser.mjs";
import { colors } from "../fixtures/imagery-service.mjs";

const overviewHosts = ["earth-search.aws.element84.com", "sentinel-cogs.s3.us-west-2.amazonaws.com", "storage.googleapis.com"];
const prefix = "/api/imagery/es-ib-2023/";
const period = "2023-03-29 to 2023-05-09";
const credit = "Institut Cartogràfic i Geogràfic de les Illes Balears · Orto 2023 · www.icgib.org · CC BY 4.0 · cropped and reprojected";

async function checkCredit(container) {
  assert.ok((await container.innerText()).includes(credit));
  assert.deepEqual(await container.locator("a[rel~=noreferrer]").evaluateAll(links => links.map(a => a.href)), [
    "https://ideib.caib.es/geoserveis/rest/services/imatges/GOIB_Ortofoto_2023_IB/ImageServer/info/iteminfo",
    "https://creativecommons.org/licenses/by/4.0/",
  ]);
}

test("Mallorca reviews IDEIB separately, preserves Sentinel outside the flight and zooms only to flight sampling", async t => {
  const browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-accelerated-2d-canvas"],
  });
  t.after(() => browser.close());
  const { page, requests, hosts, log } = await openImagery(t, browser, { region: "ib", width: 375, hasTouch: true });
  const original = await mapPixels(page);
  assert.deepEqual(original.left, [120, 120, 120, 255]);
  assert.deepEqual(original.right, original.left);
  assert.match(await page.textContent("#map-credit"), /Copernicus Sentinel/);
  assert.match(await page.textContent("#terrain-quality"), /GEM-15/);
  assert.ok(!requests.some(u => u.pathname.startsWith("/api/imagery/")));
  const before = requests.length;
  await page.tap("#atlas-info-tab");
  await page.tap("#imagery-review-lookup > summary");
  const provider = page.locator("#imagery-provider");
  assert.deepEqual(await provider.locator("option").evaluateAll(list => list.map(o => o.value).sort()), ["es-ib-2023", "sentinel-2"]);
  await provider.selectOption("es-ib-2023");
  const disclosure = await page.innerText("#imagery-disclosure");
  assert.ok(disclosure.includes(period));
  assert.match(disclosure, /projected rectangle.*IDEIB.*visual preview.*Zoom/);
  assert.equal(await page.innerText("#imagery-search"), "Search IDEIB");
  assert.equal(requests.length, before, "Choosing a recipient must not disclose the study");
  assert.deepEqual([...new Set(hosts)].sort(), overviewHosts);
  assert.equal(log.length, 0);

  await page.tap("#imagery-search");
  await page.locator("#imagery-provider:enabled").waitFor({ state: "attached" });
  const reads = requests.slice(before);
  assert.deepEqual(reads.map(u => u.pathname), [prefix + "catalog", prefix + "image"]);
  assert.ok(reads.every(u => u.searchParams.get("epsg") === "32631"));
  const pin = reads[1].searchParams.get("pins");
  assert.match(pin, /^923\.[0-9a-f]{64}$/);
  assert.deepEqual(log.map(row => [row.operation, row.selected ?? row.id]), [["query", undefined], ["query", 923], ["image", 923]]);
  const rgba = [...colors[923], 255];
  const mixed = await mapPixels(page);
  assert.deepEqual(mixed.left, rgba);
  assert.deepEqual(mixed.right, original.right);
  assert.match(await page.innerText("#map-credit"), /Copernicus Sentinel/);
  await checkCredit(page.locator("#map-credit"));
  await page.tap("#imagery-why > summary");
  const evidence = page.locator("#imagery-evidence");
  await checkCredit(evidence);
  assert.match(await evidence.innerText(), /0\.18 m at source.*0\.18 m on a 0\.15 m orthophoto grid\. Local day unknown/);
  await page.tap("#imagery-why > summary");

  const date = page.locator("#satellite-date");
  assert.equal(await date.locator('option[value^="2023-"]').count(), 0, "The program interval does not establish an exact date");
  const loaded = requests.length;
  await date.selectOption("item:es-ib-2023:923");
  await page.tap("#imagery-center");
  const probe = await page.innerText("#satellite-probe");
  assert.ok(probe.includes(period + " · day unknown"), probe);
  assert.match(probe, /0\.18 m at source/);
  const flight = await mapPixels(page);
  assert.deepEqual(flight.left, rgba);
  assert.equal(flight.right[3], 0, "A selected flight must not include Sentinel through its gaps");
  assert.doesNotMatch(await page.innerText("#map-credit"), /Copernicus/);
  assert.equal(requests.length, loaded, "Inspecting a loaded acquisition is local");
  assert.ok(await page.locator("#map-credit").evaluate(el => el.scrollWidth <= el.clientWidth &&
    el.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth));

  const zoom = page.locator("#zoom-in");
  await zoom.tap();
  await zoom.evaluate(button => { for (let i = 0; i < 8; i++) button.click(); });
  await page.waitForFunction(() => Number(document.querySelector("#map").dataset.imagePitch) > 0);
  const pitch = Number(await page.getAttribute("#map", "data-image-pitch")) * 0.3048;
  assert.ok(pitch >= 0.18 - 1e-6 && pitch < 0.182, "Unexpected zoom sampling " + pitch);
  const crops = requests.slice(loaded);
  assert.ok(crops.length > 0);
  assert.ok(crops.every(u => u.pathname === prefix + "image" && u.searchParams.get("pins") === pin));
  const tile = await mapPixels(page, '#map [data-aerial-detail][aria-busy="false"]');
  assert.deepEqual(tile.left, rgba);
  assert.deepEqual(tile.right, rgba);
  await checkCredit(page.locator("#map-credit"));
  if (process.env.LANDFORM_GEOGRAPHY_SHOTS)
    await page.screenshot({ path: join(process.env.LANDFORM_GEOGRAPHY_SHOTS, "es-ib-2023-map-375.png"),
      mask: [page.locator("#location-name")], maskColor: "#dce3de" });
  await page.tap("#imagery-original");
  assert.deepEqual(await mapPixels(page), original);
  assert.equal(await page.locator("#map-credit a").count(), 0);
  assert.deepEqual([...new Set(hosts)].sort(), [...overviewHosts, "ideib.caib.es"].sort());
  t.diagnostic("Delivered m per sample · Map " + pitch);
});
