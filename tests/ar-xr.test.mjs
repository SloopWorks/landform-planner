import assert from "node:assert/strict";
import test from "node:test";
import {
  baseline,
  lowTable,
  metre,
  rotation,
  tableHeading,
  intersectPlane,
  registerFlags,
} from "../landscape/ar-xr-fit.ts";
import symbols from "../shared/legend-symbols.json" with { type: "json" };
import { featureLegend, legendRows } from "../landscape/ar-legend.ts";
import { strokeStride } from "../landscape/ar-xr-pick.ts";
import { overlayGeometry } from "../landscape/ar-xr-gl.ts";
import { xrMenu } from "../landscape/ar-xr-menu.ts";
import { headsetPanels } from "../landscape/ar-xr-panels.ts";
import { startXR, xrAvailable } from "../landscape/ar-xr.ts";

const a = [700, 950, 1770],
  b = [710, 950, 1771],
  p = [1, 1, 2];
const near = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-5, actual + " differs from " + expected);
const segment = {
  id: "keylines",
  title: "Keylines",
  color: "#ff0080",
  paths: [{ id: "K1", points: [a, b] }],
  pins: [],
};
const spec = {
  center: a,
  spanFt: 10,
  a,
  b,
  tabletop: false,
  layers: [segment],
};
const transform = (m, [x, y, z]) => [0, 1, 2].map((k) => m[k] * x + m[k + 4] * y + m[k + 8] * z + m[k + 12]);

test("XR flag placement keeps metre scale and vertical relief under arbitrary rotations", () => {
  for (let i = 0; i < 8; i++) {
    const theta = (i * Math.PI) / 4;
    const q = [p[0] + 3.048 * Math.cos(theta), p[1] + metre, p[2] + 3.048 * Math.sin(theta)];
    const { matrix } = registerFlags(a, b, p, q);
    assert.ok(matrix);
    const world = transform(matrix, [3.048, metre, 0]);
    world.forEach((v, j) => near(v, q[j]));
  }
  const q = [1, 1 + metre, -1.2];
  const { matrix, error } = registerFlags(a, b, p, q);
  near(error, 0.152);
  near(baseline(a, b), 3.048);
  near(transform(matrix, [3.048, 0, 0])[2], -1.048);
  const c = [700, 960, 1771];
  const south = registerFlags(a, c, p, q).matrix;
  near(transform(south, [0, 0, 3.048])[2], -1.048);
  near(transform(south, [3.048, 0, 0])[0], -2.048);
});

test("XR rejects short, mis-spaced or mismatched elevation flags instead of distorting the study", () => {
  assert.match(registerFlags(a, a, p, p).problem, /3 m/);
  assert.match(registerFlags(a, [700 + 2.99 / metre, 950, 1770], p, [1, 1, 4.99]).problem, /3 m/);
  assert.match(registerFlags(a, b, p, p).problem, /Expected/);
  assert.match(registerFlags(a, b, p, [4.048, 2.1, 2]).problem, /heights/);
  assert.match(registerFlags(a, b, p, [NaN, 2, 2]).problem, /Choose/);
  assert.match(registerFlags(a, [1700, 950, 1770], p, [1, 1, 307.5]).problem, /Expected/);
});
test("XR room planes require an in-polygon hit in front of the viewer, with valid pitch and normal", () => {
  const viewer = rotation([2, 1.5, 3]);
  const plane = rotation([2, 0, 1.5], 0, 1);
  const square = [
    { x: -0.5, z: -0.5 },
    { x: 0.5, z: -0.5 },
    { x: 0.5, z: 0.5 },
    { x: -0.5, z: 0.5 },
  ];
  assert.equal(intersectPlane(viewer, plane, square), null);
  viewer[9] = viewer[10] = Math.SQRT1_2;
  const hit = intersectPlane(viewer, plane, square);
  hit.forEach((v, i) => near(v, [2, 0, 1.5][i]));
  assert.equal(intersectPlane(viewer, rotation([3, 0, 1.5]), square), null);
  assert.equal(intersectPlane(viewer, rotation([2, 3, 4.5]), square), null);
  const wall = plane.slice();
  wall[5] = 0;
  assert.equal(intersectPlane(viewer, wall, square), null);
  const long = rotation([2, 10, 3]);
  long[9] = long[10] = Math.SQRT1_2;
  assert.equal(intersectPlane(long, rotation([2, 0, -7]), square), null);
  assert.equal(intersectPlane(viewer, plane, []), null);
});
test("table north faces away and model width is 1.2 m with proportional vertical relief", () => {
  for (let i = 0; i < 6; i++) {
    const rot = (i * Math.PI) / 3;
    const viewer = rotation([0, 0, 0], Math.cos(rot), Math.sin(rot));
    const heading = tableHeading(viewer);
    assert.ok(heading);
    const m = rotation([0, 0, 0], ...heading),
      north = transform(m, [0, 0, -1]);
    near(north[0], -viewer[8]);
    near(north[2], -viewer[10]);
  }
  const straight = rotation([0, 0, 0]);
  straight[10] = 0;
  straight[9] = 1;
  assert.equal(tableHeading(straight), null);
  const { geometry } = overlayGeometry({ ...spec, tabletop: true });
  near(geometry[3], 1.2);
  near(geometry[4], 0.12);
  near(geometry[5], 0);
});
test("WebGL geometry preserves gaps, prioritizes keylines, limits work and keeps independent pins", () => {
  const pins = Array.from({ length: 303 }, () => ({ point: a, label: "Test" }));
  const noisy = {
    ...segment,
    id: "contours",
    color: "#00ffff",
    paths: [
      {
        id: "C",
        points: Array.from({ length: 30020 }, (_, i) => (i % 2 ? a : b)),
      },
    ],
    pins,
  };
  const omitted = {
    ...segment,
    id: "other",
    color: "#040404",
    pins: pins.slice(0, 1),
  };
  const crowded = overlayGeometry({
    ...spec,
    layers: [noisy, segment, omitted],
  });
  assert.deepEqual(
    crowded.retained.map((layer) => layer.id),
    ["keylines", "contours"],
  );
  assert.equal(crowded.retained[1].pins.length, 300);
  assert.ok(!legendRows([], crowded.retained).some((row) => row.color === omitted.color));
  assert.equal(crowded.truncated, true);
  assert.equal(crowded.geometry.length, 30900 * 6 * strokeStride);
  assert.equal(crowded.geometry[6], 1);
  near(crowded.geometry[3], 3.048);
  near(crowded.geometry[4], 0.3048);
  const gaps = {
    ...segment,
    paths: [{ id: "gap", points: [a, [NaN, 0, 0], b] }],
  };
  const invalid = overlayGeometry({ ...spec, layers: [gaps] });
  assert.equal(invalid.geometry.length, 0);
  assert.deepEqual(invalid.retained, []);
});

test("every shared spatial symbol resolves by layer, shape and optional color", () => {
  const keys = new Set();
  for (const { layer: id, symbol, color, label } of Object.values(symbols)) {
    assert.match(color, /^(?:\*|#[a-f0-9]{6})$/);
    assert.match(id, /^[a-z0-9-]+$/);
    assert.ok(["point", "line"].includes(symbol) && label.trim());
    const key = [id, symbol, color].join("/");
    assert.ok(!keys.has(key), key);
    keys.add(key);
    const ink = color === "*" ? "#123456" : color.toUpperCase();
    const layer = {
      ...segment,
      id,
      title: "Test overlay",
      paths: symbol === "line" ? [{ ...segment.paths[0], color: ink }] : [],
      pins: symbol === "point" ? [{ point: a, color: ink, label: "Pin" }] : [],
    };
    assert.deepEqual(featureLegend(layer), [{ symbol, color: ink, label }]);
  }
});

test("the field key separates like-colored pins and paths and preserves incomplete catchments", () => {
  const contours = {
    ...segment,
    id: "contours",
    title: "Contours",
    note: "Terrain contours · 3 m spacing.",
  };
  assert.equal(legendRows([], [contours])[1].label, contours.note);
  const pair = { ...segment, pins: [{ point: a, label: "Pin" }] };
  const labels = (layer) => featureLegend(layer).map(({ symbol, label }) => [symbol, label]);
  assert.deepEqual(labels(pair), [
    ["line", "Keylines"],
    ["point", "Valley keypoint"],
  ]);
  assert.deepEqual(labels({ ...pair, id: "trees" }), [
    ["line", "Proposed row"],
    ["point", "Proposed tree"],
  ]);
  assert.deepEqual(labels({ ...segment, id: "flow", color: "#a6caff" }), [["line", "Incomplete catchment"]]);
});
test("XR support checks require secure immersive AR, propagate rejected starts and clean up a failed layer", async (t) => {
  const save = (key, value) => {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  };
  const denied = async () => {
    throw Error("Permission denied");
  };
  const xr = { isSessionSupported: denied, requestSession: denied };
  save("navigator", { xr });
  save("isSecureContext", true);
  save("XRWebGLLayer", class {});
  assert.equal(await xrAvailable(), false);
  await assert.rejects(startXR(spec), /Permission denied/);
  xr.isSessionSupported = async (mode) => mode === "immersive-ar";
  assert.equal(await xrAvailable(), true);
  await assert.rejects(startXR({ ...spec, a: b }), /ground flags/);
  await assert.rejects(startXR({ ...spec, tabletop: true, spanFt: 0 }), /valid study/);
  save("window", new EventTarget());
  save("document", {
    createElement: () => Object.assign(new EventTarget(), { getContext: () => null }),
  });
  const root = new EventTarget();
  let ended = 0;
  const session = Object.assign(new EventTarget(), {
    end: async () => {
      ended++;
    },
    environmentBlendMode: "opaque",
  });
  xr.requestSession = async () => session;
  await assert.rejects(startXR({ ...spec, root }), /Passthrough/);
  assert.equal(ended, 1);
  session.environmentBlendMode = "alpha-blend";
  await assert.rejects(startXR({ ...spec, root }), /WebGL/);
  assert.equal(ended, 2);
});

test("low tabletop and menu share yaw regardless of head pitch, with vertical separation", () => {
  const menu = xrMenu([segment], new Set(), "Room", 0);
  for (const angle of [0, Math.PI / 2, -Math.PI / 2, Math.PI]) {
    const viewer = rotation([3, 1.45, 2], Math.cos(angle), Math.sin(angle));
    viewer[8] *= 0.6;
    viewer[9] = 0.8;
    viewer[10] *= 0.6;
    const { point, heading } = lowTable(viewer);
    near(point[0], 3 + 1.2 * Math.sin(angle));
    near(point[1], 0.55);
    near(point[2], 2 - 1.2 * Math.cos(angle));
    const controls = headsetPanels("synthetic").frame(viewer, menu);
    near(controls.pose[13], 1.45);
    near(controls.pose[9], 0);
    near(controls.pose[10], heading[0]);
    near(controls.pose[2], heading[1]);
    assert.equal(controls.hover, undefined);
  }
  const down = rotation([1, 2, 3]);
  down[9] = 1;
  down[10] = 0;
  assert.equal(lowTable(down), undefined);
  const panels = headsetPanels("synthetic");
  panels.frame(down);
  const back = rotation([1, 2, 3], -1, 0);
  near(panels.frame(back).pose[10], -1); // first valid heading
  const turn = rotation([1, 2, 3], 0, 1);
  near(panels.frame(turn).pose[2], 1); // turning to find another flag
  near(panels.frame(rotation([1, 2, 5], 0, 1)).pose[14], 5);
});

test("inspectors follow a large turn or step but remain fixed for aiming and panel drags", () => {
  const panels = headsetPanels("synthetic");
  const menu = xrMenu([segment], new Set(), "Room", 0);
  const inspect = (viewer) => panels.frame(viewer, menu, undefined, true);
  const origin = rotation([0, 1.5, 0]);
  inspect(origin);
  near(inspect(rotation([0.45, 1.5, 0])).pose[12], 0);
  near(inspect(rotation([0.8, 1.5, 0])).pose[12], 0.8);
  near(inspect(rotation([0.8, 1.5, 0], -1, 0)).pose[10], -1);
  inspect(origin);
  assert.equal(inspect(rotation([-0.37, 1.82, 0])).hover, "move");
  const held = { inputSource: {} };
  panels.begin(held);
  const dragging = inspect(rotation([0, 1.5, 0], -1, 0));
  assert.equal(dragging.dragging, "move");
  near(dragging.pose[10], 1);
  panels.drop(held.inputSource);
  near(inspect(rotation([0, 1.5, 0], -1, 0)).pose[10], -1);
});

test("panel bounds, profile scope, interrupted gestures and blocked storage", (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const key = "landform.xr.headset.1.synthetic";
  const values = new Map();
  const setStorage = (value) =>
    Object.defineProperty(globalThis, "localStorage", {
      value,
      configurable: true,
    });
  setStorage({
    getItem: (key) => values.get(key),
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  });
  const menu = xrMenu([segment], new Set(), "Room", 0);
  const origin = rotation([0, 0, 0]);
  values.set(key, "{malformed");
  const defaults = headsetPanels("synthetic").frame(origin, menu);
  values.set(
    key,
    JSON.stringify({
      controls: { x: 100, y: -100, width: -900, height: 3 },
      status: { x: "0", y: 1, width: 1, height: 1 },
    }),
  );
  const panels = headsetPanels("synthetic");
  near(panels.frame(origin).pose[13], 0.16); // bad status record ignored independently
  const restored = panels.frame(origin, menu);
  near(restored.width, 0.9);
  near(restored.height, 0.94);
  near(restored.pose[12], 0.8);
  near(restored.pose[13], -0.39);
  assert.deepEqual(headsetPanels("other").frame(origin, menu), defaults);
  panels.reset();
  assert.equal(values.has(key), false);

  const primary = { inputSource: {} };
  const secondary = { inputSource: {} };
  function move() {
    assert.deepEqual(panels.frame(origin, menu), defaults);
    assert.equal(panels.frame(rotation([-0.37, 0.32, 0]), menu).hover, "move");
    panels.begin(primary);
    panels.begin(secondary);
    assert.ok(panels.select(secondary));
    panels.end(secondary);
    const preview = panels.frame(rotation([-0.27, 0.42, 0]), menu);
    assert.equal(preview.dragging, "move");
    near(preview.pose[12], 0.1);
    near(preview.pose[13], 0.1);
  }
  move();
  panels.end(primary); // interrupted before select
  assert.equal(values.has(key), false);
  move();
  setStorage(undefined);
  assert.ok(panels.select(primary));
  panels.end(primary);
  near(panels.frame(origin, menu).pose[13], 0.1);
  panels.reset();
  assert.deepEqual(panels.frame(origin, menu), defaults);
});
