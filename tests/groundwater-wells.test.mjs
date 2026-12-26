import assert from "node:assert/strict";
import test from "node:test";
import { loadWells, sampleWells } from "../landscape/groundwater-wells.ts";
import { inRing } from "../landscape/model.ts";
import { study } from "../scripts/atlas-crops-frame.mjs";
import { handleGroundWells } from "../worker/groundwater-wells.ts";

const box = "-80.37,36.16,-80.35,36.18";
const base = "https://planner.example/api/groundwater/wells";
const request = (bbox = box, init) => new Request(base + "?bbox=" + bbox, init);
const id = "USGS-360952080214901";
const point = (properties = {}, coordinates = [-80.363, 36.164]) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates },
  properties: { id, site_type_code: "GW", ...properties },
});
const observation = (properties = {}) => ({
  type: "Feature",
  properties: {
    monitoring_location_id: id,
    parameter_code: "72019",
    unit_of_measure: "ft",
    reading_type: "ReferencePrimary",
    value: "23.00",
    year: 1948,
    month: null,
    day: null,
    time: "1948-01-01",
    ...properties,
  },
});
const page = (features, more = false) =>
  Response.json({
    type: "FeatureCollection",
    features,
    links: more ? [{ rel: "next", href: "https://invalid.example" }] : [],
  });
const isLevels = (url) => new URL(url).pathname.endsWith("/field-measurements/items");
const lookup = async (sites, levels = []) =>
  (await handleGroundWells(request(), async (url) => page(isLevels(url) ? levels : sites))).json();

test("the saved study is a fresh copy of registered USGS data with two year-only historic readings", () => {
  const data = sampleWells(study);
  assert.equal(data.wells.length, 7);
  assert.equal(data.sources[0].status, "ok");
  assert.match(data.sources[0].retrieved, /^\d{4}-\d\d-\d\d$/);
  assert.ok(data.wells.every((w) => !inRing(study.toLocal(w.lon, w.lat), study.boundary)));
  assert.deepEqual(
    data.wells.flatMap((w) => w.readings.map((r) => [w.name, w.depthFt, r.depthFt, r.date])),
    [
      ["FO-46", 133, 23, "1948"],
      ["FO-45", 252, 50, "1948"],
    ],
  );
  const well = data.wells.find((w) => w.id === id);
  assert.equal(well.nationalCode, "N400PDMBRX");
  assert.equal(well.aquiferCode, "330MFCG");
  assert.equal(well.verticalDatum, "NAVD88");
  assert.match(well.accuracy, /±1 sec.*±101 ft north–south/);
  assert.match(well.readings[0].quality, /Local Assumed Datum/);
  assert.match(well.note, /reporting agency/);
  assert.match(well.note, /1\.6 ft/);
  well.readings.length = 0;
  assert.equal(sampleWells(study).wells.find((w) => w.id === id).readings.length, 1);
  assert.equal(sampleWells({ ...study, boundary: study.boundary.slice(0, 3) }), undefined);
  assert.equal(sampleWells({ ...study, toGeo: () => [-80, 36] }), undefined);
});

test("live study sends only rounded extents to fixed USGS collections and filters private details", async (t) => {
  const requests = [];
  const service = async (url, options) => {
    requests.push({ url: new URL(url), options });
    if (isLevels(url)) return page([observation()]);
    return page([
      point({
        monitoring_location_name: "FO-46 sensitive name",
        revision_note: "sensitive address",
        construction_date: "193911",
        hole_constructed_depth: 180,
        well_constructed_depth: 133,
      }),
    ]);
  };
  const calls = t.mock.method(globalThis, "fetch", async (path, options) =>
    handleGroundWells(new Request(new URL(path, base), options), service),
  );
  const data = await loadWells(study, new AbortController().signal);
  assert.equal(calls.mock.callCount(), 1);
  const [path, options] = calls.mock.calls[0].arguments;
  assert.equal(path, "/api/groundwater/wells?bbox=" + box);
  assert.equal(options.credentials, "same-origin");
  assert.equal(options.referrerPolicy, "no-referrer");
  assert.equal(options.redirect, "error");
  assert.equal(requests.length, 2);
  for (const { url, options } of requests) {
    assert.equal(url.origin, "https://api.waterdata.usgs.gov");
    assert.equal(url.searchParams.get("bbox"), "-80.40,36.13,-80.32,36.21");
    assert.doesNotMatch(url.searchParams.get("properties"), /owner|address|note|\*/i);
    assert.equal(options.redirect, "manual");
    assert.equal(options.method, undefined);
    assert.equal(
      url.searchParams.get(isLevels(url) ? "parameter_code" : "site_type_code"),
      isLevels(url) ? "72019" : "GW",
    );
  }
  assert.doesNotMatch(JSON.stringify(data), /sensitive/i);
  assert.equal(data.sources[0].status, "ok");
  assert.equal(data.wells[0].name, "FO-46");
  assert.equal(data.wells[0].depthFt, 133);
  assert.equal(data.wells[0].built, "1939-11");
});

test("preserves colocated wells, exact ID joins, signed depths, dates, qualifiers and elevation datum", async () => {
  const data = await lookup(
    [
      point({ construction_date: "19480101", altitude: 0, vertical_datum: "NGVD29" }),
      point({
        id: "USGS-360952080214902",
        monitoring_location_name: "sensitive location",
        hole_constructed_depth: 270,
      }),
    ],
    [
      observation(),
      observation({
        value: "-1.25",
        year: 2024,
        month: 2,
        day: 29,
        approval_status: "Provisional",
        qualifier: ["Flowing"],
        observing_procedure: "Reported",
        vertical_datum: "Local Assumed Datum",
      }),
      observation({ value: "0", year: 1950, month: 2 }),
      observation({ monitoring_location_id: "USGS-360952080214903" }),
    ],
  );
  const [well, other] = data.wells;
  assert.equal(data.sources[0].status, "ok");
  assert.equal(well.built, "1948-01-01");
  assert.equal(well.elevationFt, 0);
  assert.equal(well.verticalDatum, "NGVD29");
  assert.deepEqual(
    well.readings.map((r) => [r.date, r.depthFt]),
    [
      ["2024-02-29", -1.25],
      ["1950-02", 0],
      ["1948", 23],
    ],
  );
  assert.equal(well.readings[0].quality, "Provisional · Flowing · Local Assumed Datum");
  assert.equal(well.readings[0].method, "Reported");
  assert.equal(other.depthFt, null);
  assert.equal(other.name, undefined);
  assert.equal(other.elevationFt, null);
  assert.deepEqual(other.readings, []);
});

test("bad records cannot supply missing water, datum elevations or fake dates", async () => {
  const data = await lookup(
    [
      point({ construction_date: "20190229", well_constructed_depth: "  " }),
      point({ site_type_code: "ST" }),
      point({ id: "bad" }),
      point({ id: "USGS-999999" }, [-80, 36]),
      null,
    ],
    [
      observation({ value: " " }),
      observation({ value: null }),
      observation({ value: "NaN" }),
      observation({ value: "<2" }),
      observation({ month: 2, day: 30 }),
      observation({ year: null }),
      observation({ parameter_code: "62611" }),
      observation({ unit_of_measure: "m" }),
      observation({ reading_type: "Other" }),
      null,
    ],
  );
  assert.equal(data.wells.length, 1);
  assert.equal(data.wells[0].depthFt, null);
  assert.equal(data.wells[0].built, null);
  assert.deepEqual(data.wells[0].readings, []);
  assert.equal(data.sources[0].status, "partial");
  assert.match(data.sources[0].note, /invalid.*readings omitted/);
});

test("dense regions retry the rounded study instead of relying on the provider's first regional page", async () => {
  const requests = [];
  const response = await handleGroundWells(request(), async (url) => {
    requests.push(new URL(url));
    const focus = new URL(url).searchParams.get("bbox") === box;
    return page(
      isLevels(url) ? [observation()] : [point({ id: focus ? id : "USGS-123456" })],
      !focus || isLevels(url),
    );
  });
  const data = await response.json();
  assert.equal(requests.length, 4);
  assert.ok(requests.every((url) => url.hostname === "api.waterdata.usgs.gov"));
  assert.equal(data.wells[0].id, id);
  assert.equal(data.wells[0].readings.length, 1);
  assert.equal(data.sources[0].status, "partial");
  assert.match(data.sources[0].note, /narrowed.*newest/);
});

test("failed field records keep site metadata, empty and unavailable locations remain distinct", async () => {
  const partial = await (
    await handleGroundWells(request(), async (url) =>
      isLevels(url) ? new Response("sensitive data", { status: 429 }) : page([point()]),
    )
  ).json();
  assert.equal(partial.wells.length, 1);
  assert.equal(partial.sources[0].status, "partial");
  assert.match(partial.sources[0].note, /levels unavailable/);
  assert.equal((await lookup([])).sources[0].status, "empty");
  for (const bad of [
    Response.redirect("https://invalid.example"),
    Response.json({ error: "sensitive data" }),
    Response.json({ type: "FeatureCollection", features: [], extra: "x".repeat(768 * 1024) }),
    page(Array.from({ length: 201 }, () => point())),
  ]) {
    const data = await (
      await handleGroundWells(request(), async (url) => (isLevels(url) ? page([]) : bad))
    ).json();
    assert.equal(data.sources[0].status, "unavailable");
    assert.deepEqual(data.wells, []);
    assert.doesNotMatch(JSON.stringify(data), /sensitive/);
  }
});

test("invalid bounds, disallowed routes, outside coverage and cancellation avoid network calls", async () => {
  let calls = 0;
  const service = async () => {
    calls++;
    return page([]);
  };
  for (const bad of [
    "1,2",
    "",
    "-80.371,36.16,-80.35,36.18",
    "0.00,0.00,5.00,5.00",
    "180.00,0.00,180.01,0.01",
    "-80.35,36.16,-80.37,36.18",
    box + "&bbox=" + box,
    box + "&source=foo",
  ])
    assert.equal((await handleGroundWells(request(bad), service)).status, 400);
  assert.equal((await handleGroundWells(request(box, { method: "POST" }), service)).status, 405);
  assert.equal((await handleGroundWells(new Request(base + "/x"), service)).status, 404);
  const outside = await (await handleGroundWells(request("2.01,50.20,2.03,50.21"), service)).json();
  assert.equal(outside.sources[0].status, "outside");
  await assert.rejects(handleGroundWells(request(box, { signal: AbortSignal.abort() }), service), {
    name: "AbortError",
  });
  await assert.rejects(loadWells(study, AbortSignal.abort()), { name: "AbortError" });
  assert.equal(calls, 0);
});

test("local depth qualifiers never turn missing, pending or elevation records into measured water levels", async () => {
  const data = await lookup(
    [
      point({
        altitude: 932,
        vertical_datum: "NAVD88",
        construction_date: "99991231",
        well_constructed_depth: 100,
      }),
    ],
    [
      observation({ year: 9999 }),
      observation({ vertical_datum: "NAVD88" }),
      observation({ vertical_datum: "National Geodetic Vertical Datum of 1929" }),
      observation({ approval_status: "Pending" }),
      observation({ value: "0", qualifier: ["NoMeasurement", "Dry"] }),
      observation({ qualifier: "Obstructed" }),
      observation({
        year: 1920,
        month: 1,
        day: 4,
        value: "0",
        approval_status: "Approved",
        vertical_datum: "Local Assumed Datum",
      }),
      observation({
        year: 1960,
        month: 9,
        day: null,
        value: "102.50",
        approval_status: "Provisional",
        qualifier: ["Above", "Pumping"],
      }),
      observation({ year: 1940, month: 5, day: null, value: "-2", qualifier: "Flowing" }),
    ],
  );
  const [w] = data.wells;
  assert.equal(data.sources[0].status, "partial");
  assert.match(data.sources[0].description, /Provisional observations \(1\) may be revised/);
  assert.match(data.sources[0].note, /6 without a usable primary depth/);
  assert.equal(w.built, null);
  assert.equal(w.verticalDatum, "NAVD88");
  assert.deepEqual(
    w.readings.map((r) => [r.date, r.depthFt]),
    [
      ["1960-09", 102.5],
      ["1940-05", -2],
      ["1920-01-04", 0],
    ],
  );
  assert.match(w.readings[0].quality, /Provisional · Above · Pumping.*Exceeds recorded well depth/);
  assert.equal(w.readings[1].quality, "Approval unknown · Flowing · Datum unreported");
  assert.equal(w.readings[2].quality, "Approved · Local Assumed Datum");
});

test("position descriptions convert only explicit angular accuracy and preserve the original national code", async () => {
  const data = await lookup([
    point({
      horizontal_positional_accuracy: "Accurate to + or - 1 min.",
      national_aquifer_code: "N400PDMBRX",
    }),
    point({
      id: "USGS-10002",
      horizontal_positional_accuracy: "Level 2 survey-grade GPS",
      national_aquifer_code: "N600PDMBRX",
    }),
    point({
      id: "USGS-10003",
      horizontal_positional_accuracy: "Accurate to + or - .1 sec (Differentially-Corrected GPS).",
    }),
    point({ id: "USGS-10004" }),
  ]);
  assert.match(data.wells[0].accuracy, /±1 min.*±6068 ft north–south/);
  assert.equal(data.wells[0].nationalCode, "N400PDMBRX");
  assert.equal(data.wells[1].nationalCode, "N600PDMBRX");
  assert.equal(data.wells[1].accuracy, "Level 2 survey-grade GPS");
  assert.match(data.wells[2].accuracy, /±10 ft north–south/);
  assert.equal(data.wells[3].accuracy, "Accuracy unknown");
});

test("full pages missing provider pagination do not imply complete historical coverage", async () => {
  const data = await (
    await handleGroundWells(request(), async (url) =>
      isLevels(url)
        ? Response.json({
            type: "FeatureCollection",
            features: Array.from({ length: 600 }, () => observation()),
          })
        : page([point()]),
    )
  ).json();
  assert.equal(data.sources[0].status, "partial");
  assert.match(data.sources[0].note, /newest 600/);
});
