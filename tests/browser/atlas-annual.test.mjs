import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { openImagery } from "../fixtures/imagery-browser.mjs";
import { gaussianFixture } from "../fixtures/gaussian.mjs";
import { launchStereo, stereoSession } from "./fixtures/water-stereo.mjs";
import { writeArrayBuffer } from "geotiff";
import { gridCell, monthLengths } from "../../shared/evidence/climate.ts";
import { hlsHeaders, hlsProof } from "../../shared/evidence/hls-grid.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const origin = "https://planner.test";

function geographicImage(url, size, bands, values) {
  const [west, south, east, north] = url.searchParams.get("bbox").split(",").map(Number);
  return writeArrayBuffer(values, {
    width: size,
    height: size,
    BitsPerSample: Array(bands).fill(8),
    SampleFormat: Array(bands).fill(1),
    SamplesPerPixel: bands,
    PhotometricInterpretation: bands === 3 ? 2 : 1,
    ModelPixelScale: [(east - west) / size, (north - south) / size, 0],
    ModelTiepoint: [0, 0, 0, west, north, 0],
    GTRasterTypeGeoKey: 1,
    GTModelTypeGeoKey: 2,
    GeographicTypeGeoKey: 4326,
  });
}

function annualMap(url, year) {
  const dominant = year === 2023 ? 41 : 81;
  const classes = new Uint8Array(16).map((_, i) => ((i + year) % 4 === 0 ? 42 : dominant));
  const data = geographicImage(url, 4, 1, classes);
  return {
    body: Buffer.from(data),
    contentType: "image/tiff",
    headers: {
      "X-Landform-Annual-Year": String(year),
      "X-Landform-Annual-Item": String(year - 1980),
      "X-Landform-Annual-Release": "synthetic",
    },
  };
}

function greennessScene(year) {
  return {
    json: [{ id: "HLS.S30.T17SNA." + year + "001T000000.v2.0", date: year + "-01-01", cloud: 0 }],
  };
}

function greennessMap(url, id) {
  const proof = hlsProof(id, url.searchParams.get("bbox"), 32617, 499980, 4100040);
  assert.ok(proof);
  const { west, north, columns, rows } = proof.frame;
  const year = id.split(".")[3].slice(0, 4);
  const values = new Uint16Array(rows * columns * 6);
  for (let i = 0; i < rows * columns; i++)
    values.set([1000, +year === new Date().getUTCFullYear() ? 3000 : 1000, 2000, 4000, 0, 255], i * 6);
  const data = writeArrayBuffer(values, {
    width: columns,
    height: rows,
    BitsPerSample: Array(6).fill(16),
    SampleFormat: Array(6).fill(2),
    SamplesPerPixel: 6,
    PhotometricInterpretation: 1,
    ModelPixelScale: [30, 30, 0],
    ModelTiepoint: [0, 0, 0, west, north, 0],
    GTRasterTypeGeoKey: 1,
    GTModelTypeGeoKey: 1,
    ProjectedCSTypeGeoKey: 32617,
    ProjLinearUnitsGeoKey: 9001,
  });
  return {
    body: Buffer.from(data),
    contentType: "image/tiff",
    headers: hlsHeaders(proof),
  };
}

function rainfall(url) {
  return {
    version: 1,
    id: "gridmet",
    period: "2025",
    retrieved: "2026-12-28",
    unit: "mm",
    quantity: "precipitationDepth",
    cell: gridCell(Number(url.searchParams.get("lat")), Number(url.searchParams.get("lon"))),
    months: monthLengths.map((validDays, i) =>
      i === 1
        ? { sum: null, dailyMax: null, validDays: validDays - 1 }
        : { sum: 25.4, dailyMax: 25.4, validDays },
    ),
  };
}

function watershed(part) {
  return part
    ? {
        version: 1,
        part: "wbd",
        wbd: { state: "ready", retrieved: "2026-12-28" },
        subwatersheds: [
          { objectid: 1, huc12: "012345678901", name: "Synthetic watershed", areasqkm: null, tohuc: null },
        ],
      }
    : {
        version: 1,
        retrieved: "2026-12-27",
        wbd: { state: "failed", retrieved: "2026-12-27", reason: "timeout" },
        records: [
          { fields: { fid: 1, hybas_id: 12, sub_area: null, up_area: null, next_down: 0, pfaf_id: null } },
        ],
      };
}

test("invited Atlas · independent years, late history, interruption and targeted recovery", async (t) => {
  const browser = await chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-accelerated-2d-canvas"],
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 }, offline: true, serviceWorkers: "block",
  });
  const pending = Promise.withResolvers(),
    requests = [],
    radarReads = [],
    radarDays = ["2025-01-01", "2025-01-02"],
    parts = [],
    errors = [];
  let throttle = false,
    refused = false,
    hlsReads = 0,
    weather = 0;
  t.after(async () => {
    pending.resolve();
    await browser.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(24000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/^https?:/, async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const file = url.pathname.slice(1) || "index.html";
    if (file === "api/v1/me")
      return route.fulfill({
        json: { access: "full", user: { id: "demo", name: "River", handle: "river", units: "imperial" } },
      });
    if (file === "api/atlas/climate/gridmet") {
      weather++;
      return route.fulfill({ json: weather === 1 ? { id: "gridmet", credit: "Incomplete" } : rainfall(url) });
    }
    if (file === "api/atlas/vectors/hydrobasins") {
      const part = url.searchParams.get("part");
      parts.push(part);
      if (parts.length === 3) {
        const json = watershed(null);
        json.wbd.reason = "unavailable";
        return route.fulfill({ json, headers: { "X-WBD-Status": "403" } });
      }
      return route.fulfill({ json: watershed(part) });
    }
    if (file === "api/atlas/crops/radar") {
      radarReads.push("radar");
      return route.fulfill({ json: radarDays });
    }
    if (file.startsWith("api/atlas/crops/opera/")) {
      const date = file.split("/").at(-1);
      radarReads.push(date);
      if (date === radarDays[2]) return route.fulfill({ status: 410 });
      const rgb = date === radarDays[0] ? Uint8Array.of(255, 255, 255) : Uint8Array.of(0, 0, 255);
      const data = geographicImage(url, 1, 3, rgb);
      return route.fulfill({ body: Buffer.from(data), contentType: "image/tiff" });
    }
    const scenes = /^api\/atlas\/crops\/scenes\/(\d{4})$/.exec(file);
    if (scenes) {
      hlsReads++;
      if (refused) return route.fulfill({ status: 403 });
      return route.fulfill(greennessScene(scenes[1]));
    }
    const hls = /^api\/atlas\/crops\/hls-native\/([\w.]+)$/.exec(file);
    if (hls) {
      hlsReads++;
      return route.fulfill(greennessMap(url, hls[1]));
    }
    const annual = /^api\/atlas\/crops\/nlcd\/(\d{4})$/.exec(file);
    if (annual) {
      const year = Number(annual[1]);
      requests.push(year);
      if (year === 2021 && requests.length === 1)
        return route.fulfill({ ...annualMap(url, year), headers: {} });
      if (throttle) return route.fulfill({ status: 429, headers: { "Retry-After": "120" } });
      if (year !== 2022 && year !== 2023 && year !== 2025) await pending.promise;
      return route.fulfill(annualMap(url, year));
    }
    if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file))
      return route.fulfill({ path: join(root, file) });
    return route.abort();
  });

  await page.goto(origin + "/#atlas");
  const panel = page.locator("#landscape-tools .pa");
  const control = (key) => panel.locator('[data-atlas="' + key + '"]').first();
  const choose = async (name, id) => control(name).selectOption(id);
  const act = async (key) => control(key).click();
  const settled = () => control("cancel").waitFor({ state: "detached" });
  const caption = page.locator("#atlas-caption");
  const output = panel.locator(".pa-controls strong");
  const scrubDates = async (early, late) => {
    const index = control("index");
    const readings = panel
      .locator(".pa-frame-summary, .pa-sample, .pa-check, .pa-comparison, .pa-frame-context")
      .filter({ visible: true });
    const original = await readings.allInnerTexts();
    assert.ok(await panel.locator(".pa-check").count());
    assert.ok((await panel.locator(".pa-sample b").innerText()).endsWith(late.sample));
    const drag = async (value, { date, sample }) => {
      await index.evaluate((slider, value) => {
        slider.value = value;
        slider.dispatchEvent(new Event("input", { bubbles: true }));
      }, value);
      await caption.locator("small").filter({ hasText: new RegExp(sample + "$") }).waitFor();
      assert.ok((await caption.locator("b").innerText()).endsWith(date));
      assert.equal(await output.innerText(), date);
      assert.equal(await index.getAttribute("aria-valuetext"), date);
      const charts = panel.locator(".pa-chart");
      assert.equal(await charts.locator(`b[title^="${date}"]:has(i.focus)`).count(), await charts.count());
    };
    await drag("0", early);
    assert.equal(await readings.count(), 0);
    // A drag back to the starting value can finish without a change event.
    await drag("1", late);
    assert.deepEqual(await readings.allInnerTexts(), original);
    await drag("0", early);
    await index.dispatchEvent("change");
    assert.ok((await panel.locator(".pa-sample b").innerText()).endsWith(early.sample));
    assert.match(await panel.locator(".pa-frame-summary").innerText(), early.summary);
    assert.ok((await panel.locator(".pa-check").first().innerText()).includes(early.date));
  };
  const area = async (annual = false) => {
    const report = panel.locator(".pa-comparison");
    const full = await report.innerText();
    await act("inspect-center");
    await act("around");
    await act("apply-area");
    assert.match(await panel.locator(".pa-area-status").innerText(), /Fixed area/);
    const subset = await report.innerText();
    const part = /(\d+) of (\d+) selected samples/.exec(subset);
    if (annual) {
      assert.match(subset, /visual comparison only.*native/i);
      assert.doesNotMatch(subset, /%|changed class|top change|→/i);
    }
    assert.ok(part && Number(part[1]) > 0 && Number(part[2]) < 320);
    await act("outline");
    assert.equal(await report.innerText(), full);
  };
  const compare = async () => {
    assert.match(await caption.innerText(), /2023\s*\/\s*2025/);
    assert.equal(await control("pin").locator("option:checked").innerText(), "2023");
    assert.equal(await output.innerText(), "2025");
    const text = await panel.locator(".pa-time").innerText();
    const report = await panel.locator(".pa-comparison").innerText();
    assert.match(report, /320 of 320 study samples.*visual comparison only.*native/i);
    assert.doesNotMatch(report, /%|changed class|top change|→/i);
    assert.match(text, /Right side/);
    assert.match(text, /2025 · 30 m source/);
  };
  await page.locator("body:not([data-demo]) #ls-save:enabled").waitFor();
  await act("lens:field");
  await choose("id", "nlcd");
  const printed = async (id) => {
    await page.locator("#print-button").click();
    assert.match(await page.locator("#sheet-status").textContent(), new RegExp("Excluded.*" + id));
    assert.doesNotMatch(
      await page.locator("#sheet-legend").textContent(),
      /Land cover|Pasture|Deciduous|Synthetic watershed/,
    );
    const pixels = await page.evaluate(() => {
      const href = (selector) =>
        document.querySelector(selector + " image[data-landscape]")?.getAttribute("href");
      return !!href("#sheet-map") && href("#sheet-map") !== href("#map");
    });
    if (id === "nlcd") assert.ok(pixels, "Field sheet must not include the live annual layer");
    await page.locator("#back-from-print").click();
  };
  await page.locator("#view-map").click();
  await page.locator("#print-button").click();
  assert.doesNotMatch(await page.locator("#sheet-status").textContent(), /Excluded.*nlcd/);
  assert.match(await page.locator("#sheet-legend").textContent(), /Land cover|Pasture|Deciduous/);
  await page.locator("#back-from-print").click();
  await choose("nlcdYear", "2021");
  await act("load:nlcd");
  await settled();
  assert.match(await panel.innerText(), /Year unverified/);
  await printed("nlcd");
  assert.deepEqual(requests.splice(0), [2021]);
  await choose("nlcdYear", "2023");
  assert.deepEqual(requests, []);
  await control("load:nlcd").press("Enter");
  await control("history").waitFor();
  assert.deepEqual(requests, [2023]);
  assert.equal(await control("compare").count(), 0);
  assert.match(await caption.innerText(), /2023/);
  await choose("nlcdYear", "2025");
  await act("load:nlcd");
  await control("compare").waitFor();
  await act("compare");
  await compare();
  await area(true);
  await scrubDates(
    { date: "2023", sample: "Deciduous forest", summary: /2023 · 30 m source · Deciduous forest/ },
    { date: "2025", sample: "Pasture or hay" },
  );
  assert.match(await panel.locator(".pa-annual").innerText(), /2023 · 320 of 320 classified samples/);
  await control("index").press("End");
  await compare();
  assert.deepEqual(requests, [2023, 2025]);
  const split = control("split");
  await split.evaluate((el) => {
    el.value = "37";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.locator("#map foreignObject[data-landscape] canvas").waitFor({ state: "attached" });
  assert.equal(await page.locator("#map image[data-landscape]").count(), 0);
  await split.dispatchEvent("change");
  await page.locator('#map image[data-landscape][href^="data:image/png"]').waitFor({ state: "attached" });
  assert.equal(await page.locator("#map [data-landscape]").count(), 1);
  await printed("nlcd");
  await compare();
  await act("history");
  await panel
    .getByText(/3 of 41 verified years/)
    .first()
    .waitFor();
  assert.equal(await control("export").isDisabled(), true);
  await compare();
  await act("cancel");
  pending.resolve();
  await settled();
  await compare();
  assert.ok(requests.length <= 5);
  assert.equal(await control("pin").locator("option").count(), 3);

  for (const [device, width, height] of [
    ["desktop", 1440, 900],
    ["phone", 360, 800],
  ]) {
    await page.setViewportSize({ width, height });
    await panel.locator(".pa-comparison").scrollIntoViewIfNeeded();
    assert.ok(await panel.evaluate((p) => p.scrollWidth <= p.clientWidth + 1));
    for (const key of ["load:nlcd", "history", "nlcdYear"])
      assert.ok((await control(key).boundingBox()).height >= 48);
    await compare();
    const credit = await page.locator("#map-credit").boundingBox();
    const legend = await page.locator(".atlas-legend").boundingBox();
    assert.ok(
      credit.x >= legend.x + legend.width || credit.y >= legend.y + legend.height,
      "Legend covers attribution",
    );
    // Optional local capture of the public example with synthetic provider fixtures.
    if (process.env.LANDFORM_ARTIFACTS)
      await page.screenshot({ path: join(process.env.LANDFORM_ARTIFACTS, "annual-" + device + ".png") });
  }

  throttle = true;
  const before = requests.length;
  await act("history");
  await panel
    .getByRole("alert")
    .filter({ hasText: /Retry after/i })
    .waitFor();
  await compare();
  assert.ok(requests.length - before <= 2);
  const after = requests.length;
  await act("history");
  await settled();
  assert.equal(requests.length, after);
  await compare();

  const refresh = async (id) => {
    const details = panel.locator('[data-section="pa-credit-' + id + '"]');
    if (!(await details.evaluate((el) => el.open))) await details.locator("summary").click();
    await act("load:" + id);
    await settled();
  };
  await choose("id", "hls");
  assert.equal(hlsReads, 0);
  assert.match(await panel.locator('[data-section="pa-credit-hls"]').textContent(), /study bounds to Microsoft Planetary Computer/);
  await refresh("hls");
  const year = new Date().getUTCFullYear();
  const hlsCredit =
    "NASA HLS S30 v2.0 · DOI 10.5067/HLS/HLSS30.002 · Microsoft Planetary Computer" +
    ` · Contains modified Copernicus Sentinel data ${year - 1}, ${year}`;
  assert.ok((await panel.locator('[data-section="pa-credit-hls"]').textContent()).includes(hlsCredit));
  assert.match(await panel.innerText(), /2 of 2 dates have clear vegetation samples at study cell centers/);
  await act("compare");
  assert.match(
    await panel.locator(".pa-comparison").innerText(),
    /320 of 320.*distinct native pixels.*\+0\.500 NDVI/,
  );
  await area();
  assert.match(await panel.innerText(), /Right · .*Fmask 0.*NDMI 0\.200.*MNDWI 0\.333/);
  assert.match(await panel.innerText(), /Left · .*Fmask 0.*NDMI -0\.333.*MNDWI 0\.333/);
  assert.ok(await panel.evaluate((p) => p.scrollWidth <= p.clientWidth + 1));
  if (process.env.LANDFORM_ARTIFACTS) {
    await panel.locator(".pa-comparison").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(process.env.LANDFORM_ARTIFACTS, "hls-phone.png") });
  }
  assert.equal(hlsReads, 4);
  await printed("hls");
  const index = control("index");
  await index.press("Home");
  assert.match(await panel.locator(".pa-comparison").innerText(), /different dates/);
  await index.press("End");
  assert.match(await panel.locator(".pa-comparison").innerText(), /\+0\.500 NDVI/);
  await act("lens:climate");
  await choose("id", "gridmet");
  await refresh("gridmet");
  await panel
    .getByRole("alert")
    .filter({ hasText: /climate|series|cell/i })
    .waitFor();
  await refresh("gridmet");
  assert.equal(weather, 2);
  assert.match(await panel.innerText(), /Incomplete year/);
  assert.match(
    await panel.locator(".pa-chart [role=img]").first().getAttribute("aria-label"),
    /Feb · Unknown/,
  );
  await act("lens:water");
  await choose("id", "hydrobasins");
  await refresh("hydrobasins");
  assert.match(await panel.innerText(), /Basin 12/);
  await act("watershed");
  await settled();
  assert.deepEqual(parts, [null, "wbd"]);
  assert.match(await panel.innerText(), /Synthetic watershed/);
  await page.setViewportSize({ width: 1440, height: 900 });
  await printed("hydrobasins");
  await refresh("hydrobasins");
  assert.match(await panel.innerText(), /subwatershed provider declined/);
  assert.match(await panel.innerText(), /Basin 12/);
  assert.doesNotMatch(await panel.innerText(), /Synthetic watershed/);
  assert.equal(await control("watershed").count(), 0);
  assert.equal(await control("load:hydrobasins").count(), 0);
  assert.deepEqual(parts, [null, "wbd", null]);

  const [download] = await Promise.all([page.waitForEvent("download"), act("export")]);
  const file = JSON.parse(await readFile(await download.path(), "utf8"));
  assert.ok(file.sources.some((s) => s.id === "gridmet"));
  assert.ok(!file.sources.some((s) => ["nlcd", "hydrobasins", "hls"].includes(s.id)));
  assert.doesNotMatch(JSON.stringify(file), /HLS\.S30|MNDWI/);

  await page.setViewportSize({ width: 1440, height: 900 });
  const dir = await mkdtemp(join(tmpdir(), "landform-annual-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [study] = await Promise.all([page.waitForEvent("download"), page.locator("#ls-save").click()]);
  const path = join(dir, "study.html");
  await study.saveAs(path);
  const reopened = await browser.newPage({ offline: true, serviceWorkers: "block" });
  await reopened.context().route(/^https?:/, (route) => route.abort());
  reopened.on("pageerror", (e) => errors.push(e.message));
  reopened.on("request", (req) => {
    if (/^https?:/.test(req.url())) errors.push("Unexpected request from offline study");
  });
  await reopened.goto(pathToFileURL(path).href);
  await reopened.locator("#ls-save:enabled").waitFor();
  const snapshot = await reopened.evaluate(() => {
    const a = window.LandformLandscape.offline.atlas;
    return {
      sources: Object.keys(a.layers),
      origin: Object.keys(a.origin),
      visible: a.visible,
      weather: a.layers.gridmet.weather,
      hlsCredit: a.layers.hls?.credit,
      errors: a.errors,
    };
  });
  for (const ids of [snapshot.sources, snapshot.origin, snapshot.visible])
    assert.ok(!ids.some((id) => ["nlcd", "hydrobasins", "hls"].includes(id)));
  assert.deepEqual(snapshot.errors, {});
  assert.equal(snapshot.weather.months[1].sum, null);
  assert.equal(snapshot.hlsCredit, undefined);

  // The third radar read starts after a successful preview. Retirement must
  // invalidate both the new batch and the prior live comparison.
  await act("lens:water");
  await choose("id", "opera");
  const radarAccess = panel.locator('[data-section="pa-credit-opera"]');
  const radarTimeline = panel.locator(".pa-time");
  assert.match(await radarAccess.textContent(), /Retrieved 2026-12-19.*Requested catalog days 2026-11-12 – 2026-12-06/s);
  assert.match(await radarTimeline.innerText(), /Requested catalog day.*observation day unverified/is);
  assert.deepEqual(radarReads, []);
  await refresh("opera");
  assert.equal(await control("index").getAttribute("aria-label"), "Requested catalog day");
  await scrubDates(
    { date: radarDays[0], sample: "Land", summary: /^0 water or inundated vegetation/ },
    { date: radarDays[1], sample: "Open water" },
  );
  assert.match(await caption.innerText(), /Requested catalog day 2025-01-01.*observation day unverified/is);
  await control("index").press("End");
  assert.match(await caption.innerText(), /Requested catalog day 2025-01-02.*observation day unverified/is);
  await act("compare");
  assert.match(await control("pin").getAttribute("aria-label"), /Left.*requested day/i);
  assert.match(await control("index").getAttribute("aria-label"), /Right.*requested day/i);
  assert.match(await radarTimeline.innerText(), /Visual comparison only.*same observation/is);
  assert.match(await radarAccess.textContent(), /nearest available.*Retrieved \d{4}-\d\d-\d\d UTC.*Requested catalog days 2025-01-01 – 2025-01-02/s);
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: width === 360 ? 800 : 900 });
    await radarTimeline.scrollIntoViewIfNeeded();
    assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    assert.ok(await caption.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    assert.match(await caption.innerText(), /Requested catalog days 2025-01-01\s*\/\s*2025-01-02.*observation day unverified/is);
    if (process.env.LANDFORM_ARTIFACTS)
      await page.screenshot({ path: join(process.env.LANDFORM_ARTIFACTS, "radar-" + width + ".png") });
    const dateLines = await page.locator("#atlas-caption b, .pa-time .pa-range output").evaluateAll((nodes) =>
      nodes.flatMap((node) => {
        const lines = [];
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        for (let text = walker.nextNode(); text; text = walker.nextNode())
          for (const match of text.data.matchAll(/\d{4}-\d\d-\d\d/g)) {
            const range = document.createRange();
            range.setStart(text, match.index);
            range.setEnd(text, match.index + match[0].length);
            lines.push(range.getClientRects().length);
          }
        return lines;
      }),
    );
    assert.deepEqual(dateLines, [1, 1, 1], "Keep each caption and slider date on one line at " + width);
  }
  assert.equal(radarReads.length, 3);
  radarDays.push("2025-01-03");
  await refresh("opera");
  assert.match(await panel.getByRole("alert").innerText(), /no longer available/);
  assert.doesNotMatch(
    await panel.textContent(),
    /Keeping the previous result|\d+ radar previews|2025-01-0/,
  );
  assert.doesNotMatch(await caption.innerText(), /Radar water|2025-01-0/);
  assert.equal(await control("layer:opera").count(), 0);
  assert.equal(await control("compare").count(), 0);
  assert.equal(radarReads.length, 7);
  await act("load:opera");
  await settled();
  assert.equal(radarReads.length, 7, "a retired catalog must not be contacted again");
  assert.equal(await page.locator("body[data-demo]").count(), 0);

  // A refusal from the imagery provider removes the live view, while the
  // existing planner account and other providers remain usable.
  await act("lens:field");
  await choose("id", "hls");
  await act("compare");
  assert.match(await panel.locator(".pa-comparison").innerText(), /\+0\.500 NDVI/);
  assert.equal(hlsReads, 4, "OPERA retirement preserves the unaffected HLS layer");
  await act("inspect-center");
  await act("around");
  await act("apply-area");
  await page.click(".atlas-legend > summary");
  const legend = page.locator("#map-legend");
  await legend
    .getByText(/Comparison area/)
    .first()
    .waitFor();
  refused = true;
  await refresh("hls");
  assert.match(await panel.innerText(), /declined access/i);
  assert.doesNotMatch(await panel.innerText(), /Fmask 0|\+0\.500 NDVI/);
  assert.doesNotMatch(await legend.textContent(), /Comparison area|Greenness/);
  await page.click(".atlas-legend > summary");
  assert.equal(await control("compare").count(), 0);
  assert.ok(hlsReads > 4 && hlsReads <= 6);
  assert.equal(await page.locator("body[data-demo]").count(), 0);
  await act("lens:climate");
  await choose("id", "gridmet");
  await refresh("gridmet");
  assert.equal(weather, 3);
  assert.match(await panel.innerText(), /Incomplete year/);

  await page.route("**/api/v1/me", (route) => route.fulfill({ json: { access: "demo", user: null } }));
  await page.route("**/api/atlas/climate/gridmet?*", (route) => route.fulfill({ status: 401 }));
  await refresh("gridmet");
  await page.locator("body[data-demo]").waitFor({ state: "attached" });
  assert.doesNotMatch(await panel.innerText(), /Synthetic watershed|Incomplete year/);
});

async function liveAtlasLayer(t, id, { status, packaged = false } = {}) {
  const browser = await chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-accelerated-2d-canvas"],
  });
  t.after(() => browser.close());
  const { page } = await openImagery(t, browser);
  if (packaged) {
    await page.click("#atlas-property-menu > summary");
    await page.click("#farm-button");
  }
  const release = Promise.withResolvers();
  let hold = false, reads = 0;
  t.after(() => release.resolve());
  await page.route(new URL("/api/atlas/crops/**", page.url()).href, async (route) => {
    reads++;
    const url = new URL(route.request().url());
    const file = url.pathname.slice(1);
    const scenes = /^api\/atlas\/crops\/scenes\/(\d{4})$/.exec(file);
    if (hold) {
      await release.promise;
      if (status) return route.fulfill({ status });
    }
    if (file === "api/atlas/crops/radar")
      return route.fulfill({ json: ["2025-01-01", "2025-01-02"] });
    if (file.startsWith("api/atlas/crops/opera/")) {
      const data = geographicImage(url, 1, 3, Uint8Array.of(0, 0, 255));
      return route.fulfill({ body: Buffer.from(data), contentType: "image/tiff" });
    }
    if (file.startsWith("api/atlas/crops/nlcd/")) return route.fulfill(annualMap(url, Number(file.split("/").at(-1))));
    if (scenes) return route.fulfill(greennessScene(scenes[1]));
    const hls = /^api\/atlas\/crops\/hls-native\/([\w.]+)$/.exec(file);
    if (hls) return route.fulfill(greennessMap(url, hls[1]));
    return route.abort();
  });
  await page.click("#open-atlas");
  const panel = page.locator("#landscape-tools .pa");
  const control = (key) => panel.locator('[data-atlas="' + key + '"]').first();
  const refresh = async (source = id) => {
    const details = panel.locator('[data-section="pa-credit-' + source + '"]');
    if ((await details.count()) && !(await details.evaluate((el) => el.open)))
      await details.locator("summary").click();
    await control("load:" + source).click();
  };
  const capture = () => page.locator("#ft-snapshot, #ft-record").evaluateAll((buttons) => buttons.map((b) => b.disabled));
  const green = (terrain) => page.evaluate(async (terrain) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const source = terrain ? document.getElementById("terrain-3d") : new Image();
    if (!terrain) {
      source.src = document.querySelector("#map image[data-landscape]").getAttribute("href");
      await source.decode();
    }
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(source, source.width / 2 - 32, source.height / 2 - 32, 64, 64, 0, 0, 64, 64);
    const pixels = ctx.getImageData(0, 0, 64, 64).data;
    let matches = 0;
    for (let i = 0; i < pixels.length; i += 4)
      if (pixels[i + 1] > Math.max(pixels[i], pixels[i + 2]) + 30) matches++;
    return matches / (64 * 64);
  }, terrain);
  if (id !== "opera") await control("lens:field").click();
  await control("id").selectOption(id);
  if (id === "nlcd") await control("nlcdYear").selectOption("2023");
  await refresh();
  await control("cancel").waitFor({ state: "detached" });
  await control("opacity").press("End");
  await page.click("#view-map");
  const pending = async (source = id) => {
    hold = true;
    const start = page.waitForRequest(/\/api\/atlas\/crops\//);
    await refresh(source);
    await control("cancel").waitFor();
    await start;
  };
  return { page, panel, control, pending, capture, green, release, reads: () => reads };
}

async function openAtlasViewer(page, panel, field) {
  if (field) {
    await page.click("#view-ar");
    await page.locator('.far [data-act="layers"]:visible').first().click();
  } else await panel.locator('[data-do="model"]').click();
  return page.locator(field ? "#far-tint" : "#sm-layer");
}

for (const [id, status, title, field] of [
  ["hls", 403, "Greenness", true],
  ["hls", 410, "Greenness", false],
  ["opera", 410, "Radar water", true],
  ["nlcd", 403, "Land cover", false],
]) {
  const name = field ? "Field AR" : "Site model";
  test(id + " " + status + " withdraws the rendered Atlas layer from " + name, async (t) => {
    const { page, panel, control, pending, release, reads } = await liveAtlasLayer(t, id, { status });
    if (id === "nlcd") await control("nlcdYear").selectOption("2022");
    await pending();
    if (field) await page.setViewportSize({ width: 390, height: 844 });
    const stereo = !field && id === "hls";
    if (stereo) await page.evaluate(stereoSession);
    const menu = await openAtlasViewer(page, panel, field);
    const credit = "Atlas · " + title;
    await menu.selectOption(id);
    await page.locator(field ? "#far-legend" : ".sm-caption").filter({ hasText: credit }).waitFor();
    const canvas = await page.locator(field ? ".far-gl" : ".capture-view canvas").elementHandle();
    assert.ok(await canvas.evaluate(c => c.width > 0 && c.height > 0 && c.isConnected));
    if (stereo) {
      for (const eye of await launchStereo(page, "ar")) assert.ok(eye.alpha > 0);
      await page.evaluate(() => waterSession.addEventListener("end", () => { window.ended = true; }));
    }
    const before = reads();
    const refusal = page.waitForResponse(/\/api\/atlas\/crops\//);
    release.resolve();
    assert.equal((await refusal).status(), status);
    await control("cancel").waitFor({ state: "detached" });
    assert.ok(await canvas.evaluate(c => !c.isConnected && (!c.width ||
      (c.getContext("webgl2") ?? c.getContext("webgl")).isContextLost())), "Discard the copied pixels");
    if (stereo) assert.equal(await page.evaluate(() => window.ended), true);
    assert.equal(await page.locator("dialog.far,dialog.site-model").count(), 0);
    assert.equal(await control("layer:" + id).count(), 0);
    assert.match(await panel.textContent(), status === 403 ? /declined access/i : /no longer available/i);
    assert.equal(await page.locator("body[data-demo]").count(), 0);
    assert.match(await page.getAttribute("#project-workspace", "title"), /@river$/);
    await openAtlasViewer(page, panel, field);
    assert.equal(await menu.locator('option[value="' + id + '"]').count(), 0);
    assert.equal((await page.locator("dialog[open]").textContent()).includes(credit), false);
    assert.equal(reads(), before, "Reopening the viewer must not repeat the refused lookup");
  });
}

for (const field of [true, false]) {
  test("an unselected HLS refusal keeps " + (field ? "Field AR" : "Site model") + " on relief", async (t) => {
    const { page, panel, control, pending, release } = await liveAtlasLayer(t, "hls", { status: 403 });
    await pending();
    const menu = await openAtlasViewer(page, panel, field);
    const relief = field ? "hillshade" : "relief";
    const option = menu.locator('option[value="hls"]');
    assert.equal(await option.count(), 1);
    await menu.selectOption(relief);
    release.resolve();
    await control("cancel").waitFor({ state: "detached" });
    assert.equal(await menu.inputValue(), relief);
    assert.equal(await option.count(), 0);
    assert.doesNotMatch(await page.textContent("dialog[open]"), /Atlas · Greenness/);
  });
}

test("an Atlas refusal keeps a private Site model scene open and drops the old study choice", async (t) => {
  const { page, panel, control, pending, release } = await liveAtlasLayer(t, "hls", { status: 403 });
  await pending();
  await panel.locator('[data-do="model"]').click();
  await page.selectOption("#sm-layer", "hls");
  await page.locator(".sm-caption").filter({ hasText: "Atlas · Greenness" }).waitFor();
  await page.click('.site-model [data-site="capture"]');
  await page.locator(".site-model input[type=file]").setInputFiles({
    name: "synthetic.lfgauss", mimeType: "application/octet-stream", buffer: gaussianFixture(),
  });
  const caption = page.locator(".sm-caption").filter({ hasText: "Gaussian scene" });
  await caption.waitFor();
  release.resolve();
  await control("cancel").waitFor({ state: "detached" });
  assert.equal(await caption.isVisible(), true);
  await page.click('.site-model [data-site="study"]');
  assert.equal(await page.locator('#sm-layer option[value="hls"]').count(), 0);
  assert.doesNotMatch(await page.textContent(".site-model"), /Atlas · Greenness/);
  await page.click('.site-model [data-site="capture"]');
  await caption.waitFor();
});

test("a hidden HLS refusal removes the cached 2D and 3D layer before Atlas returns", async (t) => {
  const { page, panel, pending, capture, green, release, reads } = await liveAtlasLayer(t, "hls", { status: 403 });
  const response = page.waitForResponse(/\/crops\/scenes\//);
  await pending();
  assert.ok((await green(false)) > 0.5);
  await page.click("#view-terrain");
  await page.selectOption("#terrain-surface", "relief");
  assert.ok((await green(true)) > 0.5);
  assert.deepEqual(await capture(), [true, true]);
  await page.click("#atlas-info-tab");
  await panel.waitFor({ state: "hidden" });
  release.resolve();
  assert.equal((await response).status(), 403);
  assert.ok((await green(true)) < 0.05);
  const before = reads();
  await page.click("#atlas-landscape-tab");
  await panel.getByRole("alert").filter({ hasText: /declined access/i }).waitFor();
  assert.doesNotMatch(await page.textContent("#atlas-caption"), /Greenness|NDVI/);
  assert.deepEqual(await capture(), [false, false]);
  assert.ok((await green(true)) < 0.05, "The capture must exclude the refused live HLS layer");
  await page.click("#view-map");
  assert.ok((await green(false)) < 0.05, "The cached map must exclude the refused live HLS layer");
  assert.equal(reads(), before);
});

for (const id of ["hls", "opera", "nlcd"]) {
  test("a cached return discards live " + id + " and its unfinished refresh before the account check", async (t) => {
    const packaged = id === "opera";
    const { page, control, pending, capture, green, release, reads } = await liveAtlasLayer(t, id, { packaged });
    await pending();
    await page.click("#view-terrain");
    await page.selectOption("#terrain-surface", "relief");
    if (id === "hls") assert.ok((await green(true)) > 0.5);
    assert.deepEqual(await capture(), [true, true]);
    assert.equal(await control("layer:" + id).count(), 1);
    if (id === "opera") await page.click("#atlas-info-tab");
    await page.route("**/api/v1/me", (route) => route.fulfill({ status: 503 }));
    const account = page.waitForResponse("**/api/v1/me");
    const before = reads();
    const hidden = await page.evaluate((id) => {
      dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      const stale = document.querySelectorAll('[data-atlas="layer:' + id + '"], [data-atlas="cancel"]').length;
      dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      return stale;
    }, id);
    release.resolve();
    assert.equal((await account).status(), 503);
    assert.equal(hidden, 0, "Neither the live layer nor the request can survive pagehide");
    if (id === "opera") await page.click("#atlas-landscape-tab");
    await page.locator("#terrain-3d:not([data-preview-only])").waitFor();
    assert.deepEqual(await capture(), [false, false]);
    assert.equal(await control("layer:" + id).count(), 0);
    assert.doesNotMatch(await page.textContent("#atlas-caption"), /Greenness|NDVI|Radar water|Land cover/);
    if (id === "hls") assert.ok((await green(true)) < 0.05);
    await page.click("#view-map");
    if (id === "hls") assert.ok((await green(false)) < 0.05);
    if (packaged) {
      assert.match(await page.getAttribute('#map [data-layer="aerial"] image', "href"), /transou-aerial/);
      assert.equal(await control("layer:nwi").count(), 1, "Packaged wetlands remain available");
    }
    assert.equal(reads(), before, "A late response cannot start another lookup");
  });
}

async function regrade(page, undo = false) {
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
  const revert = tools.locator("[data-edit=undo-grade]");
  await revert.waitFor();
  assert.match(await page.textContent("#map-mode-label"), /Proposed grade/);
  if (undo) {
    await revert.click();
    assert.doesNotMatch(await page.textContent("#map-mode-label"), /Proposed grade/);
  }
  await page.click("#atlas-landscape-tab");
}

for (const status of [403, 410]) {
  test("HLS " + status + " invalidates the prior live layer after " + (status === 403 ? "grading" : "grade undo"), async (t) => {
    const { page, control, panel, pending, capture, green, release, reads } = await liveAtlasLayer(t, "hls", { status });
    await pending();
    await regrade(page, status === 410);
    assert.ok((await green(false)) > 0.5);
    await page.click("#view-terrain");
    await page.selectOption("#terrain-surface", "relief");
    assert.ok((await green(true)) > 0.5);
    assert.deepEqual(await capture(), [true, true]);
    const before = reads();
    const response = page.waitForResponse(/\/crops\/scenes\//);
    release.resolve();
    assert.equal((await response).status(), status);
    assert.ok((await green(true)) < 0.05, "The refused layer must leave the active terrain");
    assert.deepEqual(await capture(), [false, false]);
    assert.equal(await control("layer:hls").count(), 0);
    assert.equal(await control("cancel").count(), 0);
    assert.match(await panel.innerText(), status === 403 ? /declined access/i : /no longer available/i);
    assert.doesNotMatch(await page.textContent("#atlas-caption"), /Greenness|NDVI/);
    await page.click("#view-map");
    assert.ok((await green(false)) < 0.05);
    assert.equal(reads(), before);
  });
}

test("an earlier successful land-cover refresh cannot replace the new grade's map", async (t) => {
  const { page, control, pending, release } = await liveAtlasLayer(t, "nlcd");
  await control("nlcdYear").selectOption("2022");
  await pending();
  await regrade(page);
  const response = page.waitForResponse(/\/crops\/nlcd\/2022/);
  release.resolve();
  assert.equal((await response).status(), 200);
  await control("cancel").waitFor({ state: "detached" });
  assert.match(await page.textContent("#atlas-caption"), /2023/);
  assert.doesNotMatch(await page.textContent("#atlas-caption"), /2022/);
});

for (const { view, source, terrain, undo } of [
  { view: "the packaged map", source: "nlcd" },
  { view: "packaged 3D", source: "hls", terrain: true },
  { view: "3D after grade undo", source: "hls", terrain: true, undo: true },
]) {
  test(source.toUpperCase() + " 401 clears HLS from " + view + " before sign-in reload completes", async (t) => {
    const { page, control, pending, capture, green, release, reads } = await liveAtlasLayer(t, "hls", {
      status: 401, packaged: !undo,
    });
    // Expiry also removes live imagery displayed over another source's pending request.
    if (source !== "hls") await control("id").selectOption(source);
    await pending(source);
    if (source !== "hls") await control("id").selectOption("hls");
    if (undo) await regrade(page, true);
    assert.ok((await green(false)) > 0.5);
    if (terrain) {
      await page.click("#view-terrain");
      await page.selectOption("#terrain-surface", "relief");
      assert.ok((await green(true)) > 0.5);
      assert.deepEqual(await capture(), [true, true]);
    }
    // Inspect the outgoing document and interrupt the actual sign-in
    // navigation. The previous view must be safe even if reload fails.
    await page.evaluate(() => {
      addEventListener("beforeunload", () => {
        window.atlasAtExpiry = {
          caption: document.querySelector("#atlas-caption").textContent,
          stale: !!document.querySelector('[data-atlas="layer:hls"], [data-atlas="cancel"], [data-atlas="load:hls"]'),
        };
      }, { once: true });
    });
    const before = reads();
    await page.route(page.url(), (route) =>
      route.request().isNavigationRequest() ? route.abort("aborted") : route.fallback(),
    );
    const reload = page.waitForEvent("requestfailed", { predicate: (r) => r.isNavigationRequest() });
    const response = page.waitForResponse(source === "nlcd" ? /\/crops\/nlcd\// : /\/crops\/scenes\//);
    release.resolve();
    const [denied] = await Promise.all([response, reload]);
    assert.equal(denied.status(), 401);
    const prior = await page.evaluate(() => window.atlasAtExpiry);
    const pixels = await green(terrain);
    assert.ok(pixels < 0.05, "Navigation cancelled with " + Math.round(100 * pixels) + "% live HLS pixels");
    assert.equal(prior.stale, false);
    assert.doesNotMatch(prior.caption, /Greenness|NDVI/);
    assert.equal(await control("layer:hls").count(), 0);
    assert.equal(await control("cancel").count(), 0);
    assert.equal(await control("load:hls").count(), 0);
    if (terrain) assert.deepEqual(await capture(), [false, false]);
    const base = page.locator('#map [data-layer="aerial"] image');
    if (undo) {
      assert.equal(await base.count(), 0);
      assert.doesNotMatch(await page.textContent("#terrain-quality"), /National Agriculture Imagery Program/);
    } else assert.match(await base.getAttribute("href"), /transou-aerial/);
    assert.equal(reads(), before);
  });
}
