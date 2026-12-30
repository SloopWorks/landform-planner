import test from "node:test";
import assert from "node:assert/strict";
import { studyLegend } from "../landscape/legend-study.ts";
import { atlasSections } from "../landscape/legend-study-atlas.ts";
import { classify, defaultsAtlas, initialize } from "../landscape/atlas.ts";
import { atlasCaption } from "../landscape/atlas-view.ts";
import { study } from "../scripts/atlas-crops-frame.mjs";
import { defaults } from "../landscape/paint.ts";
import { emptyEvidence, emptyEdits } from "../landscape/model.ts";
import { createGroundwaterRenderer } from "../landscape/groundwater-3d.ts";
import { groundDefaults, groundScene } from "../landscape/groundwater.ts";
import { colorAt, layers, scales, unknown } from "../landscape/subsurface.ts";
import { wetnessColor } from "../landscape/terrain-model.ts";
import { studySources } from "../landscape/study.ts";

const view = (mode) => ({
  data: emptyEvidence(),
  edits: emptyEdits(),
  checks: { results: [], checks: [] },
  maps: { ...defaults(), mode },
  atlas: defaultsAtlas(false),
  gw: groundDefaults(),
  u: { format: (value, unit) => +value.toFixed(2) + " " + unit },
});
const labels = (section) => section.items.map((item) => item.label);
const colors = (section) => section.items.map((item) => item.color);

test("vegetation, landform and wetness palettes preserve gaps and exclusive upper bounds", () => {
  const v = view("index");
  assert.deepEqual(studyLegend(v), []);
  v.data.photo = {};
  const [index] = studyLegend(v);
  assert.equal(index.title, "Relative greenness · uncalibrated");
  assert.match(index.note, /missing or possibly clipped samples stay blank/i);
  assert.deepEqual(labels(index), ["<0", "0–<0.2", "0.2–<0.4", "0.4–<0.6", "≥0.6"]);
  v.data.terrain = { landform: { values: Uint8Array.of(0, 8, 8, 255, 1) } };
  v.maps.mode = "landforms";
  assert.deepEqual(labels(studyLegend(v)[0]), ["Valley bottom", "Ridge"]);
  v.maps.mode = "wetness";
  assert.deepEqual(colors(studyLegend(v)[0]), [-1, 4, 6, 8, 10].map(wetnessColor));
  assert.match(studyLegend(v)[0].note, /water depth remain unknown/);
});

test("cover, AI, annotations and overlays retain distinct interpretations of the same color", () => {
  const v = view("cover");
  const classes = { values: Uint8Array.of(0, 10, 80) };
  v.data.cover.classes = classes;
  v.data.examples.push({ kind: "water" }, { kind: "parking" });
  v.data.cover.water = [[]];
  v.data.cover.buildings.push({ heightFt: null }, { heightFt: 20, estimated: true });
  v.edits.patches.push({ kind: "avoid" });
  v.maps.surfaces = true;
  const mapped = studyLegend(v);
  assert.deepEqual(
    mapped.map((s) => s.id),
    ["cover", "surfaces", "examples", "edits"],
  );
  assert.deepEqual(labels(mapped[0]), ["Tree cover", "Permanent water"]);
  assert.deepEqual(labels(mapped[1]), ["Building footprint", "Water"]);
  assert.deepEqual(labels(studyLegend(v, false)[1]), ["Building · estimated height", "Water"]);
  v.data.inference = { classes };
  v.maps.mode = "ai";
  assert.deepEqual(labels(studyLegend(v)[0]), ["Tree cover", "Open water"]);
  v.maps.mode = "online";
  v.data.online = { refined: v.data.inference, points: [[0, 0]] };
  v.maps.suggestions = false;
  assert.deepEqual(labels(studyLegend(v)[0]), ["Review window", "Numbered field check"]);
  v.maps.surfaces = v.maps.roofs = false;
  v.maps.flow = true;
  assert.deepEqual(labels(studyLegend(v)[1]), ["Water"]);
});

test("3D crown shading is independent of plan thresholds and LiDAR swatches follow the view", () => {
  const v = view("land");
  v.data.lidar = {};
  v.data.cover.canopy = {};
  assert.deepEqual(labels(studyLegend(v)[0]), ["10 ft–60 ft", ">60 ft"]);
  v.maps.chm = true;
  assert.deepEqual(labels(studyLegend(v)[0]), ["16.4 ft–60 ft", ">60 ft"]);
  v.u.format = (n) => +(n * 0.3048).toFixed(2) + " m";
  assert.deepEqual(labels(studyLegend(v)[0]), ["5 m–18.29 m", ">18.29 m"]);
  assert.deepEqual(labels(studyLegend(v, false)[0]), ["Representative crown"]);
  v.maps.mode = "cloud";
  v.data.points = Float32Array.of(0, 0, 0, 13);
  assert.ok(labels(studyLegend(v)[0]).includes("Class 13"));
  v.data.cover.sources = studySources;
  const map = studyLegend(v)[0];
  const mesh = studyLegend(v, false);
  assert.equal(mesh.length, 1);
  assert.equal(map.items.find((i) => i.label === "State road").color, "#bba9f4");
  assert.equal(mesh[0].items.find((i) => i.label === "State road").color, "rgb(191,176,255)");
});

test("dual and unknown groups, modeled flood screening and disjoint geological polygons", () => {
  const v = view("soil");
  v.data.soils.units = ["A/D", "B/D", "C", null].map((hsg) => ({ hsg }));
  v.data.soils.zones = [{ zone: "Modeled river flood" }];
  v.maps.flood = true;
  const [soil, flood] = studyLegend(v);
  assert.deepEqual(labels(soil), ["C · Moderately high", "A/D, B/D", "Unknown group"]);
  assert.match(soil.note, /drained \/ undrained/);
  assert.deepEqual(colors(soil), ["#c48763", "#789fd4", "#8f9593"]);
  assert.deepEqual(labels(flood), ["Modeled river flood"]);
  v.maps.mode = "geology";
  const units = Array.from({ length: 8 }, (_, i) => ({ name: "Unit " + i, color: "#ba7757" }));
  v.data.geology = { units: [...units, units[0]] };
  assert.equal(studyLegend(v)[0].items.length, 8);
  assert.match(studyLegend(v)[0].note, /colors repeat/);
});

test("subsurface scales match every renderer threshold and distinguish hatching from valid zero", () => {
  const v = view("subsurface");
  for (const [layer] of layers) {
    v.sub = { layer, logs: [], depthCm: 60, mode: "depth" };
    const section = studyLegend(v)[0];
    const scale = scales[layer];
    if (scale) {
      assert.deepEqual(colors(section), [...[0, ...scale.limits].map((n) => colorAt(scale, n)), unknown]);
      assert.ok(labels(section)[1].includes("–<"));
      assert.ok(labels(section).at(-2).startsWith("≥"));
    } else assert.ok(labels(section).includes("Clay loam"));
    assert.equal(studyLegend(v, false)[0].items.at(-1).symbol, "gap");
  }
});

test("well depth, casing and the selected reading have independent 3D visibility", () => {
  const v = view("groundwater");
  v.gw.located = [
    { id: "a", inside: false, depthFt: 100, readings: [] },
    { id: "b", inside: true, depthFt: null, casingFt: 5, readings: [{ depthFt: 0 }] },
  ];
  v.gw.selected = "b";
  assert.deepEqual(labels(studyLegend(v)[0]), ["Selected well"]);
  assert.deepEqual(labels(studyLegend(v, false)[0]), ["Selected well", "Casing", "Selected water reading"]);
  v.gw.xray = false;
  assert.deepEqual(labels(studyLegend(v, false)[0]), ["Selected well"]);
  v.gw.scope = "local";
  assert.deepEqual(studyLegend(v), []);
});

test("study flow markers follow actual source, live and static print inks", () => {
  const v = view("passes");
  v.checks = { checks: [{}], results: [{ issues: [[]] }] };
  v.maps.checks = v.maps.flow = true;
  assert.deepEqual(colors(studyLegend(v)[0]), ["#ff503c"]);
  assert.deepEqual(colors(studyLegend(v, true, true, { imageHits: true, showFlow: true, print: false })[0]), [
    "#ff503c",
    "#ffb51e",
    "#ff62e0",
  ]);
  assert.deepEqual(colors(studyLegend(v, true, true, { imageHits: true, showFlow: true, print: true })[0]), [
    "#ff503c",
    "#ffce64",
    "#ff8be9",
  ]);
});

test("atlas uses painted channel colors, inclusive bands, layer order, both years and opacity", () => {
  const v = view("atlas"),
    a = v.atlas;
  initialize(a, study);
  Object.assign(a, {
    id: "hls",
    visible: ["usgs3dhp", "nwi", "hls", "barriers", "gbif"],
    index: 1,
    pin: 0,
    split: 50,
  });
  const sections = atlasSections(a);
  assert.deepEqual(
    sections.map((s) => s.id),
    ["atlas-hls-left", "atlas-hls-right", "atlas-nwi", "atlas-usgs3dhp", "atlas-barriers"],
  );
  for (const [i, { date, grid }] of a.layers.hls.frames.slice(0, 2).entries()) {
    assert.ok(sections[i].title.includes(date));
    assert.deepEqual(
      colors(sections[i]),
      grid.legend.map((k) => classify(grid, k.value).color),
    );
    assert.equal(labels(sections[i])[2], ">0.2 to ≤0.4 NDVI");
  }
  assert.deepEqual(colors(sections[3]), ["#65ebff", "#c6b0ff"]);
  assert.equal(sections[3].items[1].symbol, "dash");
  assert.equal(sections[4].items[0].symbol, "point");
  assert.doesNotMatch(atlasCaption({ ...v, probe: [0, 0] }), /linear-gradient/);
  a.split = 100;
  assert.equal(atlasSections(a).filter((s) => s.id.includes("hls")).length, 1);
  a.split = 0;
  assert.equal(atlasSections(a)[0].id, "atlas-hls-right");
  a.opacity = 0;
  assert.deepEqual(atlasSections(a), []);
  a.pin = -1;
  assert.deepEqual(studyLegend(v, true, false), []);
});

test("atlas vector metadata previews never truncate imported classes or leak alternate dates", () => {
  const a = defaultsAtlas(false);
  const features = Array.from({ length: 17 }, (_, i) => ({
    kind: "point",
    label: "Class " + i,
    color: "#334455",
  }));
  a.id = "streamstats";
  a.visible = [a.id];
  a.layers[a.id] = {
    id: a.id,
    evidence: "modeled",
    scope: "study",
    legend: features.slice(0, 12),
    frames: [
      { date: "2020", features },
      { date: "2021", features: [{ kind: "line", label: "Line", color: "url(invalid)" }] },
    ],
  };
  a.index = 0;
  const section = atlasSections(a)[0];
  assert.equal(section.items.length, 17);
  assert.match(section.note, /Colors repeat/);
  a.index = 1;
  assert.deepEqual(atlasSections(a)[0].items, [{ label: "Line", color: "#328378", symbol: "line" }]);
});

test("all prepared atlas grid frames explain every color classified from their samples", () => {
  const a = defaultsAtlas(false);
  initialize(a, study);
  let frames = 0;
  for (const [id, layer] of Object.entries(a.layers)) {
    for (const [index, frame] of (layer.frames || []).entries()) {
      if (!frame.grid) continue;
      frames++;
      Object.assign(a, { id, index, visible: [id] });
      const [section] = atlasSections(a);
      const available = new Set(colors(section));
      for (const value of new Set(frame.grid.values)) {
        const item = classify(frame.grid, value);
        if (item) assert.ok(available.has(item.color), id + " " + frame.date + " " + item.label);
      }
    }
  }
  assert.ok(frames > 20);
});

test("compact atlas comparison switches both the probe and the date at either end", () => {
  const v = view("atlas");
  const a = v.atlas;
  const frames = ["2000", "2001"].map((date, i) => ({
    date,
    grid: {
      left: 0,
      top: 0,
      width: 1,
      height: 1,
      columns: 1,
      rows: 1,
      values: [1],
      legend: [{ value: 1, label: i ? "Forest" : "Field", color: "#789abc" }],
    },
  }));
  v.probe = [0.5, 0.5];
  Object.assign(a, { id: "cdl", visible: ["cdl"], index: 1, pin: 0, split: 50 });
  a.layers.cdl = { id: "cdl", evidence: "mapped", scope: "study", frames };
  assert.match(atlasCaption(v), /Probe · Field \/ Forest/);
  a.split = 0;
  assert.doesNotMatch(atlasCaption(v), /2000|Field/);
  a.split = 100;
  assert.doesNotMatch(atlasCaption(v), /2001|Forest/);
});

test("3D legend follows mesh support and excludes conflicting readings while preserving the vicinity inset", () => {
  const v = view("groundwater");
  v.gw.located = [
    {
      id: "one",
      point: [1, 1],
      inside: true,
      depthFt: 120,
      casingFt: 140,
      readings: [{ depthFt: 160 }, { depthFt: 0 }],
    },
    { id: "gap", point: [2, 2], inside: true, depthFt: 120, casingFt: 50, readings: [{ depthFt: 80 }] },
  ];
  v.gw.selected = "one";
  const gl = { canvas: { dataset: {} }, createBuffer() {}, bindBuffer() {}, bufferData() {} };
  const renderer = createGroundwaterRenderer(
    gl,
    () => ({}),
    () => ({}),
  );
  const mesh = { span: 5, drape: (x) => (x === 1 ? [1, 1, 1] : null) };
  function legend() {
    const groundwater = groundScene(v.gw, false, () => {});
    renderer.update(mesh, groundwater);
    return studyLegend(v, false, true, { scene: { groundwater } });
  }
  assert.deepEqual(labels(legend()[0]), ["Selected well", "Reported depth"]);
  // Repeated updates reuse the original vertices with the new scene identity.
  assert.deepEqual(labels(legend()[0]), ["Selected well", "Reported depth"]);
  v.gw.observations.one = 1;
  assert.deepEqual(labels(legend()[0]), ["Selected well", "Reported depth", "Selected water reading"]);
  v.gw.vicinity = true;
  assert.equal(legend()[1].id, "well-vicinity");
  assert.deepEqual(
    studyLegend(v, true, true, { print: true }).map((s) => s.id),
    ["groundwater"],
  );
});

test("engineering X-ray hides crowns, roofs, point returns and numbered review pins while preserving textures", () => {
  const v = view("cover");
  v.data.cover.canopy = {};
  v.data.cover.buildings = [{ heightFt: 8 }];
  v.data.cover.classes = { values: Uint8Array.of(10, 50) };
  v.data.points = Float32Array.of(10, 0, 0, 5);
  const options = { xray: true, scene: { onPick() {} } };
  assert.deepEqual(
    studyLegend(v, false, true, options).map((s) => s.id),
    ["cover"],
  );
  v.maps.mode = "cloud";
  assert.deepEqual(studyLegend(v, false, true, options), []);
  v.maps.mode = "online";
  v.data.online = { refined: { classes: v.data.cover.classes }, points: [[1, 1]] };
  assert.deepEqual(labels(studyLegend(v, false, true, options)[0]), [
    "Tree cover",
    "Built-up",
    "Review window",
  ]);
  assert.ok(
    labels(studyLegend(v, false, true, { ...options, xray: false })[0]).includes("Numbered field check"),
  );
  assert.ok(!labels(studyLegend(v, false, true, { scene: {} })[0]).includes("Numbered field check"));
});

test("3D depth cap replaces texture overlays, unavailable sections only show their flat location", () => {
  const v = view("subsurface");
  v.sub = { layer: "clayPct", mode: "depth", depthCm: 40, logs: [{ material: "Loam" }] };
  v.edits.marks.push({});
  const ids = (options) => studyLegend(v, false, true, options).map((s) => s.id);
  assert.deepEqual(ids({ slice: true }), ["subsurface-clayPct", "section"]);
  assert.deepEqual(ids({ slice: true, empty: true }), []);
  assert.deepEqual(ids({ slice: false }), ["section", "edits"]);
  v.sub.mode = "level";
  v.sub.levelFt = 120;
  assert.deepEqual(ids({ slice: true }), ["subsurface-clayPct", "section", "edits"]);
});

test("tabletop atlas surfaces omit the desktop opacity setting and desktop probe", () => {
  const v = view("atlas");
  initialize(v.atlas, study);
  Object.assign(v.atlas, { visible: ["jrc"], id: "jrc", index: 0, opacity: 100 });
  const [section, ...extra] = studyLegend(v, true, false);
  assert.equal(section.id, "atlas-jrc");
  assert.equal(extra.length, 0);
  assert.doesNotMatch(section.note, /opacity/);
  assert.match(studyLegend(v)[0].note, /100% opacity/);
});
