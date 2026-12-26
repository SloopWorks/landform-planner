import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const source = new URL(process.env.LANDFORM_URL || "../../index.html", import.meta.url);
source.hash = "groundwater";
let browser;
before(async () => {
  browser = await chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-accelerated-2d-canvas"],
  });
});
after(() => browser?.close());
async function open(t, mobile = false, invited = false) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 360, height: 800 } : { width: 1350, height: 830 },
    hasTouch: mobile,
  });
  const errors = [],
    requests = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (r.url().includes("/api/groundwater/")) requests.push(r.url());
  });
  page.setDefaultTimeout(30000);
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  // These two scenarios mock the providers and exercise the invited controls.
  // Anonymous users can inspect the saved records without starting lookups.
  if (invited) await page.route("**/api/v1/me", (route) =>
    route.fulfill({ json: { access: "full", user: { id: "demo", name: "River", handle: "river", units: "imperial" } } }),
  );
  await page.goto(source.href);
  await page.waitForSelector("#ls-save:enabled");
  const panel = page.locator(".gw"),
    at = (k) => panel.locator('[data-gw="' + k + '"]').first();
  const click = (k) => at(k)[mobile ? "tap" : "click"]();
  const fit = () => panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
  return { page, panel, at, click, requests, fit };
}

test("Transou · offsite records, qualified levels, regional extents, state indexes and export", async (t) => {
  const { page, panel, at, click, requests, fit } = await open(t);
  assert.deepEqual(requests, []);
  assert.match(await panel.innerText(), /0 inside · 7 nearby/);
  assert.match(await panel.innerText(), /FO-46/);
  assert.match(await panel.innerText(), /1948/);
  assert.equal(await page.locator("[data-well-pin]").count(), 0);
  assert.ok(await page.locator(".gw-vicinity").isVisible());
  await click("vicinity");
  assert.equal(await page.locator(".gw-vicinity").count(), 0);
  await at("scope").selectOption("water");
  assert.equal(await panel.locator(".gw-bars button").count(), 2);
  await click("next");
  assert.match(await panel.locator(".gw-selected").innerText(), /FO-45/);
  await at("scope").selectOption("inside");
  assert.match(await panel.innerText(), /No records match/);
  await at("tab:aquifers").press("Enter");
  assert.match(await panel.innerText(), /Piedmont and Blue Ridge/);
  assert.match(await panel.innerText(), /N400PDMBRX/);
  assert.match(await panel.innerText(), /N600PDMBRX/);
  assert.ok((await panel.locator(".gw-region path").count()) >= 8);
  await click("aquifer:29ERLMZC");
  assert.match(await panel.locator(".gw-unit").innerText(), /Mesozoic/i);
  await click("tab:logs");
  await at("collection").selectOption("aqcharacter");
  assert.equal(await panel.locator(".gw-archive>div").count(), 4);
  await click("tab:sources");
  assert.match(await panel.innerText(), /USGS Principal Aquifer Viewer/);
  assert.ok(await fit());
  const [download] = await Promise.all([page.waitForEvent("download"), click("export")]);
  const data = JSON.parse(await readFile(await download.path(), "utf8"));
  assert.equal(data.features.length, 7);
  assert.equal(data.features[0].properties.readings[0].date, "1948");
  assert.ok(data.features.every((p) => !p.properties.inside));
  assert.equal(data.aquifers.find((a) => a.code === "N400PDMBRX").viewerCode, "N600PDMBRX");
  assert.equal(data.stateIndexes.length, 4);
  await panel.locator('[data-do="mode:land"]').click();
  await page.locator("#gw-caption").waitFor({ state: "hidden" });
  await page.locator('[data-do="mode:groundwater"]').click();
  assert.match(await panel.innerText(), /Sources & accuracy/);
});

async function field(page) {
  await page.locator('[data-section="gw-add"] summary').click();
  for (const [k, s] of Object.entries({
    name: "QA <East>",
    source: "Field record",
    depth: "180",
    casing: "25",
    water: "200",
    date: "2021-03-02",
    yield: "0",
  }))
    await page.locator('#gw-add [name="' + k + '"]').fill(s);
  await page.locator("#gw-add button").click();
  assert.match(await page.locator("#gw-add [role=alert]").innerText(), /cannot exceed/);
  await page.locator('#gw-add [name="water"]').fill("23");
  await page.locator("#gw-add button").click();
  await page.locator('#terrain-3d[data-well-count="1"][data-well-shafts="1"]').waitFor();
}
test("mobile · enter a sourced well, use shared 2D and 3D controls, convert units and clear pins", async (t) => {
  const { page, panel, at, click, fit, requests } = await open(t, true);
  assert.ok(await fit());
  await field(page);
  assert.match(await panel.locator(".gw-selected").innerText(), /QA <East>/);
  await page.locator("[data-well-pin]").first().waitFor();
  assert.equal(await page.locator("[data-well-pin]").count(), 1);
  await at("scale").selectOption("2");
  await page.locator('#terrain-3d[data-well-scale="2"]').waitFor();
  await click("xray");
  await page.locator('#terrain-3d[data-well-shafts="0"]').waitFor();
  await click("xray");
  await page.locator("#view-map").tap();
  await page.locator("image[data-landscape]").first().waitFor({ state: "attached" });
  await page.locator("#view-terrain").tap();
  await page.locator("#atlas-units").evaluate((el) => {
    el.value = "metric";
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  assert.match(await panel.locator(".gw-stats").innerText(), /54\.86 m/);
  assert.ok(await fit());
  await click("remove");
  await page.locator("[data-well-pin]").waitFor({ state: "detached" });
  assert.equal(await page.locator(".gw-bars button").count(), 6);
  assert.deepEqual(requests, []);
  await click("tab:aquifers");
  assert.ok(await fit());
});

test(
  "hosted · preserve saved data through outages and reopen local records offline",
  { skip: source.protocol === "file:" },
  async (t) => {
    const { page, click, panel, requests } = await open(t, false, true);
    await page.route("**/api/groundwater/**", (route) => route.fulfill({ status: 503, body: "Unavailable" }));
    await field(page);
    await click("refresh");
    await page.waitForSelector("#ls-save:enabled");
    assert.match(await panel.innerText(), /Previous results retained/);
    assert.ok(requests.length > 1);
    assert.ok(requests.every((u) => !u.includes("East") && !u.includes("local-")));
    const dir = await mkdtemp(join(tmpdir(), "landform-wells-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#ls-save").click()]);
    const file = join(dir, "saved.html");
    await download.saveAs(file);
    const count = requests.length;
    await page.context().setOffline(true);
    await page.goto(pathToFileURL(file).href);
    await page.waitForSelector('#terrain-3d[data-well-count="1"]');
    assert.match(await panel.innerText(), /QA <East>/);
    assert.equal(await panel.locator('[data-gw="refresh"]').count(), 0);
    await click("tab:aquifers");
    assert.match(await panel.innerText(), /Piedmont and Blue Ridge/);
    assert.equal(requests.length, count);
  },
);

test(
  "hosted · date selection updates the comparison, 3D label, quality note and export together",
  { skip: source.protocol === "file:" },
  async (t) => {
    const { page, click, at, panel } = await open(t, false, true);
    const id = "USGS-123456789";
    const readings = [
      { date: "2020-07-08", depthFt: 55, method: "Test", quality: "Provisional" },
      { date: "2010-03-01", depthFt: 14, method: "Test", quality: "Approved" },
    ];
    const payload = {
      sources: [{ id: "usgs", title: "Test", status: "ok", retrieved: "2026-01-01" }],
      wells: [
        {
          id,
          source: "usgs",
          built: null,
          depthFt: 200,
          casingFt: null,
          yieldGpm: null,
          readings,
          lon: -80.361,
          lat: 36.168,
          url: "https://waterdata.usgs.gov/monitoring-location/" + id,
        },
      ],
    };
    await page.route("**/api/groundwater/aquifers?*", (route) =>
      route.fulfill({ status: 503, body: "Test" }),
    );
    await page.route("**/api/groundwater/wells?*", (route) => route.fulfill({ json: payload }));
    await click("refresh");
    await at("reading").waitFor();
    await page.locator("#ls-save:enabled").waitFor();
    assert.equal(await page.locator(".gw-history circle").count(), 2);
    assert.match(await panel.locator(".gw-selected").innerText(), /Provisional/);
    const level = panel.locator(".gw-bars .gw-level");
    const height = await level.getAttribute("style");
    await at("reading").selectOption("1");
    assert.notEqual(await level.getAttribute("style"), height);
    assert.match(await page.locator("#gw-caption").innerText(), /2010-03-01/);
    assert.match(await panel.locator(".gw-selected").innerText(), /Approved/);
    const [download] = await Promise.all([page.waitForEvent("download"), click("export")]);
    const props = JSON.parse(await readFile(await download.path(), "utf8")).features[0].properties;
    assert.equal(props.displayedReading.depthFt, 14);
    assert.deepEqual(props.readings, readings);
    await click("refresh");
    await page.locator("#ls-save:enabled").waitFor();
    assert.equal(await at("reading").inputValue(), "0");
  },
);
