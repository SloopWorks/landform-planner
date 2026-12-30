import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { writeArrayBuffer } from "geotiff";
import { chromium } from "playwright";
import { handleImagery } from "../../worker/providers/imagery.ts";
import { ncProvider } from "../fixtures/nc-imagery.mjs";

const origin = "https://terrain.test";
let browser, terrain;
before(async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL("../../live-terrain.mjs", import.meta.url))],
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    write: false,
  });
  terrain = result.outputFiles[0].contents;
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
});
after(async () => browser?.close());

async function openStudy(t, width) {
  const page = await browser.newPage({ viewport: { width, height: 820 } });
  page.setDefaultTimeout(10_000);
  const errors = [],
    reads = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  // Synthetic square around the published example, with all transport intercepted.
  await page.addInitScript(() => {
    const lat = 36.16849,
      lon = -80.36104,
      radius = 0.00012;
    const ring = [
      [lon - radius, lat - radius],
      [lon + radius, lat - radius],
      [lon + radius, lat + radius],
      [lon - radius, lat + radius],
    ];
    localStorage.setItem(
      "landform-last-atlas-view:river",
      JSON.stringify({
        kind: "live",
        input: { name: "Synthetic field", lat, lon, boundary: [ring] },
      }),
    );
    localStorage.setItem("landform-atlas-layers", JSON.stringify({ aerial: true, terrainSurface: "aerial" }));
    const send = window.fetch;
    window.fetch = async (input, init) => {
      const url = new URL(input, location.href);
      if (url.pathname !== "/api/us/imagery") return send(input, init);
      const canvas = document.createElement("canvas");
      canvas.width = Number(url.searchParams.get("columns"));
      canvas.height = Number(url.searchParams.get("rows"));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#416283";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve));
      return new Response(blob, {
        headers: { "Content-Type": "image/png", "X-Imagery-Credit": "Synthetic original" },
      });
    };
  });
  const settings = {};
  const { calls, provider } = ncProvider(settings);
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const file = url.pathname.slice(1) || "index.html";
    if (url.origin === origin) {
      if (file === "api/v1/me")
        return route.fulfill({
          json: { access: "full", user: { id: "river", name: "River", handle: "river", units: "imperial" } },
        });
      if (file === "feedback/releases") return route.fulfill({ status: 503, json: {} });
      if (file === "api/us/elevation") {
        const p = url.searchParams,
          width = +p.get("columns"),
          height = +p.get("rows");
        const west = +p.get("west"),
          north = +p.get("north"),
          pitch = (+p.get("east") - west) / width;
        const body = writeArrayBuffer(new Uint8Array(width * height).fill(105), {
          width,
          height,
          ProjectedCSTypeGeoKey: 32617,
          ModelTiepoint: [0, 0, 0, west, north, 0],
          ModelPixelScale: [pitch, pitch, 0],
        });
        return route.fulfill({
          body: Buffer.from(body),
          contentType: "image/tiff",
          headers: { "X-Terrain-Quality": "bare-earth", "X-Terrain-Native-Meters": "2" },
        });
      }
      if (file === "live-terrain.mjs")
        return route.fulfill({ body: Buffer.from(terrain), contentType: "text/javascript" });
      if (file.startsWith("api/imagery/nc-rgbn/")) {
        reads.push(file);
        const response = await handleImagery(new Request(url), provider);
        return route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: Buffer.from(await response.arrayBuffer()),
        });
      }
      if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file))
        return route.fulfill({ path: fileURLToPath(new URL("../../" + file, import.meta.url)) });
    }
    errors.push(file);
    return route.abort();
  });
  await page.goto(origin);
  await page.waitForFunction(() =>
    document.querySelector("#terrain-quality").textContent.includes("Synthetic original"),
  );
  await page.locator("#atlas-info-tab").click();
  return { page, calls, reads, settings };
}

for (const width of [1280, 375])
  test(
    "NC analysis requires explicit review and stays outside the original at " + width + "px",
    async (t) => {
      const { page, calls, reads, settings } = await openStudy(t, width);
      const image = page.locator('#map [data-layer="aerial"] image').first();
      const initial = await image.getAttribute("href"),
        camera = await page.getAttribute("#map", "viewBox");
      const review = page.locator("#imagery-review-lookup");
      const summary = review.locator(":scope > summary");
      const provider = page.locator("#imagery-provider");
      const search = page.locator("#imagery-search");
      const status = page.locator("#satellite-status");
      const probe = page.locator("#satellite-probe");
      const priority = page.locator("#imagery-priority");
      await summary.click();
      await provider.selectOption("nc-rgbn");
      assert.match(await search.textContent(), /Search NC OneMap/);
      assert.match(await review.innerText(), /projected|rectangle|bounds/i);
      assert.match(await review.innerText(), /greenness|near.infrared/i);
      await summary.click();
      assert.deepEqual(reads, []);
      await summary.click();
      await provider.selectOption("nc-rgbn");
      await search.click();
      await page.waitForFunction(() => document.querySelector("#imagery-priority").value === "analysis");
      assert.match(await status.textContent(), /100% valid four-band/i);
      assert.match(await page.textContent("#imagery-title"), /2025.*uncalibrated/i);
      assert.match(await page.textContent("#imagery-evidence"), /flight day unknown/i);
      assert.doesNotMatch(await page.textContent("#satellite-review"), /2025-02-28/);
      assert.equal(reads.length, 2);
      assert.equal(calls.length, 3);
      assert.notEqual(await image.getAttribute("href"), initial);
      await page.getByRole("button", { name: "Inspect map center" }).click();
      assert.match(await probe.textContent(), /relative greenness.*uncalibrated.*red.*NIR/i);
      assert.equal(await page.getAttribute("#map", "viewBox"), camera);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.getByRole("button", { name: "Original overview" }).click();
      assert.equal(await image.getAttribute("href"), initial);
      assert.doesNotMatch(await probe.textContent(), /greenness/i);
      await priority.selectOption("analysis");
      assert.match(await probe.textContent(), /greenness/i);
      assert.equal(reads.length, 2);
      if (width === 1280) {
        await page.click("#print-button");
        assert.equal(
          await page.locator('#sheet-map [data-layer="aerial"] image').getAttribute("href"),
          initial,
        );
        assert.doesNotMatch(await page.textContent("#sheet-quality"), /greenness|NC OneMap/);
        await page.click("#back-from-print");
        settings.reply = () => new Response(null, { status: 403 });
        if (!(await review.evaluate((el) => el.open))) await summary.click();
        await provider.selectOption("nc-rgbn");
        await search.click();
        await page.waitForFunction(() => !document.querySelector('#map [data-layer="aerial"] image'));
        assert.equal(reads.length, 3);
        assert.equal(calls.length, 4);
        assert.doesNotMatch(await probe.textContent(), /greenness|NIR/i);
        assert.doesNotMatch(await page.textContent("#map-credit"), /NC OneMap/);
      }
    },
  );
