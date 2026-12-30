import assert from "node:assert/strict";
import { test } from "node:test";
import { writeArrayBuffer } from "geotiff";
import { chromium } from "playwright";
import { makeArea, makeFrame } from "../../live-terrain.mjs";
import { openImagery } from "../fixtures/imagery-browser.mjs";

// Use the Ontario study so the regional lookup reserves a 640-wide review
// grid. Its 930 m extent has a 93-column original centered at x=5,15,... m.
const frame = makeFrame(makeArea({ lat: 42.99, lon: -81.25 }), 2);
const width = frame.east - frame.west;
const offset = 34;

function raster(mask) {
  const bands = mask ? 1 : 3, size = mask ? 50 : 100, step = mask ? 20 : 10;
  const data = Uint8Array.from({ length: size * size * bands }, (_, i) => {
    const col = Math.floor(i / bands) % size;
    if (mask) return col === 25 ? 9 : 4; // Cloud over [466, 486) m.
    return col === 56 ? 0 : 60 + col;   // TCI fill over [526, 536) m.
  });
  return writeArrayBuffer(data, {
    width: size, height: size, BitsPerSample: Array(bands).fill(8), SampleFormat: Array(bands).fill(1),
    SamplesPerPixel: bands, PhotometricInterpretation: mask ? 1 : 2,
    GTModelTypeGeoKey: 1, GTRasterTypeGeoKey: 1, ProjectedCSTypeGeoKey: frame.epsg,
    // At +35 m each colour center bisects two stored rows. Only the northern
    // row belongs to this source cell under the half-open sampling convention.
    ModelTiepoint: [0, 0, 0, frame.west - offset, frame.north + 35, 0], ModelPixelScale: [step, step, 0],
  });
}

function sentinel(url, _requests, request) {
  if (!url.pathname.startsWith("/api/global/sentinel/")) return;
  const bytes = raster(url.pathname.endsWith("/SCL.tif"));
  const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(request.headers().range);
  const last = Math.min(+end, bytes.byteLength - 1);
  return new Response(bytes.slice(+start, last + 1), {
    status: 206,
    headers: { "Content-Type": "image/tiff", "Content-Range": "bytes " + start + "-" + last + "/" + bytes.byteLength },
  });
}

// Independently locate a pixel in both of the synthetic GeoTIFFs.
function expected(x) {
  const col = Math.floor((x + offset) / 10);
  if (Math.floor((x + offset) / 20) === 25 || col === 56) return [0, 0, 0, 0];
  const v = 60 + col;
  return [v, v, v, 255];
}

async function probe(page, east, selector) {
  const [x, y] = await page.locator("#map").evaluate((svg, m) => {
    const p = new DOMPoint(m / .3048, 422 / .3048).matrixTransform(svg.getScreenCTM());
    return [Math.round(p.x), Math.round(p.y)];
  }, east);
  await page.mouse.click(x, y);
  return page.locator(selector).textContent();
}

test("Ontario review checks the original Sentinel mask and colour at all column centers before zoom", async t => {
  const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  t.after(() => browser.close());
  const { page, requests } = await openImagery(t, browser, { region: "on", intercept: sentinel });
  await page.click("#atlas-info-tab");
  const before = requests.length;
  assert.equal(width, 930);
  await page.selectOption("#satellite-date", "2026-06-01");
  const line = await page.locator('#map [data-layer="aerial"] image').evaluate(async element => {
    const image = new Image();
    image.src = element.getAttribute("href");
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, -Math.floor(image.height / 2));
    const row = ctx.getImageData(0, 0, image.width, 1).data;
    return Array.from({ length: image.width }, (_, i) => [...row.subarray(4 * i, 4 * i + 4)]);
  });
  assert.equal(line.length, 640);
  // The rightmost source cell extends beyond the frame and has no overview center.
  for (let i = 0; i < line.length; i++) {
    const x = (i + .5) * width / line.length;
    assert.deepEqual(line[i], expected(x), "Sentinel center at " + x + " m");
  }
  // Probe clear controls on both sides, the first few meters of cloud, and
  // the missing color. The preceding overview cell was clear in both gaps.
  const at = [463, 468, 528, 543];
  const clear = /2026-06-01 UTC.*Vegetation.*10 m at source/;
  const checks = [clear, /No clear sample.*2026-06-01 UTC.*Cloud/, /No clear sample.*2026-06-01 UTC.*Vegetation/, clear];
  async function checkProbes(selector) {
    for (const [i, x] of at.entries())
      assert.match(await probe(page, x, selector), checks[i], selector + " at " + x + " m");
  }
  await checkProbes("#satellite-probe");
  if (!(await page.locator("#open-atlas").isVisible())) await page.click("#mobile-editor");
  await page.click("#open-atlas");
  await page.click("#view-map");
  await page.click('#landscape-tools [data-atlas="lens:field"]');
  await page.selectOption('#landscape-tools [data-atlas="id"]', "imagery");
  const layer = page.locator("#map [data-landscape] canvas");
  const subset = await layer.evaluate((canvas, { at, width }) => {
    const ctx = canvas.getContext("2d");
    const y = Math.floor(canvas.height * .45);
    return at.map(x => [...ctx.getImageData(Math.floor(x * canvas.width / width), y, 1, 1).data]);
  }, { at, width });
  assert.deepEqual(subset, at.map(expected));
  await checkProbes(".pa-image-probes");
  assert.equal(requests.length, before, "The loaded day and its probes must stay local");
  assert.equal(await page.locator("#map [data-aerial-detail]").count(), 0);
});
