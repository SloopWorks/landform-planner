// Called by verify_original.py with the temporary synthetic model and survey.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gaussianPlacement } from "../../../shared/gaussian-placement.ts";
import { surveyAxes } from "../../../shared/survey-axes.cjs";
import { parsePhotoAnchors } from "../../../shared/photo-anchors.ts";
import { toSurvey } from "../../../landscape/gaussian-placement.ts";
const [model, placement, analytic] = process.argv.slice(2);
const codes = Array.from({ length: 99000 }, (_, i) => i + 1000);
const axes = JSON.parse(await readFile(join(dirname(placement), "axes.json"), "utf8"));
for (const unit of ["m", "ft", "us-ft"])
  assert.deepEqual(
    codes.filter((c) => surveyAxes(c, unit, "NAVD88")),
    axes[unit],
  );
assert.deepEqual(
  codes.filter((c) => surveyAxes(26917, "m", "EPSG:" + c)),
  axes.up,
);
const exact = gaussianPlacement.parse(JSON.parse(await readFile(analytic, "utf8")));
assert.equal(exact.checks, 2);
assert.ok(exact.maximum.every((n) => n < 1e-5));
const reference = gaussianPlacement.parse(JSON.parse(await readFile(placement, "utf8")));
assert.equal(reference.checks, 2);
// The same targets measured by real browser clicks have finite pixel resolution.
assert.ok(reference.maximum.every((n) => n < 0.1));
const photoFile = join(dirname(placement), "anchors.lfanchors");
const anchors = parsePhotoAnchors(await readFile(photoFile, "utf8"), exact.sha256, 6);
const answers = JSON.parse(await readFile(join(dirname(placement), "synthetic-answers.json"), "utf8"));
assert.equal(anchors.marks.length, 7);
for (const [i, mark] of anchors.marks.entries()) {
  assert.deepEqual(mark.stations, [1, 2, 3, 4]);
  const sut = toSurvey(exact, mark.display);
  assert.ok(Math.hypot(...sut.map((v, j) => v - answers.marks[i].eus[j])) < 0.1);
  assert.equal(mark.role, answers.marks[i].role);
}

// Count water and the fixture's single warm Gaussian in the actual WebGL pass.
// DOM marks, captions and the source thumbnail must not count as scene colors.
async function pixels(page) {
  const result = await page.locator(".capture-window canvas").evaluate(async (canvas) => {
    await new Promise(requestAnimationFrame);
    const gl = canvas.getContext("webgl2");
    const { width, height } = canvas;
    const read = () => {
      const rgba = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      if (gl.getError()) throw Error("Could not read comparison pixels");
      return rgba;
    };
    const data = read();
    for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    const next = read();
    let blue = 0,
      warm = 0,
      moved = 0,
      x0 = width,
      y0 = height,
      x1 = 0,
      y1 = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2];
      if (r > 130 && g > 60 && g < 130 && b < 135 && r > g + 35) warm++;
      if (r < 185 && g > 135 && b > 225) {
        blue++;
        if (Math.abs(r - next[i]) + Math.abs(g - next[i + 1]) > 20) moved++;
        const x = (i / 4) % width,
          y = Math.floor(i / 4 / width);
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    }
    return { blue, warm, moved, width, height, x0, y0, x1, y1 };
  });
  assert.ok(result.warm > 0, "Missing Gaussian in " + JSON.stringify(result));
  return result;
}

// Independent projection from the fixture cameras in test_original_cameras
// and the surveyed targets in test_original_survey. They face east, with
// south to the right. The clipped reach spans south 52.8 to 59.2 metres.
// A full-map overlay, wrong axis or stale camera would miss these bounds.
function checkReach({ x0, y0, x1, y1, width, height }, station) {
  const eyeSouth = 56 + 1.6 * (station - 2.5);
  const depth = 12.5 - (12 - 8 * 1.6);
  const focal = 480 * (1 + 0.012 * 0.64);
  const scale = (Math.max(width / 640, height / 480) * focal) / depth;
  const project = (south) => width / 2 + (south - eyeSouth) * scale;
  // readPixels starts at the bottom. Allow the channel radius, sloping
  // ground and residuals of the clicked photo points at this viewport.
  const y = height / 2 - (34 - 33.35) * scale;
  assert.ok(
    Math.abs(x0 - project(52.8)) < 11 && Math.abs(x1 - project(59.2)) < 11,
    "Runoff escaped the projected control area",
  );
  assert.ok(Math.abs(y0 - y) < 11 && Math.abs(y1 - y) < 11, "Runoff missed the terrain elevation");
}

const browser = await chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 840 },
    reducedMotion: "reduce",
  });
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, options) {
      if (kind === "webgl2" && this.closest(".site-model"))
        options = { ...options, preserveDrawingBuffer: true };
      return getContext.call(this, kind, options);
    };
  });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/^https?:/, (req) => {
    errors.push("Unexpected network request");
    return req.abort();
  });
  await page.goto(new URL("../../../index.html#model", import.meta.url).href);
  const action = (key) =>
    page
      .locator('[data-site="' + key + '"]')
      .first()
      .click();
  await page.locator('#sm-layer option[value="soil"]').waitFor({ state: "attached" });
  await page.click(".sm-change summary");
  await action("dem");
  // Match the synthetic NW origin (100,200). A valley at east 12.5 m
  // slopes south through the control hull, below the 34 m Gaussian.
  const heights = Array.from(
    { length: 6400 },
    (_, i) => 33.35 + Math.abs((i % 80) - 12) * 0.045 + (56 - Math.floor(i / 80)) * 0.015,
  );
  const grid = "ncols 80\nnrows 80\nxllcorner 100\nyllcorner 120\ncellsize 1\n" + heights.join(" ");
  await page.locator("#dem-file").setInputFiles({
    name: "fictional.asc",
    mimeType: "text/plain",
    buffer: Buffer.from(grid),
  });
  await page.fill("#dem-crs", "EPSG:26917");
  await page.fill("#dem-datum", "NAVD88");
  await page.click("#submit-import");
  await page.click("#open-site-model");
  await action("capture");
  const picker = page.locator(".site-model input[type=file]");
  await picker.setInputFiles([photoFile, model]);
  await page.waitForSelector(".pa-current");
  assert.equal(await page.locator("#sm-confirm").count(), 0);
  for (const [i, mark] of anchors.marks.entries()) {
    await page.selectOption("[data-pa=mark]", String(i));
    await page.click("[data-pa=focus]");
    const id = await page.innerText(".pa-current b");
    assert.equal(id, mark.id);
    const seen = new Set();
    for (const _ of mark.stations) {
      const text = await page.innerText(".pa-hint");
      seen.add(Number(text.match(/Camera (\d+)/)?.[1]) - 1);
      await page.click("[data-pa=next]");
    }
    assert.deepEqual([...seen].sort(), mark.stations);
  }
  await page.click("[data-view=table]");
  assert.equal(await page.locator(".pa-point:visible").count(), 7);
  const play = page.locator("[data-wf-play]");
  async function unplaced() {
    await page.waitForSelector(".pa-current");
    assert.match(await page.innerText(".sm-caption"), /Unplaced/);
    assert.equal(await page.locator("#sm-runoff, [data-wf-play]").count(), 0);
    assert.equal(await page.isChecked("#sm-confirm"), false);
    assert.ok(await page.isDisabled("[data-site=compare]"));
    assert.equal((await pixels(page)).blue, 0);
  }
  async function compare() {
    await page.click(".sm-registration summary");
    await page.check("#sm-confirm");
    await action("compare");
    await page.waitForSelector("#sm-runoff");
    assert.match(await page.innerText(".sm-caption"), /Modeled runoff/);
    assert.equal(await page.locator(".pa-review,.pa-layer").count(), 0);
  }
  await picker.setInputFiles([photoFile, placement, model]);
  await page.waitForSelector(".sm-registration");
  await unplaced();
  await compare();
  await page.click(".sm-source summary");
  await action("compare-fields");
  assert.match(await page.innerText(".sm-join"), /Matched centers\s+1 of 1/);
  for (const mode of ["table", "camera"]) {
    await page.click("[data-view=" + mode + "]");
    assert.equal(await page.getAttribute("[data-view=" + mode + "]", "aria-pressed"), "true");
    const combined = await pixels(page);
    assert.ok(combined.blue > 50 && !combined.moved, JSON.stringify(combined));
    await page.uncheck("#sm-runoff");
    assert.equal(await play.count(), 0);
    assert.equal((await pixels(page)).blue, 0);
    await page.check("#sm-runoff");
    assert.deepEqual(await pixels(page), combined);
    if (mode === "camera") checkReach(combined, 2);
    await play.click();
    assert.ok((await pixels(page)).moved > 12, "No visible water motion in " + mode);
    await play.click();
  }
  await page.click("[data-view=next]");
  checkReach(await pixels(page), 3);
  await action("separate");
  await unplaced();
  await compare();
  assert.ok((await pixels(page)).blue > 50);
  await action("close");
  await page.click("#open-site-model");
  await unplaced();
  await action("remove");
  assert.equal(await page.locator("#sm-confirm, #sm-runoff, .pa-current, [data-wf-play]").count(), 0);
  await picker.setInputFiles([photoFile, placement, model]);
  await unplaced();
  assert.deepEqual(errors, []);
  console.log(
    "Checked original survey, ground join, animated tabletop and camera runoff, clipping and approval reset passed.",
  );
} finally {
  await browser.close();
}
