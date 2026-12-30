import assert from "node:assert/strict";
import test from "node:test";
import { defaults, renderSurface } from "../landscape/paint.ts";
import { emptyEdits, emptyEvidence } from "../landscape/model.ts";

const frame = { left: 30.25, top: 55, width: 90, height: 25 };
const grid = (values, columns = values.length) => ({
  ...frame,
  values,
  columns,
  rows: values.length / columns,
});
const site = {
  boundary: [
    [0, 0],
    [150, 0],
    [150, 100],
    [0, 100],
  ],
};
const transparent = "00000000";

// Exercise every actual palette through the public surface renderer. Capture
// source RGBA before canvas premultiplication, and the registered draw bounds.
function paint(t) {
  const draws = [];
  globalThis.document = {
    createElement() {
      const canvas = {
        getContext: () => ({
          scale() {},
          beginPath() {},
          moveTo() {},
          lineTo() {},
          closePath() {},
          clip() {},
          strokeRect() {},
          setLineDash() {},
          fillRect() {
            assert.fail("Per-cell canvas draw");
          },
          createImageData(w, h) {
            return { data: new Uint8ClampedArray(w * h * 4) };
          },
          putImageData(image, x, y) {
            assert.equal(canvas.pixels, undefined);
            assert.deepEqual([x, y], [0, 0]);
            canvas.pixels = image.data;
          },
          drawImage(image, ...bounds) {
            assert.equal(this.imageSmoothingEnabled, false);
            assert.deepEqual(bounds, [frame.left, frame.top, frame.width, frame.height]);
            assert.equal(image.pixels.length, image.width * image.height * 4);
            draws.push(image.pixels);
          },
        }),
      };
      return canvas;
    },
  };
  t.after(() => {
    delete globalThis.document;
  });
  return (mode, e, extra = {}) => {
    draws.length = 0;
    renderSurface(site, e, { ...defaults(), mode, ...extra }, emptyEdits(), {}, {}, [0, 0], true);
    return draws;
  };
}
const hex = (data) => Buffer.from(data).toString("hex").match(/.{8}/g);

test("one ImageData upload renders a million cover cells with the original alpha and transparent holes", (t) => {
  const render = paint(t),
    e = emptyEvidence();
  const values = new Uint8Array(1024 * 1024).fill(10);
  values.set([0, 50, 80, 255, 60], 1022);
  e.cover.classes = grid(values, 1024);
  const draws = render("cover", e);
  assert.equal(draws.length, 1);
  assert.deepEqual(hex(draws[0].slice(1021 * 4, 1028 * 4)), [
    "335e43c2",
    transparent,
    "ac8880c2",
    "398bc9c2",
    transparent,
    "d7bb9fc2",
    "335e43c2",
  ]);
  e.inference = { classes: e.cover.classes };
  e.online = { refined: e.inference, points: [] };
  for (const mode of ["ai", "online"]) {
    const [pixels] = render(mode, e);
    assert.deepEqual(hex(pixels.slice(1021 * 4, 1024 * 4)), ["335e43d0", transparent, "ac8880d0"]);
    assert.equal(render(mode, e, { suggestions: false }).length, 0);
  }
});

test("landform classes, wetness and spectral bands preserve ramp edges and NoData", (t) => {
  const render = paint(t),
    e = emptyEvidence();
  e.terrain = {
    landform: grid(Uint8Array.of(1, 0, 8, 255)),
    wetness: grid(Float32Array.of(NaN, 0, 4, 6, 8, 10, 12)),
  };
  assert.deepEqual(hex(render("landforms", e)[0]), ["284d82c0", transparent, "823e35c0", transparent]);
  assert.deepEqual(hex(render("wetness", e)[0]), [
    transparent,
    "a5683bd0",
    "e6c783d0",
    "94c9bcd0",
    "338ab0d0",
    "234781d0",
    "234781d0",
  ]);
  e.photo = {
    ...frame,
    columns: 7,
    rows: 1,
    rgbn: Uint8Array.of(
      0, 0, 0, 0, 5, 1, 1, 3, 4, 1, 1, 4, 1, 1, 1, 10,
      5, 0, 1, 3, 255, 1, 1, 3, 5, 1, 1, 255,
    ),
  };
  assert.deepEqual(hex(render("index", e)[0]), [
    transparent, "645583dc", "e5c78adc", "185335dc", transparent, transparent, transparent,
  ]);
});

test("canopy thresholds and image-supported crown masks keep gaps transparent", (t) => {
  const render = paint(t),
    e = emptyEvidence();
  e.lidar = grid(Float32Array.of(NaN, 9, 10, 17, 60, 61));
  e.cover.canopy = grid(e.lidar.values.slice());
  const low = "477848a6",
    high = "204639c9";
  assert.deepEqual(hex(render("land", e)[0]), [transparent, transparent, low, low, low, high]);
  assert.deepEqual(hex(render("land", e, { chm: true })[0]), [
    transparent,
    transparent,
    transparent,
    low,
    low,
    high,
  ]);
  e.inference = { classes: grid(Uint8Array.of(10, 10, 0, 10, 30, 10)) };
  const draws = render("ai", e, { chm: true, match: true });
  assert.equal(draws.length, 2);
  assert.deepEqual(hex(draws[1]), [transparent, transparent, transparent, low, transparent, high]);
});

test("matching preserves the LiDAR threshold in both model views", (t) => {
  const render = paint(t),
    e = emptyEvidence();
  e.lidar = grid(Float32Array.of(9, 10, 12, 15, 21));
  e.inference = { classes: grid(Uint8Array.of(10, 10, 10, 0, 10)) };
  e.online = { refined: e.inference, points: [] };
  for (const mode of ["ai", "online"]) {
    const [, crowns] = render(mode, e, { match: true });
    assert.deepEqual(hex(crowns), [transparent, "477848a6", "477848a6", transparent, "477848a6"]);
  }
});
