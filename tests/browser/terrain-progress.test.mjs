import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { build } from "esbuild";
import { writeArrayBuffer } from "geotiff";

const origin = "https://terrain.test";
let browser, terrain;
before(async () => {
  // The application scripts come from the checkout just like other browser tests.
  // Its dynamically imported live module needs the browser's bundled dependencies.
  const result = await build({ entryPoints: [fileURLToPath(new URL("../../live-terrain.mjs", import.meta.url))],
    format: "esm", bundle: true, platform: "browser", target: "es2022", write: false });
  terrain = result.outputFiles[0].contents;
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
});
after(() => browser?.close());

async function setup(t, width) {
  const page = await browser.newPage({ viewport: { width, height: 820 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.addInitScript(() => {
    localStorage.setItem("landform-last-atlas-view:river", JSON.stringify({
      kind: "live", input: { name: "Synthetic field", lat: 36.16849, lon: -80.36104 },
    }));
    localStorage.setItem("landform-atlas-layers", JSON.stringify({ aerial: true, terrainSurface: "aerial" }));
    // The test controls the optional response while the software renderer
    // initializes. Keep real navigation and study cancellation signals.
    const deadline = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = ms => ms === 10000 || ms === 35000 ? new AbortController().signal : deadline(ms);
    const request = window.fetch;
    window.fetch = async (input, init) => {
      const url = new URL(input, location.href);
      if (url.pathname !== "/api/us/imagery") return request(input, init);
      window.heldSignal = init.signal;
      const status = await new Promise(resolve => { window.releaseImagery = resolve; });
      if (status !== 200) return new Response(null, { status });
      const canvas = document.createElement("canvas");
      canvas.width = Number(url.searchParams.get("columns"));
      canvas.height = Number(url.searchParams.get("rows"));
      const paint = canvas.getContext("2d");
      paint.fillStyle = "#405230";
      paint.fillRect(0, 0, canvas.width, canvas.height);
      const body = await new Promise(resolve => canvas.toBlob(resolve));
      return new Response(body, { headers: { "Content-Type": "image/png", "X-Imagery-Credit": "Synthetic aerial",
        "X-Acquisition-Date": "2025-06-03" } });
    };
  });
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    const file = url.pathname.slice(1) || "index.html";
    if (url.origin === origin) {
      if (file === "api/v1/me") return route.fulfill({
        json: { access: "full", user: { id: "river", name: "River", handle: "river", units: "imperial" } },
      });
      if (file === "api/us/elevation") {
        const p = url.searchParams;
        const west = +p.get("west"), north = +p.get("north"), width = +p.get("columns"), height = +p.get("rows");
        const step = (+p.get("east") - west) / width;
        const body = writeArrayBuffer(new Uint8Array(width * height).fill(105), {
          width, height, ProjectedCSTypeGeoKey: 32617, ModelTiepoint: [0, 0, 0, west, north, 0],
          ModelPixelScale: [step, step, 0],
        });
        return route.fulfill({ body: Buffer.from(body), contentType: "image/tiff",
          headers: { "X-Terrain-Quality": "bare-earth", "X-Terrain-Native-Meters": "2" } });
      }
      if (file === "live-terrain.mjs") return route.fulfill({ body: Buffer.from(terrain), contentType: "text/javascript" });
      if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file))
        return route.fulfill({ path: fileURLToPath(new URL("../../" + file, import.meta.url)) });
    }
    errors.push(url.pathname);
    return route.abort();
  });
  await page.goto(origin);
  await page.waitForFunction(() => !!window.releaseImagery);
  assert.equal(await page.textContent("#site-title"), "Synthetic field");
  assert.match(await page.textContent("#map-mode-label"), /Imagery loading/);
  assert.equal(await page.isDisabled("#layer-aerial"), true);
  return page;
}

for (const width of [1280, 375]) {
  test("terrain is usable while imagery stalls and keeps its viewpoint at " + width + "px", async t => {
    const page = await setup(t, width);
    const readView = () => page.getAttribute("#map", "viewBox");
    const original = await readView();
    await page.click("#zoom-in");
    const zoom = await readView();
    assert.notEqual(zoom, original);
    if (width > 400) {
      await page.click("#view-terrain");
      await page.click("#zoom-in");
      await page.waitForFunction(() => Number(document.querySelector("#terrain-3d").dataset.lodZoom) > 1);
    }
    const camera = await page.getAttribute("#terrain-3d", "data-lod-zoom");
    await page.evaluate(() => window.releaseImagery(200));
    await page.waitForFunction(() => !document.querySelector("#layer-aerial").disabled);
    if (width > 400) {
      await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
      assert.equal(await page.getAttribute("#terrain-3d", "data-lod-zoom"), camera);
      await page.click("#view-map");
    }
    assert.equal(await readView(), zoom);
    assert.match(await page.textContent("#terrain-quality"), /Synthetic aerial.*2025-06-03/);
    assert.match(await page.textContent("#map-credit"), /Synthetic aerial/);
    assert.doesNotMatch(await page.textContent("#map-mode-label"), /loading/i);
    assert.equal(await page.locator('#map [data-layer="aerial"] image').count(), 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (width > 400) {
      await page.click("#print-button");
      assert.equal(await page.locator('#sheet-map [data-layer="aerial"] image').count(), 1);
    }
  });
}

test("leaving a live study aborts an optional image and discards a late response", async t => {
  const page = await setup(t, 1280);
  await page.click("#atlas-property-menu summary");
  await page.click("#sample-button");
  assert.equal(await page.evaluate(() => window.heldSignal.aborted), true);
  await page.evaluate(() => window.releaseImagery(200));
  await page.waitForFunction(() => document.querySelector("#site-type").textContent === "Simulated study area");
  assert.doesNotMatch(await page.textContent("#map-credit"), /Synthetic aerial/);
  assert.doesNotMatch(await page.textContent("#map-mode-label"), /Imagery loading/);
});

test("throttled imagery leaves the measured terrain usable without satellite requests", async t => {
  const page = await setup(t, 375);
  await page.evaluate(() => window.releaseImagery(429));
  await page.waitForFunction(() => !document.querySelector("#map-mode-label").textContent.includes("Imagery loading"));
  assert.match(await page.textContent("#terrain-context"), /limited/i);
  assert.equal(await page.textContent("#site-title"), "Synthetic field");
  assert.equal(await page.isDisabled("#layer-aerial"), true);
});

test("revocation while imagery loads checks the session again and clears the live study", async t => {
  const page = await setup(t, 1280);
  await page.route("**/api/v1/me", route => route.fulfill({ json: { access: "demo", user: null } }));
  const reload = page.waitForEvent("load");
  await page.evaluate(() => window.releaseImagery(401));
  await reload;
  await page.locator("body[data-demo] #project-workspace").waitFor();
  assert.match(await page.textContent("#site-title"), /Transou/);
  assert.equal(await page.isVisible("#explorer-button"), false);
  assert.equal(await page.evaluate(() => !!window.heldSignal), false);
});
