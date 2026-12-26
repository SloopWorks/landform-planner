import test from "node:test";
import assert from "node:assert/strict";
import { drawLocator } from "../landscape/ar-map.ts";

function fixture() {
  const calls = { samples: 0, labels: [], arcs: [] };
  const doc = {
    createElement() {
      const context = new Proxy(
        {
          measureText: (s) => ({ width: s.length * 5 }),
          fillText: (s) => calls.labels.push(s),
          arc: (...args) => calls.arcs.push(args),
          createRadialGradient: () => ({ addColorStop() {} }),
          createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        },
        { get: (obj, key) => obj[key] ?? (() => {}) },
      );
      const c = { ownerDocument: doc, getContext: () => context };
      context.canvas = c;
      return c;
    },
  };
  // CSS viewport scale and device pixel ratio are deliberately different.
  const canvas = Object.assign(doc.createElement(), {
    clientWidth: 332,
    clientHeight: 232,
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 166, height: 116 }),
  });
  const params = {
    width: 600,
    height: 300,
    layers: [],
    a: [120, 180, 8],
    b: [415, 100, 8],
    zoom: 1,
    sample: (x, y) => {
      calls.samples++;
      return x > 510 ? undefined : [x, y, 8];
    },
  };
  return { canvas, params, calls };
}

test("flag editor hit testing follows the north-up DEM, rejects gaps and margins and centers each flag", (t) => {
  globalThis.window = { devicePixelRatio: 2 };
  t.after(() => {
    delete globalThis.window;
  });
  const { canvas, params, calls } = fixture();
  const full = drawLocator(canvas, { ...params, edit: "A" });
  assert.equal(canvas.width, 664);
  assert.deepEqual(full(93, 78), [300, 150, 8]);
  assert.deepEqual(full(103, 88), [340, 190, 8]);
  assert.equal(full(93, 21), undefined);
  assert.equal(full(168, 78), undefined);
  assert.deepEqual(calls.labels, ["N", "100 ft", "A", "B"]);
  for (const edit of ["A", "B"]) {
    const map = drawLocator(canvas, { ...params, edit, zoom: 31 });
    const [x, y] = params[edit.toLowerCase()];
    assert.deepEqual(map(93, 78), [x, y, 8]);
    assert.deepEqual(map(97, 74), [x + 1, y - 1, 8]); // zoom is capped at 16×
    assert.equal(map(178, 78), undefined);
    assert.equal(map(NaN, 78), undefined);
  }
});

test("mini locator stays at full extent, labels metric scale, and moves the lens wedge without resampling", (t) => {
  globalThis.window = { devicePixelRatio: 1 };
  t.after(() => {
    delete globalThis.window;
  });
  const { canvas, params, calls } = fixture();
  const cam = { eye: [300, 150, 12], heading: 90, width: 400, height: 700, focal: 200, range: 800 };
  const mini = { ...params, zoom: 8, metric: true, cam };
  const map = drawLocator(canvas, mini);
  assert.deepEqual(map(93, 78), [300, 150, 8]);
  assert.deepEqual(calls.labels, ["N", "20 m"]);
  const arc = calls.arcs[0];
  assert.deepEqual(arc.slice(0, 2), [166, 116]);
  assert.equal(arc[3], -Math.PI / 4);
  assert.equal(arc[4], Math.PI / 4);
  const count = calls.samples;
  drawLocator(canvas, { ...mini, cam: { ...cam, heading: 45 } });
  assert.equal(calls.samples, count);
  drawLocator(canvas, { ...mini, layers: [{ id: "boundary", paths: [], pins: [], color: "#fff" }] });
  assert.ok(calls.samples > count);
});
