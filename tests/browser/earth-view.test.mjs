import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { fromArrayBuffer } from "geotiff";
import { chromium } from "playwright";

const url = process.env.LANDFORM_URL || new URL("../../index.html", import.meta.url).href;
let browser;
before(async () => {
  browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-accelerated-2d-canvas"],
  });
});
after(async () => browser?.close());

async function open(t, mobile = false) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1160, height: 760 },
    hasTouch: mobile,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  const panel = page.locator("#landscape-tools");
  const action = (key) => panel.locator(`[data-do="${key}"]`);
  const value = (label) =>
    panel.getByText(label, { exact: true }).and(panel.locator("dt")).locator("+ dd").innerText();
  const press = async (button) => {
    await button.scrollIntoViewIfNeeded();
    if (mobile) await button.tap();
    else await button.click();
  };
  await page.goto(url);
  await press(page.locator("#atlas-landscape-tab"));
  // Survey and model complete independently. Both can replace the panel.
  await action("mode:cloud").waitFor();
  await action("terrain-export").waitFor();
  return {
    page,
    panel,
    value,
    press,
    action,
    use: (key) => press(action(key)),
    probe: () => panel.locator(".ls-location p").innerText(),
  };
}

test("Transou relief, wetness and soil comparisons keep the probe fixed across display units and export georeferenced grids", async (t) => {
  const { page, panel, value, press, action, use, probe } = await open(t);
  const start = await probe();
  await use("mode:landforms");
  const overlay = page.locator("#map image[data-landscape]");
  await overlay.waitFor();
  assert.match(await panel.innerText(), /Landform · Ridge/);
  assert.match(await panel.innerText(), /3\.125 ft grid/);
  assert.match(await panel.innerText(), /Mapped soil · ClB · Clifford/);
  const wetness = await value("Wetness index");
  assert.ok(Number.isFinite(Number(wetness)));
  const area = await value("Contributing area");
  assert.match(area, /ft²$/);

  await press(page.locator("#layers-button"));
  await page.locator("#atlas-units").selectOption("metric");
  await press(page.locator("#layers-button"));
  const metricArea = await value("Contributing area");
  assert.match(metricArea, / m²$/);
  assert.ok(Math.abs(parseFloat(metricArea) - parseFloat(area) * 0.3048 ** 2) < 0.02);
  assert.equal(await value("Wetness index"), wetness);
  await use("mode:wetness:probe");
  assert.equal(await action("mode:wetness").getAttribute("aria-pressed"), "true");
  assert.equal(await value("Landform"), "Ridge");
  assert.ok((await panel.innerText()).includes("Topographic wetness index · " + wetness));
  assert.ok(await overlay.isVisible());
  await use("mode:water:probe");
  assert.match(await panel.innerText(), /Flow paths below use filled terrain/);
  await use("mode:soil:probe");
  assert.equal(await value("Hydrologic group"), "A");
  assert.equal(await value("Wetness index"), wetness);
  assert.equal(await probe(), start);

  const [download] = await Promise.all([page.waitForEvent("download"), use("terrain-export")]);
  assert.equal(download.suggestedFilename(), "landform-grids.zip");
  const files = unzipSync(await readFile(await download.path()));
  const bands = [
    "slopePct",
    "aspectDeg",
    "roughnessFt",
    "nearTpiFt",
    "farTpiFt",
    "landform",
    "areaFt2",
    "partial",
    "wetness",
  ];
  assert.deepEqual(Object.keys(files).sort(), [...bands.map((b) => b + ".tif"), "metadata.json"].sort());
  const info = JSON.parse(strFromU8(files["metadata.json"]));
  assert.equal(info.coordinates.epsg, 6543);
  assert.equal(info.elevation.verticalDatum, "NAVD88");
  assert.equal(info.terrain.spacingFt, 3.125);
  assert.equal(info.files["areaFt2.tif"].unit, "ft²");
  for (const name of ["landform.tif", "wetness.tif"]) {
    const image = await (await fromArrayBuffer(Uint8Array.from(files[name]).buffer)).getImage();
    assert.equal(image.getGeoKeys().ProjectedCSTypeGeoKey, 6543);
    assert.deepEqual(image.getResolution().slice(0, 2), [3.125, -3.125]);
    assert.equal(image.getGDALNoData(), name === "landform.tif" ? 0 : NaN);
  }
});

test("mobile geology keeps competing center maps separate as Inspect moves between surveyed soils", async (t) => {
  const { page, panel, value, press, use, probe } = await open(t, true);
  await use("mode:geology");
  const address = await probe();
  const records = panel.locator('[data-section^="geology-record-"]');
  assert.equal(await records.count(), 0);
  assert.equal(await value("Map scale"), "1:500,000");
  assert.match(await value("Geologic age"), /Ma/);
  assert.match(await panel.innerText(), /At probe · Metagraywacke/);
  assert.match(await panel.innerText(), /Macrostrat/);
  await use("geology-point");
  assert.notEqual(await probe(), address);
  assert.equal(await records.count(), 5);
  const saprolite = records.filter({ hasText: "Silty To Clayey Sandy Saprolite" });
  await press(saprolite.locator("summary"));
  assert.match(await saprolite.innerText(), /Paleogene to Quaternary/);
  assert.match(await saprolite.innerText(), /1:1,000,000/);
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));

  const inspect = panel.locator('[data-choose="place"]');
  await inspect.selectOption({ label: "CoA · Codorus" });
  const soilPoint = await probe();
  assert.equal(await records.count(), 0);
  assert.match(await panel.innerText(), /Mapped soil · CoA · Codorus/);
  await use("mode:soil:probe");
  assert.equal(await probe(), soilPoint);
  assert.equal(await value("Hydrologic group"), "B/D");
  assert.equal(await value("Seasonal high water"), "38 cm");
  await use("mode:geology:probe");
  await inspect.selectOption("address");
  assert.equal(await probe(), address);
  assert.equal(await records.count(), 0);
  assert.ok(await page.locator("#map image[data-landscape]").isVisible());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});
