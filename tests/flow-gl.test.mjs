import test from "node:test";
import assert from "node:assert/strict";
import { createFlowRenderer, flowVertices } from "../landscape/flow-gl.ts";

const path = {
  start: -30,
  width: 0.75,
  partial: false,
  points: [
    [0, 0],
    [10, 0],
    [20, 0],
    [30, 0],
  ],
};
const network = { paths: [path], length: 30, maxAcres: 2 };

test("water quads keep draped XYZ and downstream phase across clips, triangles and missing ground", () => {
  const data = flowVertices(network, ([x], [end], emit) => {
    if (x === 0) {
      emit([2, 9, 0], [7, 5, 0], 2, 7);
      emit([7, 5, 0], [10, 4, 0], 7, 10);
    } else if (x === 20) emit([20, 4, 0], [30, 3, 0], 0, 10);
    return end - x;
  });
  const segment = 6 * 11;
  assert.equal(data.length, 3 * segment);
  assert.deepEqual([...data.slice(0, 8)], [2, 9, 0, -28, 7, 5, 0, -23]);
  assert.deepEqual([...data.slice(segment, segment + 8)], [7, 5, 0, -23, 10, 4, 0, -20]);
  assert.deepEqual([...data.slice(segment * 2, segment * 2 + 8)], [20, 4, 0, -10, 30, 3, 0, 0]);
  for (let i = 10; i < data.length; i += 11) assert.equal(data[i], path.width);
});

test("water animation reuses mesh buffers, redraws both passes and releases its cache", () => {
  let drapes = 0;
  const drape = ([x], [end], emit) => {
    drapes++;
    emit([x, 0, 0], [end, 0, 0], 0, end - x);
    return end - x;
  };
  const calls = [];
  const gl = new Proxy(
    {
      drawingBufferWidth: 1200,
      drawingBufferHeight: 800,
      getShaderPrecisionFormat: () => ({ precision: 23 }),
      getParameter: () => 8192,
      getError: () => 0,
      NO_ERROR: 0,
      createBuffer: () => ({}),
      createTexture: () => ({}),
    },
    {
      get(target, key) {
        if (key in target) return target[key];
        if (key === key.toUpperCase()) return key;
        return (...args) => calls.push([key, ...args]);
      },
    },
  );
  const mesh = {};
  const render = createFlowRenderer(
    gl,
    () => ({}),
    () => ({ uTime: "time", uOutline: "bank" }),
  );
  const byName = (name) => calls.filter(([method]) => method === name);
  assert.equal(render.update(mesh, network, drape), 3);
  assert.equal(render.capture(true), true);
  const draw = (seconds) => render.draw(new Float32Array(16), 2, 2, 0.01, 80, seconds);
  draw(0);
  render.restore();
  draw(1);
  assert.equal(render.update(mesh, network, drape), 3);
  assert.equal(drapes, 3);
  assert.equal(byName("bufferData").length, 2); // static screen triangle and water
  assert.deepEqual(
    byName("drawArrays").map((call) => call.at(-1)),
    [18, 18, 3, 18, 18],
  );
  assert.deepEqual(
    byName("uniform1f")
      .filter(([, key]) => key === "time")
      .map(([, , value]) => value),
    [0, 0.52],
  );
  assert.equal(byName("copyTexImage2D").length, 1);
  assert.equal(render.update({}, network, drape), 3);
  assert.equal(drapes, 6, "a refined ground mesh needs new heights");
  assert.equal(render.update(mesh, undefined, drape), 0);
  assert.equal(render.capture(false), false);
  assert.equal(byName("deleteTexture").length, 1);
  gl.drawingBufferWidth = 9000;
  assert.equal(render.capture(true), false, "fall back to normal scene rendering beyond the device limit");
  render.destroy();
  assert.equal(byName("deleteBuffer").length, 2);
  assert.equal(byName("deleteProgram").length, 2);
});
