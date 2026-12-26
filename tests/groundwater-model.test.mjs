import assert from "node:assert/strict";
import test from "node:test";
import {
  covers,
  groundDefaults,
  groundExport,
  groundPainter,
  groundScene,
  localWell,
  locate,
  register,
  selectedReading,
  selection,
  tag,
  wellList,
} from "../landscape/groundwater.ts";
import { sampleAquifers } from "../landscape/groundwater-aquifers.ts";
import { localRecords } from "../landscape/groundwater-nc.ts";
import { sampleWells } from "../landscape/groundwater-wells.ts";
import { study } from "../scripts/atlas-crops-frame.mjs";

const square = (r) => [
  [-r, -r],
  [r, -r],
  [r, r],
  [-r, r],
];
const frame = {
  boundary: square(100),
  toGeo: (x, y) => [-80 + x / 262144, 36 - y / 262144],
  toLocal: (lon, lat) => [(lon + 80) * 262144, (36 - lat) * 262144],
};
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, actual + " ≠ " + expected);
const form = (fields = {}) => {
  const data = new FormData();
  for (const [key, value] of Object.entries({ name: "  Farm 2  ", source: "  Pump log  ", ...fields }))
    data.set(key, String(value));
  return data;
};
const add = (fields = {}, metric = false, existing = []) =>
  localWell(form(fields), [3, 4], frame, metric, existing);
const well = (id, x, y, extra = {}) => {
  const [lon, lat] = frame.toGeo(x, y);
  return {
    id,
    source: "usgs",
    lon,
    lat,
    depthFt: null,
    casingFt: null,
    yieldGpm: null,
    built: null,
    readings: [],
    ...extra,
  };
};
const ids = (g) => wellList(g).map((w) => w.id);

test("metric field notes round trip to feet and US gallons per minute with explicit provenance", () => {
  const record = add(
    { depth: 30.48, casing: 15.24, water: -0.3048, yield: 37.85411784, date: "2024-02-29" },
    true,
  );
  assert.match(record.id, /^local-/);
  assert.equal(record.name, "Farm 2");
  assert.equal(record.note, "Pump log");
  assert.equal(record.source, "local");
  assert.match(record.accuracy, /unknown/i);
  assert.equal(record.built, null);
  assert.deepEqual([record.lon, record.lat], frame.toGeo(3, 4));
  near(record.depthFt, 100);
  near(record.casingFt, 50);
  near(record.yieldGpm, 10);
  const reading = selectedReading(record);
  near(reading.depthFt, -1);
  assert.equal(reading.date, "2024-02-29");
  assert.equal(reading.quality, "Unverified");
  assert.match(reading.method, /user/i);
});

test("unknown values stay null, distinct from a surface reading and zero reported yield", () => {
  const empty = add();
  assert.deepEqual(
    [empty.depthFt, empty.casingFt, empty.yieldGpm, selectedReading(empty)],
    [null, null, null, undefined],
  );
  const measured = add({ depth: 120, casing: 20, water: 0, yield: 0 });
  assert.equal(measured.depthFt, 120);
  assert.equal(measured.casingFt, 20);
  assert.equal(measured.yieldGpm, 0);
  assert.equal(selectedReading(measured).depthFt, 0);
  assert.equal(selectedReading(measured).date, null);
  assert.notEqual(measured.id, empty.id);
});

test("field entries require a distinct name, source, valid location and bounded consistent measurements", () => {
  for (const invalid of [
    { name: " " },
    { source: " " },
    { name: "x".repeat(61) },
    { source: "x".repeat(161) },
    { depth: 0 },
    { depth: -1 },
    { depth: 50001 },
    { depth: "Infinity" },
    { water: "bad" },
    { water: -1001 },
    { casing: 0 },
    { yield: -1 },
    { depth: 120, casing: 121 },
    { depth: 120, water: 121 },
    { water: 1, date: "2025-02-29" },
    { water: 1, date: "2024" },
    { water: 1, date: "2999-01-01" },
    { date: "2024-01-02" },
  ])
    assert.throws(() => add(invalid), JSON.stringify(invalid));
  assert.throws(() => add({ depth: 16000 }, true), /depth/i);
  assert.throws(() => add({}, false, [add()]), /distinct/i);
  assert.throws(() => add({}, false, Array(100).fill({})), /100/);
  assert.throws(() => localWell(form(), [110, 0], frame, false, []), /outline/);
  const concave = {
    ...frame,
    boundary: [
      [-10, -10],
      [10, -10],
      [10, 0],
      [0, 0],
      [0, 10],
      [-10, 10],
    ],
  };
  assert.throws(() => localWell(form(), [2, 2], concave, false, []), /outline/);
});

test("locations use the outline, retain coincident records and give on-property wells first priority", () => {
  const records = [
    well("off", 101, 0),
    well("right", 99, 99),
    well("b", 3, 4),
    well("a", 3, 4),
    well("missing", NaN, 0),
  ];
  const result = locate(records, frame);
  assert.deepEqual(
    result.map((r) => r.id),
    ["a", "b", "right", "off"],
  );
  assert.deepEqual(
    result.map((r) => r.inside),
    [true, true, true, false],
  );
  assert.equal(result[0].distanceFt, 5);
  assert.equal(result[3].distanceFt, 101);
  assert.ok(records.every((w) => !("point" in w)));
});

test("filtering and sorting preserve marker identities, known zeros and current selection where possible", () => {
  const g = groundDefaults();
  const local = add({ depth: 25, casing: 12, water: 0 });
  g.local.push(local);
  g.wells = {
    wells: [
      well("off", 130, 10, {
        depthFt: 900,
        readings: [
          { depthFt: 7, date: "2022" },
          { depthFt: 10, date: "2020" },
        ],
      }),
      well("dry", 0, 0),
      well("inside", 30, 0, { depthFt: 80 }),
    ],
    sources: [],
  };
  register(g, frame);
  assert.equal(selection(g).id, "dry");
  assert.deepEqual(ids(g), ["dry", local.id, "inside", "off"]);
  g.order = "depth";
  assert.deepEqual(ids(g), ["off", "inside", local.id, "dry"]);
  assert.equal(tag(g, selection(g)), "W1");
  g.scope = "inside";
  assert.deepEqual(ids(g), ["inside", local.id, "dry"]);
  g.scope = "water";
  g.order = "readings";
  assert.deepEqual(ids(g), ["off", local.id]);
  register(g, frame);
  assert.equal(selection(g).id, "off");
  const scene = groundScene(g, true, () => {});
  assert.equal(scene.metric, true);
  assert.deepEqual(scene.wells, [
    { id: local.id, label: "W2", point: [3, 4], depthFt: 25, casingFt: 12, waterFt: 0 },
  ]);
  g.scope = "local";
  register(g, frame);
  assert.equal(selection(g).id, local.id);
  g.scope = "all";
  register(g, frame);
  assert.equal(selection(g).id, local.id);
  g.scope = "local";
  g.local = [];
  register(g, frame);
  assert.equal(selection(g), undefined);
  assert.deepEqual(groundScene(g, false, () => {}).wells, []);
});

test("map markers draw only on a flat map, painting the selected point last", () => {
  const g = groundDefaults();
  g.wells = { wells: [well("first", 1, 0), well("second", 2, 0), well("outside", 150, 0)], sources: [] };
  register(g, frame);
  const painter = groundPainter(g),
    calls = [];
  const c = {
    save() {},
    restore() {},
    fill() {},
    stroke() {},
    beginPath() {},
    strokeText() {},
    arc(x, y) {
      calls.push([x, y]);
    },
    fillText(label) {
      calls.push(label);
    },
  };
  painter(c, false, 1);
  assert.deepEqual(calls, []);
  painter(c, true, 1);
  assert.deepEqual(calls, [[2, 0], "W2", [1, 0], "W1"]);
});

test("regional aquifers honor polygon holes, alternate components and explicit selections", () => {
  const donut = { id: "donut", polygons: [[square(5), square(2)]] };
  const multipart = {
    id: "multi",
    polygons: [
      [
        [
          [10, 10],
          [11, 10],
          [11, 11],
          [10, 11],
        ],
      ],
      [square(1)],
    ],
  };
  assert.equal(covers(donut, [0, 0]), false);
  assert.equal(covers(donut, [4, 0]), true);
  assert.equal(covers(multipart, [0, 0]), true);
  const identity = { boundary: square(1), toGeo: (x, y) => [x, y] };
  const g = groundDefaults();
  g.aquifers = { aquifers: [donut, multipart], sources: [] };
  register(g, identity);
  assert.equal(g.aquifer, "multi");
  g.aquifer = "donut";
  register(g, identity);
  assert.equal(g.aquifer, "donut");
  const units = groundExport(g, identity).aquifers;
  assert.deepEqual(
    units.map((a) => a.approximateCenterMatch),
    [false, true],
  );
  assert.ok(units.every((a) => !("polygons" in a)));
});

test("North Carolina indexes retain source metadata and show the 25-mile subset only", () => {
  const sets = localRecords(study);
  assert.deepEqual(
    sets.map((s) => s.id),
    ["dwr", "logs", "frame", "aqcharacter"],
  );
  assert.deepEqual(
    sets.map((s) => s.records.length),
    [8, 0, 0, 0],
  );
  const pages = { dwr: 343, logs: 346, frame: 348, aqcharacter: 349 };
  for (const { id, source, records, sha256 } of sets) {
    assert.equal(source.id, "nc-" + id);
    assert.equal(source.url, "https://www.ncwater.org/?page=" + pages[id]);
    assert.match(source.retrieved, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(sha256, /^[a-f0-9]{64}$/);
    assert.match(source.description, /25 mi/);
    assert.equal(source.status, records.length ? "ok" : "empty");
  }
  assert.equal(sets[0].records[0].county, "Yadkin");
  sets[0].records[0].county = "changed";
  assert.equal(localRecords(study)[0].records[0].county, "Yadkin");
  assert.deepEqual(localRecords({ ...frame, toGeo: () => [-119, 39] }), []);
});

test("coastal state records keep repeated logs and distinguish test values from missing data", () => {
  const coastal = {
    boundary: square(50),
    toGeo: (x, y) => [-77.05 + x / 300000, 35.1 - y / 364000],
    toLocal: (lon, lat) => [(lon + 77.05) * 300000, (35.1 - lat) * 364000],
  };
  const sets = localRecords(coastal);
  for (const { records, source } of sets) {
    assert.ok(records.length > 0);
    assert.equal(source.status, "ok");
    let last = 0;
    for (const row of records) {
      assert.ok(row.distanceFt >= last && row.distanceFt <= 25 * 5280);
      last = row.distanceFt;
      near(row.distanceFt, Math.hypot(...coastal.toLocal(row.lon, row.lat)));
    }
  }
  const { logs, frame: boreholes, aqcharacter } = Object.fromEntries(sets.map((s) => [s.id, s.records]));
  const types = logs.filter((r) => r.quad === logs[0].quad).map((r) => r.log);
  assert.ok(types.includes("res") && types.includes("sp"));
  assert.equal(logs[0].date, null);
  assert.ok(boreholes.every((r) => !("depthFt" in r) && !("elevationFt" in r)));
  const test = aqcharacter.find((r) => r.quad.trim().replace(/\s/g, "") === "S21D");
  assert.equal(test.k, null);
  assert.equal(test.t, 1850);
  assert.equal(test.date, "2008-06-16");
  assert.ok(aqcharacter.some((r) => r.k === 107 && r.t === 34000 && r.date === null));
});

test("Transou has nearby USGS history and a regional match without implying wells on the outline", () => {
  const g = {
    ...groundDefaults(true),
    wells: sampleWells(study),
    aquifers: sampleAquifers(study),
    stations: localRecords(study),
  };
  register(g, study);
  assert.equal(g.vicinity, true);
  assert.equal(selection(g).name, "FO-46");
  assert.ok(selection(g).distanceFt > 1500);
  assert.equal(selectedReading(selection(g)).date, "1948");
  assert.equal(g.aquifer, "62PDMBRX");
  assert.equal(g.located.length, 7);
  assert.deepEqual(groundScene(g, false, () => {}).wells, []);
  g.scope = "water";
  assert.equal(wellList(g).length, 2);
  g.scope = "inside";
  register(g, study);
  assert.equal(selection(g), undefined);
  assert.deepEqual(ids(g), []);
});

test("GeoJSON export retains all records, provenance, vertical datum, signs and dates across display filters", () => {
  const g = {
    ...groundDefaults(true),
    wells: sampleWells(study),
    aquifers: sampleAquifers(study),
    stations: localRecords(study),
    wellOrigin: "snapshot",
    aquiferOrigin: "snapshot",
    issues: ["USGS refresh unavailable"],
    scope: "local",
    xray: false,
    depthScale: 10,
  };
  const p = [2001.24, 1381.02];
  const note = localWell(form({ water: -3 }), p, study, false, []);
  g.local.push(note);
  register(g, study);
  assert.deepEqual(ids(g), [note.id]);
  const out = JSON.parse(JSON.stringify(groundExport(g, study)));
  assert.equal(out.type, "FeatureCollection");
  assert.equal(out.schema, "landform-groundwater-v1");
  assert.equal(out.wellOrigin, "snapshot");
  assert.equal(out.aquiferOrigin, "snapshot");
  assert.deepEqual(out.issues, g.issues);
  assert.deepEqual(out.studyCenter, study.toGeo(study.left + study.width / 2, study.top + study.height / 2));
  assert.match(out.fieldRecords, /unverified/i);
  assert.equal(out.features.length, 8);
  assert.equal(out.features.length, g.located.length);
  for (const { type, geometry, properties } of out.features) {
    assert.equal(type, "Feature");
    assert.equal(geometry.type, "Point");
    const raw = g.located.find((w) => w.id === properties.id);
    assert.deepEqual(geometry.coordinates, [raw.lon, raw.lat]);
    for (const excluded of ["point", "lon", "lat"]) assert.ok(!(excluded in properties));
    assert.equal(properties.distanceFt, raw.distanceFt);
    assert.deepEqual(properties.readings, raw.readings);
    assert.equal(properties.inside, raw.inside);
    assert.ok(properties.source === "local" || out.sources.some((s) => s.id === properties.source));
  }
  const field = out.features.find((f) => f.properties.id === note.id).properties;
  assert.equal(field.note, "Pump log");
  assert.equal(field.depthFt, null);
  assert.equal(field.readings[0].depthFt, -3);
  assert.equal(field.readings[0].date, null);
  const survey = out.features.find((f) => f.properties.name === "FO-46").properties;
  assert.equal(survey.verticalDatum, "NAVD88");
  assert.equal(survey.readings[0].date, "1948");
  assert.equal(survey.readings[0].depthFt, 23);
  assert.equal(survey.built, null);
  assert.deepEqual(
    out.aquifers.filter((a) => a.approximateCenterMatch).map((a) => a.id),
    [g.aquifer],
  );
  assert.ok(out.aquifers.every((a) => a.scale && !("polygons" in a)));
  assert.equal(out.stateIndexes.length, 4);
  for (const index of out.stateIndexes) {
    const table = g.stations.find((s) => s.source.id === index.source);
    assert.deepEqual(index.records, table.records);
    assert.equal(index.sha256, table.sha256);
    assert.ok(out.sources.some((s) => s.id === index.source));
  }
});

test("a selected historical reading moves the water marker without changing construction or the observation list", () => {
  const g = groundDefaults(),
    record = well("inside", 10, 5, {
      depthFt: 120,
      readings: [
        { depthFt: 22, date: "2016-01-08" },
        { depthFt: 12, date: "2006-02-03" },
      ],
    });
  g.wells = { sources: [], wells: [record] };
  register(g, frame);
  assert.equal(groundScene(g, false, () => {}).wells[0].waterFt, 22);
  g.observations.inside = 1;
  const m = groundScene(g, false, () => {}).wells[0];
  assert.equal(m.waterFt, 12);
  assert.equal(m.depthFt, 120);
  const data = groundExport(g, frame).features[0].properties;
  assert.deepEqual(data.readings, record.readings);
  assert.equal(data.displayedReading.date, "2006-02-03");
  g.observations.inside = 999;
  assert.equal(groundScene(g, false, () => {}).wells[0].waterFt, 22);
});
