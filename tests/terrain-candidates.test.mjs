import test from "node:test";
import assert from "node:assert/strict";
import { encodeGrid, decodeGrid } from "../landscape/project-grid.ts";
import { snapshotSchema } from "../shared/schema.ts";
import { writeArrayBuffer } from "geotiff";
import { loadLiveTerrain, normalizeElevation } from "../live-terrain.mjs";

const candidates = {
  version: 1,
  ids: [18, 19],
  survey: "Example_2022",
  date: "2022-05-01",
};

function mockTerrain(
  t,
  {
    group = candidates,
    offset = 0,
    overlap = 0,
    missing = false,
    status,
    changes = {},
    tags = {},
    blindTile = false,
  } = {},
) {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (raw, init) => {
    const p = new URL(raw, "https://example.test").searchParams;
    const id = Number(p.get("sourceIds"));
    requests.push(id);
    if (id && status) return new Response(null, { status });
    const width = +p.get("columns"),
      height = +p.get("rows");
    const half = Math.floor(width / 2);
    const z = Float32Array.from({ length: width * height }, (_, i) => {
      const x = i % width;
      if (blindTile) {
        if (!id) return x >= half + 1 ? -32768 : 100;
        if (id === 20) return x >= half + 1 ? 100 : -32768;
        if (id === 19) return x >= half - 50 && x < half + 1 ? 100 : -32768;
        return x < half - 50 ? 100 : -32768;
      }
      if (!id) return 100;
      if (
        (id === 18 ? x >= half + overlap : x < half) ||
        (missing && x === half + 10)
      )
        return -32768;
      return id === 18 ? 100.2 : 100.3 + offset;
    });
    const body = writeArrayBuffer(z, {
      width,
      height,
      BitsPerSample: [32],
      SampleFormat: [3],
      ProjectedCSTypeGeoKey: 32617,
      ModelPixelScale: [2, 2, 0],
      ModelTiepoint: [0, 0, 0, +p.get("west"), +p.get("north"), 0],
      GTRasterTypeGeoKey: 1,
      GTModelTypeGeoKey: 1,
      ...(id === 19 && tags),
    });
    init.signal.throwIfAborted();
    return new Response(body, {
      headers: {
        "Content-Type": "image/tiff",
        "X-Terrain-Units": "m",
        "X-Terrain-Quality": "reconnaissance",
        "X-Terrain-Native-Meters": id ? "1" : "10",
        "X-Terrain-Vertical-Datum": "NAVD88",
        "X-Raster-Source-Ids": String(id || 42),
        ...(id
          ? {
              "X-Terrain-Survey": candidates.survey,
              "X-Acquisition-Date": candidates.date,
              ...(id === 19 && changes),
            }
          : group && { "X-Terrain-Candidates": JSON.stringify(group) }),
      },
    });
  });
  return requests;
}

const study = { lat: 36.16849, lon: -80.36104 };
test("adjacent fine DEMs win on measured field coverage with checked residuals and retained identities", async (t) => {
  const requests = mockTerrain(t);
  const {
    site: { dataset: d },
  } = await loadLiveTerrain(study);
  assert.deepEqual(requests, [0, 18, 19]);
  assert.equal(d.planningAllowed, true);
  assert.equal(d.source.nativeSpacing, 1);
  assert.equal(d.source.date, candidates.date);
  assert.match(d.source.seamNote, /18.*19/);
  assert.match(d.source.seamNote, /42/);
  assert.ok(Math.abs(d.elevations[0] * 0.3048 - 100.2) < 0.001);
  assert.ok(Math.abs(d.elevations.at(-1) * 0.3048 - 100.3) < 0.001);
  const stored = snapshotSchema.shape.grid.parse(encodeGrid(d));
  const reopened = decodeGrid(JSON.parse(JSON.stringify(stored)), "Synthetic survey");
  assert.equal(reopened.source.seamNote, d.source.seamNote);
  assert.equal(reopened.source.date, candidates.date);
  assert.equal(reopened.planningAllowed, true);
  assert.deepEqual(reopened.elevations, d.elevations);
});
for (const [name, options] of Object.entries({
  "third tile without field reference samples": { group: { ...candidates, ids: [18, 19, 20] }, blindTile: true },
  "point rather than area pixels": { tags: { GTRasterTypeGeoKey: 2 } },
  "displaced tie point": { tags: { ModelTiepoint: [1, 0, 0, 0, 0, 0] } },
  "drift at the far edge": { tags: { ModelPixelScale: [2.001, 2, 0] } },
  "conflicting transform": { tags: { ModelTransformation: [2, .01, 0, 0, 0, -2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } },
  "unknown version": { group: { ...candidates, version: 2 } },
  "duplicate pin": { group: { ...candidates, ids: [18, 18] } },
  "discontinuous edge": { offset: 1 },
  "overlap conflict": { offset: 0.6, overlap: 4 },
  "common vertical offset": { offset: 10 },
  "strip of missing ground": { missing: true },
  "changed date": { changes: { "X-Acquisition-Date": "2022-05-02" } },
  "changed survey": { changes: { "X-Terrain-Survey": "Other" } },
  "unknown unit": { changes: { "X-Terrain-Units": "ft" } },
  "wrong pin": { changes: { "X-Raster-Source-Ids": "22" } },
  "datum mismatch": { changes: { "X-Terrain-Vertical-Datum": "NGVD29" } },
  "optional outage": { status: 502 },
}))
  test("keep the covering DEM on " + name, async (t) => {
    const requests = mockTerrain(t, options);
    const {
      site: { dataset: d },
    } = await loadLiveTerrain(study);
    assert.equal(d.planningAllowed, false);
    assert.equal(d.source.nativeSpacing, 10);
    if (options.group && !options.blindTile) {
      assert.deepEqual(requests, [0]);
      assert.match(d.source.seamNote, /[Ss]earch incomplete/);
    }
    else {
      assert.ok(requests.length > 1);
      assert.ok(d.source.seamNote);
      if (options.missing) assert.match(d.source.seamNote, /outline cells have fine terrain/);
    }
  });
test("an omitted shortlist leaves survey availability unknown", async (t) => {
  const requests = mockTerrain(t, { group: null });
  const { site: { dataset: d } } = await loadLiveTerrain(study);
  assert.deepEqual(requests, [0]);
  assert.match(d.source.seamNote, /completeness unknown/);
  assert.equal(d.planningAllowed, false);
});
for (const status of [401, 403, 410, 429])
  test("stop optional survey comparison after " + status, async (t) => {
    const requests = mockTerrain(t, { status });
    await assert.rejects(loadLiveTerrain(study), { status });
    assert.deepEqual(requests, [0, 18]);
  });
test("four valid samples in padding alone cannot authorize a study", () => {
  const frame = {
    columns: 4,
    rows: 2,
    west: 0,
    north: 2,
    spacing: 1,
    outline: [
      [2, 0],
      [4, 0],
      [4, 2],
      [2, 2],
    ],
  };
  assert.equal(
    normalizeElevation({ elevations: [1, 2, NaN, NaN, 1, 2, NaN, NaN] }, frame),
    null,
  );
});
