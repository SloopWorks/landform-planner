import assert from "node:assert/strict";
import test from "node:test";
import { PbfWriter } from "pbf";
import { loadAquifers, sampleAquifers } from "../landscape/groundwater-aquifers.ts";
import { center, contains } from "../landscape/model.ts";
import { handleGroundAquifers } from "../worker/groundwater-aquifers.ts";
import { study } from "../scripts/atlas-crops-frame.mjs";

const signal = new AbortController().signal;
const route = "https://planner.example/api/groundwater/aquifers";
const upstream = "https://d1el80s3n6jq7s.cloudfront.net/aquifer-tiles/6/17/25.pbf";
const query = (args = "x=17&y=25", options) => new Request(route + "?" + args, options);
const missing = (url) =>
  new Response("<Error><Code>NoSuchKey</Code><Key>" + new URL(url).pathname.slice(1) + "</Key></Error>", {
    status: 404,
  });
const withUpstream = (upstream) => (path, init) =>
  handleGroundAquifers(new Request(new URL(path, route), init), upstream);

// Synthetic buffered tile with a hole, a combined system and a second
// overlapping extent. Every coordinate belongs only to this test.
function vectorTile(overrides = {}) {
  const pbf = new PbfWriter();
  const combined = {
    AQ_NAME: "A and B",
    AQ_ID: "19TXCLUP_20MSEMBM",
    USGS_Natio: "S100TXCLUP_S100MSEMBM",
    ROCK_NAME: "Semiconsolidated sand aquifers",
    extent_doi: 'https://doi.org/10.5066/P9IHU6DC ; "https://doi.org/10.5066/P9QJ3AQK"',
    framework: "https://doi.org/10.5066/P13SHHMR",
    ...overrides,
  };
  const other = {
    ...combined,
    AQ_NAME: "C",
    AQ_ID: "01BSNRGB",
    USGS_Natio: "N100BSNRGB",
    extent_doi: "javascript:example",
    framework: "https://example.org/",
  };
  pbf.writeMessage(
    3,
    (_, layer) => {
      layer.writeVarintField(15, 2);
      layer.writeStringField(1, "principal-aquifers");
      layer.writeVarintField(5, 4096);
      let index = 0;
      for (const fields of [combined, other]) {
        const tags = [];
        for (const [key, value] of Object.entries(fields)) {
          layer.writeStringField(3, key);
          layer.writeMessage(4, (_, v) => v.writeStringField(1, value), null);
          tags.push(index, index++);
        }
        layer.writeMessage(
          2,
          (_, feature) => {
            feature.writePackedVarint(2, tags);
            feature.writeVarintField(3, 3);
            // First ring runs clockwise from (-80,-80) to (4176,4176).
            const geometry = [9, 159, 159, 26, 8512, 0, 0, 8512, 8511, 0, 15];
            // Reverse winding from (2600,2700) to (3050,3400).
            if (fields === combined) geometry.push(9, 5360, 2951, 26, 0, 1400, 900, 0, 0, 1399, 15);
            feature.writePackedVarint(4, geometry);
          },
          null,
        );
      }
    },
    null,
  );
  return pbf.finish();
}

test("regional worker only accepts bounded, canonical GET coordinates", async () => {
  let calls = 0;
  const refuse = () => {
    calls++;
    throw new Error();
  };
  for (const req of [
    query(""),
    query("x=1&x=4&y=25"),
    query("x=16&y=25&z=10"),
    query("x=17&y=30"),
    query("x=17.1&y=25"),
    query("x=017&y=25"),
    query("x=-1&y=23"),
    query("x=1&y=12"),
    query("x=17&y=25&url=https://example.org"),
    query(undefined, { method: "POST" }),
    new Request(route + "/other?x=17&y=25"),
  ])
    assert.ok([400, 404, 405].includes((await handleGroundAquifers(req, refuse)).status));
  assert.equal(calls, 0);
  let sent;
  const bytes = vectorTile();
  const res = await handleGroundAquifers(
    query(undefined, { headers: { "X-Project": "example" } }),
    (url, init) => {
      sent = [url, init];
      return new Response(bytes);
    },
  );
  assert.equal(sent[0], upstream);
  assert.equal(sent[1].headers, undefined);
  assert.equal(sent[1].redirect, "manual");
  assert.equal(res.headers.get("Content-Type"), "application/vnd.mapbox-vector-tile");
  assert.match(res.headers.get("X-Retrieved"), /^\d{4}-\d\d-\d\d$/);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes);
});

test("only source-confirmed sparse tiles return 204, with size and redirect defenses", async () => {
  assert.equal((await handleGroundAquifers(query(), missing)).status, 204);
  for (const bad of [
    () => Response.redirect("https://example.org"),
    () => missing(upstream.replace("25.pbf", "24.pbf")),
    () => new Response("not found", { status: 404 }),
    () => new Response("oops"),
    () => new Response(vectorTile(), { headers: { "Content-Length": "500000" } }),
    () => new Response(new Uint8Array(256 * 1024 + 1).fill(26)),
    () => new Response("", { status: 503 }),
  ]) {
    const response = await handleGroundAquifers(query(), bad);
    assert.equal(response.status, 502);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
});

test("live parser dissolves seams, preserves holes, overlapping units and both extent DOIs", async () => {
  const urls = [];
  const result = await loadAquifers(
    study,
    signal,
    withUpstream((url) => {
      urls.push(url);
      return new Response(vectorTile());
    }),
  );
  assert.equal(urls.length, 4);
  assert.equal(result.sources[0].status, "ok");
  assert.equal(result.aquifers.length, 2);
  const [combined, other] = result.aquifers;
  assert.equal(combined.polygons.length, 1);
  assert.equal(combined.polygons[0].length, 2);
  assert.equal(combined.polygons[0][0].length, 5);
  assert.equal(other.polygons[0].length, 1);
  assert.equal(combined.url, "https://doi.org/10.5066/P9IHU6DC");
  assert.deepEqual(
    combined.links.map((x) => x.url),
    ["https://doi.org/10.5066/P9QJ3AQK", "https://doi.org/10.5066/P13SHHMR"],
  );
  assert.equal(other.url, undefined);
  assert.deepEqual(other.links, []);
  const [w, s, e, n] = result.box;
  for (const [x, y] of combined.polygons[0][0]) assert.ok((x === w || x === e) && (y === s || y === n));
  const hole = center(combined.polygons[0][1]);
  assert.equal(contains(hole, combined.polygons[0]), false);
  assert.equal(contains(hole, other.polygons[0]), true);
});

test("no coverage, outages, malformed tiles and cancellation remain distinguishable", async () => {
  const empty = await loadAquifers(study, signal, withUpstream(missing));
  assert.equal(empty.sources[0].status, "empty");
  assert.deepEqual(empty.aquifers, []);
  const failure = await loadAquifers(
    study,
    signal,
    withUpstream(() => new Response(vectorTile({ AQ_NAME: "<script>" }))),
  );
  assert.equal(failure.sources[0].status, "unavailable");
  assert.deepEqual(failure.aquifers, []);
  const partial = await loadAquifers(
    study,
    signal,
    withUpstream((url) =>
      url === upstream ? new Response("error", { status: 500 }) : new Response(vectorTile()),
    ),
  );
  assert.equal(partial.sources[0].status, "partial");
  assert.match(partial.sources[0].note, /1 of 4/);
  assert.equal(partial.aquifers.length, 2);
  let calls = 0;
  const outside = await loadAquifers({ ...study, toGeo: () => [2, 48] }, signal, () => {
    calls++;
  });
  assert.equal(outside.sources[0].status, "outside");
  await assert.rejects(
    loadAquifers(study, AbortSignal.abort(), () => {
      calls++;
    }),
    { name: "AbortError" },
  );
  assert.equal(calls, 0);
});

test("registered Transou snapshot resolves only the approximate Piedmont center", () => {
  const data = sampleAquifers(study);
  const c = study.toGeo(...center(study.boundary));
  assert.equal(data.sources[0].status, "ok");
  assert.equal(data.aquifers.length, 8);
  assert.equal(new Set(data.aquifers.map((a) => a.color)).size, data.aquifers.length);
  const matches = data.aquifers.filter((a) => a.polygons.some((p) => contains(c, p)));
  assert.deepEqual(
    matches.map((a) => a.code),
    ["N400PDMBRX"],
  );
  assert.equal(matches[0].viewerCode, "N600PDMBRX");
  assert.match(matches[0].description, /N600PDMBRX/);
  assert.ok(matches[0].links.some((l) => l.url.includes("/national-aquifer-codes/items/N400PDMBRX")));
  assert.equal(matches[0].url, "https://doi.org/10.5066/P9PSL4EV");
  assert.match(matches[0].scale, /1:2,500,000/);
  const [w, s, e, n] = data.box;
  assert.ok((n - s) * 69 > 299 && (n - s) * 69 < 301);
  for (const a of data.aquifers) {
    assert.equal(a.source, data.sources[0].id);
    assert.ok(a.polygons.length);
    for (const ring of a.polygons.flat()) {
      assert.deepEqual(ring[0], ring.at(-1));
      for (const [x, y] of ring) assert.ok(x >= w && x <= e && y >= s && y <= n);
    }
  }
  data.aquifers.length = 0;
  assert.equal(sampleAquifers(study).aquifers.length, 8);
  assert.equal(sampleAquifers({ ...study, toGeo: () => [0, 0] }), undefined);
  assert.equal(sampleAquifers({ ...study, boundary: study.boundary.slice(1) }), undefined);
});
