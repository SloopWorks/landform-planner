import test from "node:test";
import assert from "node:assert/strict";
import { originalCredit, knownImageCredit, sentinelCredit } from "../landscape/imagery-credit.ts";

const satellite = { aerialType: "Satellite imagery" };
const aerial = { aerialType: "Aerial imagery", aerialDate: "2024-02-29" };
const prefix = "Contains modified Copernicus Sentinel data ";

test("only canonical original credits can cross into a numbered review", () => {
  const expected = prefix + "2022, 2024";
  assert.equal(sentinelCredit(["2024-02-29", "2022-12-01", "2024-01-02"]), expected);
  for (const years of [
    "2024, 2022", "2024, 2024", "2014", "20XX", "2099", "2024,2025",
    "2024\n", "2024 (synthetic note)", "2024".repeat(1_000),
  ]) {
    const aerialCredit = prefix + years;
    assert.equal(knownImageCredit(aerialCredit), false);
    assert.equal(originalCredit({ ...satellite, aerialCredit }), "");
  }
  // A legacy file may have only the original canonical credit.
  const old = { ...satellite, aerialCredit: expected };
  assert.equal(originalCredit(old), expected);
  assert.ok(knownImageCredit(expected));
  assert.equal(originalCredit({ ...old, imageryContributions: [] }), "");
  assert.equal(originalCredit({
    ...old, imageryContributions: [{ date: "2023-06-02", percent: 1 }],
  }), prefix + "2023");
  assert.equal(originalCredit({ ...aerial, aerialCredit: expected }), "");
});

test("NAIP keeps the known publisher and a real nominal tile date only", () => {
  for (const publisher of ["USGS The National Map", "USDA Farm Production and Conservation"]) {
    const aerialCredit = "USDA National Agriculture Imagery Program, " + publisher;
    const original = { ...aerial, aerialCredit };
    const label = originalCredit(original);
    assert.ok(label.includes(publisher));
    if (publisher.startsWith("USGS")) assert.ok(label.includes("National Geospatial Program"));
    assert.match(label, /Tile date 2024-02-29$/);
    assert.ok(knownImageCredit(label));
    assert.equal(knownImageCredit(label + " "), false);
    assert.equal(knownImageCredit(label.replace("2024-02", "2023-02")), false);
    assert.equal(originalCredit({ ...original, aerialCredit: aerialCredit + " user text" }), "");
    const undated = originalCredit({ ...original, aerialDate: "2024-02-29 to 2024-03-01" });
    assert.ok(knownImageCredit(undated));
    assert.doesNotMatch(undated, /2024|Tile date/);
  }
});
