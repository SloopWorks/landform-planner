import test from "node:test";
import assert from "node:assert/strict";
import {
  retained,
  clippedSurface,
  sectionEdges,
  wallImage,
  hasVisibleFlux,
  sliceImage,
  curtain,
  pickSection,
  guides,
} from "../landscape/subsurface-3d.ts";

const boundary = [
  [0, 0],
  [100, 0],
  [100, 100],
  [0, 100],
];
const scene = {
  section: [
    [0, 50],
    [100, 50],
  ],
  cut: "left",
  probe: [50, 50],
  depthCm: 40,
  maxDepthCm: 200,
  exaggeration: 3,
  mode: "surface",
  levelFt: 899,
  sample: (x, y, d) =>
    x < 0 || y < 0 || x >= 100 || y >= 100 || d >= 130 ? null : d < 40 ? "#edbd6a" : "#983f2f",
};
function block(grade = 0) {
  const axis = [0, 25, 50, 100];
  const drape = (x, y) => [(x - 50) / 100, (x * grade) / 100, (y - 50) / 100];
  const vertices = Float32Array.from(
    axis.flatMap((y) =>
      axis.flatMap((x) => [...drape(x, y), -grade, 1, 0, x / 100, y / 100, 0, 900 + x * grade]),
    ),
  );
  const mesh = {
    drape,
    vertices,
    span: 100,
    low: 900,
    bounds: [0, 0, 100, 100],
    xs: axis,
    ys: axis,
    invalid: new Uint8Array(9),
  };
  const drapeLine = (a, b, emit) => emit(drape(...a), drape(...b));
  return { mesh, drapeLine };
}
function approx(n, target, tolerance = 0.00001) {
  assert.ok(Math.abs(n - target) < tolerance, n + " ≠ " + target);
}
function area(v) {
  let total = 0;
  for (let i = 0; i < v.length; i += 30)
    total +=
      Math.abs((v[i + 10] - v[i]) * (v[i + 22] - v[i + 2]) - (v[i + 12] - v[i + 2]) * (v[i + 20] - v[i])) / 2;
  return total;
}
const overhead = Float32Array.of(1, 0, 0, 0, 0, 0, -1, 0, 0, -1, 0, 0, 0, 0, 0, 1);
const south = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1);

test("a directed slice clips the exact mesh and retains islands, holes and registered aerial coordinates", () => {
  const { mesh } = block(0.1);
  const left = clippedSurface(mesh, retained(boundary, scene));
  approx(area(left), 0.5);
  for (let i = 0; i < left.length; i += 10) {
    assert.ok(left[i + 2] <= 0);
    approx(left[i + 6], left[i] + 0.5);
    approx(left[i + 7], left[i + 2] + 0.5);
    approx(left[i + 1], 0.1 * left[i + 6]);
  }
  const diagonal = {
    ...scene,
    section: [
      [10, 15],
      [70, 51],
    ],
  };
  const a = area(clippedSurface(mesh, retained(boundary, diagonal)));
  const b = area(clippedSurface(mesh, retained(boundary, { ...diagonal, cut: "right" })));
  approx(a, 0.39);
  approx(a + b, 1);
  const concave = [
    [0, 0],
    [20, 0],
    [20, 75],
    [80, 75],
    [80, 0],
    [100, 0],
    [100, 100],
    [0, 100],
  ];
  const pieces = retained(concave, scene);
  assert.equal(pieces.length, 2);
  approx(area(clippedSurface(mesh, pieces)), 0.2);
  const hole = [
    [25, 25],
    [75, 25],
    [75, 75],
    [25, 75],
  ];
  approx(area(clippedSurface(mesh, [[boundary, hole]])), 0.75);
  mesh.invalid[0] = 1;
  approx(area(clippedSurface(mesh, retained(boundary, { ...scene, cut: "off" }))), 0.9375);
  const disabled = {
    ...scene,
    section: [
      [0, 0],
      [0, 0],
    ],
  };
  approx(area(clippedSurface(mesh, retained(boundary, disabled))), 0.9375);
});

test("curtains sample just inside the boundary with true depth and preserve unknown intervals", () => {
  const { mesh, drapeLine } = block();
  const edges = sectionEdges(retained(boundary, scene), scene, mesh, drapeLine);
  assert.equal(edges.edges.filter((edge) => edge.cut).length, 1);
  approx(edges.length, 3);
  const { pixels, width, height } = wallImage(edges, mesh, scene);
  for (const x of [0, 120, 320, 810, width - 1]) {
    const color = (y) => Array.from(pixels.slice((y * width + x) * 4, (y * width + x + 1) * 4));
    assert.deepEqual(color(0), [237, 189, 106, 255]);
    assert.deepEqual(color(height / 2), [152, 63, 47, 255]);
    assert.deepEqual(color(height - 1), [0, 0, 0, 0]);
  }
  const v = curtain(edges, mesh, scene);
  assert.equal(v.length, 4 * 6 * 10);
  const hit = pickSection(
    mesh,
    scene,
    clippedSurface(mesh, retained(boundary, scene)),
    v,
    south,
    4,
    0.13,
    -0.1,
  );
  approx(hit[0], 63);
  approx(hit[1], 50, 0.001);
  approx(hit[2], 101.6);
  const deeper = pickSection(
    mesh,
    { ...scene, exaggeration: 6 },
    new Float32Array(),
    v,
    south,
    1,
    0.13,
    -0.1,
  );
  approx(deeper[2], 50.8);
});

test("surface and depth picks skip removed ground, match independent depth exaggeration and arrow overlays", () => {
  const { mesh, drapeLine } = block();
  const d = { ...scene, mode: "depth", depthCm: 60 };
  const shape = retained(boundary, d);
  const top = clippedSurface(mesh, shape);
  const v = curtain(sectionEdges(shape, d, mesh, drapeLine), mesh, d);
  for (let i = 0; i < v.length; i += 10) {
    assert.ok(v[i + 3] >= 0.3);
    approx(v[i + 3], v[i + 5]);
  }
  assert.equal(pickSection(mesh, d, top, v, overhead, 2, 0, -0.3), null);
  const hit = pickSection(mesh, d, top, v, overhead, 2, -0.4, 0.17);
  approx(hit[0], 10);
  approx(hit[1], 33);
  approx(hit[2], 60);
  const base = guides(mesh, shape, d, drapeLine);
  const log = { topCm: 12, bottomCm: 85, color: "#abb652", xy: [50, 60] };
  const withLog = (xy) => guides(mesh, shape, { ...d, logs: [{ ...log, xy }] }, drapeLine);
  assert.deepEqual(withLog(log.xy), base);
  assert.equal(withLog([50, 20]).length, base.length + 2 * 6 * 14);
});
test("a level slice uses a true horizontal plane, retaining lower terrain and gaps below the last survey", () => {
  const { mesh, drapeLine } = block(0.15);
  const spec = { ...scene, cut: "off", mode: "level", levelFt: 905 };
  const shape = retained(boundary, spec);
  const top = clippedSurface(mesh, shape),
    v = curtain(sectionEdges(shape, spec, mesh, drapeLine), mesh, spec);
  for (let i = 0; i < v.length; i += 10) {
    assert.ok(v[i + 1] < 0.050001);
    assert.ok(v[i + 3] >= 0 && v[i + 3] <= 1);
    const x = (v[i] + 0.5) * 100;
    approx(v[i + 1], Math.min(0.05, (0.15 * x) / 100));
    approx(v[i + 5] - v[i + 3], Math.max(0, ((x * 0.15 - 5) * 30.48) / 200));
  }
  const low = pickSection(mesh, spec, top, v, overhead, 1, -0.3, 0);
  approx(low[2], 0);
  const high = pickSection(mesh, spec, top, v, overhead, 1, 0, 0);
  approx(high[2], 76.2);
  const { pixels, width, height } = sliceImage(mesh, spec);
  const alpha = (x) => pixels[4 * ((height / 2) * width + x) + 3];
  assert.equal(alpha(0), 0);
  assert.equal(alpha(width / 2), 255);
  assert.equal(alpha(width - 1), 0);
});

test("plan indicators do not paint a fictitious contact on a horizontal slice or wall", () => {
  const { mesh, drapeLine } = block();
  const d = {
    ...scene,
    mode: "depth",
    depthCm: 5,
    maxDepthCm: 10000,
    sample: (x, y, z) => (Math.abs(z - 122) < 3 ? "#ee9944" : null),
    samplePlan: (x, y, z) => (z === 5 ? "#119955" : null),
  };
  const plan = sliceImage(mesh, d);
  assert.deepEqual([...plan.pixels.slice(0, 4)], [17, 153, 85, 255]);
  const level = sliceImage(mesh, { ...d, mode: "level" });
  assert.ok(!level.pixels.some(Boolean));
  const edges = sectionEdges(retained(boundary, d), d, mesh, drapeLine);
  const { pixels, width, height } = wallImage(edges, mesh, d);
  const rows = Array.from({ length: height }, (_, i) => pixels[i * width * 4 + 3]);
  assert.ok(rows.some(Boolean), "100 m depth window retains the upper survey marker");
  assert.equal(rows[0], 0);
  assert.equal(rows.at(-1), 0);
  const deep = { ...d, sample: (x, y, z) => (Math.abs(z - 4850) < 100 ? "#ae2200" : null) };
  assert.ok(wallImage(edges, mesh, deep).pixels.some(Boolean));
});

test("pulses require positive finite input on a visible surveyed interval", () => {
  const { mesh, drapeLine } = block();
  const edges = sectionEdges(retained(boundary, scene), scene, mesh, drapeLine);
  const wet = {
    ...scene,
    waterFlux: (_x, _y, d) => (d < 40 ? 0 : d < 80 ? 0.5 : d < 95 ? 40 : d >= 130 ? 50 : null),
  };
  const image = wallImage(edges, mesh, wet);
  const alpha = (cm) => image.pixels[4 * image.width * Math.floor((cm / 200) * image.height) + 3];
  assert.equal(alpha(12), 255);
  assert.ok(alpha(55) >= 128 && alpha(55) < 255);
  assert.ok(alpha(90) >= 128 && alpha(90) < alpha(55));
  assert.equal(alpha(110), 255);
  assert.equal(alpha(160), 0);
  assert.ok(hasVisibleFlux(wet, image));
  assert.equal(hasVisibleFlux({ ...wet, paused: true }, image), false);
  assert.equal(hasVisibleFlux({ ...wet, mode: "depth", depthCm: 100 }, image), false);
  assert.equal(hasVisibleFlux({ ...wet, mode: "level", levelFt: 896 }, image), false);
  assert.equal(hasVisibleFlux({ ...wet, mode: "level", levelFt: 899 }, image), true);
  const dry = {
    ...wet,
    waterFlux: (_x, _y, d) => (d < 40 ? -1 : d < 60 ? Infinity : d < 80 ? NaN : d < 130 ? 0 : 5),
  };
  assert.equal(hasVisibleFlux(dry, wallImage(edges, mesh, dry)), false);
});
