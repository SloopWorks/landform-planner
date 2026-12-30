import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";

let browser;
before(async () => {
  browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
});
after(() => browser?.close());

async function planner(t, hash = "", width = 1280) {
  const url = new URL(process.env.LANDFORM_URL || "../../index.html", import.meta.url);
  url.hash = hash;
  const page = await browser.newPage({
    viewport: { width, height: 800 },
    hasTouch: width < 768,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(url.href);
  if (hash) await page.locator("#ls-save:enabled").waitFor();
  const key = page.locator("#map-legend");
  const toggle = page.locator(".atlas-legend > summary");
  const section = (id) => key.locator('[data-key="' + id + '"]');
  return { page, key, toggle, section };
}

test("the open map key follows slope, units, 3D, print and Hide all", async (t) => {
  const { page, key, toggle, section } = await planner(t);
  await toggle.press("Enter");
  await section("map").waitFor();
  assert.match(await key.innerText(), /10 ft contours/);
  await section("plan").locator("summary").click();
  await page.click("#layers-button");
  await page.check("#layer-slope");
  await page.selectOption("#atlas-units", "metric");
  await page.click("#layers-button");
  assert.equal(await section("plan").evaluate((d) => d.open), false);
  assert.match(await section("map").innerText(), /3.05 m contours/);
  const bands = section("slope").locator(".lk-entry");
  assert.deepEqual(await bands.allTextContents(), ["Below 5% · untinted", "5 to <12%", "12 to <25%", "≥25%"]);
  const ink = () =>
    bands
      .last()
      .locator("i")
      .evaluate((i) => getComputedStyle(i).backgroundColor);
  assert.equal(await ink(), "rgb(170, 82, 48)");
  await page.click("#view-terrain");
  await page.selectOption("#terrain-surface", "relief");
  assert.equal(await ink(), "rgb(176, 87, 48)");
  const ticks = await section("relief").locator(".lk-axis span").allTextContents();
  assert.equal(ticks.length, 2);
  assert.ok(ticks.every((t) => / m$/.test(t)));
  await page.click("#print-button");
  const sheet = page.locator("#sheet-legend");
  assert.match(await sheet.innerText(), /Candidate keyline/);
  assert.equal(
    await sheet
      .locator('[data-key="slope"] .lk-entry i')
      .last()
      .evaluate((i) => i.style.color),
    "rgb(170, 82, 48)",
  );
  await page.click("#back-from-print");
  await page.click("#layers-button");
  await page.click("#hide-all-layers");
  await page.keyboard.press("Escape");
  assert.match(await key.innerText(), /No visible layers/);
  await page.keyboard.press("Escape");
  assert.ok(await key.isHidden());
  assert.ok(await toggle.evaluate((el) => document.activeElement === el));
});

test("slope alone reports terrain sampling and Hide all clears it", async (t) => {
  const { page, key, toggle, section } = await planner(t);
  await toggle.click();
  await page.click("#layers-button");
  await page.click("#hide-all-layers");
  assert.match(await key.innerText(), /No visible layers/);
  await page.check("#layer-slope");
  assert.ok(await section("slope").isVisible());
  assert.match(await key.innerText(), /Working grid 3\.125 ft · Shading 3\.125 ft/);
  await page.uncheck("#layer-slope");
  assert.equal(await section("terrain-grid").count(), 0);
  assert.match(await key.innerText(), /No visible layers/);
});

test("the terrain key follows aerial failure, recovery and fallback elevation", async (t) => {
  const { page, section, toggle } = await planner(t);
  await page.click("#view-terrain");
  await page.selectOption("#terrain-surface", "aerial");
  await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
  await toggle.click();
  await section("aerial").waitFor();
  const status = (value) =>
    page.locator("#terrain-3d").evaluate((canvas, value) => {
      canvas.dataset.aerialStatus = value;
      canvas.dispatchEvent(new Event("aerialstatuschange"));
    }, value);
  await status("unavailable");
  assert.match(await section("relief").innerText(), /Aerial imagery unavailable/);
  assert.equal(await section("aerial").count(), 0);
  await status("ready");
  assert.equal(await section("relief").count(), 0);
  assert.ok(await section("aerial").isVisible());
});

test("the soil cut excludes hidden strokes and a depth slice replaces the terrain key", async (t) => {
  const { page, key, section, toggle } = await planner(t, "subsurface");
  await page.locator('#terrain-3d[data-subsurface="surface"]').waitFor();
  await toggle.click();
  await key.locator('[data-key^="subsurface-"]').waitFor();
  assert.equal(await section("map").count(), 0);
  assert.equal(await section("plan").count(), 0);
  await page.click('[data-do="ss-mode:depth"]');
  await page.locator('#terrain-3d[data-subsurface="depth"]').waitFor();
  assert.equal(await key.locator('[data-key^="subsurface-"]').count(), 1);
  assert.equal((await section("relief").count()) + (await section("aerial").count()), 0);
  await page.click("#view-map");
  await section("map").waitFor();
});

test("the atlas key retains each layer, compares two dates, and drops a fully clipped side", async (t) => {
  const { page, key, section, toggle } = await planner(t, "atlas");
  const action = (id) => page.locator('[data-atlas="' + id + '"]').first();
  await toggle.click();
  await section("atlas-usgs3dhp").waitFor();
  assert.ok(await section("atlas-nwi").isVisible());
  assert.ok((await section("atlas-usgs3dhp").locator(".lk-dash").count()) > 0);
  await page.click("#view-map");
  await action("lens:field").click();
  await action("compare").click();
  assert.match(await key.innerText(), /Left .*2008/);
  assert.match(await key.innerText(), /Right .*2025/);
  await action("split").press("Home");
  assert.doesNotMatch(await key.innerText(), /Left .*2008/);
  await action("prev").click();
  assert.match(await key.innerText(), /Right .*2024/);
  await action("id").selectOption("hls");
  assert.match(await key.innerText(), /≤/);
  await page.click("#mobile-editor");
  await section("atlas-markers").waitFor({ state: "detached" });
});

test("narrow screen exposes the canopy, wetness and soil keys without horizontal scrolling", async (t) => {
  const { page, key, section, toggle } = await planner(t, "", 360);
  await page.tap("#atlas-landscape-tab");
  const mode = (id) => page.locator('[data-do="mode:' + id + '"]').tap();
  await page.locator('[data-do="mode:cloud"]').waitFor();
  await toggle.tap();
  await section("canopy").waitFor();
  await mode("wetness");
  assert.match(await section("wetness").innerText(), /water depth remain unknown/);
  await mode("soil");
  assert.match(await section("soil").innerText(), /runoff potential/);
  assert.equal(await section("wetness").count(), 0);
  assert.ok(await key.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  const rect = await page.locator(".atlas-legend-content").boundingBox();
  assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 360);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
});

test("a long imported label is inert text, and a sparse scale keeps nonuniform stops", async (t) => {
  const { page } = await planner(t);
  const data = await page.evaluate(() => {
    const el = document.createElement("div");
    window.LandformLandscape.renderLegend(el, [
      {
        id: "grid",
        title: "<img src=x>",
        items: [{ label: "<script>alert(1)</script>", color: "red" }],
        ramp: [
          { at: 0, label: "Zero", color: "#000" },
          { at: 0.1, label: "Ten", color: "#333" },
          { at: 1, label: "Full", color: "#fff" },
        ],
      },
    ]);
    return [
      el.querySelectorAll("img,script").length,
      el.textContent,
      el.querySelector(".lk-scale").style.backgroundImage,
    ];
  });
  assert.equal(data[0], 0);
  assert.match(data[1], /<script>/);
  assert.match(data[2], /10%/);
});
