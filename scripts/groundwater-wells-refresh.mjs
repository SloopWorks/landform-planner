// Refresh the registered study via the same client, Worker and agency API used
// by live studies. Refuse to replace it with an outage or changed baseline.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { study } from "./atlas-crops-frame.mjs";
import { loadWells } from "../landscape/groundwater-wells.ts";
import { handleGroundWells } from "../worker/groundwater-wells.ts";

const upstream = globalThis.fetch;
globalThis.fetch = (path, init) =>
  handleGroundWells(new Request(new URL(path, "https://planner.example"), init), upstream);
let data;
try {
  data = await loadWells(study, new AbortController().signal);
} finally {
  globalThis.fetch = upstream;
}
const boundary = study.boundary.map(([x, y]) => [x, y, ...study.toGeo(x, y)]);
assert.equal(data.sources[0].status, "ok", data.sources[0].note);
assert.equal(data.wells.length, 7);
for (const [id, depth, level] of [
  ["USGS-360952080214901", 133, 23],
  ["USGS-361026080201401", 252, 50],
]) {
  const well = data.wells.find((w) => w.id === id);
  assert.equal(well.depthFt, depth);
  assert.equal(well.nationalCode, "N400PDMBRX");
  assert.ok(well.readings.some((r) => r.date === "1948" && r.depthFt === level));
}
console.log(
  data.sources[0].retrieved,
  data.wells.length,
  "sites",
  data.wells.flatMap((w) => w.readings).length,
  "observations",
);
if (!process.argv.includes("--check")) {
  await writeFile(
    new URL("../landscape/groundwater-wells-study.json", import.meta.url),
    JSON.stringify({ boundary, data }) + "\n",
  );
}
