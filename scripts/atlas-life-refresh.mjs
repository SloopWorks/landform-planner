// Refresh only the public Transou reference. No occurrence rows are requested.
// All checks and provider responses complete before writing the two outputs.
import { writeFile } from "node:fs/promises";
import { study } from "./atlas-crops-frame.mjs";
import { handleAtlasLife, transouSpecies } from "../worker/atlas-life.ts";
import { lifeIds, readLife } from "../landscape/atlas-life.ts";
const source =
  "https://lfps.usgs.gov/arcgis/rest/services/Landfire_LF2024/LF2024_EVT_CONUS/ImageServer/rasterAttributeTable?";
const signal = AbortSignal.timeout(150000);
const url =
  source +
  new URLSearchParams({ renderingRule: JSON.stringify({ rasterFunction: "LF2024_EVT_CONUS" }), f: "json" });
const response = await fetch(url, { signal });
if (!response.ok) throw Error("LANDFIRE table unavailable");
const table = (await response.json()).features;
const names = {};
for (const {
  attributes: { Value, EVT_NAME, R, G, B },
} of table) {
  if (!Number.isSafeInteger(Value) || Value < 7000 || Value > 9999) continue;
  if (
    typeof EVT_NAME !== "string" ||
    !EVT_NAME.trim() ||
    EVT_NAME.length > 180 ||
    ![R, G, B].every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
  )
    throw Error("Check LANDFIRE legend");
  names[Value] = [EVT_NAME, "#" + [R, G, B].map((n) => n.toString(16).padStart(2, "0")).join("")];
}
if (!names[7406] || Object.keys(names).length < 500) throw Error("Unexpected LANDFIRE codes");
const layers = [];
for (const id of lifeIds) {
  const layer = await readLife(
    id,
    study,
    signal,
    (path) => handleAtlasLife(new Request("https://localhost" + path, { signal })),
    names,
  );
  if (id === "gbif") {
    layer.series.push(...(await transouSpecies(signal)));
    layer.note += " Named examples are subsets of these records.";
  }
  console.info(id, layer.summary);
  layers.push(layer);
}
const boundary = study.boundary.map((p) => [...p, ...study.toGeo(...p).map((v) => Number(v.toFixed(8)))]);
for (const [key, d] of [
  ["legend", names],
  ["study", { boundary, layers }],
]) {
  await writeFile(
    new URL("../landscape/atlas-life-" + key + ".json", import.meta.url),
    JSON.stringify(d) + "\n",
  );
}
