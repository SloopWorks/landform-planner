import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildScene } from "../landscape/project-scene.ts";
import { hasGrid, hasSurvey } from "../landscape/survey-grid.ts";
import { encodeGrid } from "../landscape/project-grid.ts";
import { defaultsAtlas } from "../landscape/atlas.ts";
import { emptyEvidence, emptyEdits } from "../landscape/model.ts";
import { annotationSchema, sceneSchema } from "../shared/schema.ts";
import { schemaFiles } from "../scripts/project-schema.mjs";

test("published JSON Schemas exactly match the runtime wire contract", async () => {
  for (const { url, data } of schemaFiles()) {
    assert.equal(await readFile(url, "utf8"), data, "Run node scripts/project-schema.mjs");
    const schema = JSON.parse(data);
    assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
    assert.equal(schema.additionalProperties, false);
    if (schema.properties.color) assert.match("#1aBbCC", new RegExp(schema.properties.color.pattern));
  }
});

test("the APK demo and portable aerial both pass the server scene validator", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "landform-quest-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("../scripts/quest-demo.mjs", import.meta.url));
  execFileSync(process.execPath, [script, dir], { stdio: "pipe" });
  const data = JSON.parse(await readFile(join(dir, "demo.json"), "utf8"));
  sceneSchema.parse(data);
  assert.equal(data.proposedGrade, false);
  const { proposedGrade, ...legacy } = data;
  assert.ok(sceneSchema.safeParse(legacy).success);
  const jpeg = await readFile(join(dir, "demo.jpg"));
  sceneSchema.parse({ ...data, image: "data:image/jpeg;base64," + jpeg.toString("base64") });
  for (let col = 0; col < 8; col++) for (let row = 0; row < 5; row++) {
    const tile = col + "-" + row + ".jpg";
    assert.deepEqual(await readFile(join(dir, "aerial", tile)),
      await readFile(new URL("../assets/transou-detail/1/" + tile, import.meta.url)));
  }
  assert.equal(data.cols, 193);
  assert.ok(data.cover.source === "lidar" && data.cover.crowns.length > 500);
  assert.ok(data.cover.buildings.length > 0 && data.cover.buildings.every((b) => b.estimated));
  assert.match(data.layers.find((l) => l.id === "soil").note, /Representative.*cm/);
  assert.ok(data.flags.every((p) => p.length === 3));
  assert.ok(!sceneSchema.safeParse({ ...data, elevations: data.elevations.slice(1) }).success);
  assert.ok(!sceneSchema.safeParse({ ...data, defaultLayers: ["missing"] }).success);
});

function field() {
  return {
    site: {
      name: "Test field",
      boundary: [
        [0, 0],
        [1200, 0],
        [1200, 720],
        [0, 720],
      ],
    },
    data: emptyEvidence(),
    edits: emptyEdits(),
    ground: (x, y) => x + 2 * y - 100,
    atlas: defaultsAtlas(false),
    maps: {},
  };
}

test("procedural terrain preserves no-data, survey axes, user drawings and intentionally hidden layers", () => {
  const view = field();
  const extras = {
    inGap: (x, y) => x > 760 && y < 100,
    design: [
      {
        id: "d1",
        name: "Garden",
        points: [
          [10, 10],
          [50, 20],
        ],
      },
    ],
  };
  const scene = buildScene(view, extras, undefined, []);
  const { cols, elevations, defaultLayers, layers } = sceneSchema.parse(scene);
  assert.equal(elevations[0], -100);
  assert.equal(elevations[cols - 1], null);
  assert.equal(elevations.at(-1), 2540);
  assert.deepEqual(defaultLayers, []);
  assert.equal(layers[0].id, "design");
  assert.deepEqual(layers[0].paths[0].points[0], [10, 10, -70]);
  assert.deepEqual(buildScene(view, extras, undefined, ["design", "missing"]).defaultLayers, ["design"]);
  assert.throws(() => buildScene(view, { inGap: () => true }), /no usable terrain/);
  const offsite = [view.site.boundary[1][0] + 1, 0, 0];
  assert.ok(!sceneSchema.safeParse({ ...scene, flags: [[0, 0, 2], offsite] }).success);
  scene.layers[0].pins.push({ label: "Offsite", point: offsite });
  assert.ok(!sceneSchema.safeParse(scene).success);
  scene.layers[0].pins.pop();
  scene.layers[0].paths[0].points.push(offsite);
  assert.ok(!sceneSchema.safeParse(scene).success);
});

test("a narrow portrait DEM keeps inclusive endpoints and unknown cells", () => {
  const view = field();
  view.site.dataset = { width: 150, height: 400, spacing: 2 };
  view.site.boundary = [
    [0, 0],
    [150, 0],
    [150, 400],
    [0, 400],
  ];
  view.ground = (x, y) => (x === 0 ? NaN : x - y);
  const scene = sceneSchema.parse(buildScene(view, {}));
  assert.equal(scene.rows, 193);
  assert.equal(scene.cols, 73);
  assert.equal(scene.elevations[0], null);
  assert.equal(scene.elevations[72], 150);
  assert.equal(scene.elevations.at(-1), -250);
});

const portableImage = "data:image/jpeg;base64,/9j/2Q==";

function satelliteField() {
  const view = field();
  view.site.dataset = {
    width: 1200, height: 720, spacing: 10, live: true,
    aerial: "data:image/png;base64,AA==",
    aerialType: "Satellite imagery",
    aerialCredit: "Unverified credit 2019",
    aerialDate: "2020-01-02",
    imageryContributions: [
      { date: "2025-01-01", percent: 40 },
      { date: "2024-09-10", percent: 30 },
      { date: "2024-02-29", percent: 20 },
      { date: "2023-12-31", percent: 10 },
    ],
  };
  return view;
}

test("a graded scene keeps the full Sentinel credit and grade warning within the terrain note limit", () => {
  const view = satelliteField();
  view.site.dataset.proposedGrade = true;
  view.site.dataset.source = { name: "Synthetic elevation ".repeat(20) };
  const scene = sceneSchema.parse(buildScene(view, {}, portableImage));
  assert.equal(scene.image, portableImage);
  assert.match(scene.terrainNote, /^Proposed grade · base /);
  assert.ok(scene.terrainNote.length <= 240);
  assert.match(scene.terrainNote, /Contains modified Copernicus Sentinel data 2023, 2024, 2025/);
  assert.deepEqual(scene.terrainNote.match(/\b\d{4}\b/g), ["2023", "2024", "2025"]);
  assert.doesNotMatch(JSON.stringify(scene), /Unverified credit/);
});

test("only valid Sentinel observation dates with a positive share add years to a scene", () => {
  const view = satelliteField();
  view.site.dataset.imageryContributions = [
    { date: "2024-02-29", percent: 70 },
    { date: "2023-02-29", percent: 10 },
    { date: "2022-01-01T00:00:00Z", percent: 10 },
    { date: "2015-06-22", percent: 10 },
    { date: "2021-01-02", percent: 0 },
  ];
  const { terrainNote } = sceneSchema.parse(buildScene(view, {}, portableImage));
  assert.match(terrainNote, /Contains modified Copernicus Sentinel data 2024/);
  assert.deepEqual(terrainNote.match(/\b\d{4}\b/g), ["2024"]);
});

test("an omitted image or a different imagery source cannot carry a Sentinel credit", () => {
  const view = satelliteField();
  const omitted = sceneSchema.parse(buildScene(view, {}));
  assert.equal(omitted.image, undefined);
  view.site.dataset.aerialType = "Aerial imagery";
  const aerial = sceneSchema.parse(buildScene(view, {}, portableImage));
  assert.equal(aerial.image, portableImage);
  for (const scene of [omitted, aerial])
    assert.doesNotMatch(JSON.stringify(scene), /Copernicus Sentinel|Unverified credit/);
});

test("Quest-style annotations require a revision, UUID and positions with elevation", () => {
  const mark = {
    revision: 1,
    id: "10000000-0000-4000-8000-000000000001",
    label: "Pond",
    color: "#ffCC55",
    points: [[2, 2, 8]],
  };
  annotationSchema.parse(mark);
  annotationSchema.parse({
    ...mark,
    points: [
      [1, 2, 3],
      [3, 4, 5],
    ],
  });
  for (const malformed of [
    { revision: 0 },
    { id: "bad" },
    { author: "spoofed" },
    { points: [[2, 2]] },
    { points: [] },
  ]) {
    assert.ok(!annotationSchema.safeParse({ ...mark, ...malformed }).success);
  }
});

test("a portable scene never includes device-only bore logs, wells or imported atlas layers", () => {
  const view = field();
  view.sub = { logs: [{ xy: [50, 50], material: "Private subsurface record", topCm: 1, bottomCm: 10 }] };
  view.gw = { located: [{ inside: true, source: "local", name: "Private observation", point: [40, 40] }] };
  view.atlas.layers.nwi = {
    scope: "study",
    id: "nwi",
    credit: "Private map",
    features: [{ kind: "point", label: "Private crossing", paths: [[[10, 10]]] }],
  };
  view.atlas.origin.nwi = "local";
  const scene = buildScene(view, {}, undefined, ["wells", "logs", "atlas-nwi"]);
  assert.ok(!scene.layers.some((layer) => ["logs", "wells", "atlas-nwi"].includes(layer.id)));
  assert.doesNotMatch(JSON.stringify(scene), /Private/);
});

test("grid operations share dimensions and retain native precision and view offsets", () => {
  const view = field();
  const source = Float32Array.of(999, 2.25, -32768, 4.5, 8, 999);
  const data = { columns: 2, rows: 2, width: 4, height: 4, spacing: 2, elevationOffset: 0,
    elevationScale: 1, elevations: source.subarray(1, 5) };
  assert.ok(hasSurvey(data));
  assert.equal(encodeGrid(data).samples, Buffer.from(source.buffer, 4, 16).toString("base64"));
  for (const error of [{ columns: 3 }, { width: 5 }, { spacing: NaN }, { elevations: source }]) {
    view.site.dataset = { ...data, ...error };
    assert.equal(hasGrid(view.site.dataset), false);
    assert.throws(() => buildScene(view, {}), /grid/i);
    assert.throws(() => encodeGrid(view.site.dataset));
  }
  for (const error of [{ elevationOffset: NaN }, { elevationScale: Infinity }, { elevationScale: 0 }])
    assert.equal(hasSurvey({ ...data, ...error }), false);
  for (const change of [{ elevationOffset: 2 }, { elevationScale: 0.01 }, { noData: -999 }]) {
    assert.ok(hasSurvey({ ...data, ...change }));
    assert.throws(() => encodeGrid({ ...data, ...change }));
  }
  const derived = { ...data, proposedGrade: true, elevations: Float64Array.from(data.elevations) };
  assert.ok(hasGrid(derived));
  assert.equal(hasSurvey(derived), false);
});

test("source holes between mesh nodes survive export, and overview grids cannot propose field anchors", () => {
  const view = field();
  const samples = new Float32Array(1200 * 720).fill(1);
  for (let row = 0; row < 720; row++) samples[row * 1200 + 103] = -32768;
  view.site.dataset = {
    width: 1200,
    height: 720,
    spacing: 1,
    columns: 1200,
    rows: 720,
    elevations: samples,
    live: true,
    planningAllowed: false,
    source: { class: "surface", nativeSpacing: 30 },
  };
  const scene = buildScene(view, {});
  assert.equal(scene.fieldEligible, false);
  assert.equal(scene.flags, undefined);
  const left = Math.floor((103.5 / 1200) * (scene.cols - 1));
  for (let j = 0; j < scene.rows; j++) {
    const p = j * scene.cols + left;
    assert.ok(scene.elevations[p] === null || scene.elevations[p + 1] === null);
  }
  assert.ok(
    !sceneSchema.safeParse({ ...scene, cols: 2, rows: 2, elevations: [100, null, null, null] }).success,
  );
  view.site.dataset.source = { class: "bare-earth", nativeSpacing: 1 };
  view.site.dataset.planningAllowed = true;
  assert.equal(buildScene(view, {}).fieldEligible, true);
  assert.equal(buildScene(field(), {}).fieldEligible, false);
});

test("Quest cover keeps supported clusters and clipped roofs, with holes and bounded mesh indices", () => {
  const view = field();
  const ring = (left, top, right, bottom) => [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
  ];
  view.data.cover.canopy = {
    left: 0,
    top: 0,
    width: 1200,
    height: 720,
    rows: 1,
    columns: 4,
    values: Float32Array.of(30, 0, NaN, 50),
  };
  view.data.cover.buildings = [
    { rings: [ring(-10, 10, 80, 90), ring(20, 20, 30, 30)], heightFt: 14, estimated: true },
    { rings: [ring(500, 200, 560, 260)], heightFt: null },
    { rings: [ring(805, 20, 960, 120)], heightFt: 32 },
  ];
  const extras = { inGap: (x) => x > 850 };
  const scene = sceneSchema.parse(buildScene(view, extras));
  const { crowns, source, buildings } = scene.cover;
  assert.deepEqual(buildScene(view, extras).cover, scene.cover);
  assert.equal(crowns.length, 1);
  assert.equal(crowns[0][2], 30);
  assert.equal(source, "mapped");
  assert.equal(buildings.length, 1);
  const roof = buildings[0];
  assert.deepEqual(roof.ends, [4, 8]);
  assert.ok(roof.points.every(([x]) => x >= 0 && x <= 80));
  assert.equal(roof.height, 14);
  assert.ok(roof.estimated);
  for (const malformed of [
    { crowns: [[0, 0, -1, 1, 0, 1]] },
    { crowns: [[1201, 0, 10, 1, 0, 1]] },
    { crowns: Array(4097).fill(crowns[0]) },
    { source: "none" },
    { buildings: [{ ...roof, faces: [1, 2, 8] }] },
    { buildings: [{ ...roof, ends: [1, 8] }] },
    { buildings: [{ ...roof, ends: [4, 7] }] },
  ]) {
    assert.ok(!sceneSchema.safeParse({ ...scene, cover: { ...scene.cover, ...malformed } }).success);
  }
});
