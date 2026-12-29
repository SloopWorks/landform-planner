import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { chromium } from "playwright";
import { gaussianFixture } from "../fixtures/gaussian.mjs";
import { syntheticOrtho } from "../fixtures/private-ortho.mjs";
import { fitLandmarks } from "../../landscape/landmark-fit.ts";
import { parseGaussian } from "../../shared/gaussian.ts";

const study = { dataset: { crs: "EPSG:26917", extent: [100, 200, 140, 240] } };
async function openStudy(t) {
  const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1340, height: 860 } });
  const errors = [],
    network = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
    assert.deepEqual(network, []);
  });
  page.setDefaultTimeout(12000);
  await page.route(/^https?:/, (route) => route.abort());
  const action = (id) =>
    page
      .locator('[data-site="' + id + '"]')
      .first()
      .click();
  await page.goto(new URL("../../index.html#model", import.meta.url).href);
  // Wait for the bundled study to finish replacing the initial panel.
  await page.locator('#sm-layer option[value="soil"]').waitFor({ state: "attached" });
  await page.locator(".sm-panel details").filter({ hasText: "Change study area" }).locator("summary").click();
  await action("dem");
  const grid =
    "ncols 40\nnrows 40\nxllcorner 100\nyllcorner 200\ncellsize 1\n" + Array(1600).fill("15").join(" ");
  await page
    .locator("#dem-file")
    .setInputFiles({ name: "synthetic.asc", mimeType: "text/plain", buffer: Buffer.from(grid) });
  await page.fill("#dem-crs", study.dataset.crs);
  await page.fill("#dem-datum", "NAVD88");
  await page.click("#submit-import");
  await page.click("#open-site-model");
  await page.waitForSelector("[data-site=ortho]");
  page.on("request", (r) => {
    if (/^https?:/.test(r.url())) network.push(r.method());
  });
  return { page, action };
}

test("match map and camera points, hold checks out and reopen a private alignment", async (t) => {
  const { page, action } = await openStudy(t);
  const scene = { name: "house.lfgauss", mimeType: "application/octet-stream", buffer: gaussianFixture() };
  const picker = page.locator(".site-model input[type=file]");
  const click = (id) =>
    page
      .locator('[data-lm="' + id + '"]')
      .first()
      .click();
  await action("capture");
  await picker.setInputFiles(scene);
  await action("landmarks");
  await page.uncheck("#lm-snap");
  const pick = async (id, x, y, w, h) => {
    const canvas = page.locator("#lm-" + id);
    const box = await canvas.boundingBox();
    const k = Math.min(box.width / w, box.height / h);
    await canvas.click({
      position: { x: box.width / 2 + (x - w / 2) * k, y: box.height / 2 + (y - h / 2) * k },
    });
  };
  const points = [
    [-0.8, -0.7],
    [1, -0.7],
    [0.3, 0.83],
    [0.7, 0.24],
    [-0.55, 0.18],
  ];
  for (const [i, [x, z]] of points.entries()) {
    if (i) {
      await click("edit");
      await click("previous");
    }
    if (i > 2) await page.selectOption("#lm-role", "check");
    await pick("map", 20 + 4 * x, 20 + 4 * z, 40, 40);
    assert.match(await page.innerText("#lm-xy"), /East/);
    await page.click(".lm-content details summary");
    if (!i) {
      await page.selectOption("#lm-system", "grid");
      assert.match(await page.innerText("#lm-y"), /Northing/);
      await page.fill("#lm-east", String(120 + 4 * x));
      await page.fill("#lm-south", String(220 - 4 * z));
      await page.selectOption("#lm-system", "local");
      assert.ok(Math.abs(Number(await page.inputValue("#lm-south")) - (20 + 4 * z)) < 1e-6);
    } else {
      await page.fill("#lm-east", String(20 + 4 * x));
      await page.fill("#lm-south", String(20 + 4 * z));
    }
    await page.fill("#lm-date", "2024-09");
    await page.fill("#lm-source", "Synthetic checks");
    await page.click(".lm-content details summary");
    for (const station of [0, 1]) {
      if (station) await click("next");
      await pick("camera", 400 + (560 * (x - 0.6 * station)) / (3.2 - z), 300, 800, 600);
      if (!station && !i) {
        await click("save");
        assert.match(await page.innerText("#lm-status"), /another camera/);
      }
    }
    assert.match(await page.innerText("#lm-rays"), /2 views/);
    await click("save");
    assert.equal(await page.locator(".lm-list button").count(), i + 1, await page.innerText("#lm-status"));
  }
  assert.equal(await page.locator(".lm-metrics").count(), 0);
  await page.check("#lm-horizontal");
  await page.waitForSelector(".lm-metrics");
  assert.match(await page.innerText(".lm-content"), /3 fit · 2 held out · Height unverified/);
  await page.locator(".lm-block summary").click();
  await page.fill("#lm-distance", "7.2");
  await click("scale");
  assert.match(await page.innerText(".lm-content"), /measured/);
  const download = page.waitForEvent("download");
  await click("export");
  const chunks = [];
  for await (const chunk of await (await download).createReadStream()) chunks.push(chunk);
  const buffer = Buffer.concat(chunks);
  const data = JSON.parse(buffer);
  assert.equal(data.sha256, createHash("sha256").update(scene.buffer).digest("hex"));
  assert.ok(data.marks.every((m) => m.date === "2024-09" && m.pixels.length === 2));
  assert.equal(data.distance.metres, 7.2);
  const fit = fitLandmarks(data, parseGaussian(Uint8Array.from(scene.buffer).buffer));
  assert.ok(fit.check.rmsM < 0.35, JSON.stringify(fit.check));
  assert.equal(fit.originEUSm[1], null);
  assert.equal(data.displayToEUS, undefined);
  await click("close");
  assert.equal(await page.locator("#sm-confirm").count(), 0);
  const file = { name: "private.lflandmarks", mimeType: "application/json", buffer };
  await picker.setInputFiles([
    scene,
    { ...file, buffer: Buffer.from(JSON.stringify({ ...data, sha256: "0".repeat(64) })) },
  ]);
  await page.locator(".sm-message").filter({ hasText: "different Gaussian file" }).waitFor();
  await picker.setInputFiles([scene, file]);
  await page.waitForSelector(".lm-metrics");
  await page.setViewportSize({ width: 360, height: 800 });
  await page.click('[data-point="0"]');
  await page.fill("#lm-name", "Unsaved edit");
  await click("close");
  await click("stay");
  assert.equal(await page.inputValue("#lm-name"), "Unsaved edit");
  await click("close");
  await click("discard");
  await action("landmarks");
  await page.waitForSelector(".lm-list");
  assert.doesNotMatch(await page.innerText(".lm-list"), /Unsaved/);
  assert.ok(await page.locator(".lm-work").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await click("close");
  await action("remove");
  assert.equal(await page.locator("[data-site=landmarks]").count(), 0);
  assert.ok(await page.evaluate(() => !JSON.stringify(localStorage).includes("Synthetic checks")));
});

test("a local orthophoto can cover part of a study and never replaces its original ground", async (t) => {
  const { page, action } = await openStudy(t);
  const choose = (opts) =>
    page
      .locator("#ot-file")
      .setInputFiles({ name: "private.tif", mimeType: "image/tiff", buffer: syntheticOrtho(study, opts) });
  await action("ortho");
  await choose({ extent: [220, 230, 240, 250] });
  await page
    .locator("#ot-status")
    .filter({ hasText: /overlap/ })
    .waitFor();
  assert.ok(await page.isDisabled("#ot-apply"));
  await choose({ extent: [100, 200, 120, 240] });
  await page.locator("#ot-details").filter({ hasText: "50.0%" }).waitFor();
  await page.fill("#ot-source", "Local check");
  await page.fill("#ot-date", "2025-02-29");
  await page.click("#ot-apply");
  assert.match(await page.innerText("#ot-status"), /calendar date/);
  await page.fill("#ot-date", "2024-02-29");
  await page.click("#ot-apply");
  assert.equal(await page.inputValue("#sm-layer"), "local-orthophoto");
  await page.locator(".sm-caption").filter({ hasText: "Local orthophoto" }).waitFor();
  await page.click(".sm-source summary");
  assert.match(await page.innerText(".sm-source"), /2024-02-29/);
  assert.match(await page.innerText(".sm-source"), /Local check/);
  await action("capture");
  await page
    .locator(".site-model input[type=file]")
    .setInputFiles({ name: "test.lfgauss", mimeType: "application/octet-stream", buffer: gaussianFixture() });
  await action("landmarks");
  await page.locator("#lm-credit").filter({ hasText: "Local check · 2024-02-29" }).waitFor();
  const map = page.locator("#lm-map");
  const box = await map.boundingBox();
  await map.click({ position: { x: box.width * 0.65, y: box.height / 2 } });
  assert.match(await page.innerText("#lm-status"), /No local image/);
  await map.click({ position: { x: box.width * 0.35, y: box.height / 2 } });
  assert.equal(await page.inputValue("#lm-date"), "2024-02-29");
  assert.equal(await page.inputValue("#lm-source"), "Local check");
  await page.click("[data-lm=close]");
  await page.click("[data-lm=discard]");
  await action("study");
  await page.setViewportSize({ width: 360, height: 800 });
  await action("ortho");
  assert.equal(await page.inputValue("#ot-source"), "Local check");
  assert.ok(await page.locator(".ot-editor .lm-work").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await page.click("#ot-remove");
  assert.equal(await page.locator('#sm-layer option[value="local-orthophoto"]').count(), 0);
  assert.ok(await page.evaluate(() => !JSON.stringify(localStorage).includes("Local check")));
});

test("local shaded relief retains its origin and date without converting colors into control", async (t) => {
  const { page, action } = await openStudy(t);
  await action("ortho");
  await page.selectOption("#ot-kind", "relief");
  assert.ok(await page.isVisible("#ot-warning"));
  await page.locator("#ot-file").setInputFiles({
    name: "derived.tif",
    mimeType: "image/tiff",
    buffer: syntheticOrtho(study, { extent: [100, 200, 120, 240] }),
  });
  await page.click("#ot-apply");
  assert.match(await page.innerText("#ot-status"), /Enter the image source/);
  await page.fill("#ot-source", "Synthetic surface");
  await page.fill("#ot-date", "2023");
  await page.click("#ot-apply");
  await page.locator(".sm-caption").filter({ hasText: "Local shaded relief" }).waitFor();
  await page.click(".sm-source summary");
  assert.match(await page.innerText(".sm-source"), /Study heights remain unchanged/);
  await action("capture");
  await page
    .locator(".site-model input[type=file]")
    .setInputFiles({ name: "test.lfgauss", mimeType: "application/octet-stream", buffer: gaussianFixture() });
  await action("landmarks");
  const source = "Shaded relief · Synthetic surface";
  await page
    .locator("#lm-credit")
    .filter({ hasText: source + " · 2023" })
    .waitFor();
  assert.equal(await page.isChecked("#lm-snap"), false);
  assert.match(await page.innerText(".lm-toolbar"), /Camera corner hints/);
  const map = page.locator("#lm-map");
  const box = await map.boundingBox();
  await map.click({ position: { x: box.width * 0.65, y: box.height / 2 } });
  assert.match(await page.innerText("#lm-status"), /No local image/);
  await map.click({ position: { x: box.width * 0.35, y: box.height / 2 } });
  assert.match(await page.innerText("#lm-status"), /independent references/);
  assert.equal(await page.inputValue("#lm-date"), "2023");
  assert.equal(await page.inputValue("#lm-source"), source);
  assert.equal(await page.inputValue("#lm-up"), "");
  await page.click("[data-lm=close]");
  await page.click("[data-lm=discard]");
  await action("study");
  await action("ortho");
  assert.equal(await page.inputValue("#ot-kind"), "relief");
  assert.equal(await page.inputValue("#ot-source"), "Synthetic surface");
  await page.click("#ot-remove");
  assert.ok(await page.evaluate(() => !JSON.stringify(localStorage).includes("Synthetic surface")));
});

test("a patio proposal can be compared locally in plan, 3D and on a phone", async (t) => {
  const { page, action } = await openStudy(t);
  const original = await page.inputValue("#sm-layer");
  await action("layout");
  const p = page.locator(".plot-editor");
  await p.locator(".lm-picture canvas").click();
  await p.locator("#plot-result").waitFor();
  assert.match(await p.locator("#plot-result").innerText(), /17.28 m²/);
  assert.ok(await p.locator("#plot-share").isHidden());
  await p.locator('[data-size="2"]').click();
  await p.locator('[data-finish="1"]').click();
  await p.locator("#plot-rotate").fill("90");
  assert.equal(await p.locator("#plot-direction").innerText(), "90°");
  assert.match(await p.locator("#plot-result").innerText(), /28.8 m²/);
  await p.locator("#plot-table").click();
  await p.locator(".capture-view canvas").waitFor();
  await p.locator("[data-view=camera]").click();
  await p.locator("[data-finish='2']").click();
  await p
    .locator(".capture-station")
    .filter({ hasText: /Viewpoint/ })
    .waitFor();
  await page.setViewportSize({ width: 360, height: 760 });
  assert.ok(await p.locator(".lm-work").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await p.locator("#plot-map").click();
  await p.locator("#plot-width").fill("31");
  assert.ok(await p.locator("#plot-table").isDisabled());
  assert.match(await p.locator("#plot-note").innerText(), /30 metres/);
  await p.locator("#plot-close").click();
  assert.equal(await page.inputValue("#sm-layer"), original);
});

test("source dates follow cameras only in the chosen private view", async (t) => {
  const { page, action } = await openStudy(t);
  await action("capture");
  const scene = { name: "barn.lfgauss", mimeType: "application/octet-stream", buffer: gaussianFixture() };
  const dates = {
    format: "landform-camera-dates-1",
    sha256: createHash("sha256").update(scene.buffer).digest("hex"),
    sources: [
      { sha256: null, acquired: "2024-09-01T10:42:47" },
      { sha256: "d".repeat(64), acquired: null },
    ],
    cameras: [0, 1],
  };
  const companion = {
    name: "barn.lfdates",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(dates)),
  };
  const open = page.locator(".site-model input[type=file]");
  await open.setInputFiles([scene, companion]);
  await page.locator(".sm-caption").filter({ hasText: "2024-09-01 10:42:47 · Zone unknown" }).waitFor();
  await page.click("[data-view=explore]");
  assert.doesNotMatch(await page.innerText(".sm-caption"), /Source|2024-09-01/);
  assert.match(await page.innerText(".sm-caption"), /Unplaced/);
  await page.keyboard.press("Home");
  assert.match(await page.innerText(".sm-caption"), /2024-09-01/);
  await page.click("[data-view=next]");
  assert.match(await page.innerText(".sm-caption"), /Source 2 · Date unknown/);
  await page.click("[data-view=explore]");
  await page.keyboard.down("d");
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.keyboard.up("d");
  await action("landmarks");
  assert.match(await page.innerText("#lm-stop"), /Source 2/);
  assert.equal(await page.locator(".capture-view.is-exploring").count(), 0);
  await page.click("[data-lm=previous]");
  assert.match(await page.innerText("#lm-stop"), /2024-09-01/);
  await page.click("[data-lm=close]");
  await open.setInputFiles(scene);
  await page
    .locator(".sm-caption")
    .filter({ hasNotText: /Source/ })
    .waitFor();
  assert.doesNotMatch(await page.innerText(".sm-panel"), /2024-09-01/);
});

// The camera fixture supplies calibrated stations. Fill a small square at the
// center of the imported study so real overlapping colors are visible on mobile.
function visitFiles(label, channel) {
  const source = gaussianFixture();
  const offset = 20 + 80 * source.readUInt32LE(12);
  const first = offset + 12 * source.readUInt32LE(8);
  const count = 16 * 16;
  const buffer = Buffer.alloc(offset + 36 * count);
  source.copy(buffer, 0, 0, offset);
  buffer.writeUInt32LE(count, 8);
  for (let i = 0; i < count; i++) {
    buffer.writeFloatLE(((i % 16) - 7.5) * 0.018, offset + 12 * i);
    buffer.writeFloatLE(((i >> 4) - 7.5) * 0.018, offset + 12 * i + 8);
    const row = offset + 12 * count + 24 * i;
    source.copy(buffer, row, first, first + 24);
    for (let j = 0; j < 3; j++) buffer.writeUInt16LE(j === channel ? 0x4000 : 0xc000, row + 2 + 2 * j);
  }
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const frame = "EPSG:26917 NW 100 240 m EUS metres absolute up NAVD88";
  const json = (ext, data) => ({
    name: "attachment." + ext,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ sha256, ...data })),
  });
  return {
    scene: { name: label + ".lfgauss", mimeType: "application/octet-stream", buffer },
    dates: json("lfdates", {
      format: "landform-camera-dates-1",
      cameras: [0, 1],
      sources: [
        { sha256: null, acquired: null },
        { sha256: null, acquired: "2024-09-0" + (channel + 1) + "T12:30:00-07:00" },
      ],
    }),
    landmarks: json("lflandmarks", {
      format: "landform-landmarks-1",
      frame,
      level: { kind: "up", direction: [0, 1, 0] },
      marks: [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
        [0, 0],
        [0.25, -0.5],
      ].map(([x, z], i) => ({
        id: "p" + i,
        label: "Corner " + i,
        role: i < 4 ? "fit" : "check",
        type: "corner",
        date: null,
        source: "Synthetic visit",
        display: [x, 0, z],
        es: [20 + 4 * x, 20 + 4 * z],
      })),
    }),
    survey: json("lfplace", {
      format: "landform-gaussian-placement-1",
      frame,
      checks: 2,
      accuracy: 0.01,
      maximum: [0.02, 0.03],
      originEUSm: [20, 15, 20],
      metresPerUnit: 4,
      displayToEUS: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      hullESm: [
        [16, 16],
        [24, 16],
        [24, 24],
        [16, 24],
      ],
    }),
  };
}

test("the editor restores the imported up direction only for its own visit", async (t) => {
  const { page, action } = await openStudy(t);
  const first = visitFiles("Slope", 0);
  const second = visitFiles("Garden", 1);
  const tilted = JSON.parse(first.landmarks.buffer);
  tilted.level.direction = [0, 3, 4];
  for (const mark of tilted.marks) {
    const [x, , z] = mark.display;
    mark.display = [x, -0.8 * z, 0.6 * z];
  }
  const flat = JSON.parse(second.landmarks.buffer);
  flat.level = { kind: "horizontal", confirmed: true };
  const imported = Buffer.from(JSON.stringify(tilted));
  await action("capture");
  await page
    .locator(".site-model input[type=file]")
    .setInputFiles([
      first.scene,
      { ...first.landmarks, buffer: imported },
      second.scene,
      { ...second.landmarks, buffer: Buffer.from(JSON.stringify(flat)) },
    ]);
  await page.click("#vm-open");
  await action("landmarks");
  const level = page.locator("#lm-level");
  const up = level.locator('option[value="up"]');
  assert.equal(await level.inputValue(), "up");
  await level.selectOption("heights");
  assert.equal(await page.locator(".lm-metrics").count(), 0);
  assert.equal(await up.count(), 1);
  await level.selectOption("horizontal");
  assert.ok(!(await page.isChecked("#lm-horizontal")));
  await page.check("#lm-horizontal");
  await level.selectOption("up");
  await page.click("[data-lm=undo]");
  assert.equal(await level.inputValue(), "horizontal");
  assert.ok(await page.isChecked("#lm-horizontal"));
  await level.selectOption("up");
  assert.match(await page.innerText(".lm-content"), /Scale 4\.0000 m/);
  const download = page.waitForEvent("download");
  await page.click("[data-lm=export]");
  const chunks = [];
  for await (const chunk of await (await download).createReadStream()) chunks.push(chunk);
  assert.deepEqual(JSON.parse(Buffer.concat(chunks)), JSON.parse(imported));
  await page.click("[data-lm=close]");
  await page.selectOption("#sm-scene", "1");
  await action("landmarks");
  assert.equal(await level.inputValue(), "horizontal");
  assert.equal(await up.count(), 0);
  await level.selectOption("heights");
  assert.equal(await up.count(), 0);
  await page.click("[data-lm=close]");
});

test("a copied reserved check stays out of the fit after fresh camera picks and a file round trip", async (t) => {
  const { page, action } = await openStudy(t);
  const first = visitFiles("Gate", 0);
  const second = visitFiles("Path", 1);
  await action("capture");
  const picker = page.locator(".site-model input[type=file]");
  await picker.setInputFiles([first.scene, first.landmarks, second.scene]);
  await page.selectOption("#vm-scene", { index: 1 });
  await page.click("#vm-open");
  await action("landmarks");
  await page.selectOption("#lm-reference", "4");
  assert.ok(await page.isDisabled("#lm-role"));
  await page.uncheck("#lm-snap");
  const camera = page.locator("#lm-camera");
  for (const station of [0, 1]) {
    if (station) await page.click("[data-lm=next]");
    const box = await camera.boundingBox();
    const unit = Math.min(box.width / 800, box.height / 600);
    await camera.click({ position: { x: box.width / 2 - 105 * station * unit, y: box.height / 2 } });
  }
  await page.click("[data-lm=save]");
  await page.waitForSelector('[data-role="check"][data-point="0"]');
  const ready = page.waitForEvent("download");
  await page.click("[data-lm=export]");
  const chunks = [];
  for await (const chunk of await (await ready).createReadStream()) chunks.push(chunk);
  const buffer = Buffer.concat(chunks);
  const [mark] = JSON.parse(buffer).marks;
  assert.match(mark.id, /^copy-check-/);
  assert.equal(mark.role, "check");
  assert.equal(mark.pixels.length, 2);
  assert.equal(mark.display, undefined);
  await page.click("[data-lm=close]");
  await picker.setInputFiles([
    second.scene,
    { name: "checked.lflandmarks", mimeType: "application/json", buffer },
  ]);
  await page.click('[data-point="0"]');
  assert.ok(await page.isDisabled("#lm-role"));
  assert.equal(await page.inputValue("#lm-role"), "check");
  await page.click("[data-lm=cancel]");
  await page.click("[data-lm=edit]");
  assert.ok(await page.isEnabled("#lm-role"));
  assert.equal(await page.inputValue("#lm-role"), "fit");
});

test("private visit map pairs files, selects overlapping colors and opens the chosen camera", async (t) => {
  const { page, action } = await openStudy(t);
  await action("capture");
  const red = visitFiles("Orchard", 0),
    green = visitFiles("Meadow", 1),
    blue = visitFiles("Pond", 2);
  const map = page.locator(".vm-editor");
  const canvas = map.locator("canvas");
  const stats = map.locator("#vm-stats");
  const select = (index) => page.selectOption("#vm-scene", String(index));
  const append = async (files) => {
    const chooser = page.waitForEvent("filechooser");
    await action("append-visit");
    await (await chooser).setFiles(files);
  };
  const color = () =>
    canvas.evaluate((c) =>
      Array.from(
        c.getContext("2d").getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data,
      ).slice(0, 3),
    );
  const include = async () => {
    assert.ok(await page.isDisabled("#vm-include"));
    await page.check("#vm-confirm");
    await page.click("#vm-include");
    assert.match(await page.innerText("#vm-origin"), /Survey reference confirmed/);
  };

  // Deliberately shuffle companion files and reuse their basenames.
  await page
    .locator(".site-model input[type=file]")
    .setInputFiles([green.survey, red.scene, green.dates, red.landmarks, green.scene, red.dates]);
  await map.waitFor();
  await map.locator("#vm-credit").filter({ hasNotText: "Preparing" }).waitFor();
  assert.match(await stats.innerText(), /1 of 2/);
  assert.match(await page.innerText("#vm-origin"), /Map estimate.*2 checks/);
  assert.equal(await page.getAttribute("#vm-support", "aria-pressed"), "true");
  assert.match(await page.innerText("#vm-legend"), /One visit[\s\S]*Overlap[\s\S]*No color/);
  const single = await color();
  await page.click("#vm-color");
  const first = await color();
  assert.ok(first[0] > 245 && first[1] < 10 && first[2] < 10, JSON.stringify(first));
  await page.click("#vm-base");
  assert.notDeepEqual(await color(), first);
  await page.click("#vm-color");
  await select(1);
  assert.match(await page.innerText("#vm-origin"), /Survey confirmation needed/);
  assert.ok(await page.isDisabled("#vm-fit"));
  assert.deepEqual(await color(), first, "unconfirmed survey cannot supply map pixels");
  await include();
  assert.match(await stats.innerText(), /2 of 2/);
  const second = await color();
  assert.ok(second[1] > 245 && second[0] < 10 && second[2] < 10, JSON.stringify(second));
  await page.click("#vm-support");
  assert.notDeepEqual(await color(), single, "overlap is visually distinct from a single visit");
  await page.click("#vm-color");
  await select(0);
  assert.deepEqual(await color(), first);
  await canvas.click();
  assert.match(await page.innerText("#vm-note"), /2 visits have color/);
  const before = await page.inputValue("#vm-scene");
  await map.locator("#vm-near button").click();
  assert.notEqual(await page.inputValue("#vm-scene"), before);
  await select(1);
  await page.click("#vm-next");
  assert.equal(await page.innerText("#vm-stop"), "Camera 2 of 2");
  assert.match(await page.innerText("#vm-date"), /2024-09-02/);
  await page.click("#vm-open");
  await page.locator(".capture-station").filter({ hasText: "Camera 2 / 2" }).waitFor();
  assert.match(await page.innerText(".sm-caption"), /2024-09-02/);
  assert.equal(await page.inputValue("#sm-scene"), "1");
  await page.click(".sm-registration summary");
  assert.ok(!(await page.isChecked("#sm-confirm")), "map confirmation cannot approve terrain comparison");
  assert.ok(await page.isDisabled("[data-site=compare]"));

  // A new map dialog starts without a previous survey confirmation.
  await action("visits");
  await map.waitFor();
  assert.equal(await page.inputValue("#vm-scene"), "1");
  assert.equal(await page.inputValue("#vm-station"), "1");
  assert.match(await stats.innerText(), /1 of 2/);
  assert.ok(!(await page.isChecked("#vm-confirm")));
  await page.click("#vm-close");

  await page.setViewportSize({ width: 360, height: 780 });
  await append([blue.survey, blue.scene]);
  await map.waitFor();
  assert.equal(await map.locator("#vm-scene option").count(), 3);
  await select(2);
  assert.match(await page.innerText("#vm-date"), /unknown/);
  assert.match(await stats.innerText(), /1 of 3/);
  await include();
  await select(1);
  assert.ok(!(await page.isChecked("#vm-confirm")));
  assert.ok(await page.isDisabled("#vm-fit"));
  assert.match(await stats.innerText(), /2 of 3/);
  await select(2);
  await page.click("#vm-color");
  const third = await color();
  assert.ok(third[2] > 245 && third[0] < 10 && third[1] < 10, JSON.stringify(third));
  assert.ok(await map.locator(".lm-work").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await page.click("#vm-next");
  await page.click("#vm-table");
  await page.waitForSelector("[data-view=table][aria-pressed=true]");
  await page.click("[data-view=camera]");
  assert.match(await page.innerText(".capture-station"), /2 \/ 2/);
  await action("landmarks");
  await page.selectOption("#lm-reference", "4");
  assert.equal(await page.inputValue("#lm-name"), "Corner 4");
  assert.equal(await page.inputValue("#lm-role"), "check");
  assert.ok(await page.isDisabled("#lm-role"));
  assert.equal(await page.locator("#lm-shots button").count(), 0);
  await page.click("[data-lm=close]");
  await page.click("[data-lm=discard]");
  await append([red.scene]);
  await page
    .locator(".sm-message")
    .filter({ hasText: /distinct Gaussian/ })
    .waitFor();
  assert.equal(await page.locator("#sm-scene option").count(), 3);
  assert.equal(await page.inputValue("#sm-scene"), "2");
  await action("remove");
  assert.equal(await page.locator("[data-site=visits]").count(), 0);
  assert.ok(await page.evaluate(() => !JSON.stringify(localStorage).includes("Synthetic visit")));
});

test("triangulated photo landmarks stay separate until a point is explicitly matched to a map", async (t) => {
  const { page, action } = await openStudy(t);
  const base = gaussianFixture();
  const buffer = Buffer.concat([
    base.subarray(0, 180),
    base.subarray(100, 180),
    base.subarray(100, 180),
    base.subarray(180),
  ]);
  buffer.writeUInt32LE(4, 12);
  buffer.writeFloatLE(40, 260);
  buffer.writeFloatLE(-0.3, 180);
  const scene = { name: "barn.lfgauss", mimeType: "application/octet-stream", buffer };
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const mark = {
    id: "F1",
    label: "Crossbeam end",
    role: "fit",
    display: [0, 0, 0],
    stations: [0, 1, 2],
    critical: [0, 1, 2],
    maxPx: 1.25,
  };
  const check = { ...mark, id: "C2", label: "Reserved jamb", display: [0.82, 0.53, 0], role: "check" };
  const item = {
    format: "landform-photo-anchors-1",
    sha256,
    fingerprint: "d".repeat(64),
    marks: [mark, check],
  };
  const file = (data) => ({
    name: "observed.lfanchors",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  });
  const input = page.locator(".site-model input[type=file]");
  await action("capture");
  await input.setInputFiles([file(item), scene]);
  await page.waitForSelector(".pa-current");
  assert.equal(await page.locator("#sm-confirm").count(), 0);
  assert.match(await page.innerText(".pa-warning"), /1, 2, 3/);
  await action("guide");
  assert.match(await page.innerText(".sm-panel"), /2 photo landmarks/);
  assert.match(await page.innerText(".sm-panel"), /Choose Explore/);
  assert.equal(await page.locator("[data-site=ask]").count(), 0);
  await action("capture");
  const target = await page.locator('[data-anchor="1"]').boundingBox();
  const canvas = page.locator(".capture-view canvas");
  await page.click("[data-view=explore]");
  assert.equal(await page.locator(".pa-layer, .pa-review:visible, [data-pa=map]:visible").count(), 0);
  await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
  await page.click("[data-view=return]");
  assert.equal(await page.inputValue("[data-pa=mark]"), "0");
  assert.ok(await page.locator(".pa-review").isVisible());
  assert.match(await page.innerText(".pa-hint"), /Camera 1/);
  const supported = await canvas.evaluate((c) => {
    window.loss = c.getContext("webgl2")?.getExtension("WEBGL_lose_context");
    window.loss?.loseContext();
    return !!window.loss;
  });
  if (supported) {
    await page.waitForSelector(".pa-layer", { state: "hidden" });
    await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
    assert.equal(await page.inputValue("[data-pa=mark]"), "0");
    assert.match(await page.innerText(".pa-hint"), /Waiting/);
    await page.evaluate(() => window.loss.restoreContext());
    await page.waitForSelector(".pa-current");
  }
  await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
  assert.equal(await page.inputValue("[data-pa=mark]"), "1");
  await page.click("[data-pa=next]");
  assert.match(await page.innerText(".pa-hint"), /Camera 2/);
  const [x, y] = await page
    .locator(".pa-current")
    .evaluate((el) => [parseFloat(el.style.left), parseFloat(el.style.top)]);
  assert.ok(Math.abs(x - 50) < 0.01 && Math.abs(y - 50) < 0.01);
  await page.click("[data-view=table]");
  assert.equal(await page.locator(".pa-point:visible").count(), 2);
  await page.uncheck(".pa-review input");
  assert.equal(await page.locator(".pa-point:visible").count(), 0);
  await page.click("[data-pa=focus]");
  assert.ok(await page.isChecked(".pa-review input"));
  await input.setInputFiles([scene, file({ ...item, sha256: "0".repeat(64) })]);
  await page.locator(".sm-message").filter({ hasText: "different scene" }).waitFor();
  assert.equal(await page.inputValue("[data-pa=mark]"), "1");
  await page.click("[data-pa=map]");
  assert.ok(await page.isDisabled("#lm-role"));
  assert.equal(await page.isChecked("#lm-snap"), false);
  assert.equal(await page.inputValue("#lm-role"), "check");
  for (const key of ["east", "south", "source", "up", "date"])
    assert.equal(await page.inputValue("#lm-" + key), "");
  await page.click("[data-lm=cancel]");
  assert.equal(await page.locator(".lm-side").count(), 0);
  assert.match(await page.innerText("[data-site=landmarks]"), /Align with landmarks/);
  await page.click("[data-pa=map]");
  await page.fill("#lm-east", "10");
  await page.fill("#lm-south", "12");
  await page.click("[data-lm=save]");
  assert.equal(await page.locator(".lm-list").count(), 0);
  await page.fill("#lm-source", "Fictional map estimate");
  await page.click("[data-lm=save]");
  await page.waitForSelector(".lm-list");
  const saved = page.waitForEvent("download");
  await page.click("[data-lm=export]");
  const chunks = [];
  for await (const chunk of await (await saved).createReadStream()) chunks.push(chunk);
  const data = JSON.parse(Buffer.concat(chunks));
  assert.equal(data.marks.length, 1);
  assert.deepEqual(data.marks[0].display, check.display);
  assert.deepEqual(data.marks[0].es, [10, 12]);
  assert.equal(data.marks[0].role, "check");
  for (const field of ["stations", "critical", "up", "fingerprint", "pixels", "confirmed"])
    assert.ok(!(field in data.marks[0]));
  await page.click("[data-lm=close]");
  assert.equal(await page.innerText("[data-pa=map]"), "Review map match");
  await page.locator(".capture-view input[type=range]").fill("3");
  await page.click("[data-pa=map]");
  await page.waitForSelector("#lm-role");
  assert.ok(await page.isDisabled("#lm-role"));
  assert.equal(await page.inputValue("#lm-source"), "Fictional map estimate");
  assert.equal(await page.locator("#lm-shots [data-stop]").count(), 3);
  assert.ok(!(await page.innerText("#lm-rays")).includes("Outside"));
  await page.click("[data-lm=cancel]");
  await page.click("[data-lm=close]");
  await page.setViewportSize({ width: 360, height: 800 });
  assert.ok(await page.locator(".pa-review").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  const conflict = { ...data, marks: [{ ...data.marks[0], role: "fit" }] };
  await input.setInputFiles([scene, file(item), { ...file(conflict), name: "earlier.lflandmarks" }]);
  await page.locator(".sm-message").filter({ hasText: "disagree" }).waitFor();
  const choosing = page.waitForEvent("filechooser");
  await action("pick");
  const late = await choosing;
  await action("remove");
  await late.setFiles([file(item), scene]);
  assert.equal(await page.locator(".pa-review, .pa-layer, #sm-confirm").count(), 0);
  const second = page.waitForEvent("filechooser");
  await action("pick");
  const pending = await second;
  await action("close");
  await page.click("#open-site-model");
  await pending.setFiles([file(item), scene]);
  await action("capture");
  await action("close");
  await page.click("#open-site-model");
  await action("capture");
  assert.equal(await page.locator(".pa-review, .pa-layer, #sm-confirm").count(), 0);
  assert.ok(await page.evaluate(() => !JSON.stringify(localStorage).includes("Reserved jamb")));
});
