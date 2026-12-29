import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gaussianFixture } from "./fixtures/gaussian.mjs";
import { clipSurveySegment, gaussianMarks } from "../landscape/gaussian-marks.ts";
import { readPlacement, verifyPlacement, toSurvey } from "../landscape/gaussian-placement.ts";
import { gaussianFlow } from "../landscape/study-table.ts";
import { registerRunoff } from "../landscape/ar-flow.ts";
import { launchStereo, stereoSession } from "./browser/fixtures/water-stereo.mjs";

const k = 0.3048;
const site = {
  dataset: {
    width: 100,
    height: 100,
    spacing: 1,
    localImport: true,
    extent: [100, 120, 130.48, 150.48],
    crs: "EPSG:26917",
    verticalDatum: "NAVD88",
  },
  boundary: [
    [0, 0],
    [100, 0],
    [100, 100],
    [0, 100],
  ],
};
const scene = gaussianFixture();
const placement = {
  format: "landform-gaussian-placement-1",
  sha256: createHash("sha256").update(scene).digest("hex"),
  frame: "EPSG:26917 NW 100 150.48 m EUS metres absolute up NAVD88",
  accuracy: 0.1,
  checks: 2,
  maximum: [0.1, 0.05],
  originEUSm: [50 * k, 100 * k, 50 * k],
  displayToEUS: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  metresPerUnit: 1,
  hullESm: [
    [40, 40],
    [60, 40],
    [60, 60],
    [40, 60],
  ].map(([x, y]) => [x * k, y * k]),
};
const layer = {
  id: "shared-marks",
  title: "Shared marks",
  color: "#ffcb55",
  paths: [
    {
      id: "stroke",
      label: "Private path",
      points: [
        [35, 50, 900],
        [66, 50, 900],
      ],
    },
  ],
  pins: [
    { point: [50, 52, -123], label: "Private flag", color: "#00ff00" },
    { point: [93, 10, 100], label: "Offsite" },
  ],
};
const sample = (x, y) => [x, y, 100 + (y - 50) * 0.45];

test("shared pins and clipped strokes use measured terrain and retain no labels, even after a rotated fit", async () => {
  const fitted = {
    ...placement,
    metresPerUnit: 2,
    displayToEUS: [0, 0, 1, 0, 1, 0, -1, 0, 0],
    hullESm: [placement.hullESm[0], placement.hullESm[1], placement.hullESm[3]],
  };
  const paired = await readPlacement(
    new File([JSON.stringify(fitted)], "rows.lfplace"),
    new File([scene], "rows.lfgauss"),
  );
  verifyPlacement(site, sample, paired);
  const source = {
    ...layer,
    pins: [...layer.pins, { point: [44, 51, 999], label: "Inside", color: "#00ff00" }],
  };
  const marks = gaussianMarks(site, paired, source, sample);
  assert.equal(marks.pins, 1);
  assert.ok(marks.segments > 1);
  assert.deepEqual(Object.keys(marks).sort(), ["pins", "rows", "segments"]);
  assert.equal(JSON.stringify(marks).includes("Private"), false);
  const recovered = (i) => toSurvey(paired, Array.from(marks.rows.slice(i, i + 3)));
  const close = (v, expected) => assert.ok(Math.abs(v - expected) < 1e-5, v + " vs " + expected);
  close(recovered(0)[0], 40 * k);
  close(recovered((marks.segments - 1) * 9 + 3)[0], 50 * k);
  const last = marks.segments * 9;
  const pin = recovered(last);
  close(pin[0], 44 * k);
  close(pin[1], 100.45 * k);
  close(pin[2], 51 * k);
  assert.deepEqual(Array.from(marks.rows.slice(last + 6)), [0, 1, 0]);
  for (let i = 0; i < marks.segments; i++) {
    const a = recovered(i * 9),
      b = recovered(i * 9 + 3);
    assert.ok(a[0] >= 40 * k - 1e-5 && b[0] <= 50 * k + 1e-5 && a[0] < b[0]);
    close(a[1], 100 * k);
    close(b[1], 100 * k);
  }
});

test("all four hull edges are included but exterior, point contacts and invalid spans are excluded", () => {
  const hull = [
    [40, 40],
    [60, 40],
    [60, 60],
    [40, 60],
  ];
  for (const edge of [40, 60]) {
    assert.deepEqual(clipSurveySegment(hull, edge, 30, 0, 40), [0.25, 0.75]);
    assert.deepEqual(clipSurveySegment(hull, 70, edge, -40, 0), [0.25, 0.75]);
  }
  assert.equal(clipSurveySegment(hull, 30, 60.001, 40, 0), undefined);
  assert.equal(clipSurveySegment(hull, 30, 50, 20, -20), undefined);
  assert.equal(clipSurveySegment(hull, 50, 50, 0, 0), undefined);
  assert.equal(clipSurveySegment(hull, 45, 40, 0, NaN), undefined);
});

test("missing elevations and separate strokes stay disconnected across a gap", () => {
  const missing = (x, y) => (Math.abs(x - 50) < 0.4 ? undefined : sample(x, y));
  const marks = gaussianMarks(site, placement, layer, missing);
  assert.equal(marks.pins, 0);
  assert.ok(marks.segments > 2);
  let west = 0,
    east = 0;
  for (let i = 0; i < marks.rows.length; i += 9) {
    const x = marks.rows[i],
      y = marks.rows[i + 3];
    if (x > 0) east++;
    else if (y < 0) west++;
    else assert.fail("drew across an unsupported cell");
  }
  assert.ok(west && east);
  const paths = [
    [
      [43, 46, 1],
      [45, 46, 1],
    ],
    [
      [54, 46, 1],
      [56, 46, 1],
    ],
  ].map((points) => ({ id: "part", points }));
  const split = gaussianMarks(site, placement, { ...layer, paths, pins: [] }, sample);
  for (let i = 0; i < split.rows.length; i += 9) assert.ok(split.rows[i + 3] < 0 || split.rows[i] > 0);
  assert.equal(
    gaussianMarks(site, placement, layer, (x, y) => [x, y, NaN]),
    undefined,
  );
});

test("unverified estimates, unrelated layers, missing frames and outside marks stay hidden", () => {
  const bad = [
    { format: "landform-landmarks-1", marks: [] },
    { checks: 0 },
    { frame: "Other study" },
    { maximum: [1, 2] },
    { accuracy: 0.11 },
  ];
  for (const replacement of bad)
    assert.equal(gaussianMarks(site, { ...placement, ...replacement }, layer, sample), undefined);
  assert.equal(gaussianMarks(site, {}, layer, sample), undefined);
  assert.equal(gaussianMarks({ boundary: site.boundary }, placement, layer, sample), undefined);
  assert.equal(gaussianMarks(site, placement, { ...layer, id: "flow" }, sample), undefined);
  assert.equal(
    gaussianMarks(site, placement, { ...layer, pins: layer.pins.slice(1), paths: [] }, sample),
    undefined,
  );
});

test(
  "real WebGL removes shared marks over splats and runoff on revocation in camera and stereo views",
  { skip: process.env.LANDFORM_OFFLINE_BROWSER !== "1" },
  async (t) => {
    const { chromium } = await import("playwright");
    const { build } = await import("esbuild");
    const { outputFiles } = await build({
      stdin: {
        contents:
          'export {mountCaptureView} from "./landscape/capture-view.ts"; export {parseGaussian} from "./shared/gaussian.ts";',
        resolveDir: process.cwd(),
      },
      bundle: true,
      write: false,
      format: "iife",
      globalName: "Viewer",
      target: "es2022",
    });
    const browser = await chromium.launch({
      args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 706, height: 606 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.route("**/*", (route) =>
      route.fulfill({ contentType: "text/html", body: '<main style="width:660px;height:552px"></main>' }),
    );
    await page.goto("http://127.0.0.1/");
    await page.addScriptTag({ content: outputFiles[0].text });
    await page.addStyleTag({ path: "capture-view.css" });
    await page.evaluate(stereoSession);
    const source = [
      [44, 47],
      [56, 47],
    ];
    const paths = [{ points: source.map(([x, y]) => sample(x, y)) }];
    registerRunoff({ points: source, acres: 2, start: 0, width: 0.8, partial: false }, paths, "2 acres");
    const flow = gaussianFlow(site, placement, paths, sample);
    assert.ok(flow.length > 0);
    const marks = gaussianMarks(site, placement, layer, sample);
    const picture = await page.evaluate(
      ({ bytes, rows, segments, pins, flow }) => {
        const scene = Viewer.parseGaussian(new Uint8Array(bytes).buffer),
          root = document.querySelector("main");
        const opts = {
          marks: { rows: new Float32Array(rows), segments, pins },
          flow: { vertices: new Float32Array(flow), spacing: 1, clock: { playing: false, tick: () => 0.6 } },
        };
        window.launch = (mode, water = true) => {
          const get = HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext = function (kind, options) {
            if (kind === "webgl2" && mode === "webgl") return null;
            return get.call(this, kind, options);
          };
          try {
            window.view = Viewer.mountCaptureView(root, scene, water ? opts : { marks: opts.marks });
          } finally {
            HTMLCanvasElement.prototype.getContext = get;
          }
          window.gl = document.querySelector("canvas").getContext(mode);
        };
        window.read = () => {
          view.screen();
          const w = gl.drawingBufferWidth,
            h = gl.drawingBufferHeight;
          const pixels = new Uint8Array(w * h * 4);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          let green = 0,
            gold = 0,
            red = 0,
            blue = 0,
            x = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            const r = pixels[i],
              g = pixels[i + 1],
              b = pixels[i + 2];
            if (r < 20 && g > 235 && b < 20) {
              green++;
              x += (i / 4) % w;
            }
            if (r > 225 && g > 140 && g < 235 && b < 120) gold++;
            if (r > 215 && g < 25 && b < 25) red++;
            if (r < 185 && g > 130 && b > 220) blue++;
          }
          return {
            green,
            gold,
            red,
            blue,
            x: green ? x / green : null,
            error: gl.getError(),
            note: document.querySelector(".capture-note").innerText,
          };
        };
        launch("webgl2");
        return read();
      },
      {
        bytes: [...scene],
        rows: [...marks.rows],
        segments: marks.segments,
        pins: marks.pins,
        flow: [...flow],
      },
    );
    assert.ok(
      picture.green > 20 && picture.gold > 50 && picture.red > 50 && picture.blue > 20 && !picture.error,
      JSON.stringify({ picture, errors }),
    );
    const next = await page.evaluate(() => {
      view.stationView(1);
      return read();
    });
    assert.ok(next.x < picture.x - 20 && next.gold > 40 && !next.error, JSON.stringify(next));
    const vr = await launchStereo(page, "vr");
    for (const eye of vr) assert.ok(eye.red > 0 && eye.gold > 10 && eye.blue > 0, JSON.stringify(vr));
    // A screen overlay rendered once and copied into both eye viewports
    // would not produce stereo disparity at the green ground pin.
    const centers = await page.evaluate(() => {
      waterSession.eyes();
      return [0, 1].map((eye) => {
        const rgba = new Uint8Array(256 * 256 * 4);
        gl.readPixels(eye * 256, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
        let x = 0,
          n = 0;
        for (let i = 0; i < rgba.length; i += 4)
          if (rgba[i] < 20 && rgba[i + 1] > 235 && rgba[i + 2] < 20) {
            x += (i / 4) % 256;
            n++;
          }
        return n ? x / n : null;
      });
    });
    assert.ok(centers.every(Number.isFinite) && centers[0] > centers[1] + 0.5, JSON.stringify(centers));
    await page.evaluate(() => waterSession.end());
    await page.locator('[data-view="table"]').click();
    const ar = await launchStereo(page, "ar");
    for (const eye of ar) assert.ok(eye.gold > 0 && eye.alpha < 65536, JSON.stringify(ar));
    for (const eye of await page.evaluate(() => waterSession.eyes(false))) assert.equal(eye.alpha, 0);
    const revoked = await page.evaluate(() => {
      view.clearMarks();
      return waterSession.eyes();
    });
    for (const eye of revoked) assert.ok(eye.gold === 0 && eye.alpha > 0, JSON.stringify(revoked));
    const after = await page.evaluate(async () => {
      await waterSession.end();
      view.mode("camera");
      return read();
    });
    assert.ok(
      after.gold === 0 && after.green === 0 && after.red && after.blue && !after.error,
      JSON.stringify(after),
    );
    for (const mode of ["webgl", "webgl2"]) {
      const single = await page.evaluate((mode) => {
        view.destroy();
        launch(mode, false);
        const on = read();
        view.clearMarks();
        return [on, read()];
      }, mode);
      assert.ok(single[0].green > 0 && single[0].gold > 0 && !single[0].error, JSON.stringify(single));
      assert.ok(single[1].green === 0 && single[1].gold === 0 && !single[1].error, JSON.stringify(single));
    }
    const restored = await page.evaluate(async () => {
      view.destroy();
      launch("webgl2", false);
      const visible = read();
      const ext = gl.getExtension("WEBGL_lose_context");
      const event = (name) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(Error("Timeout waiting for " + name)), 5000);
          gl.canvas.addEventListener(
            name,
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
      const lost = event("webglcontextlost");
      ext.loseContext();
      await lost;
      view.clearMarks();
      const renewed = event("webglcontextrestored");
      setTimeout(() => ext.restoreContext(), 50);
      await renewed;
      return [visible, read()];
    });
    assert.ok(restored[0].green > 0 && restored[0].gold > 0, JSON.stringify(restored));
    assert.ok(
      restored[1].green === 0 && restored[1].gold === 0 && restored[1].red > 0 && !restored[1].error,
      JSON.stringify(restored),
    );
    await page.evaluate(() => view.destroy());
    assert.deepEqual(errors, []);
  },
);
