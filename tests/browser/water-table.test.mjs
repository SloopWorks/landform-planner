import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { stereoSession, launchStereo } from "./fixtures/water-stereo.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-accelerated-2d-canvas"],
  });
});
after(() => browser?.close());

async function open(t, { mobile = false, xr = false } = {}) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 360, height: 804 } : { width: 1230, height: 820 },
    hasTouch: mobile,
    reducedMotion: mobile ? "reduce" : "no-preference",
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  // Retain the table's last frame for readPixels, including when paused.
  // The renderer, timing, shader program, input handling and study are unchanged.
  await page.addInitScript(() => {
    const context = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, options) {
      if (kind.startsWith("webgl") && this.closest(".sm-water"))
        options = { ...options, preserveDrawingBuffer: true };
      return context.call(this, kind, options);
    };
  });
  if (xr) await page.addInitScript(stereoSession);
  const url = new URL(process.env.LANDFORM_URL || "../../index.html", import.meta.url);
  url.hash = "water";
  await page.goto(url.href);
  await page.locator('[data-do="mode:water"][aria-pressed="true"]').waitFor({ state: "attached" });
  await page.locator("#ls-save:enabled").waitFor({ state: "attached" });
  const start = page.locator('[data-do="flow-model:longest"]');
  if (mobile && !(await start.isVisible())) await page.locator("#atlas-landscape-tab").tap();
  if (mobile) await start.tap();
  else await start.click();
  const model = page.locator(".sm-water[open]");
  await model.locator('[data-flow-view="route"][aria-pressed=true]').waitFor();
  await model.locator('[data-view="table"]:enabled').waitFor();
  const canvas = model.locator(".capture-window canvas");
  return {
    page,
    model,
    canvas,
    play: model.locator("[data-wf-play]"),
    reading: model.locator("#wf-reading"),
  };
}

// Measure channel colors rather than changes elsewhere on the surface.
// Also return a point on an actual rendered channel for the picking journey.
async function pixels(canvas, compare) {
  const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
  const { width: w, height: h } = canvas;
  function read() {
    const bytes = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    if (gl.getError()) throw Error("Water table readback failed");
    return bytes;
  }
  const a = read();
  if (compare) for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
  const b = compare ? read() : a;
  let blue = 0,
    gold = 0,
    moved = 0,
    teal = 0,
    hit,
    best = Infinity;
  for (let i = 0; i < a.length; i += 4) {
    const r = a[i],
      g = a[i + 1],
      v = a[i + 2];
    const channel = r < 35 && g > 130 && v > 220;
    const trace = r > 238 && g > 126 && g < 230 && v < 95;
    if (channel) {
      blue++;
      const x = (i / 4) % w,
        y = h - 1 - Math.floor(i / 4 / w);
      const d = (x - w / 2) ** 2 + (y - h / 2) ** 2;
      if (d < best) {
        best = d;
        hit = { x: ((x + 0.5) * canvas.clientWidth) / w, y: ((y + 0.5) * canvas.clientHeight) / h };
      }
    }
    if (trace) gold++;
    if (g > 110 && g > r + 65 && v > r + 45 && v < 220) teal++;
    if ((channel || trace) && Math.abs(r - b[i]) + Math.abs(g - b[i + 1]) + Math.abs(v - b[i + 2]) > 24)
      moved++;
  }
  return { blue, gold, moved, teal, hit };
}

test("Water table shows a network, traces picked channels, compares catchments and recovers from an empty threshold", async (t) => {
  const { page, model, canvas, play, reading } = await open(t);
  assert.match(await model.locator(".wf-controls").innerText(), /Longest visible route/);
  const motion = await canvas.evaluate(pixels, true);
  assert.ok(motion.blue > 300 && motion.gold > 60 && motion.moved > 30, JSON.stringify(motion));
  await play.click();
  assert.equal((await canvas.evaluate(pixels, true)).moved, 0);
  await model.locator("[data-wf-speed]").click();
  assert.equal(await model.locator("[data-wf-speed]").innerText(), "2×");
  const origin = await reading.innerText();
  await model.locator('[data-flow-view="basin"]').click();
  const volume = () => model.locator(".wf-controls p strong").innerText();
  const last = await volume();
  assert.match(last, /gal/);
  const full = await canvas.evaluate(pixels, false);
  await model.locator("[data-wf-basin]").click();
  const first = await volume();
  assert.notEqual(first, last);
  const source = await canvas.evaluate(pixels, false);
  assert.ok(full.teal > source.teal + 100, JSON.stringify({ source, full }));
  assert.equal(await reading.innerText(), origin);
  await model.locator('[data-flow-view="network"]').click();
  const network = await canvas.evaluate(pixels, false);
  assert.ok(network.blue > motion.blue && network.gold < motion.gold, JSON.stringify(network));
  await canvas.click({ position: network.hit });
  await model.getByText("Selected route", { exact: true }).waitFor();
  assert.match(await reading.innerText(), /elev/);
  const slider = model.getByRole("slider", { name: "Position along route" });
  await slider.press("End");
  assert.equal(await slider.inputValue(), "1000");
  await model.locator('[data-wf="probe"]').click();
  assert.match(await model.locator(".wf-controls").innerText(), /Snapped .* from probe/);
  assert.equal(await slider.inputValue(), "0");
  const threshold = model.locator("#wf-threshold");
  await threshold.selectOption("500");
  await model.getByText(/No continuous flow paths/).waitFor();
  assert.equal(await play.count(), 0);
  assert.equal(await reading.count(), 0);
  await threshold.selectOption("0.25");
  await play.waitFor();
  assert.equal(await play.getAttribute("aria-label"), "Play water motion");
  assert.ok((await canvas.evaluate(pixels, false)).blue > 300);
  await model.locator('[data-site="close"]').click();
  assert.equal(await page.locator('[data-choose="threshold"]').inputValue(), "0.25");
  await page.locator('[data-do="flow-model:probe"]').click();
  await model.getByText("Nearest to probe", { exact: true }).waitFor();
});

test("narrow reduced-motion table synchronizes the route profile and first-person stops", async (t) => {
  const { page, model, canvas, play, reading } = await open(t, { mobile: true });
  const cursor = model.locator("#wf-evidence dd").first();
  const originalXY = await cursor.innerText();
  const mapProbe = page.locator("#map [data-map-focus] > g");
  const originalProbe = await mapProbe.getAttribute("transform");
  // The clipped start is on an edge outside mapped soil and slope coverage.
  assert.match(await model.locator("#wf-evidence").innerText(), /Soil unit\s+Unknown/);
  assert.ok(await model.locator("[data-wf-check]").isHidden());
  const stationary = await canvas.evaluate(pixels, true);
  assert.ok(
    stationary.blue > 65 && stationary.gold > 10 && stationary.moved === 0,
    JSON.stringify(stationary),
  );
  await play.tap();
  assert.ok((await canvas.evaluate(pixels, true)).moved > 8);
  await play.tap();
  await model.locator('[data-view="camera"]').tap();
  const station = model.locator(".capture-station");
  assert.match(await station.innerText(), /Viewpoint 1 /);
  const original = await reading.innerText();
  await model.locator('[data-view="next"]').tap();
  assert.match(await station.innerText(), /Viewpoint 2 /);
  assert.notEqual(await reading.innerText(), original);
  assert.notEqual(await cursor.innerText(), originalXY);
  const evidence = await model.locator("#wf-evidence").innerText();
  assert.match(evidence, /Terrain slope[\s\S]+%/);
  assert.match(evidence, /Soil unit\s+ClB/);
  assert.match(evidence, /Soil map date[\s\S]+2026/);
  assert.match(evidence, /Ground date/);
  const slider = model.getByRole("slider", { name: "Position along route" });
  await slider.press("ArrowLeft");
  assert.equal(await reading.innerText(), original);
  assert.equal(await cursor.innerText(), originalXY);
  assert.match(await station.innerText(), /Viewpoint 1 /);
  await slider.press("End");
  assert.equal(await slider.inputValue(), "1000");
  const [i, n] = (await station.innerText()).match(/\d+/g);
  assert.equal(i, n);
  assert.equal(await slider.getAttribute("aria-valuetext"), await reading.innerText());
  await model.locator('[data-view="table"]').tap();
  assert.equal(await slider.inputValue(), "1000");
  assert.ok(
    await model.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth + 1 &&
        el.querySelector(".sm-body").scrollWidth <= el.clientWidth + 1,
    ),
  );
  await slider.press("Home");
  await slider.press("ArrowRight");
  assert.equal(await mapProbe.getAttribute("transform"), originalProbe);
  const selected = await cursor.innerText();
  await model.getByRole("button", { name: "Show on map" }).tap();
  await model.waitFor({ state: "detached" });
  assert.equal(await page.locator("#view-map").getAttribute("aria-pressed"), "true");
  assert.notEqual(await mapProbe.getAttribute("transform"), originalProbe);
  const atProbe = await mapProbe.evaluate((g) => {
    const { e: x, f: y } = g.transform.baseVal.getItem(0).matrix;
    const u = window.LandformFieldUnits;
    return u.format(x, "ft", 1) + " east · " + u.format(y, "ft", 1) + " south";
  });
  assert.equal(atProbe, selected);
});

test("synthetic AR and VR retain the route in both eye buffers and step in first person", async (t) => {
  const { page, model, reading } = await open(t, { xr: true });
  const table = await launchStereo(page, "ar");
  for (const eye of table)
    assert.ok(eye.alpha < 256 * 256 && eye.gold > 5 && eye.blue > 5, JSON.stringify(eye));
  const lost = await page.evaluate(() => waterSession.eyes(false));
  for (const eye of lost) assert.equal(eye.alpha, 0);
  const recovered = await page.evaluate(() => waterSession.eyes());
  for (const eye of recovered) assert.ok(eye.gold > 5 && eye.blue > 5);
  await page.evaluate(() => waterSession.end());
  await model.locator('[data-view="camera"]').click();
  assert.ok(await model.locator('[data-view="ar"]').isHidden());
  const start = await reading.innerText();
  const vr = await launchStereo(page, "vr");
  for (const eye of vr) assert.ok(eye.alpha === 256 * 256 && eye.gold > 20, JSON.stringify(eye));
  const next = await page.evaluate(() => {
    waterSession.dispatchEvent(new Event("select"));
    return waterSession.eyes();
  });
  assert.notEqual(await reading.innerText(), start);
  for (const eye of next) assert.ok(eye.gold > 20, JSON.stringify(eye));
  await page.evaluate(() => waterSession.end());
  assert.ok(await model.locator('[data-view="table"]').isEnabled());
});
