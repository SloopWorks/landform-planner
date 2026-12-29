import assert from "node:assert/strict";
import test from "node:test";
import {
  along,
  axes,
  corrected,
  lens,
  locate,
  look,
  nearestOnPath,
  projector,
  raise,
  sight,
  viewpoint,
} from "../landscape/ar-math.ts";
import { gridMesh, labelVisible } from "../landscape/ar-render.ts";

const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-7, x + " ≠ " + y);
test("rear projection keeps the base of B at the sight in all quadrants and respects camera cropping", () => {
  const a = [1800, 3000, 801];
  for (const target of [
    [1810, 3000, 801],
    [1700, 2900, 810],
    [1720, 3110, 800],
    [1850, 2890, 816],
  ]) {
    const raw = { heading: 354, pitch: -10, roll: 8 };
    const offset = sight(a, target, 5.25, raw);
    const camera = {
      ...corrected(raw, offset),
      eye: raise(a, 5.25),
      focal: 590,
      width: 410,
      height: 800,
      range: 300,
    };
    const px = projector(camera)(target);
    near(px.x, 205);
    near(px.y, 400);
    const { forward, right, up } = axes(camera);
    for (const axis of [forward, right, up]) near(Math.hypot(...axis), 1);
    near(
      forward.reduce((s, n, i) => s + n * right[i], 0),
      0,
    );
    assert.equal(projector(camera)(a.map((n, i) => n - 100 * forward[i])), undefined);
  }
  near(lens(360, 800, 90, { videoWidth: 720, videoHeight: 1280 }), 400);
  near(lens(720, 640, 90, { videoWidth: 1280, videoHeight: 720 }), (1280 * 640) / 720 / 2);
  assert.throws(() => sight(a, [1809, 3000, 801], 5), /3 m/);
  assert.throws(() => sight(a, [1900, 3000, 801], 5, { heading: 0, pitch: 0, roll: 38 }), /upright/);
});
test("GPS rejects missing, inaccurate, old and off-grid readings. Projected north follows the local grid.", () => {
  const t = { toLocal: (lon, lat) => [lat * 100, lon * 100], toGeo: (x, y) => [y / 100, x / 100] };
  const sample = (x, y) => (x > 0 ? [x, y, 105] : undefined);
  const fix = { lon: 1, lat: 2, timestamp: 100000, accuracyM: 3 };
  const q = locate(t, sample, fix, 100001);
  assert.deepEqual(q.ground, [200, 100, 105]);
  near(q.correction, 90);
  for (const change of [{ accuracyM: 70 }, { accuracyM: 0 }, { timestamp: 1 }, { lat: -4 }, { lat: NaN }]) {
    assert.ok(locate(t, sample, { ...fix, ...change }, 100001).reason);
  }
  assert.ok(locate(null, sample, fix, 100001).reason);
});
test("nearest distance and station interpolate sloping lines, no triangles bridge missing terrain samples", () => {
  const path = {
    points: [
      [0, 0, 850],
      [0, 100, 860],
      [100, 100, 850],
    ],
  };
  assert.deepEqual(along(path, 0.75), [50, 100, 855]);
  assert.deepEqual(nearestOnPath([60, 115, 849], path), {
    distance: 15,
    length: 200,
    station: 160,
    point: [60, 100, 854],
  });
  const floor = (x, y) => [x, y, 860];
  const { origin, lift, ...pose } = viewpoint(path, floor, 500);
  assert.deepEqual(pose, look(raise(origin, lift), along(path, 0.5)));
  const { vertices, indices } = gridMesh(252, 180, (x, y) => (x === 150 ? undefined : floor(x, y)));
  assert.ok(indices.length > 0 && vertices.length / 4 < 65536);
  for (const n of indices) assert.notEqual(vertices[n * 4], 150);
  assert.equal(
    labelVisible([0, 0, 13], [20, 0, 10], (x, y) => [x, y, x > 9 && x < 12 ? 20 : 10]),
    false,
  );
});
test(
  "WebGL draws a nearby line through the base sight without moving the surveyed elevation",
  { skip: process.env.LANDFORM_OFFLINE_BROWSER !== "1" && "Run with LANDFORM_OFFLINE_BROWSER=1" },
  async (t) => {
    const { build } = await import("esbuild");
    const { chromium } = await import("playwright");
    const app = await build({
      entryPoints: ["landscape/ar-render.ts"],
      bundle: true,
      write: false,
      format: "iife",
      globalName: "ARRender",
    });
    const browser = await chromium.launch({
      args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.addScriptTag({ content: app.outputFiles[0].text });
    const eye = [10, 20, 805.25],
      target = [10, 10, 800];
    const sample = await page.evaluate(
      (camera) => {
        const canvas = document.createElement("canvas");
        canvas.width = 410;
        canvas.height = 800;
        const renderer = ARRender.createDrawing(canvas, 40, 40, (x, y) => [x, y, 800]);
        const gl = canvas.getContext("webgl");
        const path = {
          points: [
            [8, 10, 800],
            [12, 10, 800],
          ],
        };
        renderer.layers([{ id: "keylines", color: "#ffd15a", paths: [path] }], path);
        const read = (cam) => {
          renderer.draw(cam, true, 0.5, 0, 23);
          const rgba = new Uint8Array(4);
          gl.readPixels(205, 400, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
          return [...rgba];
        };
        const value = [read(camera), read(undefined), gl.getError()];
        // A single four-foot period advances across a stationary eastbound
        // reach. Centroid of the white crest must shift to screen right.
        renderer.layers([{ id: "flow", color: "#54d9ff", paths: [path] }]);
        function crest(phase) {
          renderer.draw(camera, true, 0.5, phase, 4);
          const rgba = new Uint8Array(canvas.width * 4);
          gl.readPixels(0, 400, canvas.width, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
          let sum = 0,
            count = 0;
          for (let i = 0; i < rgba.length; i += 4)
            if (rgba[i] > 190 && rgba[i + 2] > 180) {
              sum += i / 4;
              count++;
            }
          return sum / count;
        }
        if (!(crest(0.64) > crest(0.35) + 40)) throw Error("Runoff crest did not move downstream");
        renderer.destroy();
        return value;
      },
      { eye, ...look(eye, target), focal: 590, width: 410, height: 800, range: 300 },
    );
    assert.deepEqual(sample, [[255, 209, 90, 255], [0, 0, 0, 0], 0]);
  },
);
test("ground-level mesh refines the near field while preserving the full survey extent and 16-bit indices", () => {
  const { vertices, indices } = gridMesh(4000, 3190, (x, y) => [x, y, 800], [1430, 1200, 805]);
  assert.equal(vertices.length / 4, 253 * 253);
  assert.equal(indices.length, 252 * 252 * 6);
  const x = Array.from({ length: 253 }, (_, i) => vertices[4 * i]);
  assert.equal(x[0], 0);
  assert.equal(x.at(-1), 4000);
  assert.equal(vertices.at(-3), 3190);
  assert.ok(x.filter((v) => Math.abs(1430 - v) < 65).length > 55);
  for (let i = 1; i < x.length; i++) assert.ok(x[i] > x[i - 1]);
});
