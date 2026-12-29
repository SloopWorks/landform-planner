import assert from "node:assert/strict";
import test from "node:test";
import { PbfWriter } from "pbf";
import { handleGeology } from "../worker/geology.ts";
import { geologyReader, loadGeology, geologyAt, geologySummary } from "../landscape/geology.ts";
import { studyGeology } from "../landscape/geology-study.ts";
import { area, bounds, inRing } from "../landscape/model.ts";
import { webMercatorUnit } from "../landscape/cover-raster.ts";

const origin = "https://planner.example/api/geology/";
const point = "point?lat=-33.573&lng=150.7010";
const tile = "tile/14/4534/6424";
const send = (suffix, upstream) => handleGeology(new Request(origin + suffix), upstream);
const base = {
  map_id: 123,
  source_id: 321,
  name: "Sandstone",
  b_age: 15,
  t_age: 0,
  t_int_name: "Holocene",
  b_int_name: "Miocene",
  lith: "Major:{sandstone}, Minor:{silt}",
  scale: "medium",
  descrip: "Cross-bedded.",
};
function response(rows = [base], overrides = {}) {
  return Response.json({
    success: {
      v: 2,
      license: "CC-BY 4.0",
      data: rows,
      refs: { 321: "Survey · 1:250,000" },
      ...overrides,
    },
  });
}

test("only valid coordinates or XYZ tiles reach the two fixed upstream paths", async () => {
  let count = 0;
  const unexpected = async () => {
    count++;
    throw new Error();
  };
  for (const invalid of [
    "",
    "tile/14/16384/5",
    "tile/14/1/16384",
    "tile/9/10/1",
    "tile/15/1/1",
    tile + "?url=x",
    "tile/14/-1/1",
    "tile/10/0/1.png",
    "tile/12/2/3%2F4",
    "point?lat=-90.1&lng=0",
    "point?lng=180.1&lat=0",
    "point?lat=1e-4&lng=0",
    "point?lat=3&lat=2",
    point + "&lng=1",
    point + "&target=url",
    "point?lat=&lng=0",
  ]) {
    assert.ok([400, 404].includes((await send(invalid, unexpected)).status), invalid);
  }
  assert.equal(
    (await handleGeology(new Request(origin + point, { method: "POST" }), unexpected)).status,
    405,
  );
  assert.equal(count, 0);
  for (const [path, url] of [
    [tile, "https://tiles.macrostrat.org/carto/14/4534/6424"],
    [point, "https://macrostrat.org/api/v2/geologic_units/map?lat=-33.5730000&lng=150.7010000"],
  ]) {
    let args;
    const r = await send(path, async (...a) => {
      args = a;
      return Response.redirect("https://untrusted.invalid/");
    });
    assert.equal(args[0], url);
    assert.equal(args[1].redirect, "manual");
    assert.equal(r.status, 502);
    assert.equal(r.headers.get("cache-control"), "no-store");
  }
});

test("point observations preserve zero ages, missing values and competing map interpretations", async () => {
  const r = await send(point, async () =>
    response([
      base,
      { ...base, map_id: 124, lith: "", b_age: null, descrip: null },
      { ...base, map_id: 125, b_age: 12, t_age: 13 },
    ]),
  );
  assert.equal(r.headers.get("cache-control"), "no-store");
  const [a, b, c] = await r.json();
  assert.deepEqual(a.ageMa, [15, 0]);
  assert.equal(a.scale, "1:250,000");
  assert.equal(a.source, "Survey · 1:250,000");
  assert.equal(geologySummary(a), "Sandstone · Major: sandstone, Minor: silt · Miocene to Holocene");
  assert.equal(b.lithology, null);
  assert.equal(b.ageMa, null);
  assert.equal(b.description, null);
  assert.equal(c.ageMa, null);
});

test("invalid licenses, missing references, unexpected formats and large streamed bodies fail closed", async () => {
  for (const malformed of [
    response([base], { license: "unknown" }),
    response([base], { refs: {} }),
    response(Array(25).fill(base)),
    response([{ ...base, map_id: 0 }]),
    new Response("<html>"),
    Response.json({}),
    new Response("{}", { headers: { "content-type": "application/json", "content-length": "2000000" } }),
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(190 * 1024));
          c.enqueue(new Uint8Array(3000));
          c.close();
        },
      }),
      { headers: { "content-type": "application/json" } },
    ),
  ])
    assert.equal((await send(point, async () => malformed)).status, 502);
  assert.equal((await send(tile, async () => binary(new Uint8Array(256 * 1024 + 1)))).status, 502);
  assert.match(
    (await send(tile, async () => binary(new Uint8Array(2)))).headers.get("cache-control"),
    /max-age/,
  );
});

const binary = (body) => new Response(body, { headers: { "content-type": "application/x-protobuf" } });
const square = (left, top, right, bottom) => [
  [left, top],
  [right, top],
  [right, bottom],
  [left, bottom],
];
const buffered = square(-4, -4, 1004, 1004);
function frame(boundary = square(100, 100, 900, 900)) {
  const n = 2 ** 14;
  return {
    ...bounds(boundary),
    boundary,
    toGeo(x, y) {
      return [
        360 * ((4534 + x / 1000) / n - 0.5),
        (180 / Math.PI) * Math.atan(Math.sinh(Math.PI * (1 - (2 * (6424 + y / 1000)) / n))),
      ];
    },
    toLocal(lon, lat) {
      const [u, v] = webMercatorUnit(lon, lat);
      return [(n * u - 4534) * 1000, (n * v - 6424) * 1000];
    },
  };
}

// An in-memory Mapbox vector tile exercises the same geometry reader used in the browser.
function fixture(rings = [buffered]) {
  const attributes = {
    map_id: 1,
    source_id: 2,
    name: "Chalk",
    lith: "chalk",
    age: "Cretaceous",
    ref_title: "Test survey",
    lith_class1: "sedimentary",
    lith_type1: "carbonate",
    ref_url: "javascript:untrusted()",
    best_age_top: 66,
    best_age_bottom: 100,
  };
  const writer = new PbfWriter();
  writer.writeMessage(3, (_, layer) => {
    layer.writeStringField(1, "units");
    layer.writeVarintField(15, 2);
    layer.writeVarintField(5, 1000);
    const tags = [];
    for (const [key, value] of Object.entries(attributes)) {
      layer.writeStringField(3, key);
      layer.writeMessage(
        4,
        (v, p) => (typeof v === "number" ? p.writeVarintField(5, v) : p.writeStringField(1, v)),
        value,
      );
      tags.push(tags.length / 2, tags.length / 2);
    }
    layer.writeMessage(2, (_, feature) => {
      feature.writePackedVarint(2, tags);
      feature.writeVarintField(3, 3);
      const commands = [],
        zigzag = (v) => (v << 1) ^ (v >> 31);
      let x = 0,
        y = 0;
      for (const ring of rings) {
        for (const [i, [u, v]] of ring.entries()) {
          if (i === 0) commands.push(9);
          if (i === 1) commands.push(((ring.length - 1) << 3) | 2);
          commands.push(zigzag(u - x), zigzag(v - y));
          x = u;
          y = v;
        }
        commands.push(15);
      }
      feature.writePackedVarint(4, commands);
    });
  });
  return binary(writer.finish());
}
function serve(t, upstream) {
  const urls = [];
  t.mock.method(globalThis, "fetch", async (path, options) => {
    urls.push(path);
    return handleGeology(new Request("https://planner.example" + path, options), upstream);
  });
  return urls;
}
const controller = () => new AbortController().signal;

test("clipping preserves holes and islands, never extending center data over gaps", async (t) => {
  const urls = serve(t, async (url) =>
    url.includes("carto")
      ? fixture([buffered, square(270, 270, 700, 700).reverse(), square(325, 325, 400, 400)])
      : response(),
  );
  const loaded = await loadGeology(frame(), controller());
  assert.equal(urls.length, 2);
  assert.equal(loaded.units.length, 2);
  assert.equal(geologyAt(loaded, [110, 115]).name, "Chalk");
  assert.equal(geologyAt(loaded, [95, 95]), undefined);
  assert.equal(geologyAt(loaded, [500, 500]), undefined);
  assert.equal(loaded.point.records[0].name, "Sandstone");
  assert.deepEqual(loaded.point.xy, [500, 500]);
  const island = geologyAt(loaded, [350, 350]);
  assert.equal(island.material, "sedimentary · carbonate");
  assert.deepEqual(island.ageMa, [100, 66]);
  assert.equal(geologySummary(island), "Chalk · Cretaceous");
  assert.equal(loaded.units[0].color, island.color);
  assert.ok(loaded.sources.every((s) => s.url.startsWith("https://")));
  assert.ok(loaded.notes.join(" ").includes("incomplete"));
});

test("a concave multi-tile field dissolves tile seams, preserves area and queries an interior point", async (t) => {
  const urls = serve(t, async (url) => (url.includes("carto") ? fixture() : response()));
  const f = frame([
    [200, 100],
    [1800, 100],
    [1800, 300],
    [500, 300],
    [500, 900],
    [200, 900],
  ]);
  const g = await loadGeology(f, controller());
  assert.equal(urls.length, 3);
  assert.equal(g.units.length, 1);
  assert.ok(Math.abs(area(g.units[0].rings[0]) - area(f.boundary)) < 0.01);
  assert.ok(inRing(g.point.xy, f.boundary));
  assert.equal(geologyAt(g, [900, 450]), undefined);
  assert.equal(geologyAt(g, [1500, 250]).mapId, 1);
  assert.equal(g.sources.filter((s) => s.credit === "Test survey").length, 1);
});

test("unavailable tiles and unavailable point lookups degrade independently", async (t) => {
  const urls = serve(t, async (url) =>
    url.endsWith("/4534/6424") ? fixture() : new Response(null, { status: 503 }),
  );
  const g = await loadGeology(frame(square(200, 100, 1800, 900)), controller());
  assert.equal(urls.length, 3);
  assert.equal(g.point, undefined);
  assert.ok(g.notes.join(" ").includes("incomplete"));
  assert.equal(geologyAt(g, [900, 350]).mapId, 1);
  assert.equal(geologyAt(g, [1100, 350]), undefined);
});

test("malformed, unsupported and absent maps leave the point independent", async (t) => {
  const urls = serve(t, async (url) => (url.includes("carto") ? binary(new Uint8Array([0xff])) : response()));
  const g = await loadGeology(frame(), controller());
  assert.equal(g.point.records.length, 1);
  assert.deepEqual(g.units, []);
  assert.equal(geologyAt(g, g.point.xy), undefined);
  urls.length = 0;
  await loadGeology(frame(square(0, 0, 300000, 300000)), controller());
  assert.equal(urls.filter((url) => url.includes("/tile/")).length, 0);
  urls.length = 0;
  const empty = await loadGeology({ ...frame(), toGeo: () => [Number.NaN, 0] }, controller());
  assert.equal(urls.length, 0);
  assert.deepEqual(empty.sources, []);
  assert.equal(empty.point, undefined);
});

test("aborted loads cannot publish partial records", async (t) => {
  const job = new AbortController();
  serve(t, async () => {
    job.abort();
    return response();
  });
  await assert.rejects(() => loadGeology(frame(), job.signal), { name: "AbortError" });
  await assert.rejects(() => loadGeology(frame(), job.signal), { name: "AbortError" });
});

test("saved Transou geometry and center evidence are tied to the registered rectangle", () => {
  const record = geologyAt(studyGeology, [2001.24, 1381.02]);
  assert.equal(record.mapId, 3810947);
  assert.equal(record.scale, "1:500,000");
  assert.equal(area(record.rings[0]).toFixed(1), "3256200.0");
  assert.equal(geologyAt(studyGeology, [400, 400]), undefined);
  assert.equal(
    studyGeology.point.records.find((r) => r.sourceId === 502).name,
    "Silty To Clayey Sandy Saprolite",
  );
  assert.deepEqual(studyGeology.point.xy, [2056.24, 1291.02]);
  assert.ok(studyGeology.sources.some((s) => s.credit.includes("North Carolina Geological Survey")));
});

test("the Worker rate limit covers both live map routes before contacting the provider", async (t) => {
  const { default: worker } = await import("../worker/index.mjs");
  const upstream = t.mock.method(globalThis, "fetch", () => {
    throw new Error("unexpected upstream");
  });
  const env = { LOCAL_TERRAIN: "1", RASTER_RATE: { limit: async () => ({ success: false }) } };
  for (const path of [tile, point]) {
    const result = await worker.fetch(new Request("http://127.0.0.1:8789/api/geology/" + path), env, {});
    assert.equal(result.status, 429);
    assert.equal(result.headers.get("retry-after"), "60");
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test("a valid empty tile and no point records keep coverage unknown", async (t) => {
  serve(t, async (url) => (url.includes("carto") ? binary(new Uint8Array()) : response([])));
  const result = await loadGeology(frame(), controller());
  assert.deepEqual(result.units, []);
  assert.deepEqual(result.sources, []);
  assert.equal(result.point, undefined);
  assert.match(result.notes.join(" "), /No geologic polygons/);
});

test("a clipping or feature budget refusal still permits point records", async (t) => {
  const ring = Array.from({ length: 6001 }, (_, index) => [index % 1000, (index * 177) % 1000]);
  serve(t, async (url) => (url.includes("carto") ? fixture([ring]) : response()));
  const result = await loadGeology(frame(), controller());
  assert.deepEqual(result.units, []);
  assert.equal(result.point.records.length, 1);
});

test(
  "real registered NC and NSW studies return attributed polygons and point records",
  {
    skip: process.env.LANDFORM_LIVE_GEOLOGY !== "1",
  },
  async (t) => {
    const { default: proj4 } = await import("proj4");
    const { transform } = await import("../field-io.mjs");
    const urls = serve(t, globalThis.fetch);
    for (const [longitude, latitude, crs] of [
      [-80.3608424, 36.1682388, "EPSG:32617"],
      [150.701, -33.573, "EPSG:32756"],
    ]) {
      const [x, y] = proj4("EPSG:4326", crs).forward([longitude, latitude]);
      const width = 2400 / 0.3048,
        boundary = square(0, 0, width, width);
      const study = {
        boundary,
        ...bounds(boundary),
        ...transform({
          dataset: {
            crs,
            width,
            extent: [x - 1200, y - 1200, x + 1200, y + 1200],
          },
        }),
      };
      const data = await loadGeology(study, controller());
      assert.ok(urls.length <= 5);
      urls.length = 0;
      const unit = geologyAt(data, [width / 2, width / 2]);
      assert.ok(unit?.source, data.notes.join(" "));
      assert.ok(data.point?.records.length, data.notes.join(" "));
      assert.ok(data.sources.some((s) => s.url.endsWith("source_id=" + unit.sourceId)));
      assert.equal(geologyAt(data, [-1, 0]), undefined);
    }
  },
);

test("retry only the failed tile, keeping the initial map and center while a gap closes", async (t) => {
  let failed = true;
  const urls = serve(t, async (url) => {
    if (!url.includes("carto")) return response();
    return failed && url.endsWith("/4535/6424") ? new Response(null, { status: 503 }) : fixture();
  });
  const read = geologyReader(frame(square(200, 100, 1800, 900)));
  let last;
  await Promise.all(
    read(controller()).map((job) =>
      job.then((data) => {
        last = data;
      }),
    ),
  );
  assert.equal(last.point.records[0].name, "Sandstone");
  assert.equal(geologyAt(last, [900, 350]).name, "Chalk");
  assert.equal(geologyAt(last, [1100, 350]), undefined);
  failed = false;
  urls.length = 0;
  const retries = read(controller());
  assert.equal(retries.length, 1);
  const filled = await retries[0];
  assert.deepEqual(urls, ["/api/geology/tile/14/4535/6424"]);
  assert.equal(filled.units.length, 1);
  assert.equal(filled.point, last.point);
  assert.equal(geologyAt(filled, [1100, 350]).name, "Chalk");
  assert.equal(geologyAt(last, [1100, 350]), undefined);
  assert.deepEqual(read(controller()), []);
});

test("center completion publishes before the polygon response and empty maps are not retried", async (t) => {
  const deferred = Promise.withResolvers();
  serve(t, async (url) => (url.includes("carto") ? deferred.promise : response()));
  const read = geologyReader(frame());
  const jobs = read(controller());
  const center = await Promise.race(jobs);
  assert.equal(center.point.records[0].name, "Sandstone");
  assert.equal(center.units.length, 0);
  deferred.resolve(binary(new Uint8Array()));
  await Promise.all(jobs);
  assert.deepEqual(read(controller()), []);
});
