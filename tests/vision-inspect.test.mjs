import test from "node:test";
import assert from "node:assert/strict";
import { maskedPixels, reviewTexture } from "../landscape/vision-inspect.ts";

test("a clipped analysis texture preserves source registration, real black pixels, missing data and abstentions", () => {
  const classes = {
    left: 7,
    top: 11,
    width: 2,
    height: 1,
    columns: 4,
    rows: 2,
    values: new Uint8Array([10, 80, 0, 0, 0, 0, 0, 0]),
  };
  const source = new Uint8ClampedArray(32).fill(40);
  source.fill(0, 8, 11);
  const rgba = maskedPixels({ valid: new Uint8Array([1, 0, 1, 1, 0, 1, 0, 1]), rgba: source });
  assert.deepEqual([...rgba.slice(4, 12)], [0, 0, 0, 0, 0, 0, 0, 255]);
  const r = { rgba, refined: { classes } };
  const predicted = reviewTexture(r, false, true);
  assert.equal(predicted.grid, classes);
  assert.deepEqual([...predicted.pixels.slice(0, 12)], [51, 94, 67, 208, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(reviewTexture(r, false, true).pixels, predicted.pixels);
  assert.equal(reviewTexture(r, true, false).pixels, rgba);
  const mix = reviewTexture(r, true, true).pixels;
  assert.deepEqual([...mix.slice(4, 16)], [0, 0, 0, 0, 0, 0, 0, 255, 40, 40, 40, 255]);
  assert.equal(reviewTexture(r, false, false), undefined);
  assert.equal(rgba[0], 40);
});
