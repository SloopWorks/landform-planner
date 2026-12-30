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

const providers = page => page.locator("#imagery-provider option").evaluateAll(list => list.map(o => o.value).sort());
const paths = requests => requests.map(url => url.pathname);
const rgba = id => [...colors[id], 255];
const ontarioLinks = [
  "https://data.ontario.ca/dataset/open-ontario-imagery",
  "https://www.ontario.ca/page/open-government-licence-ontario",
];

async function capture(page, name) {
  if (process.env.LANDFORM_GEOGRAPHY_SHOTS)
    await page.screenshot({ path: join(process.env.LANDFORM_GEOGRAPHY_SHOTS, name + "-" + page.viewportSize().width + ".png") });
}

async function lookup({ page, requests }, key, id, period) {
  const before = requests.length;
  const review = page.locator("#imagery-review-lookup");
  if (!await review.evaluate(el => el.open)) await review.locator("summary").click();
  await page.selectOption("#imagery-provider", key);
  const scope = await page.innerText("#imagery-disclosure");
  assert.ok(scope.includes(period), scope);
  assert.match(scope, /projected rectangle.*Zoom/);
  assert.match(await page.innerText("#imagery-search"), key.startsWith("on-") ? /Ontario/ : /Vermont|VCGI/);
  assert.equal(requests.length, before, "Opening and choosing a provider does not initiate a lookup");
  await page.click("#imagery-search");
  await page.locator("#imagery-provider:enabled").waitFor({ state: "attached" });
  assert.deepEqual(paths(requests.slice(before)), ["/api/imagery/" + key + "/catalog", "/api/imagery/" + key + "/image"]);
  const acquisition = page.locator('#satellite-date option[value="item:' + key + ':' + id + '"]');
  assert.equal(await acquisition.count(), 1, await page.textContent("#imagery-notice"));
  assert.ok((await acquisition.textContent()).includes(period + " · day unknown"));
  for (const day of period.split(" to "))
    assert.equal(await page.locator('#satellite-date option[value="' + day + '"]').count(), 0);
}

async function checkOntarioCredit(page, root = "#map-credit") {
  const credit = page.locator(root);
  assert.match(await credit.innerText(), /© King's Printer for Ontario, 2024 · Contains information licensed under the Open Government Licence – Ontario/);
  assert.deepEqual(await credit.locator("a[rel~=noreferrer]").evaluateAll(list => list.map(a => a.href)), ontarioLinks);
  if (root === "#map-credit") {
    assert.ok(await credit.evaluate(el => {
      const r = el.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.height > 0 && el.scrollWidth <= el.clientWidth &&
        document.documentElement.scrollWidth <= innerWidth;
    }));
  }
}

// Read pixels from the rendered terrain, independently of the selected option
// or texture metadata. Allow shader lighting and contours over the photograph.
async function terrainColor(page, color) {
  const fraction = await page.locator("#terrain-3d").evaluate((canvas, rgb) => {
    const gl = canvas.getContext("webgl");
    const pixels = new Uint8Array(32 * 32 * 4);
    gl.readPixels(canvas.width / 2 - 16, canvas.height / 2 - 16, 32, 32, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let matches = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] && rgb.every((channel, k) => Math.abs(channel - pixels[i + k]) <= 30)) matches++;
    }
    return matches / 1024;
  }, color);
  assert.ok(fraction > 0.5, "The selected photograph should cover most of the central 3D patch, got " + fraction);
}

async function inspectZoom({ page, requests }, key, id) {
  const zoom = page.locator("#zoom-in");
  const width = page.viewportSize().width;
  for (const mode of ["map", "terrain"]) {
    if (mode === "terrain") {
      await page.click("#view-terrain");
      await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
    }
    const before = requests.length;
    if (width < 400) await zoom.tap();
    else await zoom.click();
    // Send the remaining burst in one event turn as in the imagery benchmark.
    // Slow software rendering must not turn it into seven separate lookups.
    await zoom.evaluate((button, remaining) => {
      for (let i = 0; i < remaining; i++) button.click();
    }, mode === "map" ? 6 : 7);
    const target = mode === "map" ? "#map" : "#terrain-3d";
    await page.waitForFunction(selector => Number(document.querySelector(selector).dataset.imagePitch) > 0, target);
    const crops = requests.slice(before);
    assert.ok(crops.length > 0);
    assert.ok(crops.every(url => url.pathname === "/api/imagery/" + key + "/image"), "Only the approved flight may refine");
    const pitch = Number(await page.getAttribute(target, "data-image-pitch")) * 0.3048;
    const native = key === "vt-2024" ? 0.3 : 0.16;
    assert.ok(pitch >= native - 1e-6 && pitch < 1.45, "Zoom should improve the preview within native support, got " + pitch);
    if (mode === "map") {
      const tile = await mapPixels(page, "#map [data-aerial-detail]");
      assert.deepEqual(tile.left, rgba(id));
      assert.deepEqual(tile.right, tile.left);
    } else {
      await terrainColor(page, colors[id]);
    }
    assert.match(await page.textContent("#map-mode-label"), new RegExp(key.slice(-4)));
    if (key.startsWith("on-")) await checkOntarioCredit(page);
    await capture(page, key + "-" + mode);
  }
}

for (const width of [1280, 375]) test("Ontario selects only reviewed SWOOP flights over a Canadian study at " + width, async t => {
  const journey = await openImagery(t, browser, { region: "on", width, hasTouch: width < 400 });
  const { page, requests, hosts } = journey;
  const initialHosts = ["datacube.services.geo.ca", "earth-search.aws.element84.com", "sentinel-cogs.s3.us-west-2.amazonaws.com"];
  assert.deepEqual([...new Set(hosts)].sort(), initialHosts);
  assert.ok(!paths(requests).some(path => /^\/api\/(?:us|imagery)\//.test(path)));
  await page.click("#atlas-info-tab");
  assert.deepEqual(await providers(page), ["on-swoop-2015", "on-swoop-2020", "on-swoop-2025", "sentinel-2"]);
  const original = await mapPixels(page);
  assert.deepEqual([original.width, original.height], [93, 93]);
  assert.match(await page.textContent("#imagery-scope"), /Original overview · 10 m at source · 10 m delivered/);
  assert.deepEqual(original.left, [120, 120, 120, 255]);
  assert.deepEqual(original.right, original.left);
  await lookup(journey, "on-swoop-2025", 601, "2025-03-13 to 2025-11-24");
  const mixed = await mapPixels(page);
  assert.deepEqual([mixed.width, mixed.height], [640, 640]);
  assert.match(await page.textContent("#imagery-scope"), /Preview grid · 1\.453 m per sample/);
  assert.deepEqual(mixed.left, rgba(601));
  assert.deepEqual(mixed.right, original.right);
  assert.match(await page.textContent("#map-credit"), /Copernicus Sentinel/);
  await checkOntarioCredit(page);
  await page.click("#imagery-why > summary");
  await checkOntarioCredit(page, "#imagery-evidence");
  assert.match(await page.textContent("#imagery-evidence"), /10 m at source · 10 m delivered/);
  assert.match(await page.textContent("#imagery-evidence"), /0\.16 m at source · 1\.453 m delivered/);
  await page.click("#imagery-why > summary");
  const date = page.locator("#satellite-date");
  await date.selectOption("group:on-swoop-2025");
  const partial = await mapPixels(page);
  assert.deepEqual(partial.left, mixed.left);
  assert.equal(partial.right[3], 0, "An acquisition gap must not reveal Sentinel or the other flight");
  assert.doesNotMatch(await page.textContent("#map-credit"), /Copernicus/);
  await capture(page, "on-swoop-2025-partial");
  await lookup(journey, "on-swoop-2020", 602, "2020-03-07 to 2020-05-20");
  await lookup(journey, "on-swoop-2015", 603, "2015-04-12 to 2015-05-23");
  const count = requests.length;
  assert.equal(await date.inputValue(), "group:on-swoop-2025");
  assert.equal((await mapPixels(page)).right[3], 0);
  await date.selectOption("");
  const combined = await mapPixels(page);
  assert.deepEqual(combined.left, rgba(601));
  assert.deepEqual(combined.right, rgba(602));
  await page.selectOption("#imagery-priority", "recent");
  const recent = await mapPixels(page);
  assert.deepEqual(recent.left, original.left);
  assert.deepEqual(recent.right, original.right);
  await date.selectOption("group:on-swoop-2015");
  const earliest = await mapPixels(page);
  assert.deepEqual(earliest.left, rgba(603));
  assert.deepEqual(earliest.right, earliest.left);
  await checkOntarioCredit(page);
  await date.selectOption("group:on-swoop-2020");
  const chosen = await mapPixels(page);
  assert.deepEqual(chosen.left, rgba(602));
  assert.deepEqual(chosen.right, chosen.left);
  await page.click("#imagery-center");
  assert.match(await page.textContent("#satellite-probe"), /2020-03-07 to 2020-05-20 · day unknown.*0.16 m at source/);
  assert.equal(requests.length, count, "Loaded dates and priorities are local");
  await inspectZoom(journey, "on-swoop-2020", 602);
  await page.click("#imagery-original");
  await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
  await terrainColor(page, [120, 120, 120]);
  assert.match(await page.textContent("#imagery-scope"), /Original overview · 10 m at source · 10 m delivered/);
  await page.click("#view-map");
  assert.deepEqual(await mapPixels(page), original);
  assert.equal(await page.locator("#map-credit a").count(), 0);
  assert.doesNotMatch(await page.textContent("#map-credit"), /Ontario/);
  assert.deepEqual([...new Set(hosts)].sort(), [...initialHosts, "ws.geoservices.lrc.gov.on.ca"]);
  assert.ok(!paths(requests).some(path => path.startsWith("/api/us/")));
});

test("Vermont shows finer partial imagery, preserves NAIP elsewhere and switches to the statewide flight", async t => {
  const journey = await openImagery(t, browser, { region: "vt" });
  const { page, requests } = journey;
  await page.click("#atlas-info-tab");
  assert.deepEqual(await providers(page), ["fpac-naip", "sentinel-2", "usgs-naip", "vt-2023", "vt-2024"]);
  assert.ok(paths(requests).every(path => path === "/api/us/imagery" || path.startsWith("/api/imagery/usgs-naip/")));
  await lookup(journey, "vt-2023", 701, "2023-04-13 to 2023-05-07");
  const mixed = await mapPixels(page);
  assert.deepEqual(mixed.left, rgba(701));
  assert.deepEqual(mixed.right, rgba(202));
  const credits = await page.innerText("#map-credit");
  assert.match(credits, /Vermont Center for Geographic Information.*Sanborn/);
  assert.match(credits, /NAIP/);
  await lookup(journey, "vt-2024", 702, "2024-04-16 to 2024-06-01");
  await page.selectOption("#satellite-date", "group:vt-2024");
  const statewide = await mapPixels(page);
  assert.deepEqual(statewide.left, rgba(702));
  assert.deepEqual(statewide.right, statewide.left);
  assert.doesNotMatch(await page.innerText("#map-credit"), /NAIP/);
  await inspectZoom(journey, "vt-2024", 702);
});
