import { writeFile } from "node:fs/promises";
import { study } from "./atlas-crops-frame.mjs";
import { loadAquifers } from "../landscape/groundwater-aquifers.ts";
import { handleGroundAquifers } from "../worker/groundwater-aquifers.ts";

const data = await loadAquifers(study, AbortSignal.timeout(25000), (path, init) =>
  handleGroundAquifers(new Request(new URL(path, "http://localhost"), init)),
);
if (data.sources[0].status !== "ok" || !data.aquifers.some((a) => a.code === "N400PDMBRX"))
  throw new Error("Incomplete USGS aquifer snapshot. " + JSON.stringify(data.sources));
// Keep the snapshot tied to current Water Data identifiers. If the two
// agency products diverge again, inspect the names and releases first.
const response = await fetch(
  "https://api.waterdata.usgs.gov/ogcapi/v1/collections/national-aquifer-codes/items?f=json&limit=200",
  { signal: AbortSignal.timeout(10000) },
);
if (!response.ok) throw new Error("USGS code reference unavailable.");
const codes = new Set((await response.json()).features.map((item) => item.id));
for (const aq of data.aquifers)
  for (const code of aq.code.split("_"))
    if (!codes.has(code)) throw new Error("Unknown USGS aquifer code " + code);
const boundary = study.boundary.map(([x, y]) => [x, y, ...study.toGeo(x, y)]);
await writeFile(
  new URL("../landscape/groundwater-aquifers-study.json", import.meta.url),
  JSON.stringify({ boundary, data }) + "\n",
);
console.log(
  data.box,
  data.aquifers.map((a) => [a.id, a.name, a.polygons.flat(2).length]),
);
