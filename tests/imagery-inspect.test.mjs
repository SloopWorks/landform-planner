import assert from "node:assert/strict";
import test from "node:test";
import {
  describeObservation,
  imageryProbe,
  exposureOptions,
  composePixels,
} from "../landscape/imagery-inspect.ts";

const item = {
  id: "county-a",
  label: "County",
  date: null,
  year: 2025,
  credit: "Local",
  native: 0.1,
  delivered: 0.5,
  registration: "grid",
  product: "aerial",
  rgba: Uint8ClampedArray.of(
    1,
    2,
    3,
    255,
    4,
    5,
    6,
    255,
    7,
    8,
    9,
    255,
    10,
    11,
    12,
    255,
  ),
  days: {
    labels: ["2025-03-07", "2025-03-08"],
    index: Uint8Array.of(1, 2, 0, 0),
  },
};
const older = {
  ...item,
  id: "national",
  label: "National",
  days: undefined,
  native: 1,
  date: "2022-09-27",
  rgba: Uint8ClampedArray.of(
    20,
    20,
    20,
    255,
    21,
    21,
    21,
    255,
    22,
    22,
    22,
    255,
    23,
    23,
    23,
    255,
  ),
};
const choice = {
  source: Uint8Array.of(0, 0, 1, 255),
  fallback: Uint8Array.of(0, 0, 1, 0),
  covered: 3,
  total: 4,
};
test("each probe reports only its pixel and preserves per-exposure precision", () => {
  const items = [item, older];
  assert.match(imageryProbe(items, choice, 0), /2025-03-07/);
  assert.match(imageryProbe(items, choice, 1), /2025-03-08/);
  assert.match(imageryProbe(items, choice, 2), /fallback/i);
  assert.match(imageryProbe(items, choice, 2), /National.*2022-09-27/);
  assert.doesNotMatch(imageryProbe(items, choice, 3), /County|National/);
  assert.match(describeObservation(item), /0.1 m.*0.5 m/);
  assert.match(describeObservation(item), /unknown/i);
  const choices = exposureOptions(items);
  assert.ok(choices.some((x) => x.key === "2025-03-08"));
  assert.ok(choices.some((x) => x.key === "2022-09-27"));
  assert.ok(choices.some((x) => x.preference.acquisition === "county-a"));
});
test("pixel composition neither interpolates nor fills a missing date", () => {
  const colors = composePixels([item, older], choice);
  assert.deepEqual(
    [...colors],
    [1, 2, 3, 255, 4, 5, 6, 255, 22, 22, 22, 255, 0, 0, 0, 0],
  );
});
test("scene classifications survive a day with no clear sample", () => {
  const plane = {
    ...item,
    product: "satellite",
    days: undefined,
    date: "2026-05-31",
    classes: Uint8Array.of(4, 5, 9, 8),
  };
  const other = {
    ...plane,
    id: "s2",
    date: "2026-05-28",
    classes: Uint8Array.of(6, 6, 6, 6),
  };
  const hole = { ...choice, source: Uint8Array.of(0, 0, 255, 255) };
  assert.match(
    imageryProbe([other, plane], hole, 2, {
      date: "2026-05-31",
      priority: "detail",
    }),
    /cloud/i,
  );
  assert.doesNotMatch(
    imageryProbe([other, plane], hole, 2, {
      date: "2026-05-31",
      priority: "detail",
    }),
    /05-28/,
  );
});

test("zero residual and explicitly zero reported uncertainty stay distinct from missing values",()=>{
  const summary=describeObservation({...item,checkpoints:4,residualM:0,registration:"checked",uncertaintyM:0});
  assert.match(summary,/Residual 0 m at 4 independent checks/);
  assert.match(summary,/Reported uncertainty 0 m/);
  assert.match(describeObservation(item),/Local alignment unknown/);
  assert.doesNotMatch(describeObservation(item),/Reported uncertainty/);
});

test("mapped exposure days supersede a tile label in both the inspector and chooser",()=>{
  const observation={...item,date:"2025-06-18"};
  assert.doesNotMatch(describeObservation(observation),/2025-06-18/);
  const options=exposureOptions([observation]);
  assert.doesNotMatch(JSON.stringify(options),/2025-06-18/);
  assert.ok(options.some(o=>o.key==="2025-03-08"));
});

test("map, source list and swipe use only the approved attribution URLs for the displayed credits", async () => {
  const { imagerySource } = await import("../shared/sources/imagery.ts");
  const { imageryReferences } = await import("../landscape/imagery-inspect.ts");
  const dc = imagerySource("dc-2025").credit;
  const ca = imagerySource("on-scoop-2023").credit;
  const both = imageryReferences(dc + " · " + ca + " · " + ca);
  assert.deepEqual(both.map(ref => ref.license), [
    "https://creativecommons.org/licenses/by/4.0/",
    "https://www.ontario.ca/page/open-government-licence-ontario",
  ]);
  assert.equal(both[1].source, "https://data.ontario.ca/dataset/open-ontario-imagery");
  assert.deepEqual(imageryReferences("District of Columbia Office <a href='anything'>"), []);
  assert.deepEqual(imageryReferences(""), []);
});

test("registered background labels distinguish tile records from Sentinel dates and old unknown provenance",async()=>{
  const {propertyCatalog}=await import("../landscape/property-catalog.ts");
  const {overviewDate}=await import("../landscape/imagery-date.ts");
  const aerialDate="2024-08-01";
  for(const [aerialType,expected] of [
    ["Aerial imagery",/Tile date 2024-08-01 · local day unknown/],
    ["Satellite imagery",/2024-08-01 UTC/],
    [undefined,/2024-08-01.*local day unknown/],
  ]){
    const dataset={aerialDate,aerialType,width:8,height:8,spacing:1};
    assert.match(overviewDate(dataset),expected);
    const catalog=propertyCatalog({site:{dataset}},true,[],[]);
    assert.match(catalog.entries.get("aerial").dates[0].value,expected);
    assert.equal(dataset.aerialDate,aerialDate);
  }
  assert.equal(overviewDate({}),"Date unknown");
});

test("Balearic photography keeps the coarser flight sampling, campaign interval and licensed publisher", async () => {
  const { imagerySource } = await import("../shared/sources/imagery.ts");
  const { imageryReferences } = await import("../landscape/imagery-inspect.ts");
  const release = imagerySource("es-ib-2023");
  assert.equal(release.native, 0.18);
  assert.equal(release.start, "2023-03-29");
  assert.equal(release.end, "2023-05-09");
  assert.match(release.credit, /Institut Cartogràfic i Geogràfic de les Illes Balears/);
  assert.match(release.credit, /cropped and reprojected/i);
  assert.match(release.season, /0\.15 m/);
  const [reference] = imageryReferences(release.credit);
  assert.equal(reference.license, "https://creativecommons.org/licenses/by/4.0/");
  assert.match(reference.source, /GOIB_Ortofoto_2023_IB\/ImageServer\/info\/iteminfo$/);
});
