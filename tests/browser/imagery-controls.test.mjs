import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { openImagery } from "../fixtures/imagery-browser.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
});
after(() => browser?.close());

async function checkLayout(page) {
  const overlaps = await page.locator("#map-credit").evaluate(credit => {
    const box = credit.getBoundingClientRect();
    if (!box.height || box.x < 0 || box.right > innerWidth || credit.scrollWidth > credit.clientWidth)
      return ["unreadable credit"];
    return [...document.querySelectorAll(".atlas-legend,.map-controls,.scale-bar,#atlas-probe,.map-badge,#atlas-caption")]
      .filter(el => {
        const b = el.getBoundingClientRect();
        return b.width && b.height && b.left < box.right && b.right > box.left &&
          b.top < box.bottom && b.bottom > box.top;
      }).map(el => el.id || el.className);
  });
  assert.deepEqual(overlaps, []);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    document.querySelector(".atlas-dock").scrollWidth <= document.querySelector(".atlas-dock").clientWidth));
}

test("phone credits wrap clear of the map controls and the explorer names recipients before loading", async t => {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 }, offline: true, serviceWorkers: "block" });
  t.after(() => page.close());
  const attempted = [];
  await page.context().route(/^https?:/, route => {
    attempted.push(route.request().url());
    return route.fulfill({ json: { version: 8, sources: {}, layers: [] } });
  });
  await page.goto(new URL("../../index.html", import.meta.url).href);
  await page.click("#layers-button");
  await page.check("#layer-aerial");
  await page.click("#layers-button");
  assert.equal(await page.isVisible("#imagery-choices"), false);
  await checkLayout(page);
  await page.click("#explorer-button");
  await page.locator(".explorer-map canvas").waitFor();
  const query = page.locator('[data-ui="query"]');
  await query.fill("8.4, -80.35");
  await query.press("Enter");
  const review = page.locator("#explorer-imagery");
  assert.ok(await review.isVisible());
  assert.match(await review.innerText(), /USGS/);
  assert.match(await review.innerText(), /Earth Search.*AWS/);
  assert.ok(await review.evaluate(el => el.scrollHeight <= el.clientHeight));
  assert.equal(await page.getAttribute('[data-ui="load"]', "aria-describedby"), "explorer-imagery");
  assert.deepEqual(attempted, ["https://tiles.openfreemap.org/styles/liberty"]);
});

test("hosted regional imagery only contacts the named recipient after Search", async t => {
  const { page, requests, hosts } = await openImagery(t, browser, { hosted: true, width: 375 });
  await page.click("#atlas-info-tab");
  await page.click("#imagery-review-lookup > summary");
  const ids = await page.locator("#imagery-provider option").evaluateAll(options => options.map(o => o.value));
  assert.deepEqual(ids.sort(), ["fpac-naip", "nc-2020", "nc-2024", "nc-rgbn", "sentinel-2", "usgs-naip"]);
  assert.ok(requests.some(url => url.pathname === "/api/imagery/usgs-naip/catalog"));
  await page.selectOption("#imagery-provider", "nc-rgbn");
  assert.match(await page.innerText("#imagery-disclosure"), /current outline to NC OneMap/);
  await page.selectOption("#imagery-provider", "nc-2024");
  assert.match(await page.innerText("#imagery-disclosure"), /projected rectangle to NC OneMap.*including padding/);
  assert.equal(await page.innerText("#imagery-search"), "Search NC OneMap");
  assert.ok(!requests.some(url => url.pathname.startsWith("/api/imagery/nc-")));
  assert.deepEqual([...new Set(hosts)], ["imagery.nationalmap.gov"]);
  const start = requests.length, firstHost = hosts.length;
  await page.click("#imagery-search");
  await page.locator('#satellite-date option[value="item:nc-2024:301"]').waitFor({ state: "attached" });
  assert.deepEqual(requests.slice(start).map(url => url.pathname), ["/api/imagery/nc-2024/catalog", "/api/imagery/nc-2024/image"]);
  assert.deepEqual([...new Set(hosts.slice(firstHost))], ["services.nconemap.gov"]);
  await checkLayout(page);
});

for (const width of [1280, 375]) {
  test("imagery controls keep local choices, inspection and lookup review separate at " + width, async t => {
    const { page, log } = await openImagery(t, browser, { width });
    const priority = page.locator("#imagery-priority"), date = page.locator("#satellite-date");
    const current = () => page.evaluate(() => document.activeElement.id);
    const view = await page.getAttribute("#map", "viewBox");
    const before = log.length;
    await page.click("#layers-button");
    await page.locator("#imagery-choices").press("Enter");
    assert.equal(await current(), "imagery-priority");
    assert.equal(await page.locator("#imagery-title").evaluate(el =>
      el.getBoundingClientRect().top >= el.closest(".atlas-dock").getBoundingClientRect().top), true);
    assert.equal(await page.isVisible("#layers-panel"), false);
    assert.equal(await page.getAttribute("#atlas-info-tab", "aria-selected"), "true");
    assert.equal(await date.locator('option[value="2023-06-12"]').count(), 0);
    await date.selectOption("group:usgs-naip:2023-06-12");
    await priority.selectOption("recent");
    assert.equal(await date.inputValue(), "group:usgs-naip:2023-06-12");
    await page.locator("#imagery-center").press("Enter");
    assert.match(await page.innerText("#satellite-probe"), /Tile date 2023-06-12.*local day unknown/);
    await priority.selectOption("analysis");
    assert.match(await page.innerText("#satellite-status"), /RGB.*Property atlas/);
    await priority.selectOption("detail");
    await page.click("#imagery-why > summary");
    assert.match(await page.innerText("#imagery-why"), /2025-06-18/);
    assert.match(await page.innerText("#imagery-why"), /resolved detail unknown/i);
    await page.click("#imagery-why > summary");
    await page.click("#imagery-help > summary");
    assert.match(await page.innerText("#imagery-help"), /Property atlas.*Fields/);
    await page.click("#imagery-help > summary");
    await page.click("#imagery-original");
    assert.equal(await date.inputValue(), "");
    await page.click("#imagery-review-lookup > summary");
    await page.selectOption("#imagery-provider", "nc-rgbn");
    assert.match(await page.innerText("#imagery-review-lookup"), /5.25 MiB/);
    assert.match(await page.innerText("#imagery-search"), /NC OneMap/);
    await page.selectOption("#imagery-provider", "sentinel-2");
    assert.match(await page.innerText("#imagery-review-lookup"), /Earth Search.*AWS/);
    await page.fill("#imagery-start", "2024-07-02");
    await page.fill("#imagery-end", "2024-07-01");
    assert.ok(await page.isDisabled("#imagery-search"));
    await page.click("#imagery-cancel");
    assert.equal(await page.getAttribute("#imagery-review-lookup", "open"), null);
    assert.equal(await page.getAttribute("#map", "viewBox"), view);
    assert.equal(log.length, before);
    await checkLayout(page);
  });
}

test("cancel stops a reviewed lookup and editing the outline requires fresh review", async t => {
  const hold = Promise.withResolvers();
  const { page, requests } = await openImagery(t, browser, {
    intercept: url => url.pathname.endsWith("/nc-2024/catalog") ? hold.promise : undefined,
  });
  const review = page.locator("#imagery-review-lookup");
  const summary = review.locator("summary");
  const provider = page.locator("#imagery-provider");
  const before = requests.length;
  await page.click("#atlas-info-tab");
  await summary.click();
  await provider.selectOption("nc-2024");
  try {
    await page.locator("#imagery-search").press("Enter");
    assert.ok(await provider.isDisabled());
    assert.equal(await page.evaluate(() => document.activeElement.id), "imagery-cancel");
    await page.keyboard.press("Enter");
    assert.equal(await review.evaluate(el => el.open), false);
    assert.match(await page.innerText("#imagery-notice"), /cancelled/i);
    assert.ok(await summary.evaluate(el => el === document.activeElement));
  } finally {
    hold.resolve(new Response(null, { status: 204 }));
  }
  await summary.click();
  await provider.selectOption("nc-rgbn");
  await page.click("#atlas-property-menu summary");
  await page.click("#custom-button");
  await page.click("#adjust-area");
  await page.keyboard.press("ArrowRight");
  await page.click("#finish-area");
  await page.click("#load-terrain");
  await page.locator("#site-setup").waitFor({ state: "hidden" });
  await page.click("#atlas-info-tab");
  assert.equal(await review.evaluate(el => el.open), false);
  await summary.click();
  assert.equal(await provider.inputValue(), "nc-rgbn");
  assert.equal(requests.length, before + 1);
  assert.equal(await page.locator('#satellite-date option[value="group:nc-2024"]').count(), 0);
});

test("long attribution and focus targets stay usable across portrait, desktop and a 200% viewport", async t => {
  const { page } = await openImagery(t, browser, { region: "dc", width: 360, height: 800 });
  await page.click("#atlas-info-tab");
  await page.click("#imagery-review-lookup > summary");
  await page.selectOption("#imagery-provider", "dc-2025");
  await page.click("#imagery-search");
  await page.locator('#satellite-date option[value="group:dc-2025"]').waitFor({ state: "attached" });
  await page.click("#imagery-why > summary");
  for (const root of ["#imagery-evidence", "#map-credit"]) {
    assert.match(await page.innerText(root), /cropped and reprojected/);
    assert.deepEqual(await page.locator(root + ' a[rel~="noreferrer"]').evaluateAll(links => links.map(a => a.href)), [
      "https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Ortho2025/MapServer/0/iteminfo",
      "https://creativecommons.org/licenses/by/4.0/",
    ]);
  }
  for (const [width, height] of [[360,800], [375,812], [1440,900], [720,450]]) {
    await page.setViewportSize({ width, height });
    await page.locator("#imagery-priority").focus();
    const targets = await page.locator("#satellite-review :is(button,input,select,summary):visible")
      .evaluateAll(els => els.filter(el => el.offsetWidth < 48 || el.offsetHeight < 48).map(el => el.id || el.innerText));
    assert.deepEqual(targets, []);
    await checkLayout(page);
    await page.locator(".atlas-legend > summary").click();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const legend = await page.locator(".atlas-legend-content").boundingBox();
    const bar = await page.locator(".map-toolbar").boundingBox();
    assert.ok(legend.height >= 74 && legend.y >= bar.y + bar.height,
      "The open key clears the toolbar and remains scrollable at " + width + " × " + height);
    const links = await page.locator("#map-credit a").evaluateAll(a => a.map(l => l.getBoundingClientRect().top));
    assert.equal(links[0], links[1], "Attribution links share one touch row.");
    await page.locator(".atlas-legend > summary").click();
  }
  await page.click("#view-terrain");
  await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
  await checkLayout(page);
});

test("the original, preview and four-band samples report their own grid spacing", async t => {
  const { page, requests } = await openImagery(t, browser, { hosted: true });
  const spacing = path => {
    const { searchParams } = requests.find(url => url.pathname === path);
    const field = key => Number(searchParams.get(key));
    return Number(Math.max(
      (field("east") - field("west")) / field("columns"),
      (field("north") - field("south")) / field("rows"),
    ).toPrecision(4)) + " m";
  };
  const scope = () => page.textContent("#imagery-scope");
  const evidence = () => page.textContent("#imagery-evidence");
  await page.click("#atlas-info-tab");
  const preview = spacing("/api/imagery/usgs-naip/image");
  assert.ok((await scope()).includes(preview));
  assert.match(await evidence(), /Preview selection · usgs-naip:201/);
  assert.match(await evidence(), /Preview alternative · usgs-naip:100/);
  await page.click("#imagery-original");
  const original = spacing("/api/us/imagery");
  assert.ok((await scope()).includes(original));
  assert.match(await evidence(), /Loaded · usgs-naip:201/);
  assert.doesNotMatch(await evidence(), /Preview (selection|alternative|samples)/);
  await page.click("#imagery-review-lookup > summary");
  await page.selectOption("#imagery-provider", "nc-rgbn");
  await page.click("#imagery-search");
  await page.waitForFunction(() => document.querySelector("#imagery-priority").value === "analysis");
  const input = spacing("/api/imagery/nc-rgbn/image");
  assert.equal(new Set([preview, original, input]).size, 3);
  assert.ok((await scope()).includes(input));
  assert.match(await scope(), /four-band/i);
  assert.doesNotMatch(await scope(), /zoom detail|zoom can reveal/i);
  assert.match(await evidence(), /Loaded · usgs-naip:201/);
  assert.doesNotMatch(await evidence(), /Preview (selection|alternative|samples)/);
});

test("a late NC four-band result preserves a newer local priority and acquisition", async t => {
  const release = Promise.withResolvers();
  const { page, requests } = await openImagery(t, browser, {
    sideMeters:180,
    async intercept(url) {
      if (url.pathname === "/api/imagery/nc-rgbn/image") {
        await release.promise;
      }
    },
  });
  t.after(() => release.resolve());
  await page.click("#atlas-info-tab");
  await page.click("#imagery-review-lookup > summary");
  const provider = page.locator("#imagery-provider");
  await provider.selectOption("nc-rgbn");
  await Promise.all([
    page.waitForRequest(req => new URL(req.url()).pathname === "/api/imagery/nc-rgbn/image"),
    page.click("#imagery-search"),
  ]);
  const date = page.locator("#satellite-date");
  const priority = page.locator("#imagery-priority");
  const key = "group:usgs-naip:2023-06-12";
  await date.selectOption(key);
  await priority.selectOption("recent");
  const calls = requests.length;
  release.resolve();
  await page.waitForFunction(() => !document.querySelector("#imagery-provider").disabled);
  assert.deepEqual([await date.inputValue(), await priority.inputValue()], [key, "recent"]);
  await page.click("#imagery-center");
  assert.match(await page.innerText("#satellite-probe"), /Tile date 2023-06-12/);
  await date.selectOption("");
  await priority.selectOption("analysis");
  assert.match(await page.textContent("#imagery-scope"), /four-band/i);
  assert.equal(requests.length, calls);
});
