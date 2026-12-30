import assert from "node:assert/strict";
import test from "node:test";
import proj4 from "proj4";
import worker from "../worker/index.mjs";

// Synthetic 100 m squares. Nothing leaves the mocked transport.
const editions = [
  [2014, 32620, -64.77, 46.1],
  [2015, 32619, -66.6, 45.95],
  [2016, 32619, -66.2, 47],
  [2017, 32619, -66.2, 46.4],
  [2021, 32620, -64.52, 46.22],
  [2023, 32619, -66.65, 45.95],
  [2025, 32620, -65.4, 45.88],
];

function load(id, frame, pins, env = { LOCAL_TERRAIN: "1" }) {
  const path = "/api/imagery/" + id + (pins ? "/image?" : "/catalog?");
  const params = new URLSearchParams({ v: "1", ...frame, ...(pins ? { pins } : {}) });
  return worker.fetch(new Request("http://127.0.0.1" + path + params), env, {});
}

for (const [year, epsg, lon, lat] of editions) {
  const id = "nb-" + year;
  const service =
    "https://geonb.snb.ca/image/rest/services/Imagery/" +
    (year === 2025 ? "Imagery2025" : "NB_" + year) +
    "/ImageServer/";
  const legacy = year <= 2016;
  const native = year === 2025 ? 0.15 : 0.075;
  const [x, y] = proj4("EPSG:4326", "EPSG:" + epsg, [lon, lat]).map(Math.round);
  const frame = { epsg, west: x - 50, south: y - 50, east: x + 50, north: y + 50, columns: 500, rows: 500 };

  test(id + " binds a year-only primary raster and checks the pin before RGB export", async (t) => {
    const { west: w, south: s, east: e, north: n } = frame;
    const rings = [
      [
        [w, s],
        [w, n],
        [e, n],
        [e, s],
        [w, s],
      ],
    ];
    const attributes = {
      OBJECTID: 7,
      Name: "Synthetic",
      Category: 1,
      ...(legacy ? { Year: year, Resolution: native } : { LowPS: native }),
    };
    const row = { attributes, geometry: { rings } };
    const calls = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
      calls.push({ url: new URL(url), options });
      if (url.pathname.endsWith("/query"))
        return Response.json({ features: [row], spatialReference: { wkid: epsg } });
      return new Response(Uint8Array.of(73, 73, 42, 0), { headers: { "Content-Type": "image/tiff" } });
    });

    const catalog = await load(id, frame);
    assert.equal(catalog.status, 200);
    assert.equal(catalog.headers.get("Cache-Control"), "private, no-store");
    const data = await catalog.json();
    assert.equal(data.delivery, id);
    assert.deepEqual(data.exposures, []);
    assert.doesNotMatch(JSON.stringify(data), /Synthetic|geonb|LowPS|Resolution/);
    const [item] = data.items;
    assert.deepEqual([item.id, item.year, item.date, item.native], [7, year, null, native]);
    assert.match(item.revision, /^[a-f0-9]{64}$/);
    const pin = "7." + item.revision;
    const image = await load(id, frame, pin);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("Cache-Control"), "private, no-store");
    assert.equal(image.headers.get("X-Imagery-Delivery"), id);
    assert.equal(image.headers.get("X-Imagery-Pins"), pin);
    assert.equal(image.headers.get("Content-Type"), "image/tiff");
    assert.equal(calls.length, 3);
    for (const [i, { url, options }] of calls.entries()) {
      assert.equal(url.origin + url.pathname, service + (i === 2 ? "exportImage" : "query"));
      assert.equal(options.redirect, "manual");
      assert.equal(options.cache, "no-store");
      if (i === 2) continue;
      const query = url.searchParams;
      assert.equal(query.get("where"), "Category=1" + (i ? " AND OBJECTID IN (7)" : ""));
      assert.equal(query.get("outFields"), Object.keys(attributes).join(","));
      assert.equal(query.get("inSR"), String(epsg));
      assert.equal(query.get("outSR"), String(epsg));
    }
    const crop = calls[2].url.searchParams;
    assert.equal(crop.get("bbox"), [w, s, e, n].join(","));
    assert.equal(crop.get("bboxSR"), String(epsg));
    assert.equal(crop.get("imageSR"), String(epsg));
    assert.equal(crop.get("size"), "500,500");
    assert.equal(crop.get("bandIds"), "0,1,2");
    assert.equal(crop.get("pixelType"), "U8");
    assert.deepEqual(JSON.parse(crop.get("mosaicRule")), {
      mosaicMethod: "esriMosaicLockRaster",
      lockRasterIds: [7],
      mosaicOperation: "MT_FIRST",
    });

    row.attributes = { ...attributes, Name: "Changed" };
    assert.equal((await load(id, frame, pin)).status, 409);
    for (const delta of [
      { Name: " " },
      { Name: "Overview" },
      { Name: "a".repeat(201) },
      { Category: 2 },
      ...(legacy
        ? [
            { Year: year + 1 },
            { Year: String(year) },
            { Resolution: 0.0750001 },
            { Resolution: null, LowPS: native },
          ]
        : [{ LowPS: native * 2 }, { LowPS: null, Resolution: native }]),
    ]) {
      row.attributes = { ...attributes, ...delta };
      assert.equal((await load(id, frame, pin)).status, 502);
    }
    assert.ok(calls.slice(3).every(({ url }) => url.pathname.endsWith("/query")));
  });

  test(id + " rejects unauthorized, out-of-region and oversampled windows before transport", async (t) => {
    const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 502 }));
    for (const pin of [undefined, "7." + "f".repeat(64)]) {
      assert.equal((await load(id, frame, pin, {})).status, 401);
      assert.equal((await load(id, { ...frame, epsg: 32617 }, pin)).status, 400);
      assert.equal((await load(id, { ...frame, east: x - 20 }, pin)).status, 400);
    }
    assert.equal(upstream.mock.callCount(), 0);
  });
}

test("unreviewed GeoNB editions have no Worker path", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 502 }));
  assert.equal((await load("nb-2024", {})).status, 410);
  assert.equal(upstream.mock.callCount(), 0);
});
