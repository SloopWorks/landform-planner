import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { writeArrayBuffer } from "geotiff";
import { openImagery } from "../fixtures/imagery-browser.mjs";
import { monthLengths, gridCell } from "../../shared/evidence/climate.ts";
import { decodeStudy } from "../../landscape/offline-codec.ts";

let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
});
after(() => browser?.close());

async function inspect(t, id, lens) {
  const { page } = await openImagery(t, browser);
  if (id === "landfire") {
    await page.click("#atlas-info-tab");
    await page.click("#imagery-original");
    await page.click("#mobile-editor");
  }
  const panel = page.locator("#landscape-tools .pa");
  const control = key => panel.locator('[data-atlas="' + key + '"]').first();
  await page.click("#open-atlas");
  await control("lens:" + lens).click();
  await control("id").selectOption(id);
  async function load() {
    const details = panel.locator('[data-section="pa-credit-' + id + '"]');
    if (await details.count() && !(await details.evaluate(el => el.open))) await details.locator("summary").click();
    await control("load:" + id).click();
  }
  return { page, load, panel };
}

for (const id of ["landfire", "edit", "csb"]) {
  test(id + " binds the current tab and clears its imagery before a failed reload on 401", async t => {
    const { page, load } = await inspect(t, id, id === "csb" ? "field" : "plant");
    const lookup = id === "csb" ? "**/api/atlas/crops/csb" : "**/api/atlas/life/" + id + "?*";
    const release = Promise.withResolvers();
    t.after(() => release.resolve());
    await page.route(lookup, async route => {
      await release.promise;
      return route.fulfill({ status: 401 });
    });
    const aerial = '#map [data-layer="aerial"] image';
    assert.ok(await page.locator(aerial).count());
    const request = page.waitForRequest(lookup);
    await load();
    const headers = (await request).headers();
    assert.equal(headers["x-landform-profile"], "river");
    if (id === "csb") assert.equal(headers.range, "bytes=0-16383");
    await page.route(page.url(), route => route.request().isNavigationRequest() ? route.abort("aborted") : route.fallback());
    const reload = page.waitForEvent("requestfailed", { predicate: req => req.isNavigationRequest() });
    release.resolve();
    await reload;
    assert.equal(await page.locator(aerial).count(), 0);
    assert.equal(await page.locator("#satellite-date option").count(), 0);
  });
}

test("field archive denial remains stopped through explicit retry", async t => {
  const { page, load, panel } = await inspect(t, "csb", "field");
  const requests = [];
  await page.route("**/api/atlas/crops/csb", route => {
    requests.push(route.request().url());
    return route.fulfill({ status: 403 });
  });
  for (let i = 0; i < 2; i++) {
    await load();
    await panel.locator('[data-atlas="cancel"]').waitFor({ state: "detached" });
    assert.equal(requests.length, 1);
  }
  assert.match(await panel.innerText(), /declined access/i);
  assert.ok(await page.locator('#map [data-layer="aerial"] image').count());
});

function vegetationMap(url) {
  const p = new URL(url).searchParams;
  const [width, height] = p.get("size").split(",").map(Number);
  const [west, south, east, north] = p.get("box").split(",").map(Number);
  return Buffer.from(writeArrayBuffer(new Uint16Array(width * height).fill(7008), {
    width, height, BitsPerSample: [16], SamplesPerPixel: 1,
    SampleFormat: [1], PhotometricInterpretation: 1,
    GTRasterTypeGeoKey: 1, GTModelTypeGeoKey: 2, GeographicTypeGeoKey: 4326,
    ModelPixelScale: [(east - west) / width, (north - south) / height, 0],
    ModelTiepoint: [0, 0, 0, west, north, 0],
  }));
}

for (const status of [403, 503]) {
  test("a LANDFIRE refresh rechecks previously printed and recording surfaces, status " + status, async t => {
    const { page, load, panel } = await inspect(t, "landfire", "plant");
    const path = "**/api/atlas/life/landfire?*";
    const hold = Promise.withResolvers();
    t.after(() => hold.resolve());
    let reads = 0;
    await page.route(path, async route => {
      if (++reads === 1) return route.fulfill({ body: vegetationMap(route.request().url()), contentType: "image/tiff" });
      await hold.promise;
      return route.fulfill({ status });
    });
    await load();
    await panel.getByText(/North Pacific Oak Woodland/).first().waitFor();
    await page.click("#print-button");
    const sheet = page.locator("#sheet-map [data-landscape]");
    assert.ok(await sheet.count());
    assert.match(await page.textContent("#sheet-legend"), /LANDFIRE|North Pacific Oak Woodland/);
    await page.click("#back-from-print");
    await page.click("#view-terrain");
    await page.locator('#terrain-3d[data-aerial-status="ready"]:not([data-preview-only])').waitFor();
    await page.click(".ft-camera summary");
    await page.click("#ft-record");
    const record = page.locator("#ft-record");
    assert.equal(await record.textContent(), "Finish video");
    await Promise.all([page.waitForRequest(path), load()]);
    const reply = page.waitForResponse(path);
    hold.resolve();
    assert.equal((await reply).status(), status);
    await panel.getByRole("alert").first().waitFor();
    if (status === 503) {
      assert.equal(await record.textContent(), "Finish video");
      assert.ok(await sheet.count());
      assert.match(await panel.innerText(), /North Pacific Oak Woodland/);
    } else {
      assert.deepEqual([await record.textContent(), await sheet.count()], ["Record video", 0]);
      assert.doesNotMatch(await page.textContent("#sheet-legend"), /LANDFIRE|North Pacific Oak Woodland/);
      assert.doesNotMatch(await panel.innerText(), /North Pacific Oak Woodland/);
      await load();
      assert.equal(reads, 2);
    }
  });
}

function year(url, sum) {
  const p = new URL(url).searchParams;
  return { version: 1, id: "gridmet", period: "2025", retrieved: "2026-12-28", unit: "mm",
    quantity: "precipitationDepth", cell: gridCell(+p.get("lat"), +p.get("lon")),
    months: monthLengths.map(validDays => ({ sum, dailyMax: 10, validDays })) };
}

async function savedAtlas(download) {
  const html = await readFile(await download.path(), "utf8");
  const payload = /<script[^>]*\bid="landform-study-snapshot"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  return decodeStudy(payload[1]).atlas;
}

for (const status of [403, 410, 200, 503]) {
  test("offline save rechecks its included Atlas observations after refresh " + status, async t => {
    const { page, load, panel } = await inspect(t, "gridmet", "climate");
    const path = "**/api/atlas/climate/gridmet?*";
    let reads = 0;
    await page.route(path, route => {
      if (++reads > 1 && status !== 200) return route.fulfill({ status, headers: { "Retry-After": "10" } });
      return route.fulfill({ json: year(route.request().url(), reads === 1 ? 25 : 50) });
    });
    const refresh = async () => {
      const response = page.waitForResponse(path);
      await load();
      await response;
      await panel.locator('[data-atlas="cancel"]').waitFor({ state: "detached" });
    };
    await refresh();
    await page.locator("#ls-save:enabled").waitFor();
    assert.match(await panel.innerText(), /estimated precipitation/i);
    const hold = Promise.withResolvers();
    t.after(() => hold.resolve());
    await page.route("**/app.js", async route => {
      await hold.promise;
      // Match the fixture's local source for both the held and the fresh save.
      return route.fulfill({ path: fileURLToPath(new URL("../../app.js", import.meta.url)) });
    });
    const downloads = [];
    page.on("download", file => downloads.push(file));
    await Promise.all([page.waitForRequest("**/app.js"), page.click("#ls-save")]);
    await refresh();
    assert.equal(reads, 2);
    if (status === 403 || status === 410) assert.doesNotMatch(await panel.innerText(), /estimated precipitation/i);
    const received = status === 503 ? page.waitForEvent("download") : undefined;
    hold.resolve();
    await page.locator("#ls-save:enabled").waitFor();
    if (received) {
      assert.equal((await savedAtlas(await received)).layers.gridmet.weather.months[0].sum, 25);
    } else {
      assert.ok(await panel.locator(".ls-status").isVisible());
      assert.match(await panel.locator(".ls-status").textContent(), /changed.*save again/);
      assert.equal(downloads.length, 0);
      const [file] = await Promise.all([page.waitForEvent("download"), page.click("#ls-save")]);
      const saved = await savedAtlas(file);
      if (status === 200) assert.equal(saved.layers.gridmet.weather.months[0].sum, 50);
      else {
        assert.equal(saved.layers.gridmet, undefined);
        assert.equal(saved.origin.gridmet, undefined);
      }
    }
    assert.equal(downloads.length, 1);
  });
}

test("a simultaneous HLS refusal cannot suppress an expired session before reload", async t => {
  const { page, load } = await inspect(t, "hls", "field");
  const aerial = '#map [data-layer="aerial"] image';
  assert.ok(await page.locator(aerial).count());
  // Deliver both sets of headers in one turn so network scheduling cannot
  // turn this into the simpler case of a single denial and an aborted read.
  await page.evaluate(() => {
    const serve = window.fetch.bind(window);
    const pending = [];
    window.sceneProfiles = [];
    window.fetch = (path, init) => {
      if (!new URL(path, location.href).pathname.startsWith("/api/atlas/crops/scenes/")) return serve(path, init);
      window.sceneProfiles.push(new Headers(init.headers).get("X-Landform-Profile"));
      const request = Promise.withResolvers();
      pending.push(request);
      if (pending.length === 2) {
        pending[0].resolve(new Response(null, { status: 403 }));
        pending[1].resolve(new Response(null, { status: 401 }));
      }
      return request.promise;
    };
  });
  await page.route(page.url(), route => route.request().isNavigationRequest() ? route.abort("aborted") : route.fallback());
  const reload = page.waitForEvent("requestfailed", {
    predicate: req => req.isNavigationRequest(),
    timeout: 10_000,
  });
  await Promise.all([reload, load()]);
  assert.deepEqual(await page.evaluate(() => window.sceneProfiles), ["river", "river"]);
  assert.equal(await page.locator(aerial).count(), 0);
  assert.equal(await page.locator("#satellite-date option").count(), 0);
});
