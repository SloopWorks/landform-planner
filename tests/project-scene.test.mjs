import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildScene } from "../landscape/project-scene.ts";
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
  const jpeg = await readFile(join(dir, "demo.jpg"));
  sceneSchema.parse({ ...data, image: "data:image/jpeg;base64," + jpeg.toString("base64") });
  assert.equal(data.cols, 193);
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
