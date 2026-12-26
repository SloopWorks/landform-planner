// The Android demo uses the public survey and the exact planner algorithms.
// Generate this asset at build time so there is no binary scene copy in Git.
import assert from "node:assert/strict";
import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { buildScene } from "../landscape/project-scene.ts";
import { distance } from "../landscape/ar-math.ts";
import { evaluate, routeWater } from "../landscape/analysis.ts";
import { defaultsAtlas, initialize } from "../landscape/atlas.ts";
import { center, emptyEdits } from "../landscape/model.ts";
import { studyGeology } from "../landscape/geology-study.ts";
import { decodeStudy } from "../landscape/study.ts";
import { study } from "./atlas-crops-frame.mjs";

globalThis.window = globalThis;
globalThis.document = { baseURI: "file:///index.html" };
for (const mod of [
  "assets/transou-terrain",
  "assets/transou-landscape",
  "terrain",
  "field-core",
  "planning",
]) {
  await import("../" + mod + ".js");
}

const dataset = window.LandformTransou,
  terrain = window.LandformTerrain;
const site = { name: "Transou, North Carolina", boundary: dataset.studyArea, dataset };
const plan = window.LandformPlanning.generate(site.boundary, dataset, { grade: -0.4 });
const data = decodeStudy(window.LandformStudyData),
  edits = emptyEdits();
data.geology = studyGeology;
const water = routeWater(site, window.LandformFieldCore, 1);
const checks = evaluate(plan, site, data, edits, water, data.lidar),
  atlas = defaultsAtlas(false);
initialize(atlas, study);
const view = {
  site,
  plan,
  ground: terrain.ground,
  edits,
  data,
  water,
  checks,
  probe: center(site.boundary),
  u: { format: (n, u) => Number(n.toFixed(1)) + " " + u },
  gw: { located: [] },
  sub: { logs: [] },
  atlas,
  maps: {},
};
const scene = buildScene(view, {
  inGap: terrain.inGap,
  interval: 10,
  contours: terrain.contourData(dataset, 10).lines,
  selected: plan.keylines[0].id,
});
const { cols, rows, layers, elevations, flags } = scene;
const segments = layers.reduce((n, l) => n + l.paths.reduce((m, p) => m + p.points.length - 1, 0), 0);
const pins = layers.reduce((n, l) => n + l.pins.length, 0);
assert.ok(flags && distance(...flags) > 10);
assert.ok(segments <= 30000 && pins <= 300);
assert.ok(scene.cover?.source === "lidar" && scene.cover.crowns.length && scene.cover.buildings.length);
assert.ok(layers.some((l) => l.id === "soil" && l.note.includes("SSURGO")));
assert.ok(["keylines", "guides", "boundary"].every((id) => scene.defaultLayers.includes(id)));
assert.ok([...scene.defaultLayers, "contours", "flow"].every((id) => layers.some((l) => l.id === id)));
assert.equal(elevations.length, cols * rows);
const target = resolve(process.argv[2] ?? "quest/app/build/generated/landformAssets");
const json = JSON.stringify(scene);
await mkdir(target, { recursive: true });
await writeFile(join(target, "demo.json"), json);
await copyFile(new URL("../assets/transou-aerial.jpg", import.meta.url), join(target, "demo.jpg"));
// This is the same north-up 1 ft level used on the web. Copy exact JPEGs
// instead of recompressing the source or embedding a larger project snapshot.
assert.equal(scene.width, 4000);
assert.equal(scene.height, 2400);
const tiles = join(target, "aerial");
await mkdir(tiles, { recursive: true });
for (let y = 0; y < scene.height; y += 512) {
  for (let x = 0; x < scene.width; x += 512) {
    const name = (x / 512) + "-" + (y / 512) + ".jpg";
    await copyFile(new URL("../assets/transou-detail/1/" + name, import.meta.url), join(tiles, name));
  }
}
console.log("Quest public demo", { cols, rows, segments, pins, layers: layers.map((l) => l.id) });
