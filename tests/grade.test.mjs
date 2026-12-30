import assert from "node:assert/strict";
import test from "node:test";
import { routeWater } from "../landscape/analysis.ts";
import { imageAsset } from "../landscape/ar-surfaces.ts";
import { fieldSurvey } from "../landscape/ar-math.ts";
import { defaultsAtlas } from "../landscape/atlas.ts";
import {
  editGrade,
  gradeInfo,
  gradePassWeight,
  gradeStrokes,
  replayGrade,
  surveyDataset,
} from "../landscape/grade.ts";
import { emptyEdits, emptyEvidence } from "../landscape/model.ts";
import { decodeStudy, encodeStudy } from "../landscape/offline-codec.ts";
import { buildScene } from "../landscape/project-scene.ts";
import { propertyFrame } from "../landscape/property-frame.ts";
import { buildTerrainModel } from "../landscape/terrain-model.ts";
import { gradeFits, gradeStrokesSchema } from "../shared/grade.ts";
import { sceneSchema } from "../shared/schema.ts";

globalThis.window = globalThis;
globalThis.document = { baseURI: "file:///index.html" };
for (const file of [
  "assets/transou-terrain",
  "terrain",
  "field-core",
  "dem-import",
])
  await import("../" + file + ".js");

const { ground, contourData } = window.LandformTerrain;
const core = window.LandformFieldCore;
function synthetic() {
  const d = window.LandformDEM.parse(
    "ncols 41 nrows 41 xllcorner 50 yllcorner 60 cellsize 1 nodata_value -9999\n" +
      Array.from({ length: 41 * 41 }, (_, i) =>
        i === 20 * 41 + 21 ? -9999 : 100 - (i % 41) * 0.02,
      ).join(" "),
    { horizontal: "m", vertical: "m", crs: "EPSG:32617", name: "Field.asc" },
  );
  return {
    name: "Metric field",
    dataset: d,
    boundary: [
      [5, 5],
      [130, 5],
      [130, 120],
      [53, 120],
      [53, 65],
      [40, 65],
      [40, 120],
      [5, 120],
    ],
  };
}

const delta = (source, proposed, x, y) =>
  ground(x, y, proposed) - ground(x, y, source);

test("a grade keeps a contradicted overview visible only as a reference, through undo", () => {
  const site = synthetic();
  const original = site.dataset;
  original.aerial = "blob:overview";
  assert.equal(imageAsset({ site }, "aerial"), original.aerial);
  Object.defineProperty(original, "aerialClipped", { value: true, configurable: true });
  const graded = editGrade(site, { radius: 20, delta: 2, points: [[50, 36], [76, 36]] }, ground);
  const restored = editGrade({ ...site, dataset: graded }, "undo", ground);
  assert.equal(restored, original);
  for (const dataset of [graded, restored]) {
    assert.equal(dataset.aerial, original.aerial);
    assert.equal(dataset.aerialClipped, true);
    assert.equal(Object.keys(dataset).includes("aerialClipped"), false);
    assert.equal(imageAsset({ site: { ...site, dataset } }, "aerial"), undefined);
  }
});

test("soft brush integrates path length independently of event density, with cumulative return strokes and exact undo", () => {
  const site = synthetic(),
    d = site.dataset,
    original = d.elevations.slice();
  const x = d.spacing * 20.5,
    y = d.spacing * 12.5;
  const a = [x - 45, y],
    b = [x + 45, y];
  const stroke = { radius: 6 * d.spacing, delta: 2, points: [a, b] };
  const first = editGrade(site, stroke, ground);
  const dense = editGrade(
    site,
    { ...stroke, points: [a, [x - 1, y], [x, y], [x + 1, y], b] },
    ground,
  );
  for (const offset of [0, 1, 2, 3, 4, 5, 6, 7]) {
    const f = delta(d, first, x, y + offset * d.spacing);
    assert.ok(Math.abs(f - stroke.delta * gradePassWeight(offset / 6)) < 1e-9);
    assert.ok(
      Math.abs(f - 2 * Math.max(0, 1 - (offset / 6) ** 2) ** 2.5) < 1e-9,
    );
    assert.ok(Math.abs(f - delta(d, dense, x, y + offset * d.spacing)) < 1e-9);
  }
  const back = editGrade(site, { ...stroke, points: [a, b, a] }, ground);
  assert.equal(delta(d, back, x, y), 4);
  const lower = editGrade(
    { ...site, dataset: back },
    { ...stroke, delta: -2 },
    ground,
  );
  assert.equal(delta(d, lower, x, y), 2);
  const undo = editGrade({ ...site, dataset: lower }, "undo", ground);
  assert.deepEqual(undo.elevations, back.elevations);
  assert.equal(editGrade({ ...site, dataset: undo }, "undo", ground), d);
  assert.equal(editGrade({ ...site, dataset: lower }, "clear", ground), d);
  assert.equal(gradeInfo(lower).count, 2);
  assert.equal(surveyDataset(lower), d);
  assert.deepEqual(d.elevations, original);
});

test("concave boundary and DEM gaps limit the footprint and block spanning strokes", () => {
  const site = synthetic(),
    d = site.dataset;
  const stroke = {
    radius: 32,
    delta: 2,
    points: [
      [18, 55],
      [113, 55],
    ],
  };
  const proposed = editGrade(site, stroke, ground);
  assert.equal(proposed.elevations[20 * 41 + 21], -32768);
  assert.ok(Number.isNaN(ground(21.5 * d.spacing, 20.5 * d.spacing, proposed)));
  assert.equal(delta(d, proposed, 46, 72), 0);
  assert.ok(delta(d, proposed, 34, 72) > 0);
  for (const points of [
    [
      [12, 76],
      [86, 76],
    ],
    [
      [60, 67],
      [105, 67],
    ],
  ])
    assert.throws(
      () => editGrade(site, { ...stroke, points }, ground),
      /outline and on known terrain/,
    );
  for (const invalid of [
    { delta: 0 },
    { delta: NaN },
    { radius: 500 },
    { points: [[2, 2]] },
    { command: "apply" },
  ])
    assert.ok(
      !gradeStrokesSchema.safeParse([{ ...stroke, ...invalid }]).success,
    );
  assert.throws(
    () => replayGrade(site, Array(11).fill(stroke), ground),
    /20 ft/,
  );
  assert.equal(
    gradeFits(window.LandformTransou, [
      {
        ...stroke,
        points: Array.from({ length: 256 }, (_, i) =>
          i % 2 ? [0, 0] : [4000, 2400],
        ),
      },
    ]),
    false,
  );
  for (const unsupported of [
    undefined,
    { ...d, planningAllowed: false },
    { ...d, spacing: 12 },
    { ...d, localImport: false, live: true, source: { class: "surface" } },
  ])
    assert.equal(gradeInfo(unsupported).available, false);
});

test("grade changes contours, field samples, study runoff, slope and a portable scene while preserving offline input", async () => {
  const site = synthetic(),
    d = site.dataset;
  const dataset = editGrade(
    site,
    {
      radius: 20,
      delta: 4,
      points: [
        [35, 44],
        [115, 44],
      ],
    },
    ground,
  );
  const next = { ...site, dataset };
  const model = (s) =>
    buildTerrainModel(s, ground, new AbortController().signal);
  const [old, updated] = await Promise.all([model(site), model(next)]);
  assert.notDeepEqual(updated.slopePct.values, old.slopePct.values);
  assert.notDeepEqual(contourData(dataset, 1).lines, contourData(d, 1).lines);
  assert.ok(core.grid(next).at(64, 44) > core.grid(site).at(64, 44) + 3);
  assert.notDeepEqual(
    routeWater(next, core, 0.001).links,
    routeWater(site, core, 0.001).links,
  );
  const saved = decodeStudy(
    encodeStudy({
      version: 1,
      site: { ...next, dataset: surveyDataset(dataset) },
      gradeStrokes: gradeStrokes(dataset),
      data: emptyEvidence(),
      edits: emptyEdits(),
      settings: {},
      maps: {},
      probe: [45, 45],
    }),
  );
  assert.deepEqual(saved.site.dataset.elevations, d.elevations);
  assert.deepEqual(
    replayGrade(saved.site, saved.gradeStrokes, ground).elevations,
    dataset.elevations,
  );
  const scene = (site) =>
    sceneSchema.parse(
      buildScene(
        {
          site,
          ground,
          data: emptyEvidence(),
          edits: emptyEdits(),
          atlas: defaultsAtlas(false),
          maps: {},
        },
        {},
      ),
    );
  const portable = scene(next),
    base = scene(site);
  assert.notDeepEqual(portable.elevations, base.elevations);
  assert.deepEqual(
    portable.elevations.map((z) => z === null),
    base.elevations.map((z) => z === null),
  );
  assert.equal(portable.fieldEligible, false);
  assert.equal(portable.proposedGrade, true);
  assert.equal(base.proposedGrade, false);
  assert.ok(sceneSchema.safeParse({ ...portable, terrainNote: "Renamed" }).success);
  assert.ok(!sceneSchema.safeParse({ ...portable, fieldEligible: true }).success);
  assert.ok(!sceneSchema.safeParse({ ...portable, proposedGrade: "true" }).success);
  assert.equal(portable.flags, undefined);
  assert.match(portable.terrainNote, /Proposed grade/);
});

test("packaged scaled Int16 survey remains intact and grade never establishes field or Gaussian registration", () => {
  const d = window.LandformTransou;
  assert.equal(gradeInfo(d).available, true);
  assert.ok(fieldSurvey(d) && propertyFrame(d));
  const site = { dataset: d, boundary: d.studyArea };
  const x = 640.5 * d.spacing,
    y = 400.5 * d.spacing;
  const proposed = editGrade(
    site,
    {
      radius: 50,
      delta: 1.25,
      points: [
        [x - 100, y],
        [x + 100, y],
      ],
    },
    ground,
  );
  assert.equal(delta(d, proposed, x, y), 1.25);
  assert.equal(delta(d, proposed, x - 200, y + 100), 0);
  assert.equal(surveyDataset(proposed), d);
  assert.equal(fieldSurvey(proposed), false);
  assert.equal(propertyFrame(proposed), undefined);
});
