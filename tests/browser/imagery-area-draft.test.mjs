import assert from "node:assert/strict";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import { chromium } from "playwright";
import { hlsHeaders, hlsProof } from "../../shared/evidence/hls-grid.ts";
import { openImagery } from "../fixtures/imagery-browser.mjs";

// The two dates reverse the high and low NDVI halves of one native grid.
function nativeImage(url, id, year) {
  const proof = hlsProof(id, url.searchParams.get("bbox"), 32617, 499980, 4000020);
  const { columns, rows, west, north } = proof.frame;
  const values = new Uint16Array(rows * columns * 6);
  const recent = id.includes("." + year);
  for (let i = 0; i < rows * columns; ++i) {
    const western = i % columns < columns / 2;
    values.set([1000, recent === western ? 3000 : 1000, 2000, 4000, 0, 255], i * 6);
  }
  const body = writeArrayBuffer(values, {
    width: columns,
    height: rows,
    SamplesPerPixel: 6,
    BitsPerSample: Array(6).fill(16),
    SampleFormat: Array(6).fill(2),
    PhotometricInterpretation: 1,
    GTRasterTypeGeoKey: 1,
    ModelPixelScale: [30, 30, 0],
    ModelTiepoint: [0, 0, 0, west, north, 0],
    GTModelTypeGeoKey: 1,
    ProjectedCSTypeGeoKey: 32617,
    ProjLinearUnitsGeoKey: 9001,
  });
  return { body: Buffer.from(body), contentType: "image/tiff", headers: hlsHeaders(proof) };
}

test("Atlas separates the previous fixed area from a preview with opposite NDVI change", async (t) => {
  const browser = await chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-accelerated-2d-canvas"],
  });
  t.after(() => browser.close());
  const { page } = await openImagery(t, browser, { sideMeters: 600 });
  const year = new Date().getUTCFullYear();
  await page.route("**/api/atlas/crops/**", (route) => {
    const url = new URL(route.request().url());
    const [kind, key] = url.pathname.split("/").slice(-2);
    if (kind === "scenes")
      return route.fulfill({
        json: [{ id: "HLS.S30.T17SNV." + key + "001T000000.v2.0", date: key + "-01-01", cloud: 0 }],
      });
    assert.equal(kind, "hls-native");
    return route.fulfill(nativeImage(url, key, year));
  });
  await page.click("#open-atlas");
  await page.click("#view-map");
  const panel = page.locator("#landscape-tools .pa");
  const control = (key) => panel.locator(`[data-atlas="${key}"]`).first();
  const status = panel.locator(".pa-area-status");
  const report = panel.locator(".pa-comparison");
  const probe = async (x) => {
    const map = await page.locator("#map").boundingBox();
    await page.mouse.click(map.x + x * map.width, map.y + 0.48 * map.height);
  };
  await control("lens:field").click();
  await control("id").selectOption("hls");
  await control("load:hls").click();
  await control("cancel").waitFor({ state: "detached" });
  await control("compare").click();
  const whole = await report.innerText();
  await probe(0.36);
  await control("around").click();
  assert.match(await report.innerText(), /study outline/i);
  assert.doesNotMatch(await report.innerText(), /Mean change|study samples/);
  await control("apply-area").click();
  const west = await report.innerText();
  assert.match(west, /selected samples.*\+0\.500 NDVI/);
  await probe(0.64);
  assert.equal(await report.innerText(), west);
  await control("around").click();
  assert.match(await status.innerText(), /Preview/);
  assert.doesNotMatch(await report.innerText(), /Mean change|selected samples/);
  assert.match(await report.innerText(), /previous fixed area/i);
  await page.setViewportSize({ width: 360, height: 820 });
  await control("area-size").press("Home");
  await control("apply-area").click();
  assert.match(await status.innerText(), /No sample centers/);
  assert.match(await report.innerText(), /previous fixed area/i);
  assert.doesNotMatch(await report.innerText(), /Mean change|selected samples/);
  assert.ok(await panel.evaluate((p) => p.scrollWidth <= p.clientWidth + 1));
  await control("around").click();
  await control("apply-area").click();
  assert.match(await report.innerText(), /selected samples.*-0\.500 NDVI/);
  await control("around").click();
  await control("outline").click();
  assert.equal(await report.innerText(), whole);
});
