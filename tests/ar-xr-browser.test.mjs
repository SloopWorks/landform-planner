import test from "node:test";
import assert from "node:assert/strict";

// Exercise the real WebGL shaders with well-defined synthetic poses and session events.
// Run in the same opt-in Chromium lane as the standalone offline study checks.
test(
  "immersive AR · two eyes, flag validation, tracking loss, room planes, session cleanup",
  {
    skip:
      process.env.LANDFORM_OFFLINE_BROWSER !== "1" &&
      "Run with LANDFORM_OFFLINE_BROWSER=1 and Playwright Chromium",
  },
  async (t) => {
    const { build } = await import("esbuild");
    const { chromium } = await import("playwright");
    const app = await build({
      entryPoints: ["landscape/ar-xr.ts"],
      bundle: true,
      format: "iife",
      write: false,
      globalName: "FieldXR",
      platform: "browser",
    });
    const browser = await chromium.launch({
      args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("https://field.test/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<main id='far-immersive'><div class='far-xr-panel'><span>Info</span><button>Reset</button><div id='far-xr-tools' hidden></div></div><section class='far-xr-panel' hidden><div id='far-xr-legend'></div></section></main>",
      }),
    );
    await page.goto("https://field.test/");
    await page.addScriptTag({ content: app.outputFiles[0].text });
    const output = await page.evaluate(async () => {
      const messages = [],
        errors = [];
      const root = document.querySelector("main");
      const matrix = (x = 0, y = 0, z = 0) =>
        new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
      const pose = (m) => ({ transform: { matrix: m } });
      const views = [-0.032, 0.032].map((eye) => ({
        projectionMatrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1.002, -1, 0, 0, -0.1001, 0]),
        transform: { inverse: { matrix: matrix(eye, -1.5, 0) } },
      }));
      function count() {
        const pixels = new Uint8Array(640 * 320 * 4);
        gl.readPixels(0, 0, 640, 320, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        const stats = {
          left: 0,
          right: 0,
          labels: 0,
          alpha: 0,
          mesh: 0,
          fieldTint: 0,
          gold: 0,
          centeredGold: 0,
        };
        for (let i = 0; i < pixels.length; i += 4) {
          const [r, g, b, a] = pixels.subarray(i, i + 4);
          if (r > 205 && g < 50 && b > 75) stats[(i / 4) % 640 >= 320 ? "right" : "left"]++;
          if (a && i > 640 * 4 * 179) stats.labels++;
          if (r > 210 && g > 160 && b < 90 && i < 640 * 4 * 179) {
            stats.gold++;
            if (Math.abs(i / (640 * 4) - 160) < 8) stats.centeredGold++;
          }
          if (a) stats.alpha++;
          if (g > 130 && r < 40 && b < 50) stats.mesh++;
          if (g > 75 && r < 15 && b < 15 && a <= 115) stats.fieldTint++;
        }
        const error = gl.getError();
        if (error) errors.push(error);
        return stats;
      }
      let gl,
        session,
        space,
        frameCallback,
        ends = 0,
        deletes = 0,
        cancels = 0,
        t0 = 0,
        sessionEnd = 0,
        options;
      Object.defineProperty(WebGLRenderingContext.prototype, "makeXRCompatible", { value: async () => {} });
      window.XRWebGLLayer = class {
        constructor(_, context) {
          gl = context;
          gl.canvas.width = 640;
          gl.canvas.height = 320;
          this.framebuffer = null;
        }
        getViewport(view) {
          return {
            x: views.indexOf(view) * 320,
            y: 0,
            width: 320,
            height: 320,
          };
        }
      };
      const xr = {
        isSessionSupported: async (m) => m === "immersive-ar",
        requestSession: async (m, opts) => {
          options = opts.optionalFeatures;
          return session;
        },
      };
      Object.defineProperty(navigator, "xr", { value: xr });
      function setup(room) {
        space = new EventTarget();
        session = Object.assign(new EventTarget(), {
          visibilityState: "visible",
          enabledFeatures: room ? ["plane-detection"] : ["hit-test", "anchors", "dom-overlay"],
          environmentBlendMode: "alpha-blend",
          domOverlayState: room ? null : { type: "screen" },
          requestReferenceSpace: async (kind) => (kind === "local" ? space : new EventTarget()),
          requestHitTestSource: room ? undefined : async () => ({ cancel: () => cancels++ }),
          updateRenderState: () => {},
          requestAnimationFrame: (cb) => {
            frameCallback = cb;
            return 1;
          },
          cancelAnimationFrame: () => {
            frameCallback = null;
          },
          async end() {
            sessionEnd++;
            this.dispatchEvent(new Event("end"));
          },
        });
      }
      const tint = document.createElement("canvas");
      tint.width = tint.height = 4;
      const ctx = tint.getContext("2d");
      ctx.fillStyle = "#00ff00";
      ctx.fillRect(0, 0, 4, 4);
      const cfg = {
        a: [5, 5, 10],
        b: [15, 5, 10],
        center: [5, 5, 10],
        spanFt: 10,
        tabletop: false,
        root,
        terrain: {
          width: 10,
          height: 10,
          sample: (x, y) => [x, y, 10],
          tint,
          opacity: 1,
        },
        legend: [
          {
            id: "soil",
            title: "Soil groups",
            items: ["A", "B", "C", "D"].map((label) => ({
              color: "#00ff00",
              label,
            })),
          },
        ],
        layers: [
          {
            id: "keylines",
            title: "Keylines",
            color: "#ff0088",
            weight: 6,
            paths: [
              {
                id: "K1",
                points: [
                  [0, 5, 10],
                  [10, 5, 10],
                ],
              },
            ],
            pins: [],
          },
        ],
        report: (t) => messages.push(t),
        end: () => ends++,
      };
      cfg.layers.push({
        ...cfg.layers[0],
        id: "contours",
        title: "Contours",
        color: "#0088cc",
      });
      function frame(x = 0, tracked = true, room = false, pitch = 0, offset = 0) {
        const hit = matrix(x, 0, -3),
          viewer = matrix(offset, 1.5, 0);
        if (room) {
          viewer[9] = Math.sin(Math.atan(0.5) + pitch);
          viewer[10] = Math.cos(Math.atan(0.5) + pitch);
          viewer[5] = viewer[10];
          viewer[6] = -viewer[9];
        }
        for (const view of views) {
          const inv = view.transform.inverse.matrix;
          inv[5] = viewer[5];
          inv[6] = viewer[9];
          inv[9] = viewer[6];
          inv[10] = viewer[10];
          inv[12] = (view === views[0] ? -0.032 : 0.032) - offset;
          inv[13] = -1.5 * inv[5];
          inv[14] = -1.5 * inv[6];
        }
        const plane = {
          orientation: "horizontal",
          planeSpace: { matrix: hit },
          polygon: [
            { x: -1, z: -1 },
            { x: 1, z: -1 },
            { x: 1, z: 1 },
            { x: -1, z: 1 },
          ],
        };
        const f = {
          getViewerPose: () => ({
            ...pose(viewer),
            views,
            emulatedPosition: !tracked,
          }),
          getPose: (obj) => pose(obj.matrix),
          getHitTestResults: () => [
            {
              getPose: () => pose(hit),
              createAnchor: async () => ({
                anchorSpace: { matrix: hit },
                delete: () => deletes++,
              }),
            },
          ],
          detectedPlanes: new Set([plane]),
        };
        const cb = frameCallback;
        frameCallback = null;
        cb((t0 += 16), f);
      }
      function aim(x, room = false) {
        frame(x, true, room);
        frame(x, true, room);
        session.dispatchEvent(new Event("select"));
        frame(x, true, room);
      }
      const button = {};
      function send(type) {
        session.dispatchEvent(Object.assign(new Event(type), { inputSource: button }));
      }
      // Shift sideways and pitch to hit x, y on the level panel plane,
      // starting from a head pose pitched down over the terrain.
      function look(x, y) {
        frame(0, true, true, -Math.atan(0.5) - Math.atan(y / 1.4), x);
      }
      function pick(x, y) {
        look(x, y);
        send("selectstart");
        send("select");
        send("selectend");
        look(x, y);
      }
      function drag(x, y, dx, dy) {
        look(x, y);
        send("selectstart");
        look(x + dx, y + dy);
        send("select");
        send("selectend");
        look(0, 0);
      }
      setup(false);
      const active = new AbortController();
      const water = {
        id: "flow",
        title: "Drainage",
        color: "#54d9ff",
        paths: [
          {
            id: "F",
            label: "Runoff 1 · max 2 ha · edge",
            points: [
              [0, 3, 10],
              [10, 3, 10],
            ],
          },
        ],
        pins: [],
      };
      const control = await FieldXR.startXR({
        ...cfg,
        available: [...cfg.layers, water],
        signal: active.signal,
      });
      const beforeSelect = (selector) =>
        document
          .querySelector(selector)
          .dispatchEvent(new Event("beforexrselect", { cancelable: true, bubbles: true }));
      const blocked = !beforeSelect("button") && !beforeSelect("span") && beforeSelect("main");
      aim(0);
      const one = count();
      await Promise.resolve();
      aim(1.2);
      const rejected = count();
      aim(3.048);
      await Promise.resolve();
      frame();
      const aligned = count();
      const tools = root.querySelector("#far-xr-tools");
      const press = (id) => tools.querySelector('[data-command="' + id + '"]').click();
      press("menu");
      const noFieldBlackout = !tools.querySelector('[data-command="Black"]');
      const noFieldTransform = !tools.querySelector('[data-command="turn"]');
      press("legend");
      const firstKey = tools.innerText;
      press("next-key");
      const secondKey = tools.innerText;
      const lines = tools.querySelectorAll(".far-key-row .lk-line").length;
      press("layers");
      press("flow-inspect");
      frame();
      // The headset, anchor and all layers stay still. Only the flow shader
      // can change these pixels, and the pause command must freeze both eyes.
      function stereo() {
        const pixels = new Uint8Array(640 * 320 * 4);
        gl.readPixels(0, 0, 640, 320, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        const sums = [0, 0];
        for (let i = 0; i < pixels.length; i += 4) {
          const x = (i / 4) % 640,
            eye = +(x >= 320);
          sums[eye] += (x + 1) * (pixels[i] + pixels[i + 1] + pixels[i + 2]);
        }
        return sums;
      }
      const initialWater = stereo();
      t0 += 110;
      frame();
      const movingWater = stereo();
      press("menu");
      press("flow-play");
      press("flow-speed");
      const speed = tools.querySelector('[data-command="flow-speed"]').textContent;
      t0 += 110;
      frame();
      const stillWater = stereo();
      press("layer-flow");
      frame();
      const beforeMarks = stereo();
      control.updateSharedLayer(
        {
          ...water,
          id: "shared-marks",
          title: "Shared marks",
          color: "#dddd22",
          pins: [{ point: [7, 3, 10], label: "Outlet" }],
        },
        true,
      );
      const sharedButton = tools.querySelector('[data-command="layer-shared-marks"]');
      const sharedActive = sharedButton?.getAttribute("aria-pressed");
      frame();
      const withMarks = stereo();
      control.updateSharedLayer(undefined, false);
      frame();
      const marksCleared = !tools.querySelector('[data-command="layer-shared-marks"]');
      const afterMarks = stereo();
      press("layer-keylines");
      press("legend");
      press("next-key");
      const hiddenKey = tools.innerText;
      const pin = root.querySelector("#far-xr-legend");
      press("pin");
      const pinBefore = pin.innerText;
      press("menu");
      frame();
      const off = count();
      press("layer-keylines");
      press("menu");
      const pinAfter = pin.innerText;
      press("menu");
      press("layer-keylines");
      press("layer-contours");
      press("menu");
      const pinClamped = pin.innerText;
      pin.querySelector('[data-command="pin"]').click();
      press("menu");
      press("layer-keylines");
      press("layer-contours");
      frame(0, false);
      const lost = count();
      frame();
      const restored = count();
      space.dispatchEvent(new Event("reset"));
      frame();
      const cleared = count();
      // Complete the anchor promise after stop. It must be disposed exactly once.
      aim(0);
      active.abort();
      const stoppedOnAbort = !frameCallback && sessionEnd === 1;
      control.stop();
      control.stop();
      await Promise.resolve();
      setup(true);
      // This 10 ft study is offset inside a much larger DEM. The tint covers
      // just that footprint. Verify that the original texture UVs survive cropping.
      tint.width = tint.height = 40;
      ctx.fillStyle = "#00ff00";
      ctx.fillRect(20, 20, 10, 10);
      const enabled = [];
      const table = await FieldXR.startXR({
        ...cfg,
        onLayers: (layers) => enabled.push(layers.has("keylines")),
        tabletop: true,
        surfacePlacement: true,
        center: [25, 25, 10],
        layers: [...cfg.layers, water].map((layer) => ({
          ...layer,
          paths: [
            {
              id: layer.id === "flow" ? "F" : "K1",
              points:
                layer.id === "flow"
                  ? [
                      [20, 21, 10],
                      [30, 21, 10],
                    ]
                  : [
                      [20, 25, 10],
                      [30, 25, 10],
                    ],
            },
          ],
        })),
        terrain: { ...cfg.terrain, width: 40, height: 40 },
      });
      look(0, 0);
      drag(-0.33, 0.25, 0, -0.86); // cover the placement ring with status
      aim(0, true);
      const blockedByStatus = count();
      pick(0, -0.61); // restore the layout without accepting a surface hit
      const resetBeforePlacement = count();
      aim(0, true);
      const tabletop = count();
      const firstTableWater = stereo();
      t0 += 145;
      frame(0, true, true);
      const secondTableWater = stereo();
      // Headset without DOM controls. Select opens a menu in front of the viewer.
      // Look toward Black then back to the first layer and the Back button.
      function menuAction(v) {
        pick(0, (0.5 - v) * 0.72);
      }
      menuAction(0.5);
      menuAction(0.305);
      const black = count();
      menuAction(0.455); // Pause flow on the new third row
      menuAction(0.577);
      menuAction(0.577);
      frame(0, false, true);
      const interrupted = count();
      frame(0, true, true);
      const recovered = count();
      const pausedTableWater = stereo();
      t0 += 140;
      frame(0, true, true);
      const frozenTableWater = stereo();
      session.dispatchEvent(new Event("squeeze"));
      frame(0, true, true);
      const squeeze = count();
      aim(0, true);
      session.visibilityState = "visible-blurred";
      session.dispatchEvent(new Event("visibilitychange"));
      frame(0, true, true);
      const paused = count();
      session.visibilityState = "visible";
      frame(0, true, true);
      const resumed = count();
      session.dispatchEvent(new Event("end"));
      table.stop();
      setup(true);
      session.enabledFeatures = [];
      const missing = await FieldXR.startXR(cfg).catch((error) => error.message);

      // The low tabletop needs neither room mapping nor a tap. Check both
      // headset panels against a real WebGL frame and WebXR select events.
      setup(true);
      session.enabledFeatures = [];
      ctx.fillRect(0, 0, 40, 40);
      const lowConfig = {
        ...cfg,
        tabletop: true,
        layoutScope: "synthetic",
        layers: [
          {
            ...cfg.layers[0],
            paths: [
              ...cfg.layers[0].paths,
              {
                id: "K2",
                points: [
                  [0, 7.5, 10],
                  [10, 7.5, 10],
                ],
              },
            ],
          },
          cfg.layers[1],
        ],
        onLayers: (layers) => enabled.push(layers.has("keylines")),
      };
      const low = await FieldXR.startXR(lowConfig);
      frame(0, true, true);
      const initial = count();
      const lowOptions = options;
      const key = "landform.xr.headset.1.synthetic";
      drag(-0.33, 0.25, -0.15, 0.12); // move status
      drag(0.18, 0.37, 0.08, -0.06); // reshape status
      pick(0, -0.9); // controls must open on the horizon
      pick(0, 0.14); // Black VR
      const dark = count();
      drag(-0.37, 0.32, 0.16, 0.09); // move controls
      drag(0.53, 0.41, 0.22, 0.07); // reshape controls
      pick(0.16, 0.128); // Keylines at their adjusted projected location
      const saved = localStorage.getItem(key);
      look(-0.29, 0.38);
      send("selectstart");
      look(-0.5, 0.39);
      frame(0, false, true); // Tracking loss must cancel the preview.
      frame(0, true, true);
      send("select");
      send("selectend");
      const savedOnLoss = localStorage.getItem(key) === saved;
      low.stop();

      setup(true);
      session.enabledFeatures = [];
      const restart = await FieldXR.startXR(lowConfig);
      frame(0, true, true);
      pick(0, -0.9);
      pick(0.16, 0.128);
      pick(0.16, 0.38); // reset layout on moved controls
      const resetLayout = localStorage.getItem(key) === null;
      pick(0.16, 0.14); // recentered on the current viewer
      const resetDark = count();
      session.dispatchEvent(new Event("squeeze"));
      frame(0, true, true);
      const resetLow = count();
      // Turn and zoom together using two tracked sources. Releasing either
      // must not open the menu, click through or lose the adjusted view.
      const l = { gripSpace: { matrix: matrix(-0.1, 1, 0) } };
      const r = { gripSpace: { matrix: matrix(0.1, 1, 0) } };
      const hand = (inputSource, type) =>
        session.dispatchEvent(Object.assign(new Event(type), { inputSource }));
      hand(l, "selectstart");
      hand(r, "selectstart");
      look(0, -0.9);
      r.gripSpace.matrix = matrix(-0.1, 1, 0.4);
      look(0, -0.9);
      for (const source of [r, l]) {
        hand(source, "select");
        hand(source, "selectend");
      }
      look(0, 0);
      const rotated = messages.at(-1);
      // One hand starts on the model, the other over Move. A release over
      // Reset layout must not move a panel, reset it, or activate controls.
      look(0, -0.9);
      hand(l, "selectstart");
      look(-0.33, 0.25);
      hand(r, "selectstart");
      look(0, 0.25);
      for (const source of [r, l]) {
        hand(source, "select");
        hand(source, "selectend");
      }
      look(0, 0);
      const noGrab = !localStorage.getItem(key);
      pick(0, 0); // open menu
      pick(-0.28, -0.315); // Turn & zoom
      pick(0, 0.042); // left
      look(0, 0);
      const turned = messages.at(-1);
      pick(0.28, -0.315); // Reset view
      pick(-0.28, -0.315); // Layers
      pick(0, 0.042); // Restore Keylines
      pick(-0.37, 0.23); // back to model
      look(0, -1.05);
      const highlighted = count();
      const preview = messages.at(-1);
      // The next rendered pose has already moved off the feature.
      // Select must use the highlight the wearer actually saw.
      send("selectstart");
      send("select");
      send("selectend");
      look(0, 0);
      const locked = messages.at(-1);
      // Blank card regions and clear space leave the page and selection alone.
      pick(0, 0);
      pick(0, -0.8);
      look(0, -1.4);
      const hovered = count().centeredGold;
      const stillFirst = messages.at(-1);
      // Return to a blank part of the HUD before the next animation frame.
      // The release was over K2 so it must replace K1, not hit the panel.
      send("selectstart");
      send("select");
      send("selectend");
      look(0, 0);
      const second = messages.at(-1);
      look(0, -1.4);
      l.gripSpace.matrix = matrix(-0.1, 1, 0);
      r.gripSpace.matrix = matrix(0.1, 1, 0);
      hand(l, "selectstart");
      hand(r, "selectstart");
      look(0, -1.4);
      l.gripSpace.matrix = matrix(0, 1.2, -0.5);
      r.gripSpace.matrix = matrix(0, 1, -0.1);
      look(0, -0.8);
      const moved = messages.at(-1);
      session.dispatchEvent(Object.assign(new Event("inputsourceschange"), { removed: [l] }));
      hand(r, "select");
      hand(r, "selectend");
      look(0, -0.8);
      const released = messages.at(-1);
      pick(-0.37, 0.23); // close details
      pick(0, 0);
      pick(0.28, -0.315); // Legend
      pick(-0.14, -0.315); // Pin legend
      drag(0.51, 0.42, -0.43, 0);
      drag(0.47, 0.42, 0.07, 0.1);
      const pinned = JSON.parse(localStorage.getItem(key))?.legend;
      restart.stop();
      setup(true);
      const reopened = await FieldXR.startXR(lowConfig);
      frame(0, true, true);
      look(0, 0);
      const visibleKey = count();
      pick(0.2, -0.075); // Unpin at the saved position
      look(0, 0);
      const hiddenLegend = count();
      reopened.stop();
      // Two fingers can finish just before a browser maps the last contact
      // to a single select. It must not open the feature under the reticle.
      setup(false);
      const touch = await FieldXR.startXR({
        ...lowConfig,
        credit:
          "Synthetic study with a long survey credit that spills over to the next page on a narrow card.",
      });
      look(0, -1.05);
      root.style.height = "600px";
      const content = tools.parentElement;
      content.style.cssText = "width: 180px; height: 96px; overflow-y: auto";
      const pointer = (type, pointerId, x, y = 220) =>
        root.dispatchEvent(
          new PointerEvent(type, {
            pointerType: "touch",
            pointerId,
            clientX: x,
            clientY: y,
          }),
        );
      pick(0, -1.05);
      press("farther");
      look(0, -1.05);
      const firstCard = tools.innerText;
      content.scrollTop = content.scrollHeight;
      const scrolled = content.scrollTop > 0;
      tools.querySelector('[data-command="more-detail"]').focus();
      press("more-detail");
      const pageVisible = scrolled && content.scrollTop === 0 && tools.innerText !== firstCard;
      press("nearer");
      pick(0, -1.4);
      const secondCard = tools.innerText;
      pointer("pointerdown", 1, 100);
      pointer("pointerdown", 2, 200);
      pointer("pointermove", 1, 100, 100);
      pointer("pointermove", 2, 200, 100);
      look(0, -1.05);
      const dragged = messages.at(-1);
      pointer("pointerup", 1, 100, 100);
      pointer("pointerup", 2, 200, 100);
      send("select");
      look(0, -1.05);
      const retainedCard = tools.innerText;
      touch.reset();
      look(0, -1.05);
      pointer("pointerdown", 1, 100);
      pointer("pointerdown", 2, 200);
      pointer("pointermove", 2, 300);
      pointer("pointerup", 1, 100);
      pointer("pointerup", 2, 300);
      send("select");
      look(0, -1.05);
      const noTap = !tools.querySelector(".far-key-row") && messages.at(-1).includes("K1");
      touch.stop();
      // A single contact that straddles a tracking gap must not select the
      // feature under the recovered pose, even with a late screen select.
      setup(false);
      const interruptedTouch = await FieldXR.startXR(lowConfig);
      look(0, -1.05);
      pointer("pointerdown", 3, 100);
      frame(0, false);
      look(0, -1.05);
      send("select");
      look(0, -1.05);
      pointer("pointerup", 3, 100);
      send("select");
      look(0, -1.05);
      const noStaleTap = !tools.querySelector(".far-key-row") && messages.at(-1).includes("K1");
      interruptedTouch.stop();
      const interaction = {
        rotated,
        turned,
        highlighted,
        preview,
        locked,
        hovered,
        stillFirst,
        second,
        moved,
        released,
        firstCard,
        pageVisible,
        secondCard,
        dragged,
        retainedCard,
        pinned,
        visibleKey,
        hiddenLegend,
        noGrab,
        noTap,
        noStaleTap,
      };
      const panels = {
        initial,
        lowOptions,
        dark,
        saved: JSON.parse(saved),
        savedOnLoss,
        resetLayout,
        resetDark,
        resetLow,
      };

      // Abort before permission, then release the late grant. Never allocate
      // a layer or notify the next session's UI about this discarded attempt.
      setup(false);
      const oldLayer = gl,
        before = sessionEnd;
      const permission = Promise.withResolvers();
      const grant = xr.requestSession;
      let prompts = 0;
      xr.requestSession = () => {
        prompts++;
        return permission.promise;
      };
      const start = (signal) =>
        FieldXR.startXR({ ...cfg, signal }).then(
          (controls) => {
            controls.stop();
            return "Unexpected start";
          },
          (error) => error.name,
        );
      const beforeNextTask = (p) =>
        Promise.race([p, new Promise((resolve) => setTimeout(() => resolve("Still pending"), 0))]);
      const expired = new AbortController();
      expired.abort();
      const alreadyAborted = start(expired.signal);
      const late = new AbortController();
      const waiting = start(late.signal);
      late.abort();
      const pendingGrant = sessionEnd === before;
      const reasons = await beforeNextTask(Promise.all([alreadyAborted, waiting]));
      permission.resolve(session);
      await Promise.resolve();
      const discarded = gl === oldLayer && sessionEnd === before + 1 && !frameCallback;

      // Ending a granted session must not wait for reference-space tracking.
      xr.requestSession = grant;
      setup(false);
      const local = Promise.withResolvers(),
        requested = Promise.withResolvers();
      let spaces = 0;
      session.requestReferenceSpace = () => {
        spaces++;
        requested.resolve();
        return local.promise;
      };
      const opening = new AbortController();
      const pendingSpace = start(opening.signal);
      await requested.promise;
      opening.abort();
      const stoppedDuringSetup = sessionEnd === before + 2 && !frameCallback;
      const spaceReason = await beforeNextTask(pendingSpace);
      local.resolve(space);
      await Promise.resolve();
      return {
        messages,
        errors,
        cancellation: {
          stoppedOnAbort,
          prompts,
          pendingGrant,
          reasons,
          spaceReason,
          discarded,
          spaces,
          stoppedDuringSetup,
        },
        closes: [ends, deletes, cancels, sessionEnd],
        blocked,
        one,
        rejected,
        aligned,
        lost,
        restored,
        cleared,
        tabletop,
        blockedByStatus,
        resetBeforePlacement,
        noFieldBlackout,
        noFieldTransform,
        pinBefore,
        pinAfter,
        pinClamped,
        firstKey,
        secondKey,
        lines,
        hiddenKey,
        firstTableWater,
        secondTableWater,
        pausedTableWater,
        frozenTableWater,
        initialWater,
        movingWater,
        stillWater,
        beforeMarks,
        withMarks,
        afterMarks,
        sharedActive,
        marksCleared,
        speed,
        off,
        black,
        enabled,
        interrupted,
        recovered,
        squeeze,
        paused,
        resumed,
        missing,
        panels,
        interaction,
        options,
        pending: !!frameCallback,
      };
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(output.errors, []);
    assert.deepEqual(output.cancellation, {
      stoppedOnAbort: true,
      prompts: 1,
      pendingGrant: true,
      reasons: ["AbortError", "AbortError"],
      spaceReason: "AbortError",
      discarded: true,
      spaces: 1,
      stoppedDuringSetup: true,
    });
    assert.deepEqual(output.closes, [7, 3, 1, 9]);
    assert.ok(output.options.includes("plane-detection"));
    assert.match(output.firstKey, /Soil groups/);
    assert.match(output.secondKey, /Keylines/);
    assert.equal(output.lines, 2);
    assert.doesNotMatch(output.hiddenKey, /Keylines/);
    assert.ok(output.blocked);
    assert.equal(output.one.left, 0);
    assert.equal(output.rejected.left, 0);
    assert.ok(output.messages.some((m) => m.includes("Expected")));
    assert.ok(output.messages.some((m) => m.includes("XR anchors")));
    assert.ok(output.aligned.left > 75 && output.aligned.right > 75);
    assert.ok(output.aligned.fieldTint > 100);
    assert.equal(output.lost.alpha, 0);
    assert.ok(output.restored.left > 75);
    assert.equal(output.cleared.left, 0);
    assert.equal(output.blockedByStatus.left, 0);
    assert.equal(output.resetBeforePlacement.left, 0);
    assert.ok(output.tabletop.left > 30 && output.tabletop.labels > 50);
    assert.ok(output.tabletop.mesh > 100);
    assert.equal(output.noFieldBlackout, true);
    assert.equal(output.noFieldTransform, true);
    assert.doesNotMatch(output.pinBefore, /Keylines/);
    assert.match(output.pinAfter, /Keylines/);
    assert.match(output.pinClamped, /Soil groups/);
    assert.doesNotMatch(output.pinClamped, /Keylines|Contours|More/);
    assert.ok(output.messages.some((m) => m.includes("Runoff 1 · max 2 ha · edge")));
    assert.equal(output.speed, "2× motion");
    for (let eye = 0; eye < 2; eye++) assert.notEqual(output.initialWater[eye], output.movingWater[eye]);
    assert.deepEqual(output.movingWater, output.stillWater);
    assert.equal(output.sharedActive, "true");
    assert.equal(output.marksCleared, true);
    for (let eye = 0; eye < 2; eye++) assert.notEqual(output.withMarks[eye], output.beforeMarks[eye]);
    assert.deepEqual(output.beforeMarks, output.afterMarks);
    for (let eye = 0; eye < 2; eye++)
      assert.notEqual(output.firstTableWater[eye], output.secondTableWater[eye]);
    assert.deepEqual(output.pausedTableWater, output.frozenTableWater);
    assert.equal(output.off.left, 0);
    assert.equal(output.black.alpha, 640 * 320);
    const { initial, lowOptions, dark, saved, savedOnLoss, resetLayout, resetDark, resetLow } = output.panels;
    assert.deepEqual(lowOptions, ["hand-tracking", "dom-overlay"]);
    assert.ok(initial.left > 100 && initial.right > 100 && initial.labels > 50);
    assert.equal(dark.alpha, 640 * 320);
    const rounded = (rect) => Object.fromEntries(Object.entries(rect).map(([k, v]) => [k, +v.toFixed(3)]));
    assert.deepEqual(rounded(saved.status), {
      x: -0.15,
      y: 0.28,
      width: 1.08,
      height: 0.32,
    });
    assert.deepEqual(rounded(saved.controls), {
      x: 0.16,
      y: 0.09,
      width: 1.34,
      height: 0.65,
    });
    assert.equal(savedOnLoss, true);
    assert.equal(resetLayout, true);
    assert.equal(resetDark.alpha, 640 * 320);
    assert.ok(resetLow.alpha < resetDark.alpha && resetLow.mesh > 100);
    const { rotated, turned, highlighted, preview, locked, pinned, visibleKey, hiddenLegend } =
      output.interaction;
    assert.ok(output.interaction.noGrab && output.interaction.noTap && output.interaction.noStaleTap);
    assert.match(rotated, /200% · 90°/);
    assert.match(turned, /200% · 75°/);
    assert.ok(highlighted.gold > 50 && highlighted.left && highlighted.right);
    assert.match(preview, /Keylines.*K1.*Horizontal length 10 ft/);
    assert.equal(locked, preview);
    const { hovered, stillFirst, second, moved, released, firstCard, secondCard, dragged, retainedCard } =
      output.interaction;
    assert.equal(stillFirst, locked);
    assert.ok(hovered > 50, "the gold line follows K2 while details remain on K1");
    assert.match(second, /Keylines.*K2/);
    assert.match(moved, /K2.*200% · 90°.*1\.50 m away/);
    assert.equal(released, second);
    assert.equal(output.interaction.pageVisible, true);
    assert.match(firstCard, /Keylines.*K1/);
    assert.match(secondCard, /Keylines.*K2/);
    assert.match(dragged, /K2.*100% · 0°.*1\.50 m away/);
    assert.equal(retainedCard, secondCard);
    assert.deepEqual(rounded(pinned), { x: 0.47, y: 0.15, width: 0.81, height: 0.55 });
    assert.ok(visibleKey.labels > hiddenLegend.labels + 200);
    assert.deepEqual(output.enabled, [false, true, false, false, true]);
    assert.equal(output.recovered.left, output.tabletop.left);
    assert.equal(output.interrupted.alpha, 0);
    assert.equal(output.recovered.alpha, output.tabletop.alpha);
    assert.ok(output.tabletop.alpha - output.tabletop.labels < 7500);
    assert.equal(output.squeeze.mesh, 0);
    assert.equal(output.squeeze.left, 0);
    assert.equal(output.paused.alpha, 0);
    assert.equal(output.resumed.mesh, 0);
    assert.match(output.missing, /surface detection/);
    assert.equal(output.pending, false);
  },
);
