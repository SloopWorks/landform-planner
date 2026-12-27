import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { chromium } from "playwright";

const url = process.env.LANDFORM_URL || new URL("../../index.html", import.meta.url).href;
let browser;
before(async () => {
  browser = await chromium.launch({ args:["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
});
after(async () => browser?.close());

async function openField(t) {
  const page = await browser.newPage({ viewport:{ width:1366, height:800 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(url);
  const click = selector => page.locator(selector).click();
  const section = id => page.locator("#map-legend [data-key=field-" + id + "]");
  await click("#atlas-field-tab");
  return { page, click, section };
}

test("field relief, contour intervals and signed cut/fill change together in map and 3D", async t => {
  const { page, click, section } = await openField(t);
  await click("#layers-button");
  await click(".ft-open");
  await page.locator("#ft-mode").selectOption("color");
  await page.locator("#ft-low").fill("700");
  await page.locator("#ft-high").fill("900");
  await click(".ft-done");
  await click("#ft-tab-grading");
  await click('#ft-panel-grading [data-act="fit"]');
  await click('#ft-panel-grading [data-key="existing"]');
  await click(".atlas-legend > summary");
  const grade = section("grading");
  assert.match(await grade.innerText(), /-3\.09 ft/);
  assert.match(await grade.innerText(), /≥3\.09 ft/);
  const scale = await grade.locator(".lk-scale").evaluate(el => el.style.backgroundImage);
  assert.match(scale, /164, 77, 34/);
  assert.match(scale, /34, 120, 166/);
  assert.match(await section("grading-routes").innerText(), /Existing contours · 1 ft/);
  assert.match(await section("relief").innerText(), /≤700 ft/);
  await page.locator("#ft-units").selectOption("metric");
  assert.match(await grade.innerText(), /≥0\.94 m/);
  assert.match(await section("relief").innerText(), /≥274\.32 m/);
  await click("#view-terrain");
  assert.match(await section("grading-routes").innerText(), /Existing contours · 0\.3 m/);
  await page.locator(".field-display-switch input").uncheck();
  assert.equal(await grade.count(), 0);
  assert.equal(await section("grading-routes").count(), 0);
  assert.ok(await section("relief").isVisible());
});

test("drainage colors follow the active frame, including the separate 3D water surface", async t => {
  const { page, click, section } = await openField(t);
  await click('#ft-panel-drainage [data-act="analyze"]');
  await click(".atlas-legend > summary");
  assert.match(await section("depressions").innerText(), />0\.1 ft/);
  await click('#ft-panel-drainage [data-key="watersheds"]');
  assert.equal(await section("depressions").count(), 0);
  assert.match(await section("basins").innerText(), /Colors repeat/);
  assert.equal(await section("drainage-routes").locator(".lk-point").count(), 1);
  await click("[data-storm-controls] summary");
  await click('#ft-panel-drainage [data-act="step"]');
  assert.equal(await section("basins").count(), 0);
  assert.match(await section("storm").innerText(), /≥3\.4 in/);
  assert.doesNotMatch(await section("drainage-routes").innerText(), /Modeled water surface/);
  await click("#view-terrain");
  assert.match(await section("drainage-routes").innerText(), /Modeled water surface/);
  const time = page.locator("#scenario-timeline").getByRole("slider");
  await time.press("Home");
  assert.match(await section("storm").innerText(), /No modeled depth/);
  assert.equal(await section("storm").locator(".lk-scale").count(), 0);
  assert.doesNotMatch(await section("drainage-routes").innerText(), /Modeled water surface/);
  await click("#view-map");
  await click("#ft-tab-pond");
  await click('#ft-panel-pond [data-act="seed"]');
  await page.locator("#map").press("Enter");
  if (!await page.locator(".atlas-legend[open]").count()) await click(".atlas-legend > summary");
  assert.equal(await section("storm").count(), 0);
  assert.match(await section("pool").innerText(), /Pool extent at/);
  await click("#ft-tab-profile");
  await click('#ft-panel-profile [data-act="probe"]');
  await page.locator("#map").press("Enter");
  if (!await page.locator(".atlas-legend[open]").count()) await click(".atlas-legend > summary");
  assert.match(await section("profile-routes").innerText(), /Ground probe/);
  assert.equal(await section("pool").count(), 0);
});

test("levee depth and tile recovery use different quantities", async t => {
  const { page, click, section } = await openField(t);
  await click("#ft-tab-levees");
  await page.getByText("Paddy water and spills", {exact:true}).click();
  await page.locator('[data-field="mode"]').selectOption("Fill");
  await click(".atlas-legend > summary");
  assert.match(await section("paddies").innerText(), /≥15 in/);
  await click("#ft-tab-tile");
  assert.equal(await section("paddies").count(), 0);
  assert.match(await section("tile-routes").innerText(), /Proposed lateral/);
  const toggle = page.getByText("After a storm", {exact:true});
  await toggle.click();
  assert.match(await section("recovery").innerText(), />0\.1%/);
  assert.match(await section("recovery").innerText(), /100%/);
  await page.locator('[data-field="recoveryCase"]').selectOption("Without tile");
  assert.match(await section("recovery").innerText(), /Without tile/);
  await toggle.click();
  await section("recovery").waitFor({state:"detached"});
});

test("field relief distinguishes its four shaded slope bands and disappears at zero opacity", async t => {
  const { page, click, section } = await openField(t);
  await click("#layers-button");
  await click(".ft-open");
  await page.locator("#ft-mode").selectOption("slope");
  await click(".ft-done");
  await click(".atlas-legend > summary");
  const key = section("relief");
  await key.waitFor();
  assert.deepEqual(await key.locator(".lk-entry").allTextContents(), ["<5%", "5 to <12%", "12 to <25%", "≥25%"]);
  await click(".atlas-legend > summary");
  await click("#layers-button");
  await click(".ft-open");
  await page.locator("#ft-opacity").fill("0");
  await click(".ft-done");
  await click(".atlas-legend > summary");
  await key.waitFor({state:"detached"});
});
