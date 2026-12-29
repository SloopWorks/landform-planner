import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { fusionPhoto } from "../../landscape/fusion-image.ts";
import { overview } from "../../landscape/inference.ts";
import { exportTerrain } from "../../landscape/terrain-export.ts";
import { VisionSession } from "../../landscape/vision.ts";
import { fingerprint, visionJob } from "../../landscape/vision-contract.ts";
import { mapPixels, openImagery } from "../fixtures/imagery-browser.mjs";
import { colors } from "../fixtures/imagery-service.mjs";

function live(t) {
  const site = {
    name: "Clover field",
    boundary: [[0, 0], [16, 0], [16, 16], [0, 16]],
    dataset: {
      live: true, width: 16, height: 16, spacing: 1,
      aerial: "blob:https://aerial.test/original", aerialType: "Aerial imagery",
      detailSource: { imagerySpacing: 1, overviewImagerySpacing: 2 },
    },
  };
  globalThis.location = new URL("https://aerial.test");
  t.after(() => {
    for (const key of ["location", "LandformDetail", "Image", "document"]) delete globalThis[key];
  });
  return site;
}

test("a declined or canceled analysis crop cannot fall back to a still-decodable overview", async t => {
  const site = live(t);
  const opened = [];
  globalThis.Image = class {
    naturalWidth = 16;
    naturalHeight = 16;
    async decode() { opened.push(this.src); }
  };
  globalThis.document = { createElement: () => ({
    getContext: () => ({ drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(16 * 16 * 4) }) }),
  }) };
  const signal = new AbortController().signal;
  for (const error of [
    Object.assign(Error(), { status: 401, reason: "denied" }),
    Object.assign(Error(), { status: 403, reason: "denied" }),
    Object.assign(Error(), { status: 410, reason: "retired" }),
    Object.assign(Error(), { status: 403 }),
    new DOMException("Canceled", "AbortError"),
  ]) {
    globalThis.LandformDetail = { request: async () => { throw error; } };
    await assert.rejects(fusionPhoto(site, undefined, signal), e => e === error);
    assert.deepEqual(opened, []);
  }
  globalThis.LandformDetail = { request: async () => { throw Object.assign(Error(), { status: 503 }); } };
  assert.match((await fusionPhoto(site, undefined, signal)).source, /NAIP · overview/);
  assert.deepEqual(opened, [site.dataset.aerial]);
});

test("reset during analysis closes a late crop without restoring the review job or reading fallback pixels", async t => {
  const site = live(t);
  const session = new VisionSession();
  const detail = Promise.withResolvers();
  let signal;
  globalThis.LandformDetail = {
    request: (_dataset, _request, current) => {
      signal = current;
      return detail.promise;
    },
  };
  const update = t.mock.fn();
  const pending = session.handle("focus", site, {}, {}, [8, 8], update);
  assert.equal(signal.aborted, false);
  session.reset();
  assert.equal(signal.aborted, true);
  const close = t.mock.fn();
  detail.resolve({ bounds: [0, 0, 16, 16], image: { width: 16, height: 16 }, close });
  await pending;
  assert.equal(close.mock.callCount(), 1);
  assert.equal(update.mock.callCount(), 1);
  assert.equal(session.prepared, undefined);
  assert.equal(session.error, "");
  assert.equal(session.progress, "");
  session.download();
});

test("replacing the overview during decode cannot hand its pixels to local inference", async t => {
  const site = live(t);
  globalThis.Image = class {
    naturalWidth = 16;
    naturalHeight = 16;
    async decode() { delete site.dataset.aerial; }
  };
  globalThis.document = { createElement: () => assert.fail("Read pixels after access ended") };
  await assert.rejects(overview(site, new AbortController().signal), { name: "AbortError" });
});

test("an in-flight GIS export drops image predictions when the study changes", async t => {
  const site = live(t);
  const grid = { columns: 2, rows: 2, left: 0, top: 0, width: 16, height: 16 };
  const online = {
    report: {}, refined: {
      classes: { ...grid, values: new Uint8Array(4) },
      agreement: { ...grid, values: new Float32Array(4) },
    },
  };
  const create = t.mock.method(URL, "createObjectURL", () => assert.fail("Exposed a stale ZIP"));
  let current = true;
  const pending = exportTerrain(site, { online }, () => current);
  current = false;
  await pending;
  assert.equal(create.mock.callCount(), 0);
});

let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
});
after(() => browser?.close());

async function focusReview(page) {
  await page.click("#atlas-landscape-tab");
  await page.locator('[data-do="mode:online"]').click();
  await page.locator('[data-do="vision:focus"]').click();
}

test("a dated preview stays out of a review and revocation removes both the hidden job and its result", async t => {
  const { page, requests } = await openImagery(t, browser, {
    intercept: url => url.pathname.endsWith("/nc-2024/catalog") ? new Response(null, { status: 403 }) : undefined,
  });
  const act = key => page.locator('[data-do="' + key + '"]');
  await page.click("#atlas-info-tab");
  await page.selectOption("#satellite-date", "item:usgs-naip:201");
  const selected = await mapPixels(page);
  assert.deepEqual(selected.left, [...colors[201], 255]);
  assert.equal(selected.right[3], 0);
  await focusReview(page);
  await act("vision-job").waitFor();
  assert.match(await page.innerText(".ls-online"), /NAIP · detail · Tile date 2025-06-18/);
  const [download] = await Promise.all([page.waitForEvent("download"), act("vision-job").click()]);
  const job = visionJob.parse(JSON.parse(await readFile(await download.path(), "utf8")));
  await download.delete();
  assert.ok(job.cells.every(cell => cell.ndvi === null));
  // Check both halves, including the area missing from the display mask.
  const pixels = await page.evaluate(async src => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    return [.38, .63].map(x => [...ctx.getImageData(img.width * x, img.height * .38, 1, 1).data]);
  }, job.image);
  for (const pixel of pixels)
    assert.ok(pixel.every((v, i) => Math.abs(v - [...colors[100], 255][i]) < 5), "The job uses the original NAIP source");
  const prediction = { labels: [], checks: [], summary: "Synthetic review", limits: "Synthetic" };
  await page.locator("#ls-import-review").setInputFiles({
    name: "result.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({
      version: 1, digest: await fingerprint(job), engine: "Codex", model: "fixture",
      created: "2026-01-03T00:00:00Z", prediction,
    })),
  });
  await act("vision-reset").waitFor();
  await act("vision:focus").click();
  await act("vision-job").waitFor();
  await page.click("#atlas-info-tab");
  assert.equal(await page.locator(".ls-preview").count(), 1);
  const overlay = page.locator("#map [data-landscape]");
  const staleLayer = await overlay.getAttribute("href");
  assert.ok(staleLayer.startsWith("data:image/png"));
  await page.click("#imagery-review-lookup > summary");
  await page.selectOption("#imagery-provider", "nc-2024");
  await page.click("#imagery-search");
  await page.waitForFunction(() => document.querySelector("#satellite-review").hidden);
  const stopped = requests.length;
  const stale = page.locator('.ls-preview,#ls-pixels,[data-do^="vision"],#ls-import-review');
  assert.equal(await stale.count(), 0, "Removed while the Landscape tab is hidden");
  assert.ok(await overlay.evaluateAll((els, old) => els.every(el => el.getAttribute("href") !== old), staleLayer),
    "Remove the last review texture from the map even if Landscape is hidden");
  await page.click("#atlas-landscape-tab");
  assert.equal(await stale.count(), 0);
  assert.doesNotMatch(await page.innerText("#landscape-tools"), /Synthetic review|Tile date 2025-06-18/);
  assert.equal(requests.length, stopped);
});

test("a new outline drops the old job and a retired detail source cannot prepare a replacement", async t => {
  let retired = false;
  const { page, requests } = await openImagery(t, browser, {
    intercept: url => retired && url.pathname === "/api/us/imagery" && url.searchParams.has("sourceIds")
      ? new Response(null, { status: 410 }) : undefined,
  });
  const job = page.locator('[data-do="vision-job"]');
  await focusReview(page);
  await job.waitFor();
  await page.click("#atlas-info-tab");
  await page.click("#atlas-property-menu summary");
  await page.click("#custom-button");
  await page.click("#adjust-area");
  await page.keyboard.press("ArrowRight");
  await page.click("#finish-area");
  await page.click("#load-terrain");
  await page.locator("#site-setup").waitFor({ state: "hidden" });
  assert.equal(await job.count(), 0);
  retired = true;
  const before = requests.length;
  await focusReview(page);
  await page.waitForFunction(() => document.querySelector("#satellite-review").hidden);
  assert.equal(await job.count(), 0);
  assert.equal(await page.locator('[data-do="vision:focus"],[data-do="mode:online"]').count(), 0);
  assert.equal(await page.locator('#map [data-layer="aerial"] image').count(), 0);
  assert.equal(requests.length, before + 1);
});

test("an account change clears the active review before the planner reloads", async t => {
  const { page } = await openImagery(t, browser);
  await focusReview(page);
  await page.locator('[data-do="vision-job"]').waitFor();
  await page.route("**/api/v1/me", route => route.fulfill({
    json: { access: "full", user: { id: "brook", name: "Brook", handle: "brook", units: "imperial" } },
  }));
  await page.route(page.url(), route => route.fulfill({
    contentType: "text/html", body: "<p>Reloaded</p>",
  }));
  await page.evaluate(() => {
    addEventListener("beforeunload", () => {
      const controls = document.querySelectorAll('.ls-preview,#ls-pixels,[data-do="vision-job"]');
      sessionStorage.setItem("review-controls", String(controls.length));
    });
    const channel = new BroadcastChannel("landform-account");
    channel.postMessage("account-changed");
    channel.close();
  });
  await page.getByText("Reloaded", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem("review-controls")), "0");
});
