import assert from "node:assert/strict";
import test from "node:test";
import { rotation } from "../landscape/ar-xr-fit.ts";
import { roomPlacement } from "../landscape/capture-view.ts";
import { parseCapture } from "../landscape/capture-model.ts";

function fixture(delta = {}) {
  const xyz = Buffer.alloc(24);
  [-1, 0.75, -0.5, 1, -0.75, 0.5].forEach((v, i) => xyz.writeFloatLE(v, i * 4));
  return {
    count: 2,
    span: 2,
    checks: 2,
    maximum: [0, 0.3],
    dense: 1024,
    demo: true,
    views: 5,
    total: 6,
    stations: [{ eye: [1, 2, 3], forward: [0, 0, -1] }],
    geometry: Buffer.concat([xyz, Buffer.from([240, 136, 1, 2, 255, 128])]).toString("base64"),
    ...delta,
  };
}

test("private capture keeps centred EUS metres and RGB bytes, with isolated metadata", () => {
  const input = fixture();
  const m = parseCapture(input);
  assert.deepEqual([...new Float32Array(m.bytes.buffer, 0, 6)], [-1, 0.75, -0.5, 1, -0.75, 0.5]);
  assert.deepEqual([...m.bytes.subarray(24)], [240, 136, 1, 2, 255, 128]);
  assert.equal(m.geometry, undefined);
  input.stations[0].eye[0] = input.maximum[0] = 7;
  assert.deepEqual(m.maximum, [0, 0.3]);
  assert.deepEqual(m.stations[0].eye, [1, 2, 3]);
  assert.equal(m.dense, 1024); // Before the lab subsamples.
});

test("four combined visits can retain 48 stations from up to 192 images", () => {
  const stations = Array(48).fill(fixture().stations[0]);
  const m = parseCapture(fixture({ demo: false, views: 154, total: 192, stations, dense: 0 }));
  assert.equal(m.stations.length, 48);
  assert.equal(m.total, 192);
  assert.equal(m.demo, false);
  assert.throws(() => parseCapture(fixture({ views: 153, total: 192, stations })));
  assert.throws(() =>
    parseCapture(fixture({ views: 192, total: 192, stations: [...stations, stations[0]] })),
  );
});

test("private view rejects incomplete, unrelated and out-of-budget files", () => {
  for (const input of [null, {}, [], "test", 1, { ...fixture(), datum: "unknown" }])
    assert.throws(() => parseCapture(input));
  const invalid = {
    count: [-1, 0, 0.2, Infinity, 240001],
    demo: [1, "true"],
    span: [-4, 0, Number.MIN_VALUE, 100001, Infinity, NaN],
    views: [1, 4, 7, 5.5],
    total: [4, 7, 193],
    dense: [-1, 0.5, 12 * 820 * 820 + 1],
    checks: [1, 33, 2.1],
    maximum: [[0], [0, 0, 0], [NaN, 0], [-1, 0], [0, 0.31], ["0", 0]],
    geometry: ["", " ".repeat(40), "x".repeat(39), "x".repeat(39) + "=", "x".repeat(39) + "*"],
    stations: [[], Array(1), Array(6).fill(fixture().stations[0]), [null]],
  };
  for (const [key, values] of Object.entries(invalid))
    for (const value of [...values, undefined, null])
      assert.throws(() => parseCapture(fixture({ [key]: value })), key);
});

test("private view rejects impossible stations, excess fields and invalid point positions", () => {
  for (const delta of [
    { eye: [10, 0, 0] },
    { eye: [0, 0, Infinity] },
    { eye: ["1", 0, 0] },
    { forward: [0, 0, 0] },
    { forward: [0, -0.9, 0] },
    { forward: [1, 0] },
    { forward: [1, 0, NaN] },
    { location: "unknown" },
  ])
    assert.throws(() => parseCapture(fixture({ stations: [{ ...fixture().stations[0], ...delta }] })));
  for (const value of [2.1, -2.1, NaN, Infinity, -Infinity]) {
    const damaged = Buffer.from(fixture().geometry, "base64");
    damaged.writeFloatLE(value, 20);
    assert.throws(() => parseCapture(fixture({ geometry: damaged.toString("base64") })));
  }
});

function placed(matrix, [x, y, z]) {
  return [0, 1, 2].map((j) => matrix[j] * x + matrix[j + 4] * y + matrix[j + 8] * z + matrix[j + 12]);
}
function close(point, expected) {
  point.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-5));
}

test("local tabletop holds a 1.1 m span in front of the viewer at any heading", () => {
  const model = parseCapture(fixture());
  const view = { mode: "table", station: 0, heading: 0 };
  for (let i = 0; i < 8; i++) {
    const angle = (i * Math.PI) / 4,
      c = Math.cos(angle),
      s = Math.sin(angle);
    const viewer = rotation([2, 1.6, 3], c, s);
    const { matrix, scale } = roomPlacement(viewer, model, view);
    assert.equal(scale, 1.1 / model.span);
    const center = [2 + 1.35 * s, 1.2, 3 - 1.35 * c];
    close(placed(matrix, [0, 0, 0]), center);
    close(placed(matrix, [0, 2, 0]), [center[0], 2.3, center[2]]);
    close(placed(matrix, [0, 0, -2]), [center[0] + 1.1 * s, center[1], center[2] - 1.1 * c]);
  }
  const vertical = rotation([0, 0, 0]);
  vertical[10] = 0;
  vertical[9] = 1;
  assert.equal(roomPlacement(vertical, model, view), undefined);
});

test("VR uses the selected camera at true scale without tilting the horizon", () => {
  const model = parseCapture(fixture());
  const head = [-1, 1.4, 2];
  const { matrix, scale } = roomPlacement(rotation(head), model, {
    mode: "camera",
    station: 0,
    heading: 90,
    pitch: 30,
  });
  assert.equal(scale, 1);
  close(placed(matrix, [1, 2, 3]), head);
  close(placed(matrix, [2, 2, 3]), [-1, 1.4, 1]);
  close(placed(matrix, [1, 3, 3]), [-1, 2.4, 2]);
});

// The simulated runtime only supplies poses and viewports. Both eye buffers
// are drawn by the browser using the production vertex and fragment shaders.
function simulate() {
  const eye = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const projection = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -0.06, 0]);
  const views = [0, 1].map((i) => {
    const matrix = eye.slice();
    matrix[12] = i ? -0.03 : 0.03;
    return { i, projectionMatrix: projection, transform: { inverse: { matrix } } };
  });
  class Session extends EventTarget {
    visibilityState = "visible";
    async requestReferenceSpace() {
      return (this.space = new EventTarget());
    }
    updateRenderState(state) {
      this.state = state;
    }
    requestAnimationFrame(fn) {
      this.frame = fn;
    }
    async end() {
      this.ended = true;
      this.dispatchEvent(new Event("end"));
    }
    move(x) {
      eye[12] = x;
      for (const v of views) v.transform.inverse.matrix[12] = (v.i ? -0.03 : 0.03) - x;
    }
    tick(tracked = true) {
      const pose = { transform: { matrix: eye }, views };
      this.frame(0, { getViewerPose: () => (tracked ? pose : null) });
      const gl = this.state.baseLayer.gl;
      return views.map(({ i }) => {
        const pixels = new Uint8Array(96 * 96 * 4);
        gl.readPixels(i * 96, 0, 96, 96, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        if (gl.getError()) throw Error("Stereo rendering failed");
        return {
          points: pixels.filter((v, j) => j % 4 === 0 && v > 80).length,
          alpha: pixels.filter((v, j) => j % 4 === 3 && v > 0).length,
          left: pixels.filter((v, j) => j % 4 === 0 && (j / 4) % 96 < 48 && v > 80).length,
        };
      });
    }
  }
  window.requests = [];
  Object.defineProperty(navigator, "xr", {
    value: {
      isSessionSupported: async () => true,
      async requestSession(kind) {
        requests.push(kind);
        if (window.rejectXR) throw Error("Denied");
        window.session = new Session();
        if (window.delayXR)
          await new Promise((resolve) => {
            window.grant = resolve;
          });
        return session;
      },
    },
  });
  WebGL2RenderingContext.prototype.makeXRCompatible = async () => {};
  window.XRWebGLLayer = class {
    constructor(s, gl) {
      this.gl = gl;
      this.framebuffer = null;
    }
    getViewport(v) {
      return { x: v.i * 96, y: 0, width: 96, height: 96 };
    }
  };
  const count = 64 * 64;
  const bytes = new Uint8Array(count * 15);
  const xyz = new Float32Array(bytes.buffer, 0, count * 3);
  for (let i = 0; i < count; i++) xyz.set([((i % 64) - 31.5) * 100, 0, ((i >> 6) - 31.5) * 100], i * 3);
  bytes.fill(200, count * 12);
  const model = {
    bytes,
    count,
    span: 6300,
    stations: [
      { eye: [0, 1600, 4000], forward: [0, -0.3714, -0.9285] },
      { eye: [4000, 1600, 0], forward: [-0.9285, -0.3714, 0] },
    ],
  };
  window.mount = (pose) => {
    window.view?.destroy();
    window.view = Viewer.mountCaptureView(document.querySelector("main"), model, { study: true, pose });
  };
  mount();
}

test(
  "phone and stereo tabletop render locally, recover and discard late grants",
  {
    skip: process.env.LANDFORM_OFFLINE_BROWSER !== "1",
  },
  async () => {
    const { chromium } = await import("playwright");
    const { build } = await import("esbuild");
    const { outputFiles } = await build({
      entryPoints: ["landscape/capture-view.ts"],
      bundle: true,
      write: false,
      format: "iife",
      globalName: "Viewer",
      target: "es2022",
    });
    const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
    try {
      const page = await browser.newPage({ viewport: { width: 320, height: 360 } });
      const errors = [];
      page.on("pageerror", (err) => errors.push(err.message));
      await page.route("**/*", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: '<main style="width:320px;height:360px"></main>',
        }),
      );
      await page.goto("http://127.0.0.1/");
      await page.addStyleTag({ path: "styles.css" });
      await page.addStyleTag({ path: "capture-view.css" });
      await page.addScriptTag({ content: outputFiles[0].text });
      await page.evaluate(simulate);
      const action = (name) => page.locator('[data-view="' + name + '"]');
      await action("ar").waitFor();
      assert.deepEqual(await page.evaluate(() => requests), []);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
      await page.locator("canvas").press("ArrowRight");
      assert.equal(await page.locator(".capture-bearing").innerText(), "348° grid");
      await page.evaluate(() => mount(view.pose()));
      assert.equal(await page.locator(".capture-bearing").innerText(), "348° grid");
      await page.locator("canvas").press("Home");
      await action("ar").click();
      const first = await page.evaluate(() => session.tick());
      for (const eye of first) assert.ok(eye.points > 50 && eye.alpha < 96 * 96);
      // A 40 cm physical sidestep shifts even a 6.3 km wide survey miniature.
      const moved = await page.evaluate(() => {
        session.move(0.4);
        return session.tick();
      });
      for (const [i, eye] of moved.entries()) assert.ok(eye.left > first[i].left);
      await page.evaluate(() => session.move(0));
      const lost = await page.evaluate(() => session.tick(false));
      for (const eye of lost) assert.equal(eye.alpha, 0);
      assert.deepEqual(await page.evaluate(() => session.tick()), first);
      await page.evaluate(() => {
        session.dispatchEvent(new Event("select"));
        session.visibilityState = "visible-blurred";
      });
      assert.deepEqual(await page.evaluate(() => session.tick()), lost);
      await page.evaluate(() => session.end());
      await action("camera").click();
      assert.ok(await action("ar").isHidden());
      assert.equal(await page.locator(".capture-station").innerText(), "Viewpoint 1 / 2");
      await action("vr").click();
      for (const eye of await page.evaluate(() => session.tick())) assert.ok(eye.points > 50);
      await page.evaluate(() => session.dispatchEvent(new Event("select")));
      assert.equal(await page.locator(".capture-station").innerText(), "Viewpoint 2 / 2");
      assert.ok(
        await page.evaluate(() => {
          for (let i = 0; i < 20; i++) mount();
          window.rejectXR = true;
          return session.ended;
        }),
      );
      await action("ar").click();
      assert.match(await page.locator(".capture-note").textContent(), /screen controls/);
      assert.ok(await action("camera").isEnabled());
      await page.evaluate(() => {
        window.rejectXR = false;
        window.delayXR = true;
      });
      await action("vr").click();
      await page.evaluate(() => {
        view.destroy();
        grant();
      });
      assert.ok(await page.evaluate(() => session.ended && !document.querySelector("canvas")));
      await page.evaluate(() => {
        navigator.xr.isSessionSupported = async () => false;
        mount();
      });
      assert.ok(await action("ar").isHidden());
      assert.ok(await action("vr").isHidden());
      assert.ok(await action("camera").isEnabled());
      await page.evaluate(() => {
        HTMLCanvasElement.prototype.getContext = () => null;
        mount();
      });
      assert.match(await page.locator(".capture-note").textContent(), /WebGL/);
      assert.ok(await action("camera").isDisabled());
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  },
);
