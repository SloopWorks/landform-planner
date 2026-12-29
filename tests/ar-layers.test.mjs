import test from "node:test";
import assert from "node:assert/strict";
import { arLayers } from "../landscape/ar-layers.ts";
import { routeWater, evaluate } from "../landscape/analysis.ts";
import { center, emptyEdits, emptyEvidence } from "../landscape/model.ts";
import { decodeStudy } from "../landscape/study.ts";
import { study } from "../scripts/atlas-crops-frame.mjs";
import { defaultsAtlas, initialize } from "../landscape/atlas.ts";
globalThis.window = globalThis;
globalThis.document = { baseURI: "file:///index.html" };
for (const name of [
  "assets/transou-terrain",
  "assets/transou-landscape",
  "terrain",
  "field-core",
  "planning",
])
  await import("../" + name + ".js");
const {
  LandformFieldCore: core,
  LandformPlanning: planning,
  LandformTransou: dataset,
  LandformStudyData,
  LandformTerrain: terrain,
} = window;
const site = { boundary: dataset.studyArea, dataset },
  e = decodeStudy(LandformStudyData),
  water = routeWater(site, core, 1),
  edits = emptyEdits(),
  plan = planning.generate(site.boundary, dataset, { grade: -0.4 }),
  checks = evaluate(plan, site, e, edits, water, e.lidar),
  atlas = defaultsAtlas(false);
initialize(atlas, study);
const v = {
  site,
  plan,
  ground: terrain.ground,
  edits,
  data: e,
  water,
  checks,
  probe: center(site.boundary),
  u: { format: (n, u) => n + " " + u },
  gw: { located: [] },
  sub: { logs: [] },
  atlas,
  maps: {},
};
const extras = {
  inGap: terrain.inGap,
  contours: terrain.contourData(dataset, 10).lines,
  interval: 10,
  selected: "K02",
};

const find = (layers, id) => layers.find((l) => l.id === id);
const rectangle = (x, y, a, b) => [
  [x, y],
  [a, y],
  [a, b],
  [x, b],
];
function field() {
  return {
    site: { boundary: rectangle(0, 0, 100, 100) },
    data: emptyEvidence(),
    edits: emptyEdits(),
    ground: (x, y) => 250 + x * 0.1 - y * 0.04,
    u: v.u,
    atlas: defaultsAtlas(false),
    maps: {},
  };
}

test("Transou plan, terrain, drainage and prepared atlas vectors share the same coordinate frame", () => {
  const order = plan.keylines.map((r) => r.id);
  const layers = arLayers(v, extras);
  assert.deepEqual(
    plan.keylines.map((r) => r.id),
    order,
  );
  assert.equal(find(layers, "keylines").paths[0].id, "K02");
  assert.deepEqual(
    find(layers, "keylines").pins.map((p) => p.label),
    ["K01 keypoint", "K02 keypoint", "K03 keypoint"],
  );
  for (const id of ["keylines", "guides", "graded", "transects"]) {
    assert.deepEqual(
      find(layers, id)
        .paths.map((p) => p.id)
        .sort(),
      plan[id].map((r) => r.id).sort(),
    );
  }
  for (const id of [
    "flow",
    "contours",
    "buildings",
    "soil",
    "roads",
    "atlas-usgs3dhp",
    "atlas-nwi",
    "atlas-parcels",
    "atlas-csb",
    "example",
    "reference",
  ]) {
    assert.ok(find(layers, id)?.paths.length, id);
  }
  assert.equal(find(layers, "checks").pins.length, checks.checks.length);
  assert.equal(find(layers, "atlas-barriers").pins.length, 1);
  assert.ok(!find(layers, "atlas-nccpt"));
  assert.ok(!find(layers, "parcels"));
  const links = find(layers, "atlas-usgs3dhp");
  assert.match(links.note, /modeled routing/);
  assert.equal(links.paths.find((p) => p.label.includes("Connector")).color, "#c09aff");
  const all = new Set();
  const check = ([x, y, z]) => {
    assert.ok(Number.isFinite(z));
    assert.equal(z, terrain.ground(x, y, dataset));
    assert.ok(x >= study.left - 1e-6 && x <= study.left + study.width + 1e-6);
    assert.ok(y >= study.top - 1e-6 && y <= study.top + study.height + 1e-6);
  };
  for (const layer of layers) {
    assert.doesNotMatch(layer.note, /Partial/);
    assert.match(layer.color, /^#[0-9a-f]{6}$/i);
    for (const path of layer.paths) {
      assert.ok(!all.has(path.id), path.id);
      all.add(path.id);
      assert.ok(path.points.length >= 2);
      path.points.forEach(check);
      // Check the rendered chords too. Correct endpoints alone could still
      // bridge a missing cell, a bank or a valley in the source DEM.
      for (let i = 1; i < path.points.length; i++) {
        const [x, y, z] = path.points[i - 1],
          [a, b, c] = path.points[i];
        const expected = terrain.ground((x + a) / 2, (y + b) / 2, dataset);
        assert.ok(Math.abs(expected - (z + c) / 2) < 0.12, path.id);
      }
    }
    layer.pins.forEach((pin) => check(pin.point));
  }
});

test("clips concave parcels, keeps detached plan parts and omits stale candidates", () => {
  const state = field();
  state.site.boundary = [
    [0, 0],
    [100, 0],
    [100, 100],
    [70, 100],
    [70, 25],
    [30, 25],
    [30, 100],
    [0, 100],
  ];
  const points = [
    { x: 10, y: 10, z: -2000 },
    { x: 80, y: 10, z: -2000 },
  ];
  const segments = [
    [
      { x: -10, y: 50 },
      { x: 110, y: 50 },
    ],
    points,
  ];
  state.plan = {
    keylines: [{ id: "K09", points, segments }],
    guides: [],
    graded: [],
    transects: [],
    candidates: [{ x: 10, y: 12, keylineId: "K88" }],
    settings: { grade: 0 },
  };
  const layers = arLayers(state);
  const key = find(layers, "keylines");
  assert.deepEqual(
    key.paths.map((p) => [p.id, p.points[0][0], p.points.at(-1)[0]]),
    [
      ["K09", 10, 80],
      ["K09.1", 0, 30],
      ["K09.2", 70, 100],
    ],
  );
  assert.equal(key.paths[0].points[0][2], state.ground(10, 10));
  assert.equal(key.pins.length, 0);
  assert.equal(find(layers, "graded"), undefined);
});

test("subdivides long terrain spans including a grazing no-data cell and respects synthetic gaps", () => {
  const state = field();
  const grid = {
    width: 10,
    height: 10,
    rows: 10,
    columns: 10,
    spacing: 1,
    elevations: new Int16Array(100),
    elevationOffset: 555,
  };
  grid.elevations[4 * 10 + 4] = -32768;
  state.site = { dataset: grid, boundary: rectangle(0, 0, 10, 10) };
  state.ground = terrain.ground;
  // y+x just over 7. The path enters the missing cell for 0.001 ft in x.
  const line = [
    [0.5, 6.501],
    [6.501, 0.5],
  ];
  const layers = arLayers(state, { design: [{ points: line, id: "installed", name: "Tile" }] });
  const layer = find(layers, "design");
  assert.match(layer.note, /gaps/);
  assert.equal(layer.paths.length, 2);
  const [first, last] = layer.paths;
  assert.ok(first.points.at(-1)[0] <= 3.5 + 1e-9);
  assert.ok(last.points[0][0] >= 3.501 - 1e-9);
  const preview = arLayers(field(), {
    trace: {
      points: [
        [1, 1],
        [99, 1],
      ],
      target: [94, 1],
    },
    inGap: (x) => x > 40 && x < 60,
  });
  assert.equal(find(preview, "manual").paths.length, 2);
  assert.deepEqual(
    find(preview, "manual").pins.map((p) => p.label),
    ["Start", "Target"],
  );
});

test("shared strokes retain color and notes, break at missing ground and remain session-only", () => {
  const view = field();
  const color = "#a856d1";
  const label = "Walk the west side with the contractor and confirm the low point after rain.";
  const sharedMarks = [
    {
      id: "stroke",
      label: "Walk",
      color,
      points: [
        [-1, 10],
        [110, 10],
      ],
    },
    { id: "pin", label, color, points: [[12, 17]] },
    { id: "missing", label: "Hidden", color, points: [[52, 17]] },
  ];
  const layer = find(arLayers(view, { sharedMarks, inGap: (x) => x > 40 && x < 60 }), "shared-marks");
  assert.match(layer.note, /Ground gaps omitted/);
  assert.deepEqual(layer.pins, [{ color, label, point: [12, 17, view.ground(12, 17)] }]);
  assert.deepEqual(
    layer.paths.map((p) => [p.id, p.label, p.color]),
    [
      ["shared-stroke", "Walk", color],
      ["shared-stroke.1", "Walk · part 2", color],
    ],
  );
  assert.ok(layer.paths[0].points.every(([x]) => x >= 0 && x <= 40));
  assert.ok(layer.paths[1].points.every(([x]) => x >= 60 && x <= 100));
  assert.equal(find(arLayers(view), "shared-marks"), undefined);
  assert.equal(find(arLayers(view, { sharedMarks: [] }), "shared-marks"), undefined);
  assert.deepEqual(view.edits, emptyEdits());
});

test("temporary missing inputs, crops and unsupported positions never create fabricated geometry", () => {
  const state = field();
  assert.deepEqual(
    arLayers(state).map((l) => l.id),
    ["boundary"],
  );
  state.data.soils.units = [{ rings: [state.site.boundary], symbol: "A", name: "Whole site" }];
  state.edits.marks = [
    { point: [20, 50], label: "A" },
    { point: [201, 52], label: "B" },
    { point: [NaN, 50], label: "C" },
  ];
  const layers = arLayers(state, {
    design: [{ points: [[12, 11]], name: "Stake", marker: true, color: "red" }],
  });
  assert.equal(find(layers, "soil"), undefined);
  assert.deepEqual(
    find(layers, "marks").pins.map((p) => p.label),
    ["A"],
  );
  assert.equal(find(layers, "design").pins[0].label, "Stake");
  assert.equal(find(layers, "design").pins[0].color, undefined);
  assert.deepEqual(arLayers({ ...state, ground: () => NaN }), []);
});

test("well dates, signed measurements, field logs, AI review and user exclusions stay distinct", () => {
  const state = field();
  state.gw = {
    observations: { a: 1 },
    located: [
      {
        point: [10, 12],
        inside: true,
        id: "a",
        readings: [
          { depthFt: 5, date: "2026" },
          { depthFt: -1, date: "1992" },
        ],
      },
      { point: [11, 15], inside: false, id: "b", readings: [] },
      { point: [150, 101], inside: true, id: "c", readings: [] },
    ],
  };
  state.sub = { logs: [{ xy: [11, 40], material: "Clay", topCm: 20, bottomCm: 40 }] };
  state.data.online = {
    points: [
      [30, 15],
      [101, 20],
    ],
  };
  state.edits.patches = [{ name: "Gate", kind: "avoid", ring: rectangle(31, 22, 38, 24) }];
  const layers = arLayers(state);
  const wells = find(layers, "wells").pins;
  assert.equal(wells.length, 1);
  assert.equal(wells[0].label, "W1 1992 · 1 ft above");
  assert.equal(wells[0].point[2], state.ground(10, 12));
  assert.match(find(layers, "logs").pins[0].label, /Clay/);
  assert.deepEqual(
    find(layers, "review").pins.map((p) => p.label),
    ["AI check 1"],
  );
  assert.equal(find(layers, "edits").paths[0].color, "#cb3932");
});

test("uses active atlas vintage and keeps proposed tree locations separate from mapped observations", () => {
  const state = field(),
    a = state.atlas;
  const record = (year) => ({
    date: String(year),
    features: [{ kind: "point", paths: [[[20, 30]]], label: "Observation " + year, color: "#ffeeaa" }],
  });
  a.layers = {
    field: {
      id: "field",
      scope: "study",
      evidence: "observed",
      credit: "Local",
      frames: [record(2024), record(2025)],
    },
    region: { id: "region", scope: "regional", ...record(2025) },
  };
  a.id = "field";
  a.index = 0;
  a.line = [
    [15, 50],
    [85, 50],
  ];
  assert.equal(find(arLayers(state), "trees").pins.length, 0);
  state.data.lidar = {
    left: 0,
    top: 0,
    width: 100,
    height: 100,
    columns: 2,
    rows: 1,
    values: new Float32Array([0, 50]),
  };
  const layers = arLayers(state);
  assert.equal(find(layers, "atlas-region"), undefined);
  assert.equal(find(layers, "atlas-field").pins[0].label, "Observation 2024");
  assert.ok(find(layers, "trees").pins.some((p) => p.label.startsWith("Tree ")));
  assert.ok(find(layers, "trees").pins.some((p) => p.label.includes("Existing canopy")));
  a.id = "other";
  assert.equal(find(arLayers(state), "atlas-field").pins[0].label, "Observation 2025");
});

test("caps dense layers with a visible note and thins overly fine contours by interval", () => {
  const state = field();
  state.edits.marks = Array.from({ length: 250 }, (_, i) => ({ point: [40, 40], label: "Mark " + i }));
  const layers = arLayers(state, {
    design: Array.from({ length: 2000 }, () => ({
      points: [
        [1, 9],
        [3, 10],
      ],
    })),
  });
  assert.equal(find(layers, "marks").pins.length, 180);
  assert.equal(find(layers, "design").paths.length, 1200);
  for (const id of ["marks", "design"]) assert.match(find(layers, id).note, /Partial/);
  const contour = find(
    arLayers(v, { ...extras, interval: 5, contours: terrain.contourData(dataset, 5).lines }),
    "contours",
  );
  assert.match(contour.note, /10 ft spacing.*Partial/);
  assert.ok(contour.paths.every((p) => Number.parseFloat(p.label) % 10 === 0));
});

test("drainage joins upstream runs but breaks at confluences and changes in catchment coverage", () => {
  const state = field();
  const reach = (a, b, partial = false) => ({ a, b, partial, acres: 1 });
  state.water = {
    threshold: 0.5,
    links: [
      reach([5, 5], [10, 10]),
      reach([10, 10], [20, 20]),
      reach([10, 40], [20, 20]),
      reach([20, 20], [40, 20]),
      reach([40, 20], [60, 20], true),
    ],
  };
  const flow = find(arLayers(state), "flow");
  const ends = flow.paths.map(({ points }) => [points[0].slice(0, 2), points.at(-1).slice(0, 2)]);
  assert.deepEqual(ends, [
    [
      [5, 5],
      [20, 20],
    ],
    [
      [10, 40],
      [20, 20],
    ],
    [
      [20, 20],
      [40, 20],
    ],
    [
      [40, 20],
      [60, 20],
    ],
  ]);
  assert.equal(flow.paths.filter((p) => p.color).length, 1);
  assert.match(flow.note, /0\.5 acres/);
});

test("Mill Creek example honors the local contour interval even though its source grid extends offsite", () => {
  const site = terrain.sample;
  const state = {
    ...field(),
    site,
    ground: terrain.ground,
    plan: planning.generate(site.boundary, undefined, { grade: 0 }),
  };
  const contours = terrain.contourData(undefined, 10).lines;
  const layers = arLayers(state, { ...extras, contours });
  const layer = find(layers, "contours");
  assert.match(layer.note, /10 ft spacing/);
  assert.doesNotMatch(layer.note, /Partial/);
  assert.ok(!find(layers, "graded"));
  for (const group of layers)
    for (const path of group.paths) for (const [x, y] of path.points) assert.ok(!terrain.inGap(x, y));
});
