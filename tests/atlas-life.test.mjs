import test from "node:test";
import assert from "node:assert/strict";
import { handleAtlasLife } from "../worker/atlas-life.ts";
import { lifeIds, loadLife, readLife, sampleLife, vegetationLayer } from "../landscape/atlas-life.ts";
import { plantingMix, plantPanel } from "../landscape/atlas-life-plants.ts";
import { lifeRegion } from "../shared/providers/atlas-life-region.ts";
import { study } from "../scripts/atlas-crops-frame.mjs";
import { emptyEvidence, emptyEdits } from "../landscape/model.ts";

const request = (id, body = "cell=-80.36,36.17", method = "GET") =>
  handleAtlasLife(new Request("https://planner.example/api/atlas/life/" + id + "?" + body, { method }));
const signal = new AbortController().signal;

test("saved Transou calendar is geographically scoped and distinguishes regional evidence from modeled cover", () => {
  const layers = sampleLife(study);
  assert.deepEqual(
    layers.map((l) => l.id),
    lifeIds,
  );
  const { gbif, inat, bees, phenology, edit, landfire, eddmaps } = Object.fromEntries(
    layers.map((l) => [l.id, l]),
  );
  const sum = (s) => s.values.reduce((n, v) => n + (v ?? 0), 0);
  assert.equal(sum(gbif.series[0]), 97571);
  assert.equal(sum(gbif.series.find((s) => s.label === "Birds")), 94632);
  assert.equal(sum(gbif.series.find((s) => s.label === "American toad")), 18);
  assert.equal(sum(inat.series[0]), 3120);
  assert.equal(gbif.metrics.find(([k]) => k.includes("uncertainty"))[1], "At least 340 records");
  assert.equal(gbif.metrics.find(([k]) => k === "iNaturalist records")[1], "3,120");
  assert.equal(sum(bees.series[0]), 191);
  assert.equal(sum(phenology.series[1]), 99);
  assert.equal(sum(phenology.series[0]), 25);
  assert.ok(phenology.series[0].values.includes(0) && phenology.series[0].values.includes(null));
  assert.ok(edit.metrics.some(([k]) => k.includes("F136XY110VA")));
  assert.ok(eddmaps.metrics.some(([k]) => k === "kudzu"));
  assert.equal(landfire.evidence, "modeled");
  const grid = landfire.frames[0].grid;
  assert.equal(grid.values.length, grid.rows * grid.columns);
  assert.ok(
    grid.values.every(
      (v) => v === null || grid.legend.some((c) => c.value === v && /^#[a-f0-9]{6}$/.test(c.color)),
    ),
  );
  for (const layer of [gbif, inat, bees, phenology, eddmaps]) {
    assert.equal(layer.scope, "regional");
    assert.equal(layer.features, undefined);
    assert.equal(layer.frames, undefined);
    assert.doesNotMatch(JSON.stringify(layer), /site_id|reporter|occurrenceID|latitude|longitude/i);
    for (const s of layer.series ?? []) {
      assert.equal(s.values.length, 12);
      assert.equal(s.dates.length, 12);
    }
  }
  assert.deepEqual(sampleLife({ ...study, toGeo: () => [1, 2] }), []);
  assert.deepEqual(sampleLife({ ...study, boundary: study.boundary.slice(1) }), []);
  gbif.series.length = 0;
  assert.ok(sampleLife(study).find((l) => l.id === "gbif").series.length);
});

test("wildlife clients send only fixed regional centers, never study vertices", async () => {
  assert.deepEqual(lifeRegion("gbif", [-80.36, 36.17]), [-80.42, 36.12, -80.3, 36.21]);
  assert.deepEqual(lifeRegion("bees", [-80.36, 36.17]), [-81, 35, -79, 37]);
  const paths = [];
  const get = async (path) => {
    paths.push(path);
    return Response.json({ id: "inat", scope: "regional" });
  };
  for (const delta of [0, 0.0007]) {
    await readLife(
      "inat",
      { ...study, toGeo: (x, y) => study.toGeo(x, y).map((v) => v + delta) },
      signal,
      get,
      {},
    );
  }
  assert.equal(paths[0], paths[1]);
  assert.equal(paths[0], "/api/atlas/life/inat?cell=-80.3600,36.1650");
  await assert.rejects(() => loadLife("ebird", study, signal), /Unknown/);
  await assert.rejects(() => loadLife("plants", study, AbortSignal.abort()), /abort/i);
});
test("fixed Worker routes reject unbounded or duplicate requests", async (t) => {
  const noCall = t.mock.method(globalThis, "fetch", () => {
    throw Error("Unexpected outbound request");
  });
  for (const [id, body, method] of [
    ["../x"],
    ["constructor"],
    ["inat", "cell=40.1,20&cell=40.1,20"],
    ["gbif", "cell=-80.3,36&speciesKey=3"],
    ["bees", "cell=181,80"],
    ["bees", "cell=,0"],
    ["inat", "cell=-80,36", "POST"],
    ["phenology", "cell=2,36"],
    ["edit", "box=0,0,20,20"],
    ["landfire", "box=-80,36,-79.98,36.02&size=2000,20"],
  ])
    assert.ok([400, 404, 405].includes((await request(id, body, method)).status));
  assert.equal(noCall.mock.callCount(), 0);
});
test("GBIF contains no raw results, separates empty from malformed and fails closed on oversized payloads", async (t) => {
  const empty = { count: 0, limit: 0, results: [], facets: [{ field: "MONTH", counts: [] }] };
  let data = empty;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(new URL(url));
    return Response.json(data);
  });
  assert.equal((await (await request("inat")).json()).empty, true);
  assert.equal(calls[0].searchParams.get("datasetKey"), "50c9509d-22c7-4a22-a47d-8c48425ef4a7");
  assert.equal(calls[0].searchParams.get("limit"), "0");
  assert.equal(calls[0].searchParams.get("decimalLatitude"), "36.12,36.21");
  for (data of [
    {},
    { ...empty, results: [{ lat: 1 }] },
    { ...empty, facets: [] },
    { ...empty, oversize: "A".repeat(65000) },
  ]) {
    assert.equal((await request("gbif")).status, 503);
  }
});
test("phenology strips station information, deduplicates visits and retains checked negatives", async (t) => {
  const row = {
    site_id: 2,
    phenophase_id: 501,
    kingdom: "Plantae",
    observation_date: "2021-02-11",
    phenophase_status: 0,
    observation_id: 7,
  };
  const rows = [row, row, { ...row, observation_id: 8, phenophase_status: -1, observation_date: "2021-03-02" }];
  t.mock.method(globalThis, "fetch", async (u) =>
    Response.json(
      u.includes("/stations/")
        ? [{ station_id: 2, station_name: "private", latitude: 36.12, longitude: -80.11 }]
        : rows,
    ),
  );
  const layer = await (await request("phenology")).json();
  assert.deepEqual(layer.series[0].values.slice(0, 3), [null, 0, null]);
  assert.equal(layer.series[1].values[1], 1);
  assert.doesNotMatch(JSON.stringify(layer), /private|station_name|-80.11|36.12/);
  rows.push({ ...row, site_id: 5 });
  assert.equal((await request("phenology")).status, 503);
});
test("LANDFIRE keeps categorical codes, unrecognized pixels and study gaps distinct", () => {
  const plan = {
    bbox: "0,0,4,1",
    positions: [0.5, 0.5, 1.5, 0.5, 2.5, 0.5, 3.5, 0.5],
    indices: [0, 1, 3],
    grid: { columns: 4, rows: 1 },
  };
  const names = { 7406: ["Oak", "#448877"] };
  const layer = vegetationLayer(plan, [7406, -9999, 7406, 99999], names);
  assert.deepEqual(layer.frames[0].grid.values, [7406, null, null, null]);
  assert.throws(() => vegetationLayer(plan, [0, 0, 0, 0], names));
});
test("every NC light and moisture mix filters traits before determining bloom coverage", () => {
  for (const s of ["sun", "part", "shade"])
    for (const m of ["dry", "moist", "wet"]) {
      const mix = plantingMix(s, m, true);
      assert.ok(mix.picks.length > 0 && mix.picks.length <= 4);
      assert.equal(new Set(mix.picks.map((p) => p.species)).size, mix.picks.length);
      assert.ok(mix.picks.every((p) => p.light.includes(s) && p.moisture.includes(m)));
      assert.equal(mix.count.length, 12);
      for (const [i, n] of mix.count.entries())
        assert.equal(n, mix.picks.filter((p) => i + 1 >= p.first && i + 1 <= p.last).length);
    }
});
test("plant panel escapes soil data and refuses unsupported local claims and roof sites", () => {
  const data = emptyEvidence();
  const v = {
    site: study,
    transform: study,
    probe: [1800, 1200],
    data,
    edits: emptyEdits(),
    u: { format: (n) => String(n) },
  };
  assert.match(plantPanel(v, "auto", "auto"), /Choose both/);
  data.lidar = { ...study, columns: 1, rows: 1, values: [22] };
  data.soils.units = [
    {
      rings: [study.boundary],
      drainage: "Poorly drained",
      horizons: [{ topCm: 0, texture: "<script>Clay</script>" }],
    },
  ];
  const html = plantPanel(v, "auto", "auto");
  assert.match(html, /data-atlas="sun"/);
  assert.match(html, /data-atlas="moisture"/);
  assert.match(html, /Wet/);
  assert.match(html, /Shade/);
  assert.match(html, /Summersweet/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(plantPanel(v, "sun", "dry"), /Summersweet/);
  assert.match(plantPanel({ ...v, transform: null }, "auto", "auto"), /local suitability unknown/);
  data.cover.buildings.push({ rings: [study.boundary] });
  assert.match(plantPanel(v, "sun", "dry"), /conflict/);
});

test("rate limits on required data pass through to clients without provider details", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("private provider details", { status: 429, headers: { "Retry-After": "120" } }),
  );
  const response = await request("gbif");
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("Retry-After"), "120");
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.doesNotMatch(await response.text(), /private/);
  await assert.rejects(() => readLife("inat", study, signal, () => request("inat"), {}), /limiting requests/);
});

test("GBIF backs off on optional group throttling and retains the regional calendar", async (t) => {
  const payload = {
    count: 3,
    limit: 0,
    results: [],
    facets: [
      { field: "MONTH", counts: [{ name: "3", count: 3 }] },
      {
        field: "CLASS_KEY",
        counts: [
          { name: "212", count: 2 },
          { name: "216", count: 1 },
        ],
      },
      { field: "BASIS_OF_RECORD", counts: [] },
      { field: "LICENSE", counts: [] },
      { field: "DATASET_KEY", counts: [] },
      { field: "COORDINATE_UNCERTAINTY_IN_METERS", counts: [] },
    ],
  };
  let inFlight = 0,
    maxInFlight = 0;
  const get = t.mock.method(globalThis, "fetch", async (url, init) => {
    maxInFlight = Math.max(maxInFlight, ++inFlight);
    await Promise.resolve();
    inFlight--;
    assert.equal(init.redirect, "manual");
    return new URL(url).searchParams.has("classKey")
      ? new Response(null, { status: 429 })
      : Response.json(payload);
  });
  const response = await request("gbif");
  const layer = await response.json();
  assert.equal(response.status, 200);
  assert.equal(get.mock.callCount(), 2);
  assert.equal(maxInFlight, 1);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.match(layer.note, /limited requests/);
  assert.equal(layer.series.length, 1);
  assert.equal(layer.series[0].values[2], 3);
});
