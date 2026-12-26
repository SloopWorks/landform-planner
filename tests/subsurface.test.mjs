import { test } from "node:test";
import assert from "node:assert/strict";
import study from "../landscape/soil-study.json" with { type: "json" };
import {
  inspector,
  atDepth,
  sampler,
  subDefaults,
  shallowRock,
  components,
  localDepth,
  textureColors,
  nearest,
  across,
  interpolate,
} from "../landscape/subsurface.ts";
import { mergeLogs, importLogs, exportLogs, searchWells } from "../landscape/subsurface-records.ts";
import { sectionPick } from "../landscape/subsurface-section.ts";
import { readFileSync } from "node:fs";

const raw = readFileSync(new URL("../assets/transou-landscape.js", import.meta.url), "utf8");
const units = JSON.parse(
  raw
    .slice(raw.indexOf('={"units":') + 1)
    .trim()
    .replace(/;$/, ""),
).units.map((s) => ({ ...s, ...study[s.symbol] }));
function view() {
  const site = {
    boundary: [
      [1051.24, 481.02],
      [3061.24, 481.02],
      [3061.24, 2101.02],
      [1051.24, 2101.02],
    ],
  };
  const probe = [2056.24, 1291.02],
    ground = () => 920;
  return { site, probe, ground, sub: subDefaults(site, probe, ground), data: { soils: { units } }, rain: 1 };
}
test("survey component alternatives stay local, with the same dominant material on the map and cut", () => {
  const v = view();
  const { unit, choices } = inspector(v);
  assert.equal(unit.symbol, "ClB");
  assert.deepEqual(
    choices.map((c) => c.name),
    ["Clifford", "Westfield"],
  );
  assert.equal(shallowRock(unit).layer.depthCm, 122);
  v.sub.depthCm = 135;
  v.sub.componentKey = choices[1].key;
  assert.equal(inspector(v).horizon.texture, "Weathered bedrock");
  const sample = sampler(v);
  assert.equal(sample.sample(...v.probe, 135), textureColors["Clay loam"]);
  assert.equal(sample.samplePlan(...v.probe, 25), textureColors.Clay);
  assert.equal(sample.samplePlan(...v.probe, 24.99), textureColors["Sandy loam"]);
  assert.equal(sample.sample(...v.probe, 203), null);
  assert.equal(sample.sample(...v.probe, 500), null);
  assert.equal(sample.sample(0, 0, 15), null);
  v.sub.layer = "rock";
  const rock = sampler(v);
  assert.ok(rock.samplePlan(...v.probe, 45));
  assert.equal(rock.sample(...v.probe, 45), null);
  assert.ok(rock.sample(...v.probe, 122));
  assert.equal(new Set(units.filter((s) => shallowRock(s)).map((s) => s.symbol)).size, 5);
});
test("level intersects local ground, missing depths and uncovered holes do not borrow a neighbor", () => {
  const v = view();
  v.sub.mode = "level";
  v.sub.levelFt = 919;
  assert.equal(localDepth(v), 30.48);
  assert.equal(inspector(v).horizon.texture, "Clay");
  v.sub.levelFt = 921;
  assert.equal(localDepth(v), null);
  assert.equal(inspector(v).horizon, undefined);
  v.sub.levelFt = 830;
  assert.equal(localDepth(v), null);
  const { unit } = inspector(v);
  v.data.soils = {
    units: [
      {
        ...unit,
        rings: [
          unit.rings[0],
          [
            [2000, 1200],
            [2100, 1200],
            [2100, 1400],
            [2000, 1400],
          ],
        ],
      },
    ],
  };
  assert.equal(sampler(v).find(...v.probe), undefined);
  assert.equal(atDepth([{ topCm: 30, bottomCm: 70 }], 25), undefined);
  assert.equal(components({ horizons: [], component: null }).length, 0);
  assert.equal(
    components({ horizons: [{ topCm: 0, bottomCm: 30 }], component: "A", symbol: "test" })[0].name,
    "A",
  );
});
test("orientation, position and depth translate consistently along arbitrary sections", () => {
  const v = view();
  v.sub.section = [
    [1200, 950],
    [2500, 1500],
  ];
  const p = interpolate(v.sub.section, 0.4);
  assert.deepEqual(nearest(v.sub.section, p), { t: 0.4, distance: 0 });
  const hit = sectionPick({ left: 0, top: 0, width: 343, height: 179 }, 34 + 120, 63 + 52, v);
  assert.deepEqual(hit, { point: p, depth: 100 });
  assert.equal(sectionPick({ left: 0, top: 0, width: 343, height: 179 }, 12, 30, v), undefined);
  assert.equal(across(v.site, v.probe, true)[1][0], v.probe[0]);
});
test("storm colors and pulses use the active water scenario and remain empty outside the soil", () => {
  const v = view();
  v.sub.layer = "storage";
  const dry = sampler(v);
  assert.notEqual(dry.sample(...v.probe, 10), null);
  assert.ok(dry.waterFlux(...v.probe, 10) > 0);
  assert.equal(dry.waterFlux(...v.probe, 201), null);
  assert.equal(dry.samplePlan(...v.probe, 201), null);
  v.sub.water = { ...v.sub.water, elapsedMinutes: 0 };
  assert.equal(sampler(v).waterFlux(...v.probe, 5), 0);
  assert.notEqual(sampler(v), dry);
});
const log = {
  xy: [1980, 1220],
  topCm: 90,
  bottomCm: 130,
  date: "2026-04-19",
  source: "Test drill 1",
  material: "Weathered bedrock",
  waterCm: 0,
  contact: "weathered",
};
test("field logs reject invalid intervals, conflicts and out-of-study points atomically, preserving review evidence", () => {
  const {
    site: { boundary },
  } = view();
  const one = mergeLogs([], [log], boundary);
  assert.equal(mergeLogs(one, [log], boundary).length, 1);
  for (const change of [
    { topCm: -1 },
    { bottomCm: 89 },
    { topCm: NaN },
    { contact: "other" },
    { contact: "hard" },
    { material: "" },
    { date: "2026-02-31" },
    { xy: [0, 0] },
    { waterCm: -1 },
    { review: { kind: "ai-reviewed", page: 0 } },
  ])
    assert.throws(() =>
      mergeLogs(
        one,
        [
          { ...log, topCm: 130, bottomCm: 150 },
          { ...log, ...change },
        ],
        boundary,
      ),
    );
  assert.equal(one.length, 1);
  const source = [
    { ...log, review: { kind: "ai-reviewed", page: 2, evidence: "90-130 cm weathered bedrock" } },
  ];
  const registry = { toGeo: (x, y) => [x / 1000, y / 1000], toLocal: (x, y) => [x * 1000, y * 1000] };
  for (const frame of [registry, null]) {
    const str = exportLogs(source, frame, "study");
    assert.deepEqual(mergeLogs([], importLogs(str, frame, "study"), boundary), source);
    if (!frame) assert.throws(() => importLogs(str, frame, "other"));
  }
});
test("measured contact layers require distinct, supported observations and never extend beyond them", () => {
  const v = view();
  v.sub.layer = "weathered";
  assert.equal(sampler(v).samplePlan(...v.probe, 0), null);
  v.sub.logs = [log, { ...log, xy: [2160, 1220] }, { ...log, xy: [2050, 1400] }];
  const layer = sampler(v);
  assert.ok(layer.sample(...v.probe, 90));
  assert.equal(layer.sample(...v.probe, 110), null);
  assert.ok(layer.samplePlan(...v.probe, 110));
  assert.equal(layer.samplePlan(2300, 1350, 90), null);
  v.sub.logs = v.sub.logs.slice(0, 2);
  assert.equal(sampler(v).sample(...v.probe, 90), null);
});
test("USGS well metadata and historical water levels preserve separate depths and date precision", async (t) => {
  const urls = [];
  const registry = { toGeo: () => [-80.3608424, 36.1682388], toLocal: () => [1980, 1220] };
  const properties = {
    id: "USGS-360952080214901",
    site_type_code: "GW",
    well_constructed_depth: 133,
    monitoring_location_name: "FO-46",
  };
  const reading = {
    monitoring_location_id: properties.id,
    parameter_code: "72019",
    year: 1948,
    month: null,
    day: null,
    unit_of_measure: "ft",
    value: "23",
    reading_type: "ReferencePrimary",
  };
  t.mock.method(globalThis, "fetch", async (url) => {
    urls.push(url);
    return Response.json({
      features: url.includes("field-measurements")
        ? [{ properties: { ...reading, value: "" } }, { properties: reading }]
        : [{ properties, geometry: { coordinates: [-80.36, 36.16] } }],
    });
  });
  const { wells } = await searchWells(registry, view().site.boundary, new AbortController().signal);
  assert.equal(wells[0].wellFt, 133);
  assert.equal(wells[0].water.depthFt, 23);
  assert.equal(wells[0].water.date, "1948");
  assert.equal(urls.length, 2);
  assert.ok(urls.every((u) => !u.includes("3608424")));
});
