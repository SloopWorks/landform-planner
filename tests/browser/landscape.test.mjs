import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";

const url = process.env.LANDFORM_URL || new URL("../../index.html", import.meta.url).href;
let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
});
after(async () => browser?.close());

async function open(t, { scene = false, mobile = false } = {}) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1160, height: 760 },
    hasTouch: mobile,
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });

  const panel = page.locator("#landscape-tools");
  const action = (key) => panel.locator(`[data-do="${key}"]`);
  const choose = (key) => panel.locator(`[data-choose="${key}"]`);
  const value = (label) => panel.locator("dt", { hasText: label }).locator("+ dd");
  await page.goto(url);
  const opener = page.locator(scene ? "#open-landscape" : "#atlas-landscape-tab");
  if (mobile) await opener.tap();
  else await opener.click();
  // LiDAR is only available once the bundled Transou survey has been decoded.
  await action("mode:cloud").waitFor();
  return { page, panel, action, choose, value };
}

test("3D probe, modeled crowns and LiDAR returns share one scene and respect Hide all", async (t) => {
  const { page, panel, action, choose } = await open(t, { scene: true });
  const canvas = page.locator("#terrain-3d");
  const probe = panel.locator(".ls-location p");
  const counts = () =>
    canvas.evaluate(({ dataset: d }) => [
      Number(d.landscapeCrowns),
      Number(d.landscapeBuildings),
      Number(d.landscapeReturns),
    ]);
  await canvas.waitFor();
  await page.waitForFunction(
    () => Number(document.querySelector("#terrain-3d").dataset.landscapeCrowns) > 0,
  );
  const [crowns, buildings, returns] = await counts();
  assert.ok(crowns > 1000);
  assert.equal(buildings, 14);
  assert.equal(returns, 0);

  const start = await probe.innerText();
  await canvas.click();
  assert.notEqual(await probe.innerText(), start);
  await choose("canopy").selectOption("chm");
  const [modeled] = await counts();
  assert.ok(modeled > 0 && modeled !== crowns);

  await action("mode:cloud").click();
  const [trees, roofs, points] = await counts();
  assert.deepEqual([trees, roofs], [0, 0]);
  assert.ok(points > 30000 && points <= 32000);

  await page.locator("#layers-button").click();
  await page.locator("#hide-all-layers").click();
  assert.equal(await page.locator("#ls-enabled").isChecked(), false);
  assert.deepEqual(await counts(), [0, 0, 0]);
  assert.ok(await canvas.isVisible());
  await page.locator("#view-map").click();
  assert.equal(await page.locator("#map [data-landscape]").count(), 0);
});

test("drawing, editing and removing a parking outline recomputes gross rainfall", async (t) => {
  const { page, panel, action } = await open(t);
  await action("mode:cover").click();
  assert.ok(await panel.getByText(/Tree cover [\d.]+%/).isVisible());
  assert.ok(await page.locator("#map image[data-landscape]").isVisible());
  if (!(await action("draw").isVisible())) await panel.locator('[data-section="edits"] summary').click();
  await action("draw").click();

  // Anchor a triangle at the study center without relying on display pixels.
  const map = page.locator("#map");
  for (const key of ["Enter", "Shift+ArrowRight", "Enter", "Shift+ArrowDown", "Enter"])
    await map.press(key);
  const finish = page.locator("#field-draw-bar [data-finish]");
  await finish.click();
  await action("go:patch:0").click();
  assert.equal(await panel.locator(".ls-location h3").innerText(), "Parking");
  await action("mode:water").click();
  const gallons = async () =>
    Number((await panel.locator("#ls-gross strong").innerText()).replace(/,| gal/g, ""));
  const original = await gallons();
  assert.ok(original > 0 && original < 39672);

  await action("edit:0").click();
  await page.getByRole("button", { name: "Move field vertex 1", exact: true }).press("Shift+ArrowLeft");
  await finish.click();
  const edited = await gallons();
  assert.ok(edited > original);
  await page.locator("#ls-rain").press("End");
  assert.ok(Math.abs((await gallons()) - 6 * edited) <= 3);
  await page.locator("#ls-rain").press("Home");
  await action("remove:0").click();
  assert.match(await panel.locator("#ls-gross").innerText(), /Parking area · 1\.46 acres/);
  assert.equal(await gallons(), 9918);
});

test("mobile soil profiles, guide conflicts and upstream crossings track the selected controls", async (t) => {
  const { page, panel, action, choose, value } = await open(t, { mobile: true });
  await action("mode:soil").tap();
  assert.equal(await value("Hydrologic group").innerText(), "A");
  assert.match(await panel.locator("tbody tr").first().innerText(), /Sandy loam/);
  await choose("place").selectOption({ label: "CoA · Codorus" });
  assert.equal(await value("Hydrologic group").innerText(), "B/D");
  assert.equal(await value("Flood frequency").innerText(), "Frequent");
  assert.equal(await value("Seasonal high water").innerText(), "38 cm");

  await action("mode:passes").tap();
  const spacing = panel.locator('[data-plan="guide-spacing"]');
  const overlap = value("Water overlap");
  const path = page.locator("#map .map-plan-guides").first();
  const initial = await path.getAttribute("d");
  assert.equal(await overlap.innerText(), "47 ft");
  await spacing.selectOption("60");
  await overlap.filter({ hasText: /^93 ft$/ }).waitFor();
  assert.equal(await page.locator("#plan-guide-spacing").inputValue(), "60");
  assert.notEqual(await path.getAttribute("d"), initial);
  await spacing.selectOption("20");
  await overlap.filter({ hasText: /^0 ft$/ }).waitFor();
  await action("line:K02").tap();
  assert.match(await panel.getByRole("status").innerText(), /23\.1 acres upstream · partial catchment/);

  await action("mode:water").tap();
  assert.ok(await panel.getByRole("button", { name: /K02 · 23\.1 acres · edge/ }).isVisible());
  await choose("threshold").selectOption("500");
  assert.equal(await panel.locator('[data-do^="hit:"]').count(), 0);
  assert.match(await panel.innerText(), /No intersections/);
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test("optional image suggestions stay separate from observations and use the registered 3D model", async (t) => {
  const { page, action, panel } = await open(t, { scene: true });
  const canvas = page.locator("#terrain-3d");
  const trees = () => canvas.evaluate((el) => Number(el.dataset.landscapeCrowns));
  await page.waitForFunction(() => +document.querySelector("#terrain-3d").dataset.landscapeCrowns > 0);
  const before = await trees();
  const original = await panel.locator(".ls-location").innerText();
  await action("mode:index").click();
  assert.match(await panel.innerText(), /Vegetation index · -?\d\.\d\d/);
  await action("mode:ai").click();
  assert.equal(await trees(), 0);
  const requests = [];
  page.on("request", (request) => {
    if (request.url().startsWith("http")) requests.push(new URL(request.url()).pathname);
  });
  await action("analyze").click();
  await panel.locator(".ls-review").waitFor();
  assert.match(await panel.innerText(), /random forest/i);
  assert.match(await panel.innerText(), /held-out/);
  assert.match(await panel.innerText(), /near infrared/);
  assert.equal(await panel.locator(".ls-location").innerText(), original);
  assert.equal(requests.filter((url) => url.includes("/api/")).length, 0);
  await panel.locator("[data-toggle=match]").check();
  assert.ok((await trees()) > 0 && (await trees()) < before);
  await panel.locator("[data-toggle=match]").uncheck();
  assert.equal(await trees(), before);
  await action("mode:water").click();
  await action("ai-check:0").click();
  assert.ok(await panel.locator("[data-toggle=flow]").isChecked());
  await action("mode:ai").click();
  assert.match(await panel.locator(".ls-review").innerText(), /Built-up/);
  await action("mode:cover").click();
  await action("draw").click();
  for (const key of ["Enter", "Shift+ArrowRight", "Enter", "Shift+ArrowDown", "Enter"])
    await page.locator("#map").press(key);
  await page.locator("#field-draw-bar [data-finish]").click();
  await action("mode:ai").click();
  assert.equal(await action("analyze").innerText(), "Analyze this image");
  assert.equal(await panel.locator(".ls-review").count(), 0);
});
