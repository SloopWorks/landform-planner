import assert from "node:assert/strict";
import test from "node:test";
import {
  anchorWells,
  createGroundwaterRenderer,
  pinGroups,
  wellFrame,
  wellGeometry,
} from "../landscape/groundwater-3d.ts";

const mesh = {
  span: 1000,
  drape: (x, y, lift) => (x < 0 ? null : [x / 1000 - 0.5, (100 + lift) / 1000, y / 1000 - 0.5]),
};
const well = { id: "1", label: "W1", point: [375, 750], depthFt: 500, casingFt: 50, waterFt: 12 };
const vertices = (array) =>
  Array.from({ length: array.length / 11 }, (_, i) => array.slice(i * 11, i * 11 + 11));
const depths = (array) => [...new Set(vertices(array).map((v) => v[3]))].sort((a, b) => a - b);

test("bore geometry holds the exact terrain collar separate from reported depths in feet", () => {
  const bores = anchorWells(mesh, [well, { ...well, point: [-5, 6] }, { ...well, point: [NaN, 2] }]);
  assert.equal(bores.length, 1);
  assert.deepEqual(bores[0].ground, [-0.125, 0.1, 0.25]);
  const data = wellGeometry(bores, "1", true);
  assert.deepEqual(depths(data), [0, 12, 50, 500]);
  for (const vertex of vertices(data))
    assert.deepEqual(vertex.slice(0, 3), Float32Array.from(bores[0].ground));
  assert.deepEqual(depths(wellGeometry(bores, "1", false)), [0]);
});

test("unknown, invalid and contradictory depths leave gaps while independent observations survive", () => {
  const draw = (changes) => wellGeometry(anchorWells(mesh, [{ ...well, ...changes }]), undefined, true);
  assert.deepEqual(depths(draw({ depthFt: null, waterFt: null, casingFt: null })), [0]);
  assert.deepEqual(depths(draw({ depthFt: NaN, waterFt: Infinity, casingFt: -22 })), [0]);
  assert.deepEqual(depths(draw({ depthFt: 10 })), [0, 10]);
  assert.deepEqual(depths(draw({ depthFt: null, waterFt: null })), [0, 50]);
  assert.deepEqual(depths(draw({ waterFt: -7 })), [-7, 0, 50, 500]);
  assert.ok(draw({ waterFt: 0 }).length > draw({ waterFt: null }).length);
  const waterOnly = vertices(draw({ depthFt: null, casingFt: null }));
  // No triangles link a standalone water observation to the collar.
  for (let i = 0; i < waterOnly.length; i += 3)
    assert.equal(new Set(waterOnly.slice(i, i + 3).map((v) => v[3])).size, 1);
});

test("orthographic fit encloses all retained terrain and recorded endpoints without exaggerating the interval", () => {
  const bores = anchorWells(mesh, [
    well,
    { ...well, id: "2", point: [850, 950], depthFt: 822, waterFt: -76 },
  ]);
  const radius = 0.65;
  for (const angle of [0, 1.45, -0.5, 3])
    for (const elevation of [0.3, 0.6, 1.53]) {
      for (const scale of [0.5, 1, 2, 10])
        for (const ex of [0.5, 1, 4]) {
          const depth = scale / mesh.span,
            center = 0.08 * ex;
          const frame = wellFrame(bores, depth, ex, center, radius, angle, elevation);
          const cosine = Math.cos(elevation);
          assert.ok(Math.abs(frame.shift * cosine) + radius <= frame.radius + 1e-8);
          assert.equal(frame.reach, 822 * depth);
          for (const b of bores) {
            const [x, y, z] = b.ground;
            const projected = (d) =>
              (y * ex - center - frame.shift - d * depth) * cosine -
              (x * Math.sin(angle) + z * Math.cos(angle)) * Math.sin(elevation);
            for (const d of [0, b.depthFt, b.waterFt, b.casingFt])
              assert.ok(Math.abs(projected(d)) <= frame.radius + 1e-8);
            assert.ok(Math.abs(projected(0) - projected(b.depthFt) - b.depthFt * depth * cosine) < 1e-8);
          }
        }
    }
});

test("co-located and closely spaced labels cycle through every site without shifting coordinates", () => {
  const pins = [0, 0, 10, 35].map((x, i) => ({ b: { id: String(i + 1) }, x, y: 60 }));
  for (const [selected, next] of [
    [undefined, "1"],
    ["1", "2"],
    ["2", "3"],
    ["3", "1"],
  ]) {
    const [cluster, single] = pinGroups(pins, selected);
    assert.equal(cluster.count, 3);
    assert.equal(cluster.first, "1");
    assert.equal(cluster.pin.b.id, selected ?? "1");
    assert.equal(cluster.next.b.id, next);
    assert.equal(single.count, 1);
    assert.equal(single.next.b.id, "4");
  }
  assert.deepEqual(
    pins.map((p) => p.x),
    [0, 0, 10, 35],
  );
});

test("GPU buffers persist through camera, unit and depth-scale changes, with separate relief uniforms", () => {
  const uploads = [],
    uniforms = {},
    state = [];
  const gl = {
    canvas: { dataset: {} },
    createBuffer: () => 1,
    bindBuffer() {},
    bufferData: (_, d) => uploads.push(d),
    uniformMatrix4fv() {},
    uniform1f: (key, v) => (uniforms[key] = v),
    uniform2f() {},
    disable: () => state.push("xray"),
    drawArrays: () => state.push("draw"),
    enable: () => state.push("restore"),
    deleteBuffer: () => state.push("release"),
    deleteProgram: () => state.push("destroy"),
  };
  const renderer = createGroundwaterRenderer(
    gl,
    () => ({ handle: 1 }),
    () => ({ uDepth: "depth", uEx: "ex" }),
  );
  const spec = { xray: true, depthScale: 1, wells: [well], onPick: () => {} };
  const rect = { width: 390, height: 300 };
  renderer.update(mesh, spec);
  renderer.draw(new Float32Array(16), 4, rect);
  assert.deepEqual(uniforms, { depth: 0.001, ex: 4 });
  renderer.update(mesh, { ...spec, metric: true, depthScale: 2 });
  renderer.draw(new Float32Array(16), 0.5, rect);
  assert.equal(uploads.length, 1);
  assert.deepEqual(uniforms, { depth: 0.002, ex: 0.5 });
  assert.deepEqual(state, ["xray", "draw", "restore", "xray", "draw", "restore"]);
  assert.equal(gl.canvas.dataset.wellShafts, "1");
  renderer.update(mesh, { ...spec, xray: false });
  assert.equal(gl.canvas.dataset.wellShafts, "0");
  assert.equal(uploads.length, 2);
  assert.deepEqual(depths(uploads[1]), [0]);
  renderer.destroy();
  assert.deepEqual(state.slice(-2), ["release", "destroy"]);
  assert.deepEqual(gl.canvas.dataset, {});
});
