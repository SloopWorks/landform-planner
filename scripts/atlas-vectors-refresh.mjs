// Recreate the clipped sample through the same fixed Worker queries and
// transformations as live studies. A failed or changed lookup blocks writing.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { transform } from "../field-io.mjs";
import { bounds } from "../landscape/model.ts";
import { loadVector, vectorIds } from "../landscape/atlas-vectors.ts";
import { handleAtlasVectors } from "../worker/atlas-vectors.ts";

const terrain = await readFile(new URL("../assets/transou-terrain.js", import.meta.url), "utf8");
const dataset = JSON.parse(terrain.split("const site = ")[1].split(',"coverage"')[0] + "}");
const frame = { ...transform({ dataset }), boundary: dataset.studyArea, ...bounds(dataset.studyArea) };
const boundary = frame.boundary.map(([x, y]) => [x, y, ...frame.toGeo(x, y)]);
const serviceFetch = globalThis.fetch;
globalThis.fetch = (path, options) =>
  handleAtlasVectors(new Request(new URL(path, "https://planner.example"), options), serviceFetch);
const layers = [];
try {
  for (let i = 0; i < vectorIds.length; i += 3) {
    layers.push(
      ...(await Promise.all(
        vectorIds.slice(i, i + 3).map(async (id) => {
          const layer = await loadVector(id, frame, new AbortController().signal);
          console.log(id, layer.date, layer.summary);
          return layer;
        }),
      )),
    );
  }
} finally {
  globalThis.fetch = serviceFetch;
}
const byId = Object.fromEntries(layers.map((layer) => [layer.id, layer]));
assert.equal(byId.parcels.features.length, 27);
assert.equal(byId.usgs3dhp.features.length, 4);
assert.equal(byId.usgs3dhp.features.filter((f) => f.dashed).length, 2);
assert.deepEqual(
  byId.nwi.features
    .filter((f) => f.label === "Freshwater Pond")
    .map((f) => f.properties.acres.toFixed(2))
    .sort(),
  ["0.30", "0.83"],
);
assert.equal(byId.nwi.features.length, 4);
assert.equal(byId.ncstreams.empty, true);
assert.ok(byId.hydrobasins.metrics.some(([label]) => label.startsWith("HUC12")));
assert.equal(byId.ecoregions.empty, false);
assert.equal(byId.nccpt.empty, false);
const content =
  JSON.stringify({ boundary, layers }, (key, value) =>
    typeof value === "number" ? Number(value.toFixed(8)) : value,
  ) + "\n";
assert.ok(content.length < 75000);
if (!process.argv.includes("--check"))
  await writeFile(new URL("../landscape/atlas-vectors-study.json", import.meta.url), content);
