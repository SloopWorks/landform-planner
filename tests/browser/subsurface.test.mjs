import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const source = new URL(process.env.LANDFORM_URL || "../../index.html", import.meta.url);
source.hash = "subsurface";
let browser;
before(async () => {
  browser = await chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-accelerated-2d-canvas"],
  });
});
after(async () => browser?.close());

async function study(t, mobile = false) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    hasTouch: mobile,
  });
  page.setDefaultTimeout(19000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(source.href);
  await page.locator("#ls-save:enabled").waitFor();
  await page.locator('[data-choose="ss-component"]').waitFor();
  const act = (k) => page.locator('[data-do="ss-' + k + '"]')[mobile ? "tap" : "click"]();
  const field = (k) => page.locator('[data-choose="ss-' + k + '"]');
  const set = (k, value) =>
    field(k).evaluate((el, val) => {
      el.value = String(val);
      for (const type of ["input", "change"]) el.dispatchEvent(new Event(type, { bubbles: true }));
    }, value);
  const getJSON = async (k) => {
    const [download] = await Promise.all([page.waitForEvent("download"), act(k)]);
    return JSON.parse(await readFile(await download.path(), "utf8"));
  };
  return { page, act, field, set, getJSON };
}
const jsonFile = (name, data) => ({
  name,
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(data)),
});
test("profile alternatives, horizontal intersections and arbitrary cut endpoints follow the active study", async (t) => {
  const { page, act, field, set, getJSON } = await study(t);
  const badge = page.locator("#ss-probe");
  await set("depth", 135);
  assert.match(await badge.textContent(), /Clifford.*Clay loam/i);
  await field("component").selectOption({ index: 1 });
  assert.match(
    await page.locator(".ss-result").textContent(),
    /Westfield[\s\S]*Weathered bedrock[\s\S]*0\.03/,
  );
  assert.match(await badge.textContent(), /Clifford/);
  await act("mode:level");
  await set("level", 5000);
  assert.match(await badge.textContent(), /outside/);
  await act("snap");
  assert.match(await badge.textContent(), /135 cm/);
  await field("layer").selectOption("ksat");
  await act("mode:surface");
  const original = (await getJSON("data")).section;
  await act("draw");
  const map = page.locator("#map");
  await map.waitFor();
  for (const xy of [
    [1620, 1100],
    [2450, 1470],
  ]) {
    const [x, y] = await map.evaluate((el, xy) => {
      const p = new DOMPoint(...xy).matrixTransform(el.getScreenCTM());
      return [p.x, p.y];
    }, xy);
    await page.mouse.click(x, y);
  }
  await page.locator('#terrain-3d[data-subsurface="surface"]').waitFor();
  const graph = page.locator("#ss-section");
  await graph.click({ position: { x: 150, y: 139 } });
  const data = await getJSON("data");
  assert.equal(data.units.length, 12);
  assert.notDeepEqual(data.section, original);
  assert.equal(data.layer, "ksat");
  assert.notEqual(data.selectedDepthCm, 135);
  assert.equal(data.selectedDepthCm, Number(await field("depth").inputValue()));
  await page.locator('[data-do="mode:land"]').click();
  await page.locator('[data-do="mode:geology"]').click();
  await page.locator('[data-choose="place"]').selectOption("center");
  await page.locator('[data-do="mode:subsurface:probe"]').click();
  const centered = await getJSON("data");
  assert.notDeepEqual(centered.section, data.section);
  assert.equal(centered.selectedDepthCm, data.selectedDepthCm);
  assert.equal(centered.layer, "texture");
  assert.doesNotMatch(await page.locator(".ss").textContent(), /Probe is off the section/);
});
test("mobile storm controls update the cutaway and the selected column together", async (t) => {
  const { page, act, field, set, getJSON } = await study(t, true);
  await act("tab:water");
  assert.equal(await field("layer").inputValue(), "storage");
  await set("water-rain", 2.5);
  await field("water-moisture").selectOption("wet");
  await set("water-time", 35);
  await set("depth", 65);
  await field("water-paused").check();
  assert.match(await page.locator(".sw-inspect").textContent(), /At 65 cm.*saturated/);
  const { scenario } = await getJSON("data");
  assert.equal(scenario.rainIn, 2.5);
  assert.equal(scenario.elapsedMinutes, 35);
  assert.equal(scenario.paused, true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await act("tab:soil");
  assert.equal(await field("layer").inputValue(), "texture");
});

async function addLog(page) {
  for (const [key, value] of Object.entries({
    bottomCm: "70",
    material: "Red <b>clay</b>",
    date: "2024-01-15",
    source: "Test hole 1",
    waterCm: "54",
  }))
    await page.locator('#ss-log-form [name="' + key + '"]').fill(value);
  await page.locator('[data-choose="ss-layer"]').selectOption("clayPct");
  assert.equal(await page.locator('#ss-log-form [name="source"]').inputValue(), "Test hole 1");
  await page.locator("#ss-log-form button[type=submit]").click();
  assert.equal(await page.locator(".ss-log").count(), 1);
  assert.equal(await page.locator(".ss-log b").count(), 0);
}
test("manual logs, undo, export and a triangular set of imported contacts retain provenance", async (t) => {
  const { page, act, field, getJSON } = await study(t);
  await act("tab:records");
  await addLog(page);
  const saved = await getJSON("export");
  assert.equal(saved.logs[0].waterCm, 54);
  await act("remove:0");
  assert.equal(await page.locator(".ss-log").count(), 0);
  await act("undo");
  assert.equal(await page.locator(".ss-log").count(), 1);
  const logs = await page.evaluate(({ lon, lat }) => {
    const project = window.LandformIO.transform({ dataset: window.LandformTransou });
    const [x, y] = project.toLocal(lon, lat);
    return [
      [x - 16, y - 10],
      [x + 16, y - 10],
      [x, y + 17],
    ].map((xy) => {
      const [lon, lat] = project.toGeo(...xy);
      return {
        lon,
        lat,
        topCm: 120,
        bottomCm: 190,
        date: "2025-01-08",
        material: "Weathered rock",
        source: "Test log",
        contact: "weathered",
      };
    });
  }, saved.logs[0]);
  await page
    .locator("#ss-log-file")
    .setInputFiles(jsonFile("holes.json", { logs: [...saved.logs, ...logs] }));
  await page.locator(".ss-log").nth(3).waitFor();
  await field("layer").selectOption("weathered");
  assert.match(await page.locator("#ss-probe").textContent(), /120 cm/);
  assert.match(await page.locator(".ss-model").textContent(), /3 contact sites/);
  assert.equal((await getJSON("export")).logs.length, 4);
  // The Transou address and rectangle center are different locations.
  await page.locator('[data-choose="place"]').selectOption("center");
  assert.match(await page.locator("#ss-probe").textContent(), /Estimated contactUnknown/);
  await page.locator('[data-choose="place"]').selectOption("address");
  assert.match(await page.locator("#ss-probe").textContent(), /120 cm/);
});
test("AI log preview stays out of the study until the evidence and individual rows are checked", async (t) => {
  const { page, act, getJSON } = await study(t);
  await act("tab:records");
  await page.locator('[data-section="ss-transcript"] summary').first().click();
  const { jobId } = await getJSON("ai-job");
  assert.ok(jobId);
  const draft = {
    version: 1,
    kind: "landform-field-draft",
    jobId,
    source: "Example boring",
    observed: "2024-05-07",
    unit: "ft",
    intervals: [
      {
        from: 0,
        to: 1.5,
        material: "Sandy loam",
        page: 1,
        evidence: "0–1.5 ft Sandy loam",
        water: null,
        contact: null,
      },
      { from: 1.5, to: 3, material: "Clay", page: 1, evidence: "1.5–3 ft Clay", water: null, contact: null },
    ],
    omissions: null,
  };
  await page.locator("#ss-ai-file").setInputFiles(jsonFile("draft.json", draft));
  await act("ai-accept");
  assert.match(await page.locator("#ss-ai-message").textContent(), /Check the location/);
  assert.equal((await getJSON("data")).logs.length, 0);
  await page.locator('[data-ss-row="0"]').check();
  await page.locator("[data-ss-confirm]").check();
  await act("ai-accept");
  assert.equal(await page.locator(".ss-log").count(), 1);
  const { logs } = await getJSON("export");
  assert.equal(logs[0].review.kind, "ai-reviewed");
  assert.equal(logs[0].bottomCm, 45.72);
  assert.equal(logs[0].review.evidence, draft.intervals[0].evidence);
});

if (source.protocol.startsWith("http"))
  test("an offline save preserves the slice, local log and optional historical USGS search without network access", async (t) => {
    const { page, act, set, field } = await study(t);
    await set("depth", 135);
    await field("layer").selectOption("clayPct");
    await act("tab:records");
    await addLog(page);
    if (process.env.LANDFORM_LIVE_WELLS) {
      await act("wells");
      await page.locator("#ss-wells a").first().waitFor({ state: "attached" });
      assert.match(await page.locator("#ss-wells").textContent(), /1948/);
    }
    const dir = await mkdtemp(join(tmpdir(), "landform-section-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "section.html");
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 60000 }),
      page.locator("#ls-save").click(),
    ]);
    await download.saveAs(file);
    const offline = await browser.newPage();
    t.after(() => offline.close());
    const network = [];
    offline.on("request", (r) => {
      if (/^https?:/.test(r.url())) network.push(r.url().slice(0, 60));
    });
    await offline.context().setOffline(true);
    await offline.goto(pathToFileURL(file).href);
    await offline.locator(".ss-log").waitFor({ timeout: 15000 });
    assert.equal(await offline.locator('[data-choose="ss-depth"]').inputValue(), "135");
    assert.equal(await offline.locator('[data-choose="ss-layer"]').inputValue(), "clayPct");
    if (process.env.LANDFORM_LIVE_WELLS)
      assert.match(await offline.locator("#ss-wells").textContent(), /1948/);
    assert.deepEqual(network, []);
  });
