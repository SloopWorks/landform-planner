import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { strToU8, zlibSync, strFromU8, unzlibSync } from "fflate";
import { study } from "./atlas-crops-frame.mjs";
import { loadCrop, cropIds } from "../landscape/atlas-crops.ts";
import { landCoverYears } from "../landscape/atlas-annual.ts";
import { envelope } from "../landscape/atlas-crops-raster.ts";
import { handleAtlasCrops } from "../worker/atlas-crops.ts";
import { managedSource, permissions } from "../shared/sources/atlas.ts";
const file = new URL("../landscape/atlas-crops-study.json", import.meta.url);
const previous = JSON.parse(await readFile(file, "utf8"));
const saved = previous.data ? JSON.parse(strFromU8(unzlibSync(Buffer.from(previous.data, "base64")))) : [];
const bbox = envelope(study);
assert.equal(bbox, "-80.36428445,36.16597615,-80.35740051,36.17050138");
if (previous.data) assert.equal(previous.bbox, bbox);
const original = globalThis.fetch;
globalThis.fetch = async (path, init) => {
  assert.ok(path.startsWith("/api/atlas/crops/"));
  const request = new Request("https://planner.example" + path, init);
  const response = await handleAtlasCrops(request, original);
  if (!response.ok) console.warn(response.status, path);
  return response;
};
const filter = process.argv.slice(2);
// The published sample and fresh service exports have different reuse terms.
// Check before any contact, even when the caller also requested other layers.
const held = new Set(cropIds.filter(id => managedSource(id) && !permissions(id, "live", "export")));
for (const id of held) {
  if (filter.includes(id))
    throw Error("Cannot replace the " + id.toUpperCase() + " sample. Review distribution rights for this image service first.");
  if (!filter.length)
    console.log("Retaining the existing " + id.toUpperCase() + " sample. Live exports are disabled.");
}
const boundary = study.boundary.map((p) => [...p, ...study.toGeo(...p)]);
const layers = [];
for (const id of cropIds) {
  if ((filter.length && !filter.includes(id)) || held.has(id)) {
    const prior = saved.find((s) => s.id === id);
    if (prior) layers.push(prior);
    continue;
  }
  const layer = await loadCrop(id, study, new AbortController().signal, { history: id === "nlcd" });
  console.log(id, layer.summary, layer.date, layer.note);
  assert.ok(!layer.empty && !layer.note?.includes("requests failed."), id);
  if (id === "nlcd" || id === "cdl")
    assert.equal(layer.frames.length, id === "nlcd" ? landCoverYears.length : 18);
  layers.push(layer);
}
const data = Buffer.from(zlibSync(strToU8(JSON.stringify(layers)), { level: 9 })).toString("base64");
console.log(data.length, "base64 characters");
await writeFile(file, JSON.stringify({ bbox, boundary, data }) + "\n");
