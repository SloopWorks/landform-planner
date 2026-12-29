import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { writeArrayBuffer } from "geotiff";
import { gridCell, monthLengths } from "../../shared/evidence/climate.ts";
import { hlsHeaders, hlsProof } from "../../shared/evidence/hls-grid.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const origin = "https://planner.test";

function annualMap(url, year) {
  const [west, south, east, north] = url.searchParams.get("bbox").split(",").map(Number);
  const classes = new Uint8Array(16).map((_, i) => ((i + year) % 4 === 0 ? 41 : 81));
  const data = writeArrayBuffer(classes, {
    width: 4,
    height: 4,
    BitsPerSample: [8],
    SampleFormat: [1],
    SamplesPerPixel: 1,
    PhotometricInterpretation: 1,
    ModelPixelScale: [(east - west) / 4, (north - south) / 4, 0],
    ModelTiepoint: [0, 0, 0, west, north, 0],
    GTRasterTypeGeoKey: 1,
    GTModelTypeGeoKey: 2,
    GeographicTypeGeoKey: 4326,
  });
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pending = Promise.withResolvers(),
    requests = [],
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
  await page.route("**/*", async (route) => {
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
      return route.fulfill({ json: watershed(part) });
    }
    const scenes = /^api\/atlas\/crops\/scenes\/(\d{4})$/.exec(file);
    if (scenes) {
      hlsReads++;
      if (refused) return route.fulfill({ status: 403 });
      const year = scenes[1];
      return route.fulfill({
        json: [{ id: "HLS.S30.T17SNA." + year + "001T000000.v2.0", date: year + "-01-01", cloud: 0 }],
      });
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
  const area = async () => {
    const report = panel.locator(".pa-comparison");
    const full = await report.innerText();
    await act("inspect-center");
    await act("around");
    await act("apply-area");
    assert.match(await panel.locator(".pa-area-status").innerText(), /Fixed area/);
    const part = /(\d+) of (\d+) selected samples/.exec(await report.innerText());
    assert.ok(part && Number(part[1]) > 0 && Number(part[2]) < 320);
    await act("outline");
    assert.equal(await report.innerText(), full);
  };
  const compare = async () => {
    assert.match(await caption.innerText(), /2023\s*\/\s*2025/);
    assert.equal(await control("pin").locator("option:checked").innerText(), "2023");
    assert.equal(await output.innerText(), "2025");
    const text = await panel.locator(".pa-time").innerText();
    assert.match(text, /320 of 320.*changed class/);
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
  await area();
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
  const reopened = await browser.newPage({ offline: true });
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

  // A refusal from the imagery provider removes the live view, while the
  // existing planner account and other providers remain usable.
  await act("lens:field");
  await choose("id", "hls");
  refused = true;
  await refresh("hls");
  assert.match(await panel.innerText(), /declined access/i);
  assert.doesNotMatch(await panel.innerText(), /Fmask 0|\+0\.500 NDVI/);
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
