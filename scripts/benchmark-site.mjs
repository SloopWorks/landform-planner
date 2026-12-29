// Optional, bounded, synthetic-only desktop benchmark. No provider, account,
// training, external files, durable storage or background loop.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { gaussianFixture } from "../tests/fixtures/gaussian.mjs";

const browser = await chromium.launch({ args: process.platform === "darwin" ? ["--use-angle=metal"] : [] });
const deadline = setTimeout(() => void browser.close(), 90000);
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    reducedMotion: "no-preference",
    offline: true,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const action = (name) =>
    page
      .locator("[data-site=" + name + "]")
      .first()
      .click();
  await page.goto(new URL("../index.html#model", import.meta.url).href);
  await page.waitForSelector("#sm-layer");
  await page.locator(".sm-panel details").filter({ hasText: "Change study area" }).locator("summary").click();
  await action("dem");
  const heights = Array.from(
    { length: 1600 },
    (_, i) => 15 + Math.abs((i % 40) - 20) * 0.045 + (20 - Math.floor(i / 40)) * 0.015,
  );
  const grid = "ncols 40\nnrows 40\nxllcorner 100\nyllcorner 200\ncellsize 1\n" + heights.join(" ");
  await page
    .locator("#dem-file")
    .setInputFiles({ name: "synthetic.asc", mimeType: "text/plain", buffer: Buffer.from(grid) });
  await page.fill("#dem-crs", "EPSG:26917");
  await page.fill("#dem-datum", "NAVD88");
  await page.click("#submit-import");
  await page.click("#open-site-model");
  await action("capture");
  // Synthetic section with known slope and a downhill valley.
  const size = 660,
    count = size * size,
    model = Buffer.alloc(180 + 36 * count);
  const f = gaussianFixture();
  f.copy(model, 0, 0, 180);
  model.writeUInt32LE(count, 8);
  // The format fixes camera 1 at ground level. Aim camera 2 down the
  // valley so Explore exercises a filled frame, not a grazing horizon.
  const s = 1 / Math.sqrt(5);
  [0, 1.6, 3.2, 1, 0, 0, 0, 2 * s, -s, 0, s, 2 * s].forEach((value, i) =>
    model.writeFloatLE(value, 100 + 4 * i),
  );
  for (let i = 0; i < count; i++) {
    const x = (((i % size) + 0.5) / size) * 6 - 3,
      z = ((Math.floor(i / size) + 0.5) / size) * 6 - 3;
    const y = (Math.abs(2 * x - 0.5) * 0.045 + (0.5 - 2 * z) * 0.015) / 2;
    const j = 180 + i * 12;
    model.writeFloatLE(x, j);
    model.writeFloatLE(y, j + 4);
    model.writeFloatLE(z, j + 8);
    const a = 180 + count * 12 + i * 24;
    f.copy(model, a, 228, 252);
    model.writeUInt16LE(0x3e00, a);
    model.writeUInt16LE(0xbb00, a + 2);
    model.writeUInt16LE(0x3000, a + 4);
    model.writeUInt16LE(0xb980, a + 6);
    model.writeUInt16LE(0xc580, a + 16);
    model.writeUInt16LE(0xc680, a + 18);
    model.writeUInt16LE(0xc540, a + 20);
  }
  const pose = {
    format: "landform-gaussian-placement-1",
    frame: "EPSG:26917 NW 100 240 m EUS metres absolute up NAVD88",
    accuracy: 0.01,
    checks: 2,
    maximum: [0.01, 0.02],
    sha256: createHash("sha256").update(model).digest("hex"),
    originEUSm: [20, 15, 20],
    displayToEUS: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    metresPerUnit: 2,
    hullESm: [
      [14, 14],
      [26, 14],
      [26, 26],
      [14, 26],
    ],
  };
  await page.locator(".site-model input[type=file]").setInputFiles([
    { name: "s.lfgauss", mimeType: "application/octet-stream", buffer: model },
    { name: "s.lfplace", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(pose)) },
  ]);
  await page.click(".sm-registration summary");
  await page.check("#sm-confirm");
  await action("compare");
  await page.waitForSelector("#sm-runoff");
  const label = await page.innerText(".sm-caption");
  assert.match(label, /Modeled runoff/);
  await page.click("[data-view=table]");
  await page.waitForSelector("[data-wf-play]");
  assert.equal(await page.getAttribute("[data-wf-play]", "aria-label"), "Pause water motion");
  assert.ok(await page.locator(".capture-bearing").isHidden(), "Requires splats, not a point fallback.");
  const canvas = page.locator(".capture-view canvas");
  const backend = await canvas.evaluate((canvas) => {
    const gl = canvas.getContext("webgl2");
    if (!gl) throw Error("Requires a working WebGL2 context.");
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "";
    if (!renderer) return "unknown";
    if (/swiftshader|llvmpipe|software/i.test(renderer)) return "software";
    return /metal/i.test(renderer) ? "Metal" : "hardware reported";
  });
  const result = {};
  for (const pass of ["animated", "orbit", "translation", "translationAndTurn"]) {
    if (pass === "translation") {
      await page.click("[data-view=camera]");
      await page.click("[data-view=next]");
    }
    const explore = pass.startsWith("translation"),
      turn = pass === "translationAndTurn";
    if (explore) await page.click("[data-view=explore]");
    if (turn) {
      // Start a real captured drag, then drive pointer motion at the frame
      // rate without a round trip to the Node process for every sample.
      await canvas.evaluate((el) =>
        el.addEventListener("pointerdown", (e) => (el.dataset.dragId = String(e.pointerId)), { once: true }),
      );
      await canvas.hover();
      await page.mouse.down();
    }
    result[pass] = await canvas.evaluate(measure, { pass, explore, turn, count });
    if (turn) await page.mouse.up();
    if (explore) await page.click("[data-view=return]");
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ synthetic: true, count, backend, ...result }, null, 2));
} finally {
  clearTimeout(deadline);
  await browser.close();
}

async function measure(canvas, { pass, explore, turn, count }) {
  const gl = canvas.getContext("webgl2");
  const { width, height } = canvas;
  const key = (type, key) =>
    canvas.dispatchEvent(
      new KeyboardEvent(type, {
        key,
        code: key.length === 1 ? "Key" + key.toUpperCase() : key,
        bubbles: true,
        cancelable: true,
      }),
    );
  const orbit = () => key("keydown", "ArrowRight");
  const draw = gl.drawArraysInstanced.bind(gl),
    uniform = gl.uniformMatrix4fv.bind(gl);
  let calls = 0,
    next = 0,
    onDraw,
    lastFrame,
    matrix,
    clip;
  gl.uniformMatrix4fv = (...args) => {
    matrix = args[2];
    return uniform(...args);
  };
  gl.drawArraysInstanced = (...args) => {
    if (args[3] === count) {
      calls++;
      clip = matrix;
      // Queue the orbit input before the next playback callback. The
      // immediate turn draw supersedes that callback in capture-view.
      if (pass === "orbit") {
        cancelAnimationFrame(next);
        next = requestAnimationFrame(orbit);
      }
    }
    draw(...args);
    if (args[3] === count) onDraw?.();
  };
  const rect = canvas.getBoundingClientRect();
  const pixel = new Uint8Array(4),
    ts = [];
  const samples = 120;
  let held = "",
    lastEye,
    lastYaw,
    moves = 0,
    turns = 0;
  try {
    if (explore && document.activeElement !== canvas) throw Error("Explore lost keyboard focus.");
    for (let i = -8; i <= samples; i++) {
      // Resume after screen() finishes its splat and runoff draws, before
      // the browser composites and discards the current WebGL back buffer.
      await new Promise((resolve) => (onDraw = resolve));
      // Synchronize with actual output. Check the synthetic green
      // valley once during warm-up, then read one pixel per sample.
      if (i === -4) {
        const image = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, image);
        let green = 0;
        for (let j = 0; j < image.length; j += 4)
          if (image[j + 1] > 50 && image[j + 1] > image[j + 2] + 15) green++;
        if (green < (width * height) / 20) throw Error(pass + ": missing valley.");
      }
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      if (i >= 0) {
        ts.push(performance.now());
        if (calls !== 1 || lastFrame === document.timeline.currentTime)
          throw Error(pass + ": expected one full draw per animation frame.");
        lastFrame = document.timeline.currentTime;
        // The centered synthetic lens gives three orthogonal rows.
        // Undo their scale to isolate eye motion from yaw and runoff.
        let eye = 0;
        for (const j of [0, 1, 3])
          eye -= (clip[j] * clip[j + 12]) / (clip[j] ** 2 + clip[j + 4] ** 2 + clip[j + 8] ** 2);
        if (Math.abs(eye - lastEye) > 1e-5) moves++;
        if (Math.abs(clip[3] - lastYaw) > 1e-5) turns++;
        lastEye = eye;
        lastYaw = clip[3];
      }
      calls = 0;
      if (!explore || i === samples) continue;
      const direction = Math.floor((i + 8) / 20) % 2 ? "a" : "d";
      if (direction !== held) {
        if (held) key("keyup", held);
        held = direction;
        key("keydown", held);
      }
      if (turn) {
        const dx = 2 * (10 - Math.abs(((i + 8) % 40) - 20));
        canvas.dispatchEvent(
          new PointerEvent("pointermove", {
            pointerId: Number(canvas.dataset.dragId),
            pointerType: "mouse",
            buttons: 1,
            clientX: rect.left + rect.width / 2 + dx,
            clientY: rect.top + rect.height / 2,
          }),
        );
      }
    }
    if (gl.getError() || gl.isContextLost()) throw Error(pass + ": WebGL error.");
    if (explore && moves < samples - 5) throw Error(pass + ": only " + moves + " lateral updates.");
    if (turn || pass === "orbit") {
      if (turns < samples - 5) throw Error(pass + ": only " + turns + " turns.");
    } else if (turns) throw Error(pass + ": unexpected rotation.");
    const intervals = ts
      .slice(1)
      .map((x, i) => x - ts[i])
      .sort((a, b) => a - b);
    return {
      canvas: [width, height],
      samples,
      lateralUpdates: explore ? moves : undefined,
      turns,
      updatesPerSecond: (1000 * samples) / (ts.at(-1) - ts[0]),
      medianMs: (intervals[samples / 2 - 1] + intervals[samples / 2]) / 2,
      p95Ms: intervals[Math.ceil(samples * 0.95) - 1],
      above33ms: intervals.filter((t) => t > 1000 / 30).length,
    };
  } finally {
    if (held) key("keyup", held);
    cancelAnimationFrame(next);
    gl.drawArraysInstanced = draw;
    gl.uniformMatrix4fv = uniform;
  }
}
