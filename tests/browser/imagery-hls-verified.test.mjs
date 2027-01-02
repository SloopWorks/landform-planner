import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { writeArrayBuffer } from "geotiff";
import { hlsHeaders, hlsProof } from "../../shared/evidence/hls-grid.ts";
import { openImagery } from "../fixtures/imagery-browser.mjs";

// The same clear-looking values arrive either on a native grid or resized
// to a single geographic pixel. Only the former can support measurements.
function image(url, id, native) {
  const bbox = url.searchParams.get("bbox");
  const [w, s, e, n] = bbox.split(",").map(Number);
  const proof = native ? hlsProof(id, bbox, 32617, 499980, 4000020) : undefined;
  if (native) assert.ok(proof);
  const { columns = 1, rows = 1, west = w, north = n } = proof?.frame ?? {};
  const pixel = native ? [1000, 3000, 2000, 4000, 0, 255] : [1000, 3000, 2000, 0, 255];
  const values = new Uint16Array(rows * columns * pixel.length);
  for (let i = 0; i < values.length; i += pixel.length) values.set(pixel, i);
  const bytes = writeArrayBuffer(values, {
    width: columns, height: rows, SamplesPerPixel: pixel.length,
    BitsPerSample: pixel.map(() => 16), SampleFormat: pixel.map(() => native ? 2 : 1),
    PhotometricInterpretation: 1, GTRasterTypeGeoKey: 1,
    ModelPixelScale: native ? [30, 30, 0] : [e - w, n - s, 0],
    ModelTiepoint: [0, 0, 0, west, north, 0],
    ...(native
      ? { GTModelTypeGeoKey: 1, ProjectedCSTypeGeoKey: 32617, ProjLinearUnitsGeoKey: 9001 }
      : { GTModelTypeGeoKey: 2, GeographicTypeGeoKey: 4326 }),
  });
  return { body: Buffer.from(bytes), contentType: "image/tiff", headers: native ? hlsHeaders(proof) : {} };
}

test("HLS references remain visual through a timeline drag, comparison and single-date refresh", async (t) => {
  const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  t.after(() => browser.close());
  const { page } = await openImagery(t, browser);
  const year = new Date().getUTCFullYear();
  const preview = year - 1 + "-01-01";
  let single = false, reads = 0;
  await page.route("**/api/atlas/crops/**", (route) => {
    reads++;
    const url = new URL(route.request().url());
    const [kind, key] = url.pathname.split("/").slice(-2);
    if (kind === "scenes")
      return route.fulfill({ json: single && +key === year ? [] : [
        { id: "HLS.S30.T17SNV." + key + "001T000000.v2.0", date: key + "-01-01", cloud: 0 },
      ] });
    if (kind === "hls-native" && key.includes("." + (year - 1))) return route.fulfill({ status: 404 });
    return route.fulfill(image(url, key, kind === "hls-native"));
  });
  await page.click("#open-atlas");
  const panel = page.locator("#landscape-tools .pa");
  const control = (key) => panel.locator(`[data-atlas="${key}"]`).first();
  const load = async () => {
    const details = panel.locator('[data-section="pa-credit-hls"]');
    if ((await details.count()) && !(await details.evaluate((el) => el.open)))
      await details.locator("summary").click();
    await control("load:hls").click();
    await control("cancel").waitFor({ state: "detached" });
  };
  await control("lens:field").click();
  await control("id").selectOption("hls");
  await load();
  const index = control("index");
  const timeline = panel.locator(".pa-time");
  const caption = page.locator("#atlas-caption");
  const title = preview + " · Visual only";
  const drag = (value) => index.evaluate((slider, value) => {
    slider.value = value;
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
  for (const width of [1280, 320, 360, 375]) {
    await page.setViewportSize({ width, height: 820 });
    await index.press("End");
    assert.match(await timeline.innerText(), /30 m native grid/);
    await drag("0");
    await caption.getByText(/Probe · Visual only/).waitFor();
    assert.equal(await index.getAttribute("aria-valuetext"), title);
    assert.ok((await timeline.innerText()).includes(title));
    assert.doesNotMatch(await panel.innerText(), /30 m native grid|Fmask 0|Probe NDVI was/);
    await index.dispatchEvent("change");
    assert.match(await timeline.innerText(), /Visual only\. Native grid unverified/);
    assert.ok(await panel.evaluate((p) => p.scrollWidth <= p.clientWidth + 1));
    for (const key of ["play", "compare", "prev", "next"]) {
      const box = await control(key).boundingBox();
      assert.ok(box.width >= 48 && box.height >= 48, key + " at " + width);
    }
    assert.ok(await timeline.locator(".pa-controls button").evaluateAll((buttons) =>
      buttons.every((button) => {
        const range = document.createRange();
        range.selectNodeContents(button);
        return range.getClientRects().length === 1;
      }),
    ));
    await control("compare").click();
    assert.match(await panel.locator(".pa-comparison").innerText(), /Visual comparison only/);
    assert.match(await panel.innerText(), /Right · Visual only/);
    await index.press("End");
    await control("pin").selectOption("0");
    assert.equal(await control("pin").locator("option:checked").innerText(), title);
    assert.ok(await control("pin").evaluate((el) => {
      const context = document.createElement("canvas").getContext("2d");
      context.font = getComputedStyle(el).font;
      return context.measureText(el.selectedOptions[0].label).width + 36 <= el.clientWidth;
    }));
    assert.match(await panel.innerText(), /Left · Visual only.*Right · .*Fmask 0/s);
    // Chromium emits no change when a drag returns to the starting value.
    await drag("0");
    assert.equal(await panel.locator(".pa-comparison").isVisible(), false);
    await drag("1");
    assert.match(await timeline.innerText(), /Visual comparison only.*30 m native grid/s);
    assert.match(await panel.innerText(), /Right · .*Fmask 0/);
    assert.ok(await panel.locator(".pa-chart i.focus").count());
    assert.ok(await panel.evaluate((p) => p.scrollWidth <= p.clientWidth + 1));
    // The panel changes synchronously. The map and its caption follow on
    // the next animation frame, even when a drag returns to its first value.
    const expectedDates = preview + " / " + year + "-01-01";
    await caption.getByText(expectedDates, { exact: true }).waitFor();
    // A redraw replaces the caption's children. Find and measure the current pair in one callback.
    const lines = await caption.evaluate((box, expected) => {
      const dates = box.querySelector(".pa-hls");
      if (dates?.textContent !== expected) throw new Error("Expected HLS dates " + expected);
      const check = () => {
        const counts = [];
        const walker = document.createTreeWalker(dates, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode())
          for (const { index } of node.data.matchAll(/\d{4}-\d\d-\d\d/g)) {
            const range = document.createRange();
            range.setStart(node, index);
            range.setEnd(node, index + 10);
            counts.push(range.getClientRects().length);
          }
        return { counts, fits: box.scrollWidth <= box.clientWidth + 1 };
      };
      const normal = check();
      // A narrow map can coincide with desktop font metrics.
      box.style.maxWidth = "182px";
      const narrow = check();
      box.style.removeProperty("max-width");
      return [normal, narrow];
    }, expectedDates);
    assert.deepEqual(lines, [{ counts: [1, 1], fits: true }, { counts: [1, 1], fits: true }],
      "Both dates should stay readable at " + width);
    await control("compare").click();
  }
  assert.equal(reads, 5);
  const valid = panel.locator(".pa-chart").filter({ hasText: "Valid greenness samples" });
  assert.equal(await valid.locator(".missing").getAttribute("title"), title);
  await panel.locator('[data-section="series-hls"] summary').click();
  const table = panel.locator("table").filter({ hasText: "Valid greenness samples" });
  assert.deepEqual(await table.locator("td").allTextContents(), ["Visual only", "100"]);
  single = true;
  await load();
  assert.equal(await index.count(), 0);
  assert.match(await timeline.innerText(), /Visual only\. Native grid unverified/);
  assert.equal(await panel.locator(".pa-chart").count(), 0);
  assert.deepEqual(await table.locator("td").allTextContents(), ["Visual only"]);
  assert.doesNotMatch(await panel.innerText(), /30 m native grid|Fmask 0|clear vegetation samples/);
});
