import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { writeArrayBuffer } from "geotiff";
import { decodeStudy } from "../../landscape/offline-codec.ts";
import { visionJob } from "../../landscape/vision-contract.ts";
import { makeArea, makeFrame } from "../../live-terrain.mjs";

const origin = "https://sentinel.test";
const newer = "2026-06-02", older = "2025-12-31";
let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-accelerated-2d-canvas"] });
});
after(() => browser?.close());

// A broad, shallow synthetic outline puts the two central overview samples
// at +/-10.6 m. Both miss the 20 m cloud stripe centered on the probe.
const { toGeographic } = makeArea({ lat: 8.4, lon: -80.35 });
const centerX = 571200, centerY = 928200;
const point = (x, y) => toGeographic(centerX + x, centerY + y);
const [lon, lat] = point(0, 0);
const input = { name: "Strip field", lat, lon, boundary: [[
  point(-7000, -450), point(7000, -450), point(7000, 450), point(-7000, 450),
]] };
const frame = makeFrame(makeArea(input), 15);

function raster(width, height, west, north, step, bands, data) {
  return Buffer.from(writeArrayBuffer(data, {
    width, height, BitsPerSample: Array(bands).fill(8), SampleFormat: Array(bands).fill(1),
    SamplesPerPixel: bands, PhotometricInterpretation: bands === 1 ? 1 : 2,
    GTRasterTypeGeoKey: 1, GTModelTypeGeoKey: 1, ProjectedCSTypeGeoKey: frame.epsg,
    ModelTiepoint: [0, 0, 0, west, north, 0], ModelPixelScale: [step, step, 0],
  }));
}

function sceneRecord(date) {
  const id = "S2A_17PNK_" + date.replaceAll("-", "") + "_0_L2A";
  const path = "17/P/NK/" + date.slice(0, 4) + "/" + Number(date.slice(5, 7)) + "/" + id;
  const base = "s3://sentinel-cogs/sentinel-s2-l2a-cogs/" + path;
  const feature = {
    id, collection: "sentinel-2-l2a", properties: { datetime: date + "T16:00:00Z", "proj:epsg": frame.epsg },
    assets: { visual: { href: base + "/TCI.tif" }, scl: { href: base + "/SCL.tif" } },
  };
  return { feature, path };
}

function scene(date, scenario, previous) {
  const mask = Uint8Array.from({ length: 221 * 12 }, (_, i) => {
    const x = (i % 221 - 110) * 20;
    if (scenario === "capped" || (scenario === "cloudy" && Math.abs(x) < 1600)) return 9;
    if (scenario === "two-gaps") return date === previous ? (x < -200 ? 6 : 3) : (x > 200 ? 5 : 9);
    if (scenario === "unused") return date === previous ? 6 : x === 0 ? 9 : 5;
    // The west edge pins the older day, beyond the eventual zoom window.
    // Its only clear sample near the probe is the stripe the overview missed.
    const water = x === 0 || x < -1700 || (scenario === "outage" && x === 60);
    if (date === previous) return water ? 6 : 9;
    return water ? 9 : 5;
  });
  const color = date === previous ? [10, 20, 250] : [250, 20, 10];
  return { ...sceneRecord(date),
    scl: raster(221, 12, centerX - 2210, centerY + 120, 20, 1, mask),
    tci: raster(442, 24, centerX - 2210, centerY + 120, 10, 3,
      Uint8Array.from({ length: 442 * 24 * 3 }, (_, i) => color[i % 3])),
  };
}

function range(route, bytes) {
  const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range);
  const last = Math.min(+end, bytes.length - 1);
  return route.fulfill({ status: 206, contentType: "image/tiff", body: bytes.subarray(+start, last + 1),
    headers: { "Content-Range": "bytes " + start + "-" + last + "/" + bytes.length } });
}

async function openStudy(t, scenario, width = 1280, previous = older, study = input) {
  const page = await browser.newPage({ viewport: { width, height: 820 }, offline: true, serviceWorkers: "block" });
  const errors = [], reads = [], unavailable = new Set();
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  const dates = scenario === "capped"
    ? Array.from({ length: 12 }, (_, i) => "2026-05-" + (10 + i)) : [newer, previous];
  const scenes = Array.isArray(scenario) ? scenario : dates.map(date => scene(date, scenario, previous));
  const dem = raster(frame.columns, frame.rows, frame.west, frame.north, frame.spacing, 1,
    new Uint8Array(frame.columns * frame.rows).fill(105));
  await page.addInitScript(input => {
    localStorage.setItem("landform-last-atlas-view:river", JSON.stringify({ kind: "live", input }));
    localStorage.setItem("landform-atlas-layers", JSON.stringify({
      aerial: true, terrainSurface: "aerial", transects: false, keylines: false,
      guides: false, graded: false, contours: false, boundary: false,
    }));
  }, study);
  await page.context().route(/^https?:/, route => {
    const url = new URL(route.request().url());
    const file = url.pathname.slice(1) || "index.html";
    if (url.origin === origin) {
      if (file === "api/v1/me") return route.fulfill({
        json: { access: "full", user: { id: "river", name: "River", handle: "river", units: "imperial" } },
      });
      if (file === "feedback/releases") return route.fulfill({ status: 503, json: {} });
      if (file === "api/remote/gem") return range(route, dem);
      if (file === "api/remote/earth") {
        reads.push("catalog");
        return route.fulfill({ json: { features: scenes.map(s => s.feature), numberMatched: scenario === "capped" ? 47 : scenes.length } });
      }
      for (const s of scenes) {
        for (const kind of ["SCL", "TCI"]) {
          if (file === "api/global/sentinel/" + s.path + "/" + kind + ".tif") {
            reads.push(s.feature.properties.datetime.slice(0, 10) + " " + kind);
            if (unavailable.has(reads.at(-1))) return route.fulfill({ status: 503 });
            return range(route, kind === "SCL" ? s.scl : s.tci);
          }
        }
      }
      if (/^api\/(?:remote\/(?:planet|soilgrids|hihydro)|soils\/|geology\/|cover\/)/.test(file))
        return route.fulfill({ status: 404 });
      if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file))
        return route.fulfill({ path: fileURLToPath(new URL("../../dist/" + file, import.meta.url)) });
    }
    errors.push(url.pathname);
    return route.abort();
  });
  await page.goto(origin);
  await page.waitForFunction(() => document.querySelector("#site-title").textContent === "Strip field" &&
    !document.querySelector("#map-mode-label").textContent.includes("Imagery loading"));
  await page.click("#atlas-info-tab");
  return { page, reads, unavailable };
}

async function readableScale(page) {
  const result = await page.locator("#live-scale").evaluate(scale => {
    const [zero, distance] = [...scale.children].map(span => span.getBoundingClientRect());
    const bar = scale.getBoundingClientRect();
    const credit = document.querySelector("#map-credit").getBoundingClientRect();
    return {
      separated: distance.left > zero.right,
      visible: distance.bottom <= bar.bottom && distance.right <= bar.right + 1,
      aboveCredit: !credit.height || distance.bottom <= credit.top || distance.right <= credit.left,
    };
  });
  assert.deepEqual(result, { separated:true, visible:true, aboveCredit:true });
}

async function capture(page, name) {
  if (process.env.LANDFORM_GEOGRAPHY_SHOTS)
    await page.screenshot({ path: join(process.env.LANDFORM_GEOGRAPHY_SHOTS, "sentinel-" + name + ".png") });
}

async function zoom(page, mode, count, status = "ready") {
  await page.locator("#zoom-in").evaluate((button, n) => {
    for (let i = 0; i < n; i++) button.click();
  }, count);
  if (mode === "Map")
    await page.locator('#map [data-aerial-detail][aria-busy="false"]').waitFor({ state: "attached" });
  else
    await page.waitForFunction(expected => {
      const data = document.querySelector("#terrain-3d").dataset;
      return data.lodImageWidth > 0 && data.lodStatus === expected;
    }, status);
}

// Read the composited screen, including any overview leaking through a gap.
async function centerColor(page, mode) {
  const surface = page.locator(mode === "Map" ? "#map" : "#terrain-3d");
  if (mode === "Map")
    await surface.locator('[data-layer="aerial"] image').evaluateAll(images => Promise.all(images.map(image => image.decode())));
  else
    await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
  const { x, y, width, height } = await surface.boundingBox();
  const png = await page.screenshot({ clip: { x: Math.floor(x + width / 2), y: Math.floor(y + height / 2), width: 1, height: 1 } });
  return page.evaluate(async data => {
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(image, 0, 0);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    if (r > 2 * Math.max(b, g)) return "newer";
    if (b > 2 * Math.max(r, g)) return "older";
    if (g > r && g > b && g > 130) return "terrain";
    return [r, g, b];
  }, png.toString("base64"));
}

test("a native Sentinel preview labels the fallback before any zoom or change of priority", async t => {
  const small = { ...input, boundary: [[point(-300,-80), point(300,-80), point(300,80), point(-300,80)]] };
  const { page, reads } = await openStudy(t, "mixed", 1280, older, small);
  const start = reads.length;
  await page.click("#imagery-center");
  const probe = page.locator("#satellite-probe");
  assert.match(await probe.textContent(), /2025-12-31.*Water.*Fallback.*10 m delivered/);
  await page.click(".atlas-legend > summary");
  const key = page.locator('#map-legend [data-key="aerial"]');
  await key.waitFor();
  assert.match(await key.textContent(), /Gaps in preferred coverage/);
  await page.click(".atlas-legend > summary");
  await page.click("#imagery-original");
  assert.match(await probe.textContent(), /Overview pixel.*2025-12-31.*Water.*Fallback.*10 m delivered/);
  assert.equal(reads.length, start);
});

for (const mode of ["Map", "3D"]) {
  test(mode + " keeps the newest matching gap explanation through zoom", async t => {
    const pair = [scene(newer, "two-gaps", older), scene(older, "two-gaps", older)];
    const { page } = await openStudy(t, mode === "Map" ? pair : pair.reverse());
    if (mode === "3D") {
      await page.selectOption("#imagery-priority", "recent");
      await page.click("#view-terrain");
      await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
    }
    await page.click("#imagery-center");
    const probe = page.locator("#satellite-probe");
    const before = await probe.textContent();
    assert.match(before, /No clear sample · 2026-06-02 UTC · Cloud · S2A_17PNK_20260602/);
    await zoom(page, mode, mode === "Map" ? 7 : 11);
    assert.equal(await probe.textContent(), before);
    assert.equal(await centerColor(page, mode), "terrain");
    await page.selectOption("#satellite-date", older);
    assert.match(await probe.textContent(), /No clear sample · 2025-12-31 UTC · Cloud shadow · S2A_17PNK_20251231/);
  });

  test(mode + " shows a finer Sentinel cloud on one UTC day and older clear water in the original", async t => {
    const { page, reads } = await openStudy(t, "mixed");
    const start = reads.length;
    await page.selectOption("#satellite-date", newer);
    if (mode === "3D") {
      await page.click("#view-terrain");
      await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
    }
    await page.click("#imagery-center");
    const probe = page.locator("#satellite-probe");
    assert.match(await probe.textContent(), /2026-06-02.*Non-vegetated/);
    assert.equal(reads.length, start);
    await zoom(page, mode, mode === "Map" ? 7 : 11);
    const gap = await centerColor(page, mode);
    assert.deepEqual(reads.slice(start), [newer + " SCL", newer + " TCI"]);
    assert.match(await probe.textContent(), /No clear sample.*2026-06-02.*Cloud.*S2A_17PNK_20260602/);
    assert.equal(gap, "terrain");
    assert.match(await page.textContent("#map-credit"), /Copernicus Sentinel data 2026/);
    assert.doesNotMatch(await page.textContent("#map-credit"), /2025/);

    await page.click("#imagery-original");
    assert.match(await probe.textContent(), /Overview pixel.*2026-06-02.*Non-vegetated/);
    assert.equal(await centerColor(page, mode), "newer");
    const restored = reads.length;
    const step = mode === "Map" ? 1 : 2;
    await zoom(page, mode, step);
    assert.equal(await centerColor(page, mode), "older");
    assert.match(await probe.textContent(), /2025-12-31.*Water.*S2A_17PNK_20251231.*Fallback.*10 m at source.*m delivered/);
    const delivered = Number((await probe.textContent()).match(/([\d.]+) m delivered/)[1]);
    assert.ok(delivered >= 10 && delivered < 10.1);
    assert.ok((await page.textContent("#imagery-zoom-evidence")).includes(
      "2025-12-31 UTC · " + delivered + " m delivered · Fallback"));
    assert.match(await page.textContent("#map-mode-label"), /\/px grid|Mixed detail/);
    const pins = [newer + " SCL", newer + " TCI", older + " SCL", older + " TCI"];
    assert.deepEqual(reads.slice(restored), pins);
    const surface = page.locator(mode === "Map" ? "#map" : "#terrain-3d");
    assert.match(await surface.evaluate(el => el.imageCredits.join(" ")), /Copernicus Sentinel data 2025, 2026/);
    assert.deepEqual(await surface.evaluate(el => el.imageContributors.map(c => c.date).sort()), [older, newer]);

    // The priority preview re-reads the competing pins independently.
    await page.selectOption("#imagery-priority", "recent");
    assert.equal(await centerColor(page, mode), "newer");
    await zoom(page, mode, step);
    assert.equal(await centerColor(page, mode), "older");
    assert.match(await probe.textContent(), /2025-12-31.*S2A_17PNK_20251231.*Water.*Fallback.*10 m at source.*m delivered/);
    assert.deepEqual(reads.slice(restored + pins.length).sort(), pins.toSorted());
  });
}

async function assertEmptyCrop(page) {
  assert.equal(await page.locator('#map [data-layer="aerial"] image[clip-path]').count(), 1);
  assert.equal(await page.locator("#map").evaluate(el => el.imageCredits), undefined);
  assert.equal(await page.locator("#map").evaluate(el => el.imageContributors), undefined);
  const painted = await page.locator("#map [data-aerial-detail]").evaluate(async element => {
    const image = new Image();
    image.src = element.getAttribute("href");
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(0, 0, image.width, image.height).data.some(Boolean);
  });
  assert.equal(painted, false);
}

test("a fully masked Sentinel window on a phone needs only the pinned classifications", async t => {
  const { page, reads } = await openStudy(t, "cloudy", 375);
  const start = reads.length;
  await page.selectOption("#satellite-date", newer);
  await page.click("#imagery-center");
  await zoom(page, "Map", 8);
  assert.deepEqual(reads.slice(start), [newer + " SCL"]);
  assert.match(await page.textContent("#satellite-probe"), /No clear sample.*2026-06-02.*Cloud/);
  await assertEmptyCrop(page);
  await page.click("#imagery-original");
  await zoom(page, "Map", 1);
  assert.deepEqual(reads.slice(start + 1), [newer + " SCL", older + " SCL"]);
  assert.match(await page.textContent("#satellite-probe"), /2026-06-02.*Cloud.*No clear sample/);
  assert.doesNotMatch(await page.textContent("#satellite-probe"), /Overview/);
  await assertEmptyCrop(page);
});

test("Why this image reports an all-cloud catalog cap without requesting any colour", async t => {
  const { page, reads } = await openStudy(t, "capped", 375);
  await page.click("#imagery-why summary");
  assert.match(await page.innerText("#imagery-evidence"), /370 days.*12 of 12.*limit.*More may exist.*No usable imagery/i);
  assert.equal(reads.length, 13);
  assert.ok(reads.slice(1).every(row => row.endsWith(" SCL")));
  assert.ok(await page.isDisabled("#layer-aerial"));
  await readableScale(page);
  await capture(page, "cap-375");
});

for (const mode of ["Map", "3D"]) {
  test(mode + " preserves newly detected clouds if only the pinned colour read fails", async t => {
    const { page, reads, unavailable } = await openStudy(t, "outage");
    const start = reads.length;
    await page.selectOption("#satellite-date", newer);
    if (mode === "3D") {
      await page.click("#view-terrain");
      await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
    }
    await page.click("#imagery-center");
    unavailable.add(newer + " TCI");
    await zoom(page, mode, mode === "Map" ? 7 : 11, "partial");
    assert.deepEqual(reads.slice(start), [newer + " SCL", newer + " TCI"]);
    assert.equal(await centerColor(page, mode), "terrain");
    assert.match(await page.textContent("#satellite-probe"), /No clear sample.*2026-06-02.*Cloud/);
    assert.match(await page.textContent("#imagery-notice"), /zoom detail was unavailable/i);
    await capture(page, "gap-" + mode.toLowerCase() + "-1280");
    await page.click("#imagery-original");
    await zoom(page, mode, 1, "partial");
    assert.equal(await centerColor(page, mode), "older");
    assert.match(await page.textContent("#satellite-probe"), /2025-12-31.*Water.*Fallback/);
    const message = await page.innerText("#imagery-notice");
    assert.match(message, /zoom detail was unavailable/i);
    assert.doesNotMatch(message, /imagery unavailable here/i);
    await capture(page, "recovery-" + mode.toLowerCase() + "-1280");
    const surface = page.locator(mode === "Map" ? "#map" : "#terrain-3d");
    assert.match(await surface.evaluate(el => el.imageCredits.join(" ")), /Copernicus Sentinel data 2025, 2026/);
  });
}

function grayScene(date = newer) {
  // A complete, opaque original is initially eligible for a project JPEG.
  // The ordinary narrow stripe fixtures already have gaps at their edges.
  const cols = Math.ceil((frame.east - frame.west) / 20);
  const rows = Math.ceil((frame.north - frame.south) / 20);
  const mask = new Uint8Array(cols * rows).fill(5);
  const classification = () => raster(cols, rows, frame.west, frame.north, 20, 1, mask);
  const observation = {
    ...sceneRecord(date),
    scl: classification(),
    tci: raster(cols * 2, rows * 2, frame.west, frame.north, 10, 3, new Uint8Array(cols * rows * 12).fill(120)),
  };
  function cloud(east = 0, radius = 1) {
    const middle = Math.floor((centerX + east - frame.west) / 20);
    for (let i = middle; i < mask.length; i += cols) mask.fill(9, i - radius, i + radius + 1);
    observation.scl = classification();
  }
  return { observation, cloud };
}

async function changingStudy(t) {
  const { observation, cloud } = grayScene();
  const { page, reads, unavailable } = await openStudy(t, [observation]);
  await page.click("#imagery-center");
  const probe = page.locator("#satellite-probe");
  assert.match(await probe.textContent(), /Overview pixel.*2026-06-02.*Non-vegetated/);
  assert.match(await page.textContent("#satellite-status"), /^100%/);
  async function correct() {
    cloud();
    const start = reads.length;
    await page.locator("#zoom-in").evaluate(button => { for (let i = 0; i < 7; i++) button.click(); });
    await page.waitForFunction(() => !document.querySelector('#satellite-date option[value="2026-06-02"]'));
    assert.ok(reads.slice(start).includes(newer + " SCL"));
  }
  return { page, reads, probe, observation, correct, cloud, unavailable };
}

async function projectDrawer(page) {
  const projects = new URL("/api/v1/projects", page.url()).href;
  const project = { id: crypto.randomUUID(), name: input.name, role: "owner", revision: 1, updatedAt: 1 };
  let saved;
  await page.route(projects, route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { projects: saved ? [project] : [] } });
    assert.equal(route.request().method(), "POST");
    saved = route.request().postDataJSON();
    return route.fulfill({ json: { project } });
  });
  await page.route(projects + "/" + project.id, route => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { project, snapshot: saved.snapshot, notes: saved.notes ?? "" } });
    assert.equal(route.request().method(), "PUT");
    saved = route.request().postDataJSON();
    project.revision++;
    return route.fulfill({ json: { project } });
  });
  await page.route(projects + "/" + project.id + "/room", route =>
    route.fulfill({ json: { annotations: [], participants: [], layers: [], role: "owner", revision: project.revision } }));
  async function newProject() {
    await page.click("#project-workspace");
    await page.click(".wp-drawer [data-wp=create]");
    return page.locator(".wp-drawer [name=finer]").count();
  }
  return { newProject, written: () => saved };
}

function jpegComments(src) {
  const bytes = Buffer.from(src.split(",")[1], "base64");
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  const comments = [];
  // Read complete JPEG header segments up to the first scan.
  for (let i = 2; bytes.readUInt16BE(i) !== 0xffda;) {
    const length = bytes.readUInt16BE(i + 2);
    assert.ok(length >= 2 && i + 2 + length <= bytes.length);
    if (bytes.readUInt16BE(i) === 0xfffe) comments.push(bytes.toString("latin1", i + 4, i + 2 + length));
    i += 2 + length;
  }
  return comments;
}

async function prepareReview(page, saved, years = "2026") {
  await page.click("#atlas-landscape-tab");
  await page.click('[data-do="mode:online"]');
  await page.click('[data-do="vision:prepare"]');
  await page.locator('[data-do="vision-job"]').waitFor();
  const description = await page.innerText(".ls-online");
  assert.match(description, /Sentinel-2 · overview/);
  assert.equal(description.includes("Saved pixels only. The native cloud mask is unavailable."), saved);
  const credit = "Contains modified Copernicus Sentinel data " + years;
  const preview = await page.locator(".ls-preview").getAttribute("src");
  assert.deepEqual({
    visible: description.match(/Contains modified Copernicus Sentinel data \d{4}(?:, \d{4})*/g) ?? [],
    comments: jpegComments(preview),
  }, { visible: [credit], comments: [credit] });
}

test("Sentinel review after first save and reopen uses only saved pixels without a new lookup", async t => {
  // A 20 m cloud 360 m east of center falls between two overview samples.
  // The blue day can be previewed but contributes nothing to the gray original.
  const original = grayScene();
  original.cloud(360, 0);
  const { page, reads, unavailable } = await openStudy(t, [original.observation, scene(older, "unused", older)]);
  const { newProject, written } = await projectDrawer(page);
  await page.selectOption("#satellite-date", older);
  assert.equal(await centerColor(page, "Map"), "older");
  unavailable.add(newer + " TCI");
  const start = reads.length;
  async function review(saved) {
    await prepareReview(page, saved);
    const [ground, cloud] = await page.locator(".ls-preview").evaluate(async image => {
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, -Math.floor(image.naturalHeight / 2));
      return [560, 360].map(x => [...ctx.getImageData(Math.floor(canvas.width * (.5 + x / 14000)), 0, 1, 1).data]);
    });
    assert.ok(ground.slice(0, 3).every(c => Math.abs(c - 120) < 3), "Review must use the gray original");
    assert.ok(cloud.slice(0, 3).every(c => Math.abs(c - (saved ? 120 : 0)) < 8), "Cloud sample " + cloud);
  }
  await review(false);
  assert.deepEqual([...new Set(reads.slice(start))], [newer + " SCL", newer + " TCI"]);
  const done = reads.length;
  await newProject();
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page.locator(".wp-drawer").getByText(/Project saved/).waitFor();
  const { snapshot: { grid }, scene: savedScene } = written();
  assert.equal(grid.aerialDate, newer);
  assert.deepEqual(grid.imageryContributions.map(c => c.date), [newer]);
  assert.ok(grid.aerial?.startsWith("data:image/jpeg;") && grid.aerial === savedScene.image);
  assert.equal(grid.satelliteOverview, undefined);
  assert.equal(grid.detailSource, undefined);
  assert.equal(await page.locator('#satellite-date option,.ls-preview,[data-do="vision-job"]').count(), 0);
  await page.click(".wp-drawer [data-wp=close]");
  await review(true);

  await page.click("#atlas-property-menu > summary");
  await page.click("#farm-button");
  await page.click("#project-workspace");
  await page.locator(".wp-drawer [data-wp=open]").first().click();
  await page.click(".wp-confirm [data-wp=confirm]");
  await page.locator(".wp-drawer").getByText(/Project opened/).waitFor();
  await page.click(".wp-drawer [data-wp=close]");
  assert.ok((await page.getAttribute('#map [data-layer="aerial"] image', "href")) === grid.aerial);
  await review(true);
  assert.equal(reads.length, done);
});

test("Sentinel review after first save credits each contributing year once in ascending order", async t => {
  const recent = grayScene(), middle = grayScene("2026-05-30"), first = grayScene(older);
  recent.cloud(360, 8);
  middle.cloud(360, 3);
  const { page } = await openStudy(t, [recent.observation, middle.observation, first.observation]);
  const { newProject, written } = await projectDrawer(page);
  await newProject();
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page.locator(".wp-drawer").getByText(/Project saved/).waitFor();
  const dates = written().snapshot.grid.imageryContributions.map(c => c.date);
  assert.deepEqual(dates.sort(), [older, "2026-05-30", newer]);
  await page.click(".wp-drawer [data-wp=close]");
  await prepareReview(page, true, "2025, 2026");
  const [download] = await Promise.all([page.waitForEvent("download"), page.click('[data-do="vision-job"]')]);
  const job = visionJob.parse(JSON.parse(await readFile(await download.path(), "utf8")));
  await download.delete();
  assert.ok(job.image === await page.locator(".ls-preview").getAttribute("src"), "Export must use the credited preview");
});

for (const mode of ["grade", "grade then undo", "grade with partial imagery"]) {
  test("Sentinel first save retires the pre-save review after " + mode, async t => {
    const { openImagery } = await import("../fixtures/imagery-browser.mjs");
    // The 2 m Ontario DEM supports grading. Padding the wider outline
    // takes the survey beyond the 1 km image without moving the brush.
    const partial = mode === "grade with partial imagery";
    const { page, requests } = await openImagery(t, browser, { region: "on", sideMeters: partial ? 900 : 320 });
    const { newProject, written } = await projectDrawer(page);
    const before = requests.length;
    await page.click("#atlas-edit-tab");
    await page.click("[data-tool=grade]");
    await page.fill("#edit-radius", "100");
    await page.fill("#edit-delta", "2");
    await page.click("[data-edit=draw]");
    const box = await page.locator("#map").boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x - 40, y);
    await page.mouse.down();
    await page.mouse.move(x + 40, y, { steps: 8 });
    await page.mouse.up();
    await page.click("#field-draw-bar [data-finish]");
    await page.click("[data-edit=apply-grade]");
    await page.locator("[data-edit=undo-grade]").waitFor();
    const undo = mode === "grade then undo";
    if (undo) await page.click("[data-edit=undo-grade]");

    // Grade closes the provider, but the original survey can still
    // validate an in-memory review until the first private save.
    await prepareReview(page, false);
    assert.equal(await newProject(), 0);
    const submit = page.locator(".wp-drawer [data-form=save] [type=submit]");
    await submit.click();
    await page.locator(".wp-drawer").getByText(/Project saved/).waitFor();
    const { snapshot, scene } = written();
    assert.equal(snapshot.gradeStrokes?.length ?? 0, undo ? 0 : 1);
    assert.equal(!!snapshot.grid.aerial, !partial);
    assert.ok(snapshot.grid.aerial === scene.image);
    assert.equal(await page.locator('.ls-preview,[data-do="vision-job"]').count(), 0);
    await page.click(".wp-drawer [data-wp=close]");
    await prepareReview(page, true);
    if (partial) {
      await page.click("#project-workspace");
      await page.click(".wp-drawer [data-wp=edit]");
      await submit.click();
      await page.locator(".wp-drawer").getByText(/Project updated/).waitFor();
      assert.equal(written().snapshot.grid.aerial, undefined);
      assert.equal(written().scene.image, undefined);
    }
    assert.equal(requests.length, before);
  });
}

for (const dropsDay of [true, false]) {
  test("a sharper Sentinel project keeps the credited days · " + (dropsDay ? "changed" : "same"), async t => {
    const recent = grayScene(), prior = grayScene(older);
    if (dropsDay) {
      // The overview samples column 814. All the finer grid centers miss
      // that column, so the older day would disappear from the JPEG.
      const width = 2 * Math.ceil((frame.east - frame.west) / 20);
      const height = 2 * Math.ceil((frame.north - frame.south) / 20);
      const colors = new Uint8Array(width * height * 3).fill(120);
      for (let x = 814; x < width * height; x += width) colors.fill(0, x * 3, x * 3 + 3);
      recent.observation.tci = raster(width, height, frame.west, frame.north, 10, 3, colors);
    } else recent.cloud(360, 8); // Different shares at the same two dates.
    const { page } = await openStudy(t, [recent.observation, prior.observation]);
    const { newProject, written } = await projectDrawer(page);
    assert.equal(await newProject(), 1);
    await page.check(".wp-drawer [name=finer]");
    await page.click(".wp-drawer [data-form=save] [type=submit]");
    const status = page.locator(".wp-drawer .wp-status");
    await status.filter({ hasText:/Project saved/ }).waitFor();
    const { snapshot: { grid }, scene } = written();
    assert.deepEqual(grid.imageryContributions.map(c => c.date).sort(), [older, newer]);
    assert.match(scene.terrainNote, /Contains modified Copernicus Sentinel data 2025, 2026/);
    assert.ok(grid.aerial && grid.aerial === scene.image);
    assert.match(await status.innerText(), dropsDay ? /Overview saved/ : /Finer image saved/);
    const width = await page.evaluate(async url => {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img.naturalWidth;
    }, grid.aerial);
    assert.equal(width, dropsDay ? 768 : 1024);
  });
}

for (const change of ["cloud", "color fill", "outage", "unchanged"]) {
  test("a sharper first project save rechecks native support without a preceding zoom · " + change, async t => {
    const { page, reads, cloud, observation, unavailable } = await changingStudy(t);
    const { newProject, written } = await projectDrawer(page);
    assert.equal(await newProject(), 1);
    await page.check(".wp-drawer [name=finer]");
    await page.fill(".wp-drawer [name=notes]", "Keep this note");
    if (change === "cloud") cloud();
    if (change === "color fill") {
      const cols = 2 * Math.ceil((frame.east - frame.west) / 20);
      const rows = 2 * Math.ceil((frame.north - frame.south) / 20);
      const colors = new Uint8Array(cols * rows * 3).fill(120);
      colors.fill(0, 3 * cols * 4, 3 * cols * 7);
      observation.tci = raster(cols, rows, frame.west, frame.north, 10, 3, colors);
    }
    if (change === "outage") unavailable.add(newer + " TCI");
    const start = reads.length;
    const save = page.locator(".wp-drawer [data-form=save] [type=submit]");
    await save.click();
    const status = page.locator(".wp-drawer .wp-status");
    await status.filter({ hasText:/Project saved|changed.*review/i }).waitFor();
    assert.ok(reads.slice(start).includes(newer + " SCL"));
    if (change === "outage" || change === "unchanged") {
      assert.match(await status.innerText(), change === "outage" ? /Overview saved/ : /Finer image saved/);
      assert.ok(written().snapshot.grid.aerial);
      assert.ok(written().scene.image);
      return;
    }
    assert.equal(!!written(), false);
    assert.match(await status.innerText(), /changed.*review/i);
    assert.equal(await page.locator('#satellite-date option[value="2026-06-02"]').count(), 0);
    if (change === "cloud") assert.equal(reads.slice(start).includes(newer + " TCI"), false);
    // Retry in place without re-entering notes or reselecting local drawings.
    assert.equal(await page.locator(".wp-drawer [name=finer]").count(), 0);
    assert.equal(await page.inputValue(".wp-drawer [name=notes]"), "Keep this note");
    assert.match(await page.innerText(".wp-drawer [data-save-imagery]"), /without the image, dates or coverage/);
    await save.click();
    await status.filter({hasText:/Project saved/}).waitFor();
    assert.equal(written().notes, "Keep this note");
    assert.equal(written().snapshot.grid.aerial, undefined);
    assert.equal(written().snapshot.grid.imageryCoverage, undefined);
    assert.equal(written().scene.image, undefined);
  });
}

test("direct original zoom withdraws a changed Sentinel classification before the next project save", async t => {
  const { page, reads, probe, observation, correct } = await changingStudy(t);
  const { newProject, written } = await projectDrawer(page);
  assert.equal(await newProject(), 1);
  await page.click(".wp-drawer [data-wp=close]");

  await correct();
  const notice = await page.textContent("#imagery-notice");
  const coverage = await page.textContent("#satellite-status");
  const sample = await probe.textContent();
  assert.equal(await page.locator("#imagery-evidence h4").filter({ hasText: observation.feature.id }).count(), 0);
  const days = await page.locator('#satellite-date option[value="2026-06-02"]').count();
  const detail = await page.locator("#map [data-aerial-detail]").count();
  const after = reads.length;
  const finer = await newProject();
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page.locator(".wp-drawer").getByText(/Project saved/).waitFor();
  const saved = written();
  assert.deepEqual({ days, detail, finer, snapshot: !!saved.snapshot.grid.aerial, scene: !!saved.scene.image },
    { days: 0, detail: 0, finer: 0, snapshot: false, scene: false });
  assert.equal(saved.snapshot.grid.imageryCoverage, undefined);
  assert.equal(saved.snapshot.grid.imageryContributions, undefined);
  assert.match(notice, /changed.*Search again/i);
  assert.match(coverage, /No eligible|^0%/);
  assert.match(sample, /No eligible sample/);
  assert.equal(reads.length, after);
});

test("corrected Sentinel coverage cancels a pending offline save and preserves the survey without disputed imagery", async t => {
  const { page, observation, correct } = await changingStudy(t);
  await page.click("#imagery-original");
  const original = page.locator('#map [data-layer="aerial"] image:not([data-aerial-detail])');
  const url = await original.getAttribute("href");
  assert.ok(url?.startsWith("blob:") || url?.startsWith("data:image/"));
  assert.match(await page.textContent("#terrain-quality"), /Clear overview coverage.*100(?:\.0)?%/);
  const printed = page.locator('#sheet-map [data-layer="aerial"] image');
  await page.click("#atlas-landscape-tab");
  await page.click("#view-map");
  const hold = Promise.withResolvers();
  t.after(() => hold.resolve());
  await page.route("**/app.js", async route => {
    await hold.promise;
    return route.fulfill({ path: fileURLToPath(new URL("../../dist/app.js", import.meta.url)) });
  });
  // Open the sheet before the changed classification reaches the browser.
  let printedBefore;
  await page.route(origin + "/api/global/sentinel/" + observation.path + "/SCL.tif", async route => {
    await page.click("#print-button");
    printedBefore = await printed.count();
    return range(route, observation.scl);
  }, { times: 1 });
  const downloads = [];
  page.on("download", file => downloads.push(file));
  await Promise.all([page.waitForRequest("**/app.js"), page.click("#ls-save:enabled")]);
  try {
    await correct();
  } finally {
    hold.resolve();
  }
  assert.equal(printedBefore, 1);
  assert.ok(await page.isVisible("#sheet-map"));
  assert.equal(await printed.count(), 0);
  assert.match(await page.textContent("#sheet-quality"), /Omitted.*coverage changed/i);
  await page.click("#back-from-print");
  await page.locator("#ls-save:enabled").waitFor();
  const status = page.locator("#landscape-tools .ls-status");
  assert.match(await status.textContent(), /changed.*save again/i);
  assert.equal(downloads.length, 0);

  // The local reference keeps the same URL, but lost its clear status.
  await page.click("#atlas-info-tab");
  assert.ok((await original.getAttribute("href")) === url);
  assert.match(await page.textContent("#map-mode-label"), /visual reference/i);
  assert.match(await page.textContent("#terrain-quality"), /visual reference/i);
  assert.doesNotMatch(await page.textContent("#terrain-quality"), /Clear overview coverage|Overview pixels by acquisition/);
  await page.click("#print-button");
  assert.equal(await printed.count(), 0);
  assert.match(await page.textContent("#sheet-quality"), /Omitted.*coverage changed/i);
  assert.doesNotMatch(await page.textContent("#sheet-quality"), /Clear overview coverage|Overview pixels by acquisition/);
  await page.click("#back-from-print");
  await page.click("#atlas-landscape-tab");
  const [file] = await Promise.all([page.waitForEvent("download"), page.click("#ls-save:enabled")]);
  assert.equal(downloads.length, 1);
  assert.match(await status.textContent(), /Excluded.*original imagery.*coverage changed/i);
  const dir = await mkdtemp(join(tmpdir(), "landform-sentinel-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "study.html");
  await file.saveAs(path);
  const html = await readFile(path, "utf8");
  const payload = /<script[^>]*\bid="landform-study-snapshot"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  const { site: { dataset }, baseLayers } = decodeStudy(payload[1]);
  assert.equal(baseLayers.terrainSurface, "relief");
  assert.equal(baseLayers.aerial, false);
  assert.ok(dataset.aerial === undefined);
  assert.equal(dataset.imageryCoverage, undefined);
  assert.equal(dataset.imageryContributions, undefined);
  assert.equal(dataset.elevations.length, frame.columns * frame.rows);
  assert.ok(dataset.elevations.every(z => z === Math.fround(105 / .3048)));

  const reopened = await browser.newPage({ offline: true, serviceWorkers: "block" });
  t.after(() => reopened.close());
  const errors = [];
  reopened.on("pageerror", error => errors.push(error.message));
  await reopened.context().route(/^https?:/, route => {
    errors.push(route.request().url());
    return route.abort();
  });
  await reopened.goto(pathToFileURL(path).href);
  await reopened.locator("#ls-save:enabled").waitFor();
  assert.equal(await reopened.textContent("#site-title"), input.name);
  assert.equal(await reopened.locator('#map [data-layer="aerial"] image').count(), 0);
  assert.ok(await reopened.isDisabled("#layer-aerial"));
  assert.deepEqual(errors, []);
});

for (const view of ["original", "finest"]) for (const failed of [older + " SCL", newer + " TCI"]) {
  test(view + " zoom preserves cached neighbours during the " + failed + " outage", async t => {
    const { page, reads, unavailable } = await openStudy(t, "outage");
    if (view === "original") await page.click("#imagery-original");
    const start = reads.length;
    unavailable.add(failed);
    await page.click("#imagery-center");
    await zoom(page, "Map", 7);
    const {line, left, width, overviewColumns} = await page.locator("#map [data-aerial-detail]").evaluate(async element => {
      const image = new Image();
      image.src = element.getAttribute("href");
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const data = ctx.getImageData(0, image.height >> 1, image.width, 1).data;
      const overview = new Image();
      overview.src = element.parentElement.querySelector("image:not([data-aerial-detail])").getAttribute("href");
      await overview.decode();
      const line = Array.from({length:image.width}, (_, i) => !data[4*i+3] ? "." :
        data[4*i] > data[4*i+2] ? "R" : "B").join("");
      return {line, left:+element.getAttribute("x"), width:+element.getAttribute("width"), overviewColumns:overview.width};
    });
    // The center is known cloudy on the recent day. Only a *new* earlier
    // sample can fill this gap. At 60 m, earlier clear coverage is on file.
    // Compare the screen to the two original grid supports independently.
    // Their edges differ, so an unavailable read can leave a one-cell gap.
    const pitch = (frame.east - frame.west) / overviewColumns;
    const water = x => Math.abs(x) < 10 || (x >= 50 && x < 70) || x < -1710;
    const expected = Array.from(line, (_, i) => {
      const offset = (left + (i + .5) * width / line.length) * .3048;
      const x = frame.west + offset - centerX;
      const cached = frame.west + (Math.floor(offset / pitch) + .5) * pitch - centerX;
      if (water(x)) return failed === older + " SCL" && !water(cached) ? "." : "B";
      return failed === newer + " TCI" && water(cached) ? "." : "R";
    }).join("");
    assert.match(expected, /B/);
    assert.equal(line, expected);
    assert.ok(reads.slice(start).includes(failed), "The requested outage must be exercised");
    // Original carries one combined credit. The priority view tracks
    // contributors independently. Both display each year exactly once.
    const credit = "Contains modified Copernicus Sentinel data 2025, 2026";
    const map = page.locator("#map");
    if (view === "original") assert.deepEqual(await map.evaluate(el => el.imageCredits), [credit]);
    assert.deepEqual(await map.evaluate(el => el.imageContributors.map(c => c.date).sort()), [older, newer]);
    assert.ok(await page.isVisible("#map-credit"));
    assert.equal(await page.textContent("#map-credit"), credit);
  });
}

for (const mode of ["Map", "3D"]) for (const [previous, width] of [["2026-05-30", 320], ["2026-05-30", 375], [older, 1280]]) {
  test(mode + " labels a zoom-only Sentinel fallback from " + previous + " at " + width, async t => {
    const { page, reads } = await openStudy(t, "unused", width, previous);
    const start = reads.length;
    assert.ok(reads.includes(previous + " TCI"));
    if (mode === "3D") {
      await page.click("#view-terrain");
      await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
    }
    await page.click("#imagery-center");
    const probe = page.locator("#satellite-probe");
    const surface = page.locator(mode === "Map" ? "#map" : "#terrain-3d");
    const badge = page.locator("#map-mode-label");
    const legend = page.locator('#map-legend [data-key="aerial"]');
    const toggle = page.locator(".atlas-legend > summary");
    assert.match(await probe.textContent(), /2026-06-02.*Non-vegetated/);
    assert.match(await badge.textContent(), /2026-06-02/);
    await toggle.click();
    await legend.waitFor();
    assert.match(await legend.textContent(), /2026-06-02/);
    assert.ok(!(await legend.textContent()).includes(previous));

    // Keep the legend open through the paint. Same-year Sentinel observations
    // carry exactly the same publisher credit despite their different dates.
    await zoom(page, mode, mode === "Map" ? 7 : 11);
    assert.match(await probe.textContent(), new RegExp(previous + ".*Water.*Fallback"));
    assert.match(await badge.textContent(), /Multiple dates/);
    const key = await legend.textContent();
    assert.ok(key.includes(previous) && key.includes(newer), key);
    const shown = await page.textContent("#imagery-zoom-evidence");
    assert.ok(shown.includes(newer) && shown.includes(previous), shown);
    assert.match(shown, /UTC.*Fallback/);
    const title = await page.textContent("#imagery-title");
    assert.ok(title.includes(previous) && title.includes(newer), title);
    assert.match(key, /coarser or older/);
    const years = previous === older ? "2025, 2026" : "2026";
    const credit = "Contains modified Copernicus Sentinel data " + years;
    assert.equal(await page.textContent("#map-credit"), credit);
    assert.equal(key.split(credit).length, 2, key);
    assert.ok((await surface.evaluate(el => el.imageCredits.join(" "))).includes("Copernicus Sentinel data " + previous.slice(0, 4)));
    assert.deepEqual(await surface.evaluate(el => el.imageContributors.map(c => c.id).sort()),
      [previous, newer].map(date => "S2A_17PNK_" + date.replaceAll("-", "") + "_0_L2A"));
    assert.deepEqual(reads.slice(start).sort(), [newer + " SCL", newer + " TCI", previous + " SCL", previous + " TCI"].sort());
    const overlaps = await page.locator(".atlas-legend-content").evaluate(key => {
      const box = key.getBoundingClientRect();
      if (box.left < 0 || box.right > innerWidth || key.scrollWidth > key.clientWidth) return ["clipped key"];
      return [...document.querySelectorAll("#zoom-in, #zoom-out, #fit-map, #map-credit, .map-badge")]
        .filter(el => {
          const b = el.getBoundingClientRect();
          return b.width && b.height && b.left < box.right && b.right > box.left && b.top < box.bottom && b.bottom > box.top;
        }).map(el => el.id || el.className);
    });
    assert.deepEqual(overlaps, []);
    if (mode === "Map") await readableScale(page);
    await capture(page, "key-" + mode.toLowerCase() + "-" + width);
    await toggle.click();
    assert.equal(await centerColor(page, mode), "older");
    assert.ok(await badge.evaluate(el => el.parentElement.getBoundingClientRect().right <= innerWidth));
    await capture(page, "mixed-" + mode.toLowerCase() + "-" + width);

    const used = reads.length;
    await toggle.click();
    if (mode === "3D" && previous === older) {
      await page.click("#view-map");
      assert.equal(await surface.evaluate(el => el.imageContributors), undefined);
      assert.match(await badge.textContent(), /2026-06-02/);
      assert.doesNotMatch(await legend.textContent(), /2025/);
      await page.click("#view-terrain");
      await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
    }
    await page.click("#fit-map");
    await page.waitForFunction(id => !document.getElementById(id).dataset.imagePitch, await surface.getAttribute("id"));
    assert.match(await badge.textContent(), /2026-06-02/);
    assert.doesNotMatch(await legend.textContent(), /Multiple dates|coarser or older|2025/);
    assert.ok(!(await legend.textContent()).includes(previous));
    assert.ok(!(await page.textContent("#imagery-title")).includes(previous));
    assert.equal(await page.textContent("#imagery-zoom-evidence"), "");
    assert.doesNotMatch(await page.textContent("#map-credit"), /2025/);
    assert.equal(await surface.evaluate(el => el.imageContributors), undefined);
    await toggle.click();
    await page.click("#imagery-original");
    await zoom(page, mode, mode === "Map" ? 8 : 13);
    assert.equal(await centerColor(page, mode), "terrain", "Original keeps only its original contributors");
    assert.deepEqual(reads.slice(used), [newer + " SCL", newer + " TCI"]);
    assert.match(await probe.textContent(), /Cloud.*No clear sample/);
    assert.doesNotMatch(await badge.textContent(), /Multiple dates/);
    assert.doesNotMatch(await page.textContent("#map-credit"), /2025/);
    await toggle.click();
    assert.ok(!(await legend.textContent()).includes(previous));
  });
}

for (const unknown of [false, true]) {
  test("NC detail keeps a " + (unknown ? "missing" : "second") + " flight day separate on one pin", async t => {
    const { openImagery } = await import("../fixtures/imagery-browser.mjs");
    const { page } = await openImagery(t, browser, {
      width: 375,
      onQuery(delivery, features) {
        if (delivery !== "seams") return;
        const [west, east] = features;
        const middle = west.geometry.rings[0][2][0];
        const other = structuredClone(east);
        // The central metre is narrower than an overview pixel. Only
        // the detail window sees March (or a gap in the exposure map).
        for (const p of west.geometry.rings[0]) if (p[0] === middle) p[0] -= .5;
        for (const p of east.geometry.rings[0]) if (p[0] === middle) p[0] += .5;
        east.attributes = west.attributes;
        if (!unknown) {
          for (const p of other.geometry.rings[0]) p[0] = middle + (p[0] === middle ? -.5 : .5);
          features.push(other);
        }
      },
    });
    await page.click("#atlas-info-tab");
    await page.click("#imagery-review-lookup > summary");
    await page.selectOption("#imagery-provider", "nc-2024");
    await page.click("#imagery-search");
    await page.locator("#imagery-provider:enabled").waitFor({ state: "attached" });
    await page.selectOption("#satellite-date", "item:nc-2024:301");
    await page.click("#imagery-center");
    const badge = page.locator("#map-mode-label");
    const key = page.locator('#map-legend [data-key="aerial"]');
    await page.click(".atlas-legend > summary");
    await key.waitFor();
    assert.match(await badge.textContent(), /2026-02-28/);
    await zoom(page, "Map", 9);
    assert.match(await badge.textContent(), unknown ? /unknown/i : /Multiple dates/);
    assert.match(await key.textContent(), /2026-02-28/);
    assert.match(await key.textContent(), unknown ? /unknown/i : /2026-03-02/);
    const contributors = page.locator("#imagery-zoom-evidence");
    assert.match(await contributors.textContent(), /Zoom window.*nc-2024:301/);
    const exposure = unknown ? /2026 tile year · Exposure day unknown/ : /2026-03-02/;
    assert.match(await contributors.textContent(), exposure);
    assert.doesNotMatch(await page.textContent("#imagery-evidence"), /Preview flight days[^·]*· [^A-Za-z]*2026-03-02/);
    assert.equal((await page.textContent("#map-credit")).split("NC OneMap").length, 2);
    // The registered frame center differs from the outline-fit viewport.
    // Pick the central strip directly and verify the contributor at the tap.
    await page.click(".atlas-legend > summary");
    const image = await page.locator('#map [data-layer="aerial"] image:not([data-aerial-detail])').boundingBox();
    await page.mouse.click(image.x + image.width / 2, image.y + image.height / 2);
    assert.match(await page.textContent("#satellite-probe"), exposure);
    await page.click(".atlas-legend > summary");
    await page.selectOption("#satellite-date", "2026-02-28");
    assert.match(await badge.textContent(), /2026-02-28/);
    assert.doesNotMatch(await key.textContent(), /2026-03-02|unknown/i);
    assert.equal(await contributors.textContent(), "");
    assert.equal(await page.locator("#map").evaluate(el => el.imageContributors), undefined);
  });
}
