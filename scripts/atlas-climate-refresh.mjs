import { writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { climate } from "../worker/atlas-climate.ts";
import { study } from "./atlas-crops-frame.mjs";
import assert from "node:assert/strict";
const [lon, lat] = study
  .toGeo(study.left + study.width / 2, study.top + study.height / 2)
  .map((v) => Number(v.toFixed(4)));
assert.deepEqual([lon, lat], [-80.3608, 36.1682]);
// Use the local system CA store. Keep provider destinations and response decoding in the Worker.
async function download(url, init) {
  const args = [
    "--fail",
    "--silent",
    "--show-error",
    "--max-time",
    "35",
    "--max-filesize",
    "1400000",
    "--user-agent",
    init.headers["User-Agent"],
  ];
  if (init.body) args.push("--data", init.body.toString());
  const { stdout } = await promisify(execFile)("curl", [...args, url], {
    signal: init.signal,
    maxBuffer: 1400000,
  });
  return new Response(stdout);
}
const products = await Promise.all(
  ["atlas14", "prism", "gridmet", "econet", "mtbs", "wqp"].map(async (id) => {
    const layer = await climate(id, lat, lon, AbortSignal.timeout(40000), download);
    console.log(id, layer.date, layer.summary);
    return layer;
  }),
);
await writeFile(
  new URL("../landscape/atlas-climate-study.json", import.meta.url),
  JSON.stringify(products) + "\n",
);
