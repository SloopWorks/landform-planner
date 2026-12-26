import assert from "node:assert/strict";
import test from "node:test";
import { transform } from "../field-io.mjs";
import { bounds } from "../landscape/model.ts";
import { loadVector, sampleVectors, vectorIds } from "../landscape/atlas-vectors.ts";
import { handleAtlasVectors } from "../worker/atlas-vectors.ts";

const bbox = "-80.36430,36.16597,-80.3574,36.17051";
const query = (id, options = "bbox=" + bbox, method = "GET") =>
  new Request("https://planner.example/api/atlas/vectors/" + id + "?" + options, { method });
const collection = (...features) => Response.json({ type: "FeatureCollection", features });
const signal = new AbortController().signal;
const boundary = [
  [0, 0],
  [100, 0],
  [100, 100],
  [0, 100],
];
const frame = {
  boundary,
  ...bounds(boundary),
  toGeo: (x, y) => [-80 + x / 10000, 36 - y / 10000],
  toLocal: (lon, lat) => [(lon + 80) * 10000, (36 - lat) * 10000],
};
const ring = (points) => points.map((p) => frame.toGeo(...p));
function withService(t, features) {
  t.mock.method(globalThis, "fetch", (path, init) =>
    handleAtlasVectors(new Request(new URL(path, "https://planner.example"), init), features),
  );
}

test("saved water and parcel overlays match the registered EPSG:6543 Transou rectangle only", () => {
  const boundary = [
    [1051.24, 481.02],
    [3061.24, 481.02],
    [3061.24, 2101.02],
    [1051.24, 2101.02],
  ];
  const dataset = {
    extent: [1596259.3723833263, 881787.4999999983, 1600259.3723833263, 884187.4999999983],
    width: 4000,
    crs: "EPSG:6543",
  };
  const frame = { boundary, ...bounds(boundary), ...transform({ dataset }) };
  const saved = sampleVectors(frame);
  assert.deepEqual(
    saved.map((s) => s.id),
    vectorIds,
  );
  const layers = Object.fromEntries(saved.map((s) => [s.id, s]));
  assert.equal(layers.parcels.features.length, 27);
  assert.deepEqual(layers.usgs3dhp.features.map((f) => f.dashed).sort(), [false, false, true, true]);
  assert.equal(layers.nwi.features.length, 4);
  assert.deepEqual(
    layers.nwi.features
      .filter((f) => f.properties.code === "PUBHh")
      .map((f) => f.properties.acres.toFixed(2))
      .sort(),
    ["0.30", "0.83"],
  );
  assert.equal(layers.ncstreams.empty, true);
  assert.equal(layers.crossings.empty, true);
  assert.equal(layers.barriers.features[0].properties.passability, "Unknown");
  assert.equal(layers.barriers.features[0].properties.year, null);
  assert.match(layers.ecoregions.summary, /Northern Inner Piedmont/);
  assert.equal(layers.hydrobasins.metrics.filter(([key]) => key.startsWith("HUC12")).length, 2);
  for (const layer of saved) {
    assert.ok(layer.credit && layer.date && layer.note);
    for (const f of layer.features ?? [])
      for (const [x, y] of f.paths.flat()) {
        assert.ok(x >= 1051.24 && x <= 3061.24 && y >= 481.02 && y <= 2101.02);
      }
  }
  assert.deepEqual(sampleVectors({ ...frame, toGeo: () => [0, 0] }), []);
  layers.parcels.features.length = 0;
  assert.equal(sampleVectors(frame).find((s) => s.id === "parcels").features.length, 27);
});

test("strict fixed routes reject arbitrary sources, bounds, duplicate parameters and methods before fetch", async () => {
  let calls = 0;
  const refuse = () => {
    calls++;
    throw new Error("Unexpected call.");
  };
  for (const req of [
    query("constructor"),
    query("foo"),
    query("parcels", "bbox=" + bbox + "&url=x"),
    query("nwi", "bbox=" + bbox + "&bbox=" + bbox),
    query("nwi", "bbox=0,0,1,1"),
    query("parcels", "bbox=0,0,.01,.01"),
    query("nccpt", "bbox=" + bbox + "&point=-80,36"),
    query("nccpt"),
  ]) {
    assert.ok([400, 404].includes((await handleAtlasVectors(req, refuse)).status));
  }
  assert.equal((await handleAtlasVectors(query("nwi", "", "POST"), refuse)).status, 405);
  assert.equal(calls, 0);
});

test("parcel privacy is enforced on both sides of the Worker", async () => {
  const response = await handleAtlasVectors(query("parcels"), async (url, options) => {
    assert.equal(new URL(url).searchParams.get("outFields"), "objectid");
    assert.equal(options.redirect, "manual");
    return collection({
      type: "Feature",
      properties: { objectid: 3, ownname: "must never be returned", siteadd: "private" },
      geometry: { type: "Polygon", coordinates: [ring([...boundary, boundary[0]])] },
    });
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual((await response.json()).records[0].fields, { objectid: 3 });
});

test("provider errors, partial results, malformed geometry, and oversized bodies cannot become empty success", async () => {
  for (const [create, status] of [
    [() => Response.json({ error: { code: 500 } }), 502],
    [() => Response.json({ type: "FeatureCollection", features: [], exceededTransferLimit: true }), 413],
    [
      () =>
        Response.json({
          type: "FeatureCollection",
          features: [],
          properties: { exceededTransferLimit: true },
        }),
      413,
    ],
    [
      () =>
        collection({
          type: "Feature",
          properties: { OBJECTID: 1 },
          geometry: { type: "Point", coordinates: [181, 0] },
        }),
      502,
    ],
    [() => new Response(new Uint8Array(800000)), 413],
    [() => collection(...new Array(201).fill(null)), 413],
    [() => collection(), 200],
  ]) {
    const response = await handleAtlasVectors(query("crossings"), async () => create());
    assert.equal(response.status, status);
  }
});

test("wetland area uses clipped multipart shapes, retains holes and counts one source feature", async (t) => {
  const rectangle = (x, y, a, b) =>
    ring([
      [x, y],
      [a, y],
      [a, b],
      [x, b],
      [x, y],
    ]);
  withService(t, async () =>
    collection({
      type: "Feature",
      properties: { OBJECTID: 1, WETLAND_TYPE: "Freshwater Pond", ATTRIBUTE: "PUBHh" },
      geometry: {
        type: "MultiPolygon",
        coordinates: [[rectangle(-10, -10, 60, 120), rectangle(5, 5, 15, 15)], [rectangle(70, 0, 120, 100)]],
      },
    }),
  );
  const layer = await loadVector("nwi", frame, signal);
  assert.equal(layer.features.length, 2);
  assert.match(layer.summary, /^1 pond · 0.20 ac/);
  assert.ok(Math.abs(layer.features.reduce((s, f) => s + f.properties.acres * 43560, 0) - 8900) < 0.01);
});

test("a channel exiting a concave study stays split and keeps direction", async (t) => {
  const outline = [
    [0, 0],
    [100, 0],
    [100, 100],
    [70, 100],
    [70, 30],
    [30, 30],
    [30, 100],
    [0, 100],
  ];
  withService(t, async () =>
    collection({
      type: "Feature",
      properties: { OBJECTID: 1, featuretypelabel: "Channel Line", flowdirectionlabel: "Forward" },
      geometry: {
        type: "LineString",
        coordinates: ring([
          [-10, 50],
          [110, 50],
        ]),
      },
    }),
  );
  const layer = await loadVector("usgs3dhp", { ...frame, boundary: outline }, signal);
  assert.deepEqual(
    layer.features[0].paths.map((path) => path.map(([x]) => Math.round(x))),
    [
      [0, 30],
      [70, 100],
    ],
  );
  assert.equal(layer.features[0].properties.direction, "Forward");
});

test("assessment uses the FINAL rank and distinguishes unrated from missing", async (t) => {
  withService(t, async (url) => {
    assert.match(url, /identify/);
    return Response.json({
      results: [{ attributes: { "UniqueValue.Pixel Value": "129", "Raster.FINAL": "0" } }],
    });
  });
  const layer = await loadVector("nccpt", frame, signal);
  assert.equal(layer.empty, false);
  assert.match(layer.summary, /Unrated/);
  assert.equal(layer.scope, "regional");
});

test("global basin remains available outside US, US-only requests and canceled work stop early", async (t) => {
  let calls = 0;
  withService(t, async (url) => {
    calls++;
    assert.match(url, /Hydrobasins/);
    return collection({
      type: "Feature",
      properties: { FID: 2, HYBAS_ID: 5030067860, PFAF_ID: 563, NEXT_DOWN: 0 },
    });
  });
  const other = { ...frame, toGeo: (x, y) => [150 + x / 10000, -33 - y / 10000] };
  const result = await loadVector("hydrobasins", other, signal);
  assert.equal(result.scope, "regional");
  assert.match(result.summary, /5030067860/);
  assert.equal(result.features, undefined);
  await assert.rejects(loadVector("nwi", other, signal), /United States/);
  await assert.rejects(loadVector("parcels", frame, AbortSignal.abort()), { name: "AbortError" });
  assert.equal(calls, 1);
});
