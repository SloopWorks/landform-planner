// Rebuild the registered Transou soil profiles using the live Worker query
// path. This bounding box encloses the complete saved rectangle. Match by
// publication, map symbol AND primary profile before reusing a survey shape.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { handleSoils } from "../worker/soils.ts";

const source = await readFile(new URL("../assets/transou-landscape.js", import.meta.url), "utf8");
const original = JSON.parse(source.split("window.LandformStudyData=")[1].trim().replace(/;$/, ""));
const bbox = "-80.365,36.165,-80.3565,36.1715";
const response = await handleSoils(new Request("https://planner.example/api/soils/ssurgo?bbox=" + bbox));
assert.ok(response.ok, "USDA lookup failed (" + response.status + ")");
const result = await response.json();
assert.deepEqual(
  result.surveys,
  ["NC067 v28 8/28/2026"],
  "Review the saved survey geometry before changing publication",
);
assert.ok(!result.profilesUnavailable && !result.detailsUnavailable);
const units = {};
let count = 0,
  intervals = 0;
for (const study of original.units) {
  if (Object.hasOwn(units, study.symbol)) continue;
  const matches = result.units.filter((unit) => unit.symbol === study.symbol);
  assert.equal(matches.length, 1, study.symbol);
  const [{ key, components }] = matches;
  assert.ok(components?.length);
  assert.ok(components.every((c) => c.horizons.length > 0));
  const primary = components[0];
  assert.equal(primary.name, study.component);
  assert.equal(primary.share, study.share);
  assert.deepEqual(
    primary.horizons.map(({ topCm, bottomCm, texture, ksat }) => ({ topCm, bottomCm, texture, ksat })),
    study.horizons,
  );
  units[study.symbol] = { key, components };
  count += components.length;
  intervals += components.reduce((n, c) => n + c.horizons.length, 0);
}
assert.equal(Object.keys(units).length, 12);
const target = new URL("../landscape/soil-study.json", import.meta.url);
const content = JSON.stringify(units, null, 2) + "\n";
if (process.argv.includes("--check"))
  assert.ok((await readFile(target, "utf8")) === content, "Saved SSURGO values differ");
else await writeFile(target, content);
console.log(
  result.surveys.join(", ") +
    " · " +
    Object.keys(units).length +
    " units · " +
    count +
    " components · " +
    intervals +
    " horizons",
);
