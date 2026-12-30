import assert from "node:assert/strict";
import test, { before, after } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { writeArrayBuffer } from "geotiff";
import { decodeStudy } from "../../landscape/offline-codec.ts";
import { openImagery, mapPixels } from "../fixtures/imagery-browser.mjs";
import { colors } from "../fixtures/imagery-service.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-accelerated-2d-canvas"],
  });
});
after(() => browser?.close());

const control = (page, key) => page.locator('#landscape-tools [data-atlas="' + key + '"]').first();
async function openTimeline(page) {
  if (!(await page.locator("#open-atlas").isVisible())) await page.click("#mobile-editor");
  await page.click("#open-atlas");
  await page.click("#view-map");
  await control(page, "lens:field").click();
  const source = control(page, "id");
  assert.match(await source.textContent(), /Study imagery/);
  await source.selectOption("imagery");
  await page.locator("#map [data-landscape] canvas").waitFor({ state: "attached" });
}
const stamp = (page) =>
  page.locator("#map [data-landscape] canvas").evaluate((canvas) => {
    const c = canvas.getContext("2d");
    const sample = (x) => [
      ...c.getImageData(Math.floor(x * canvas.width), Math.floor(canvas.height * 0.48), 1, 1).data,
    ];
    return [sample(0.35), sample(0.65)];
  });

test("Study imagery · one camera, same record date, masks and credits at divider and opacity endpoints", async (t) => {
  const { page, requests } = await openImagery(t, browser);
  const initial = requests.length;
  await openTimeline(page);
  const key = (k) => control(page, k);
  const box = await page.getAttribute("#map", "viewBox");
  await key("index").press("Home");
  assert.deepEqual(await stamp(page), [
    [...colors[201], 255],
    [...colors[202], 255],
  ]);
  await key("compare").click();
  assert.match(await key("pin").locator("option:checked").textContent(), /Tile date 2023-06-12.*local day unknown/);
  assert.match(await key("index").getAttribute("aria-valuetext"), /Tile date 2025-06-18.*local day unknown/);
  assert.match(await page.textContent(".pa-comparison"), /Visual comparison only/);
  assert.equal(await page.locator("#map [data-aerial-detail]").count(), 0);
  const [left, right] = await stamp(page);
  assert.deepEqual(left, [...colors[201], 255]);
  assert.ok(colors[100].every((v, i) => Math.abs(v - right[i]) <= 3));
  await key("split").press("Home");
  assert.deepEqual(...(await stamp(page)));
  await key("split").press("End");
  assert.deepEqual(await stamp(page), [
    [...colors[201], 255],
    [...colors[202], 255],
  ]);
  assert.equal(await page.getAttribute("#map", "viewBox"), box);
  await key("opacity").press("Home");
  assert.equal(await page.isHidden("#map-credit"), true);
  assert.equal(await stamp(page).then((p) => p[0][3]), 0);
  assert.match(await page.textContent("#atlas-caption"), /Imagery hidden/);
  assert.equal(await page.locator("#map [data-layer=aerial]:visible image:visible").count(), 0);
  await key("opacity").press("End");
  await key("compare").click();
  assert.match(await key("index").getAttribute("aria-valuetext"), /2025-06-18/);
  await key("play").click();
  await page.waitForFunction(() => document.querySelector("[data-atlas=index]").value === "0");
  await key("play").click();
  assert.equal(await key("play").textContent(), "Play");
  assert.equal(requests.length, initial);
  await page.locator("#ls-save:enabled").waitFor();
  const [download] = await Promise.all([page.waitForEvent("download"), key("export").click()]);
  const file = JSON.parse(await readFile(await download.path(), "utf8"));
  assert.doesNotMatch(JSON.stringify(file), /usgs-naip:|Study imagery|comparisonArea|image\/png/);
  assert.notEqual(file.selected, "imagery");
  await page.click("#print-button");
  assert.equal(await page.locator("#sheet-map [data-landscape] canvas").count(), 0);
  assert.doesNotMatch(await page.textContent("#sheet-legend"), /Study imagery|usgs-naip:|Comparison area/);
});

async function lookup(page, id, done = true) {
  await page.click("#atlas-info-tab");
  const details = page.locator("#imagery-review-lookup");
  if (!(await details.evaluate((d) => d.open))) await details.locator("summary").click();
  await page.selectOption("#imagery-provider", id);
  await page.click("#imagery-search");
  if (done)
    await page.waitForFunction(
      (key) => [...document.querySelector("#satellite-date").options].some((o) => o.value === "group:" + key),
      id,
    );
}

async function seek(page, key, label) {
  const labels = await control(page, "pin").locator("option").allTextContents();
  const index = labels.findIndex((s) => s.includes(label));
  assert.ok(index >= 0, "Missing frame in " + labels.join(", "));
  if (key === "pin") await control(page, key).selectOption(String(index));
  else
    await control(page, key).evaluate((el, index) => {
      el.value = String(index);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }, index);
}

test("NC exposure days · clipped area preview, common support and independent masks through zoom and 3D", async (t) => {
  const { page, requests } = await openImagery(t, browser);
  await lookup(page, "nc-2024");
  await openTimeline(page);
  const initial = requests.length;
  const key = (k) => control(page, k);
  await key("compare").click();
  await seek(page, "pin", "2026-02-28");
  await seek(page, "index", "2026-03-02");
  assert.match(await page.textContent(".pa-comparison"), /Both0 of/);
  await key("split").press("End");
  const [left, right] = await stamp(page);
  assert.deepEqual(left, [...colors[301], 255]);
  assert.equal(right[3], 0);
  await key("split").press("Home");
  const [blank, filled] = await stamp(page);
  assert.equal(blank[3], 0);
  assert.deepEqual(filled, [...colors[301], 255]);
  await key("footprints").check();
  await key("quality").check();
  await page.click(".atlas-legend > summary");
  const legend = page.locator("#map-legend");
  await legend
    .getByText(/Right.*2026-03-02/)
    .first()
    .waitFor();
  assert.match(await legend.textContent(), /Right.*2026-03-02.*footprint.*stripes/);
  assert.doesNotMatch(await legend.textContent(), /2026-02-28|dots/);
  assert.match(
    await page.textContent(".pa-imagery"),
    /Dots mark fallback within the selected date or edition/,
  );
  await page.click(".atlas-legend > summary");
  const hatching = await page.locator("#map [data-landscape] canvas").evaluate((c) => {
    const p = c
      .getContext("2d")
      .getImageData(Math.floor(c.width * 0.35), Math.floor(c.height * 0.4), 72, 72).data;
    let lines = 0,
      empty = 0;
    for (let i = 3; i < p.length; i += 4) {
      if (p[i] === 255) lines++;
      else if (!p[i]) empty++;
    }
    return lines > 0 && empty > 0;
  });
  assert.ok(hatching, "striped gaps expose background");
  const choose = async (x) => {
    const m = await page.locator("#map").boundingBox();
    await page.mouse.click(m.x + x * m.width, m.y + 0.48 * m.height);
  };
  await choose(0.36);
  const probes = page.locator(".pa-image-probes p");
  assert.match(await probes.nth(0).textContent(), /Left.*2026-02-28.*nc-2024:301/);
  assert.match(await probes.nth(1).textContent(), /Right.*2026-03-02.*No eligible/);
  const whole = await page.textContent(".pa-comparison");
  await key("around").click();
  const status = page.locator(".pa-area-status");
  assert.match(await status.innerText(), /Preview/);
  await key("area-size").press("ArrowLeft");
  assert.ok(await key("area-size").evaluate((el) => document.activeElement === el));
  assert.match(await key("area-size").getAttribute("aria-valuetext"), /ft/);
  assert.equal(await page.textContent(".pa-comparison"), whole);
  await key("apply-area").click();
  const fixed = await status.innerText();
  assert.match(fixed, /Fixed area/);
  const small = await page.textContent(".pa-comparison");
  assert.notEqual(small, whole);
  await choose(0.64);
  assert.match(await probes.nth(0).textContent(), /Left.*No eligible/);
  assert.match(await probes.nth(1).textContent(), /Right.*nc-2024:301/);
  await key("split").press("End");
  await key("inspect-center").press("Enter");
  assert.equal(await status.innerText(), fixed);
  assert.equal(await page.textContent(".pa-comparison"), small);
  await key("outline").click();
  assert.equal(await page.textContent(".pa-comparison"), whole);
  for (let i = 0; i < 4; i++) await page.click("#zoom-in");
  assert.equal(await page.locator("#map [data-aerial-detail]").count(), 0);
  await page.click("#view-terrain");
  await page.waitForFunction(() => !document.getElementById("terrain-3d").hidden);
  assert.match(await page.textContent("#map-credit"), /NC OneMap/);
  await key("opacity").press("Home");
  assert.ok(await page.isHidden("#map-credit"));
  await page.click("#view-map");
  assert.equal(requests.length, initial);
  await key("original").click();
  assert.equal(await page.locator(".pa-imagery").count(), 0);
  assert.match(
    await page.getAttribute("#map [data-layer=aerial] image:not([data-aerial-detail])", "href"),
    /^blob:/,
  );
});

test("edition-only CT flights use their true intervals and preserve a single-column inspector", async (t) => {
  const { page, requests } = await openImagery(t, browser, { region: "ct", width: 375, height: 812 });
  await lookup(page, "ct-2016");
  await lookup(page, "ct-2023");
  await openTimeline(page);
  const initial = requests.length;
  const key = (k) => control(page, k);
  await key("compare").press("Enter");
  const years = await key("pin").locator("option").allTextContents();
  assert.match(years[0], /2016-03-12 to 2016-04-16 · day unknown/);
  assert.match(years[1], /2023-03-27 to 2023-04-13 · day unknown/);
  assert.equal(
    years.some((y) => y === "2023-03-27" || y === "2016-03-12"),
    false,
  );
  assert.deepEqual(await stamp(page), [
    [...colors[402], 255],
    [...colors[401], 255],
  ]);
  await key("around").click();
  for (const [width, height] of [
    [360, 800],
    [375, 812],
    [1440, 900],
    [720, 450],
  ]) {
    await page.setViewportSize({ width, height });
    const panel = page.locator("#landscape-tools .pa");
    assert.ok(
      await panel.evaluate(
        (p) => p.scrollWidth <= p.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    for (const id of [
      "split",
      "opacity",
      "id",
      "around",
      "area-size",
      "apply-area",
      "quality",
      "footprints",
      "play",
      "compare",
      "prev",
      "next",
    ]) {
      const el = id === "quality" || id === "footprints" ? key(id).locator("..") : key(id);
      const target = await el.boundingBox();
      assert.ok(target.width >= 48 && target.height >= 48, "Target too small · " + id + " at " + width);
    }
    const credit = await page.locator("#map-credit").boundingBox();
    const legend = await page.locator(".atlas-legend").boundingBox();
    const caption = await page.locator("#atlas-caption").boundingBox();
    assert.ok(legend.y + legend.height <= credit.y);
    if (caption) assert.ok(caption.y + caption.height <= legend.y);
  }
  const archive = page.locator('[data-section="pa-archives"]');
  await archive.locator("summary").click();
  assert.ok(
    await archive
      .locator("a")
      .evaluateAll(
        (links) =>
          links.length === 2 &&
          links.every(
            (a) => a.relList.contains("noreferrer") && a.hostname === "www.usgs.gov" && !a.search && !a.hash,
          ),
      ),
  );
  assert.equal(requests.length, initial);
});

test("DC credit follows clipped sides and reset by Hide all layers", async (t) => {
  const { page } = await openImagery(t, browser, { region: "dc", width: 360, height: 800 });
  await lookup(page, "dc-2025");
  await openTimeline(page);
  const key = (k) => control(page, k);
  await key("compare").click();
  await seek(page, "index", "2025-03-27");
  assert.match(await page.textContent("#map-credit"), /District of Columbia.*CC BY 4.0/);
  assert.equal(await page.locator('#map-credit a[rel~="noreferrer"]').count(), 2);
  await key("split").press("End");
  assert.doesNotMatch(await page.textContent("#map-credit"), /District of Columbia/);
  assert.equal(await page.locator("#map-credit a").count(), 0);
  await key("split").press("Home");
  await key("play").click();
  await page.click("#layers-button");
  await page.click("#hide-all-layers");
  assert.equal(await page.locator("#map [data-landscape]").count(), 0);
  assert.ok(await page.isHidden("#map-credit"));
  assert.equal(await page.locator(".pa-imagery").count(), 0);
});

test("a restored live study drops both preview and original before enabling capture", async (t) => {
  const { page, requests } = await openImagery(t, browser, { region: "ct" });
  await lookup(page, "ct-2016");
  await openTimeline(page);
  await control(page, "index").press("Home");
  await control(page, "opacity").press("End");
  const flight = colors[402];
  assert.deepEqual(await stamp(page), [[...flight, 255], [...flight, 255]]);
  await page.click("#view-terrain");
  const capture = () => page.locator("#ft-snapshot, #ft-record").evaluateAll((buttons) => buttons.map((b) => b.disabled));
  const terrain = (rgb) => page.locator("#terrain-3d").evaluate(async (canvas, rgb) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const gl = canvas.getContext("webgl");
    const pixels = new Uint8Array(64 * 64 * 4);
    gl.readPixels(canvas.width / 2 - 32, canvas.height / 2 - 32, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let matches = 0;
    for (let i = 0; i < pixels.length; i += 4)
      if (rgb.every((value, j) => Math.abs(value - pixels[i + j]) < 25)) matches++;
    return matches / (64 * 64);
  }, rgb);
  assert.ok((await terrain(flight)) > 0.5);
  assert.deepEqual(await capture(), [true, true]);
  assert.match(await page.textContent("#map-credit"), /CT ECO/);
  const before = requests.length;
  const account = page.waitForResponse("**/api/v1/me");
  const pending = await page.evaluate(async () => {
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    await Promise.resolve();
    return [...document.querySelectorAll("#ft-snapshot, #ft-record")].map((b) => b.disabled);
  });
  assert.deepEqual(pending, [true, true], "The last restricted frame still blocks capture");
  await account;
  await page.locator('#terrain-3d[data-aerial-status="unavailable"]:not([data-preview-only])').waitFor();
  assert.deepEqual(await capture(), [false, false]);
  assert.equal(await terrain(colors[100]), 0, "The camera cannot capture the old original either");
  assert.equal(await terrain(flight), 0);
  assert.ok(await page.isHidden("#map-credit"));
  assert.doesNotMatch(await page.textContent("#atlas-caption"), /Connecticut|2016/);
  assert.equal(await page.locator(".pa-imagery, #map [data-landscape] canvas").count(), 0);
  await page.click("#view-map");
  assert.equal(await page.locator("#map [data-landscape] canvas, #map [data-layer=aerial] image").count(), 0);
  await page.locator("#map [data-layer=hillshade]").waitFor();
  assert.equal(await page.textContent("#site-title"), "Clover field");
  assert.match(await page.textContent("#terrain-context"), /Reopen this study/);
  assert.doesNotMatch(await page.textContent("#terrain-quality"), /National Agriculture Imagery Program/);
  assert.equal(requests.length, before);

  // A deliberate reload checks the account and starts a new study as usual.
  await page.reload();
  await page.locator('#map [data-layer="aerial"] image[href^="data:image/png"]').waitFor({ state: "attached" });
  assert.ok(requests.length > before);
  assert.deepEqual((await mapPixels(page)).left, [...colors[201], 255]);
});

test("a changed account clears a restored Atlas overview before reload", async (t) => {
  const { page, requests } = await openImagery(t, browser);
  await openTimeline(page);
  await page.click("#view-terrain");
  await page.locator("#terrain-3d[data-preview-only]").waitFor();
  await page.route(page.url(), (route) =>
    route.request().isNavigationRequest()
      ? route.fulfill({ contentType: "text/html", body: "<p>Reloaded</p>" })
      : route.fallback(),
  );
  const release = Promise.withResolvers();
  await page.route("**/api/v1/me", async (route) => {
    await release.promise;
    return route.fulfill({
      json: { access: "full", user: { id: "brook", name: "Brook", handle: "brook", units: "imperial" } },
    });
  });
  const checking = page.waitForRequest("**/api/v1/me");
  const before = requests.length;
  await page.evaluate(() => {
    addEventListener("beforeunload", () => {
      const stale = document.querySelectorAll(
        "#map [data-layer=aerial] image, #map [data-landscape] canvas, .pa-imagery, #map-credit:not([hidden])",
      );
      sessionStorage.setItem("stale-atlas", String(stale.length));
    });
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  try {
    await checking;
    assert.equal(await page.locator("#map [data-layer=aerial] image, .pa-imagery").count(), 0);
    assert.ok(await page.isHidden("#map-credit"));
    // The study stays usable while account verification is delayed.
    // Inspect the actual downloaded payload, including the original survey.
    const [download] = await Promise.all([page.waitForEvent("download"), page.click("#ls-save:enabled")]);
    const html = await readFile(await download.path(), "utf8");
    const payload = /<script[^>]*\bid="landform-study-snapshot"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    assert.ok(payload);
    const { site, atlas } = decodeStudy(payload[1]);
    assert.equal(site.name, "Clover field");
    for (const field of ["aerial", "aerialCredit", "aerialDate", "imageryCoverage", "satelliteOverview"])
      assert.equal(site.dataset[field], undefined, field);
    assert.ok(!Object.values(atlas.origin).includes("live"));
  } finally {
    release.resolve();
  }
  await page.getByText("Reloaded", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem("stale-atlas")), "0");
  assert.equal(requests.length, before);
});

test("retirement clears paused or hidden imagery controls, pins, previews and credits", async (t) => {
  const { page, requests } = await openImagery(t, browser, {
    intercept: (u) => (u.pathname.includes("/nc-2024/") ? new Response(null, { status: 410 }) : null),
  });
  await openTimeline(page);
  const key = (k) => control(page, k);
  await key("compare").click();
  await key("around").click();
  await key("apply-area").click();
  await key("play").click();
  await lookup(page, "nc-2024", false);
  await page.waitForFunction(() => document.querySelector("#satellite-review").hidden);
  assert.equal(await page.locator(".pa-imagery").count(), 0);
  assert.doesNotMatch(await page.textContent("#atlas-caption"), /2023|2025/);
  const after = requests.length;
  await page.click("#atlas-landscape-tab");
  assert.doesNotMatch(await key("id").textContent(), /Study imagery/);
  assert.equal(await page.locator("#map [data-landscape] canvas").count(), 0);
  assert.ok(await page.isHidden("#map-credit"));
  await page.click("#zoom-in");
  assert.equal(requests.length, after);
});

test("offline round trip keeps the original and excludes the applied area, pins, credit and active flight", async (t) => {
  const { page } = await openImagery(t, browser);
  await lookup(page, "nc-2024");
  await openTimeline(page);
  const key = (k) => control(page, k);
  await key("compare").click();
  await seek(page, "pin", "2026-02-28");
  await seek(page, "index", "2026-03-02");
  await key("around").click();
  await key("apply-area").click();
  await key("footprints").check();
  await page.locator("#ls-save:enabled").waitFor();
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#ls-save")]);
  const dir = await mkdtemp(join(tmpdir(), "atlas-imagery-"));
  const path = join(dir, "study.html");
  const offline = await browser.newPage({ offline: true, serviceWorkers: "block" });
  const errors = [];
  offline.on("pageerror", (e) => errors.push(e.message));
  offline.on("request", (request) => {
    if (/^https?:/.test(request.url())) errors.push("Network request offline");
  });
  t.after(async () => {
    await offline.close();
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  await download.saveAs(path);
  await offline.context().route(/^https?:/, (route) => route.abort());
  await offline.goto(pathToFileURL(path).href);
  await offline.locator("#ls-save:enabled").waitFor();
  await offline.evaluate(() => {
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  const snapshot = await offline.evaluate(() => {
    const { atlas, site, baseLayers } = window.LandformLandscape.offline;
    return {
      atlas,
      baseLayers,
      credit: site.dataset.aerialCredit,
      day: site.dataset.aerialDate,
      hasImage: !!site.dataset.aerial,
    };
  });
  assert.equal(snapshot.hasImage, true);
  assert.match(snapshot.credit, /NAIP|National Agriculture Imagery Program/);
  assert.equal(snapshot.day, "2025-06-18");
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /nc-2024:|2026-02-28|2026-03-02|Study imagery|footprints|comparisonArea/,
  );
  assert.equal(snapshot.atlas.pin, -1);
  assert.notEqual(snapshot.atlas.id, "imagery");
  assert.equal(snapshot.baseLayers.aerial, true);
  assert.equal(snapshot.baseLayers.terrainSurface, "aerial");
  await offline.locator('#map [data-layer="aerial"] image:visible').first().waitFor();
  const original = await mapPixels(offline);
  assert.ok(colors[100].every((value, i) => Math.abs(value - original.left[i]) <= 3));
  assert.deepEqual(original.left, original.right);
  assert.doesNotMatch(await control(offline, "id").textContent(), /Study imagery/);
  assert.equal(await offline.locator("#map [data-landscape] canvas").count(), 0);
});

// Exercise the production registration, classification, resampling and atlas
// renderer with two synthetic GeoTIFFs on opposite sides of the same UTC day.
function sentinelPair() {
  const features = [0, 1].map((i) => {
    const id = "S2A_17SNA_20240601_" + i + "_L2A";
    const base = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/17/S/NA/2024/6/" + id;
    return {
      id,
      collection: "sentinel-2-l2a",
      properties: { datetime: "2024-06-01T16:00:00Z", "proj:epsg": 32617, "eo:cloud_cover": 50 },
      assets: { visual: { href: base + "/TCI.tif" }, scl: { href: base + "/SCL.tif" } },
    };
  });
  return (url, requests, request) => {
    if (url.pathname === "/api/remote/earth") return Response.json({ features });
    if (!url.pathname.startsWith("/api/global/sentinel/")) return;
    const frame = requests.find((q) => q.pathname.endsWith("/usgs-naip/catalog")).searchParams;
    const x = (+frame.get("west") + +frame.get("east")) / 2;
    const y = (+frame.get("north") + +frame.get("south")) / 2;
    const mask = url.pathname.endsWith("/SCL.tif"),
      first = url.pathname.includes(features[0].id);
    const n = mask ? 50 : 100,
      step = mask ? 20 : 10,
      bands = mask ? 1 : 3;
    const bytes = writeArrayBuffer(
      Uint8Array.from({ length: n * n * bands }, (_, i) =>
        mask ? (i % n < n / 2 === first ? 4 : 9) : first ? 88 : 144,
      ),
      {
        width: n,
        height: n,
        BitsPerSample: Array(bands).fill(8),
        SampleFormat: Array(bands).fill(1),
        SamplesPerPixel: bands,
        PhotometricInterpretation: mask ? 1 : 2,
        GTRasterTypeGeoKey: 1,
        GTModelTypeGeoKey: 1,
        ProjectedCSTypeGeoKey: 32617,
        ModelTiepoint: [0, 0, 0, x - 500, y + 500, 0],
        ModelPixelScale: [step, step, 0],
      },
    );
    const [, from, end] = /bytes=(\d+)-(\d+)/.exec(request.headers().range);
    const last = Math.min(+end, bytes.byteLength - 1);
    const body = bytes.slice(+from, last + 1);
    return new Response(body, {
      status: 206,
      headers: {
        "Content-Length": String(body.byteLength),
        "Content-Type": "image/tiff",
        "Content-Range": "bytes " + from + "-" + last + "/" + bytes.byteLength,
      },
    });
  };
}

test("satellite scenes stay distinct on one UTC day and never inherit another scene’s clear samples", async (t) => {
  const { page, requests } = await openImagery(t, browser, { intercept: sentinelPair() });
  await page.click("#atlas-info-tab");
  await page.click("#imagery-review-lookup > summary");
  await page.selectOption("#imagery-provider", "sentinel-2");
  await page.fill("#imagery-start", "2024-06-01");
  await page.fill("#imagery-end", "2024-06-02");
  await page.click("#imagery-search");
  await page.locator('#satellite-date option[value="2024-06-01"]').waitFor({ state: "attached" });
  await openTimeline(page);
  const before = requests.length,
    key = (k) => control(page, k);
  await key("compare").click();
  await seek(page, "index", "2024-06-01 UTC");
  await key("split").press("Home");
  assert.deepEqual(await stamp(page), [
    [88, 88, 88, 255],
    [144, 144, 144, 255],
  ]);
  await seek(page, "pin", "20240601_0_L2A");
  await seek(page, "index", "20240601_1_L2A");
  assert.match(await page.textContent(".pa-comparison"), /Both0 of/);
  assert.match(await page.textContent("#map-credit"), /modified Copernicus Sentinel data 2024/);
  const [missing, supported] = await stamp(page);
  assert.equal(missing[3], 0);
  assert.deepEqual(supported, [144, 144, 144, 255]);
  const m = await page.locator("#map").boundingBox();
  await page.mouse.click(m.x + 0.36 * m.width, m.y + 0.48 * m.height);
  const probes = page.locator(".pa-image-probes p");
  assert.match(await probes.nth(0).textContent(), /UTC.*20240601_0_L2A.*vegetation/i);
  assert.match(await probes.nth(1).textContent(), /UTC.*No clear sample.*cloud.*20240601_1_L2A/i);
  assert.equal(requests.length, before);
});

test("undo after a cached return keeps the survey and excludes the previous live photo", async (t) => {
  const { page, requests } = await openImagery(t, browser);
  await page.click("#atlas-info-tab");
  await page.click("#imagery-original");
  await page.click("#print-button");
  await page.locator('#sheet-map [data-layer="aerial"] image').waitFor({ state: "attached" });
  await page.click("#back-from-print");
  await page.click("#atlas-edit-tab");
  const tools = page.locator("#edit-tools");
  await tools.locator("[data-tool=grade]").click();
  await page.fill("#edit-radius", "100");
  await page.fill("#edit-delta", "2");
  await tools.locator("[data-edit=draw]").click();
  await page.locator("#field-draw-bar").waitFor();
  const box = await page.locator("#map").boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x - 40, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y, { steps: 8 });
  await page.mouse.up();
  await page.click("#field-draw-bar [data-finish]");
  await tools.locator("[data-edit=apply-grade]").click();
  await tools.locator("[data-edit=undo-grade]").waitFor();
  const before = requests.length;
  const checked = page.waitForResponse("**/api/v1/me");
  await page.evaluate(() => {
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await checked;
  assert.match(await page.textContent("#map-mode-label"), /Proposed grade/);
  await tools.locator("[data-edit=undo-grade]").click();
  assert.doesNotMatch(await page.textContent("#map-mode-label"), /Proposed grade/);
  await page.click("#print-button");
  assert.equal(await page.locator('#map [data-layer="aerial"] image, #sheet-map [data-layer="aerial"] image').count(), 0);
  assert.doesNotMatch(await page.textContent("#sheet-quality"), /National Agriculture Imagery Program/);
  assert.equal(requests.length, before);
});
