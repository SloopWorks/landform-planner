import assert from "node:assert/strict";
import test from "node:test";
import { clearLocator, drawLocator } from "../landscape/ar-map.ts";
import { imageAsset } from "../landscape/ar-surfaces.ts";
import { planImage } from "../landscape/landmark-images.ts";

const preview = "data:image/png;base64,temporary";
const original = "blob:original";

function study(t) {
  const view = { site: { dataset: { live: true } }, ground: () => 15 };
  const draws = [];
  const pixels = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });
  const ctx = {
    drawImage: img => draws.push(img.src),
    getImageData: (_x, _y, width, height) => pixels(width, height),
    createImageData: pixels,
    putImageData() {},
  };
  globalThis.window = { LandformAerialTextures: { "example.jpg": "data:image/jpeg;base64,example" } };
  globalThis.document = {
    querySelector: selector => ({ getAttribute: () => selector.includes("aerial") ? preview : "relief" }),
    createElement: () => ({ getContext: () => ctx }),
  };
  globalThis.Image = class {
    width = 8;
    height = 8;
    async decode() {}
  };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.Image;
  });
  return { view, draws };
}

test("the field viewers require a registered original when only the map has a preview", async t => {
  const { view, draws } = study(t);
  assert.equal(imageAsset(view, "aerial"), undefined);
  assert.equal(imageAsset(view, "hillshade"), "relief");
  const background = await planImage(view, 100, 50);
  assert.equal(background.aerial, false);
  assert.deepEqual(background.hints, []);
  assert.deepEqual(draws, []);
  view.site.dataset = { aerial: "example.jpg" };
  assert.equal(imageAsset(view, "aerial"), window.LandformAerialTextures["example.jpg"]);
  delete view.site.dataset;
  assert.equal(imageAsset(view, "aerial"), "assets/forsyth-aerial.jpg");
});

test("landmark matching rechecks the original after decode before drawing or finding corners", async t => {
  const { view, draws } = study(t);
  view.site.dataset.aerial = original;
  assert.equal((await planImage(view, 100, 50)).aerial, true);
  assert.deepEqual(draws, [original]);
  for (const replacement of [undefined, "blob:replacement"]) {
    view.site.dataset.aerial = original;
    const pending = planImage(view, 100, 50);
    view.site.dataset.aerial = replacement;
    const background = await pending;
    assert.deepEqual(draws, [original]);
    assert.equal(background.aerial, false);
    assert.deepEqual(background.hints, []);
  }
});

test("closing Field AR releases both the locator and its cached backing image", t => {
  globalThis.window = { devicePixelRatio: 1 };
  t.after(() => { delete globalThis.window; });
  const canvases = [];
  const ownerDocument = {
    createElement() {
      const canvas = { ownerDocument, clientWidth: 48, clientHeight: 48 };
      const ctx = new Proxy({
        canvas,
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        measureText: () => ({ width: 10 }),
      }, { get: (target, key) => target[key] ?? (() => {}) });
      canvas.getContext = () => ctx;
      canvases.push(canvas);
      return canvas;
    },
  };
  const locator = ownerDocument.createElement();
  const params = {
    width: 20, height: 20, sample: (x, y) => [x, y, 10], layers: [], a: [0, 0, 10], b: [10, 10, 10],
    image: { complete: true, naturalWidth: 8, currentSrc: original },
  };
  drawLocator(locator, params);
  const backing = canvases[1];
  assert.ok(locator.width && backing.width);
  clearLocator(locator);
  assert.equal(locator.width, 0);
  assert.equal(backing.width, 0);
  const count = canvases.length;
  drawLocator(locator, params);
  assert.ok(canvases.length > count, "The previous cache entry was discarded");
});
