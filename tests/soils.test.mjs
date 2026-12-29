import { strict as assert } from "node:assert";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import { handleSoils } from "../worker/soils.ts";
import { loadSoils } from "../landscape/soils.ts";
import { riverSource, riverWindows } from "../shared/providers/soils-river.ts";
import { area, contains } from "../landscape/model.ts";

const root = "https://planner.example";
const field = "-80.01,36,-80,36.01";
function request(service = "ssurgo", box = field) {
  return new Request(root + "/api/soils/" + service + "?bbox=" + box);
}
function frame(lon = -80.01, lat = 36.01) {
  return {
    left: 0,
    top: 0,
    width: 1000,
    height: 1000,
    boundary: [
      [0, 0],
      [1000, 0],
      [1000, 1000],
      [0, 1000],
    ],
    toGeo: (x, y) => [lon + x / 100000, lat - y / 100000],
    toLocal: (x, y) => [(x - lon) * 100000, (lat - y) * 100000],
  };
}
const unitHeader = [
  "mukey",
  "musym",
  "muname",
  "areasymbol",
  "saversion",
  "saverest",
  "hydgrpdcd",
  "drclassdcd",
  "flodfreqdcd",
  "wtdepannmin",
  "cokey",
  "compname",
  "comppct_r",
  "rescm",
];
const unit = [
  "101",
  "CoA",
  "Codorus loam",
  "NC067",
  "28",
  "8/28/2026 2:45:51 PM",
  "B/D",
  "Somewhat poorly drained",
  "Frequent",
  "38",
  "201",
  "Codorus",
  "85",
  null,
];
const multi =
  "MULTIPOLYGON (((-80.02 36, -80.004 36, -80.004 36.02, -80.02 36.02, -80.02 36), " +
  "(-80.009 36.006, -80.008 36.006, -80.008 36.008, -80.009 36.008, -80.009 36.006)), " +
  "((-80.002 36, -80 36, -80 36.01, -80.002 36.01, -80.002 36)))";
function sda({ interrupt = false, geometry = multi, fields = unit } = {}) {
  return async (url, opts) => {
    assert.equal(url, "https://sdmdataaccess.nrcs.usda.gov/tabular/post.rest");
    assert.equal(opts.method, "POST");
    const sql = JSON.parse(opts.body).query;
    if (sql.includes("FROM mapunit")) {
      assert.match(sql, /TOP 161 /);
      assert.match(sql, /ORDER BY comppct_r DESC,cokey/);
      return Response.json({ Table: [unitHeader, fields] });
    }
    if (sql.includes("FROM component c")) {
      assert.match(sql, /c.mukey IN \(101\)/);
      return Response.json({
        Table: [
          ["mukey", "cokey", "compname", "comppct_r", "water_l", "water_r", "water_h"],
          ["101", "201", "Codorus", "85", "15", "38", "61"],
        ],
      });
    }
    if (sql.includes("FROM chorizon")) {
      if (interrupt) return new Response("service unavailable", { status: 503 });
      assert.match(sql, /h.cokey IN \(201\)/);
      return Response.json({
        Table: [
          ["cokey", "hzdept_r", "hzdepb_r", "ksat_r", "texdesc"],
          ["201", "0", "25", "0", "Loam"],
          ["201", "25", "35", null, null],
          ["201", "35", "50", "12.5", "Clay"],
          ["201", "", null, "20", "Bad depth"],
        ],
      });
    }
    assert.match(sql, /p.mukey IN \(101\)/);
    assert.match(sql, /STIntersection/);
    return Response.json({
      Table: [
        ["mukey", "wkt"],
        ["101", geometry],
      ],
    });
  };
}
test("survey endpoint rejects unbounded locations and unsupported request shapes before upstream access", async () => {
  let calls = 0;
  const unexpected = async () => {
    calls++;
    throw new Error();
  };
  for (const bbox of [
    field + "&url=remote",
    field + "&bbox=" + field,
    "-80,36,-79.5,37",
    "-80,36,-80,36.1",
    "-80,36,-80.01,36.01",
    "NaN,36,-80,36.01",
    "0,0,.01,.01",
    "-80,36,1+1,36",
    "-80,36,-79.99,36.000000001",
  ]) {
    assert.equal((await handleSoils(request("ssurgo", bbox), unexpected)).status, 400, bbox);
  }
  assert.equal((await handleSoils(request("other"), unexpected)).status, 404);
  assert.equal((await handleSoils(new Request(request(), { method: "POST" }), unexpected)).status, 405);
  assert.equal(calls, 0);
});
test("Worker uses supported redirect handling and identifies itself to NFHL", async () => {
  for (const service of ["ssurgo", "fema"]) {
    const calls = [];
    const result = await handleSoils(request(service), async (_url, opts) => {
      calls.push(opts);
      return Response.redirect("https://example.org/unexpected", 302);
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].redirect, "manual");
    if (service === "fema")
      assert.match(new Headers(calls[0].headers).get("user-agent"), /LandformPlanner/);
    assert.equal(result.status, 502);
    assert.equal(result.headers.get("cache-control"), "no-store");
  }
});
test("USDA representative horizons preserve zero separately from missing observations, holes and multipolygons", async () => {
  const r = await handleSoils(request(), sda());
  assert.equal(r.status, 200);
  const { units, surveys } = await r.json(),
    u = units[0];
  assert.deepEqual(surveys, ["NC067 v28 8/28/2026"]);
  assert.equal(u.polygons.length, 2);
  assert.equal(u.polygons[0].length, 2);
  assert.equal(u.hsg, "B/D");
  assert.equal(u.component, "Codorus");
  assert.equal(u.share, 85);
  assert.equal(u.restrictionCm, null);
  assert.equal(u.waterTableCm, 38);
  assert.deepEqual(
    u.horizons.map((h) => h.ksat),
    [0, null, 12.5],
  );
  assert.match(r.headers.get("cache-control"), /max-age/);
});
test("SDA horizon outage still returns the map with a non-cacheable partial profile", async () => {
  const r = await handleSoils(request(), sda({ interrupt: true }));
  const data = await r.json();
  assert.equal(data.profilesUnavailable, true);
  assert.equal(data.units[0].drainage, "Somewhat poorly drained");
  assert.deepEqual(data.units[0].horizons, []);
  assert.equal(r.headers.get("cache-control"), "no-store");
});
test("survey fails closed on unexpected IDs, invalid geometry, excessive rows or response bytes", async () => {
  const badId = sda({ fields: ["not-an-id", ...unit.slice(1)] });
  const incomplete = sda({ geometry: "POLYGON ((1 2, 2 3))" });
  for (const provider of [badId, incomplete])
    assert.equal((await handleSoils(request(), provider)).status, 502);
  for (const provider of [
    async () => Response.json({ Table: [unitHeader, ...Array(161).fill(unit)] }),
    async () => new Response(" ".repeat(2 * 1024 * 1024 + 1)),
    async () => new Response("x", { headers: { "Content-Length": "5000000" } }),
  ]) {
    assert.equal((await handleSoils(request(), provider)).status, 413);
  }
});
const floodPolygon = [
  [
    [-80.01, 36],
    [-80.005, 36],
    [-80.005, 36.01],
    [-80.01, 36.01],
    [-80.01, 36],
  ],
];
const hazard = {
  geometry: { type: "Polygon", coordinates: floodPolygon },
  properties: { FLD_ZONE: "AE", ZONE_SUBTY: "FLOODWAY", SFHA_TF: "T" },
};
test("FEMA calls select special hazards plus 0.2% annual-chance polygons and reject truncated data", async () => {
  const r = await handleSoils(request("fema"), async (url) => {
    const u = new URL(url);
    assert.equal(u.origin, "https://hazards.fema.gov");
    assert.equal(u.searchParams.get("geometry"), field);
    assert.match(u.searchParams.get("where"), /SFHA_TF='T'.*0.2 PCT/);
    return Response.json({ type: "FeatureCollection", features: [hazard] });
  });
  assert.deepEqual(await r.json(), [{ zone: "AE", detail: "FLOODWAY", polygons: [floodPolygon] }]);
  for (const flag of [{ exceededTransferLimit: true }, { properties: { exceededTransferLimit: true } }]) {
    const tooMany = await handleSoils(request("fema"), async () =>
      Response.json({ features: [hazard], ...flag }),
    );
    assert.equal(tooMany.status, 413);
  }
});
test("client projects and clips soil and flood geometry to the drawn outline", async (t) => {
  const f = frame();
  f.boundary[2] = [1000, 700];
  t.mock.method(globalThis, "fetch", (url, opts) =>
    handleSoils(
      new Request(root + url, opts),
      url.includes("/fema") ? async () => Response.json({ features: [hazard] }) : sda(),
    ),
  );
  const d = await loadSoils(f, new AbortController().signal);
  assert.equal(d.units.length, 2);
  assert.equal(d.zones.length, 1);
  assert.ok(Math.abs(area(d.zones[0].rings[0]) - 462500) < 0.01);
  assert.equal(contains([150, 300], d.units[0].rings), false);
  assert.equal(contains([150, 400], d.units[0].rings), true);
  assert.equal(contains([900, 900], d.units[1].rings), false);
});
function tiff(values) {
  return writeArrayBuffer(values, {
    width: 4,
    height: 4,
    BitsPerSample: [values.BYTES_PER_ELEMENT * 8],
    SampleFormat: [1],
    SamplesPerPixel: 1,
    PhotometricInterpretation: 1,
    ModelPixelScale: [0.005, 0.005, 0],
    ModelTiepoint: [0, 0, 0, 10, 51, 0],
    GTRasterTypeGeoKey: 1,
    GTModelTypeGeoKey: 2,
    GeographicTypeGeoKey: 4326,
  });
}
test("outside the US the 250 m fallback reports regional groups and texture, never local infiltration", async (t) => {
  const f = frame(10, 51);
  const sites = new Set();
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url.startsWith("/api/soils/river/")) return new Response(null, { status: 404 });
    const u = new URL(url);
    sites.add(u.hostname);
    if (u.hostname === "maps.isric.org") {
      const id = u.searchParams.get("COVERAGEID");
      const v = id.startsWith("sand") ? 0 : id.includes("30-60cm") ? 337 : 182;
      return new Response(tiff(new Uint16Array(16).fill(v)), { headers: { "Content-Type": "image/tiff" } });
    }
    assert.match(opts.headers.Range, /^bytes=0-/);
    const bytes = tiff(new Uint8Array(16).fill(4));
    return new Response(bytes, {
      status: 206,
      headers: {
        "Content-Length": bytes.byteLength,
        "Content-Range": "bytes 0-" + (bytes.byteLength - 1) + "/" + bytes.byteLength,
      },
    });
  });
  const d = await loadSoils(f, new AbortController().signal);
  assert.deepEqual([...sites].sort(), ["data.naturalcapitalalliance.stanford.edu", "maps.isric.org"]);
  assert.ok(d.units.length > 0);
  assert.ok(
    d.units.every(
      (u) => u.hsg === "D" && u.waterTableCm === null && !u.horizons.length && u.flooding === null,
    ),
  );
  assert.match(d.context, /18.2% clay .*33.7% clay/);
  assert.doesNotMatch(d.context, /sand/);
  assert.deepEqual(d.zones, []);
});
test("a FEMA outage retains soils and explicitly reports unknown hazard coverage", async (t) => {
  t.mock.method(globalThis, "fetch", (url, opts) =>
    url.includes("/fema") || url.includes("/river/")
      ? Promise.resolve(new Response(null, { status: 503 }))
      : handleSoils(new Request(root + url, opts), sda()),
  );
  const d = await loadSoils(frame(), new AbortController().signal);
  assert.equal(d.units.length, 2);
  assert.equal(d.zones.length, 0);
  assert.match(d.notes.join(" "), /FEMA flood zones unavailable/);
});
test("a cancelled study cannot publish fallback results", async (t) => {
  const c = new AbortController();
  t.mock.method(globalThis, "fetch", async () => {
    c.abort();
    throw new Error("cancelled");
  });
  await assert.rejects(loadSoils(frame(), c.signal), { name: "AbortError" });
});

test("JRC tile addressing honors physical edges, supported IDs and bounded ranges", async () => {
  const ids = (box) => riverWindows(box).map(({ id }) => id);
  assert.deepEqual(ids([149.97, -33.6, 149.98, -33.59]), [254, 262]);
  assert.deepEqual(ids([149.98, -33.6, 150, -33.59]), [262]);
  assert.equal(riverSource(272), null);
  assert.equal(riverSource(0), null);
  const river = (path) =>
    new Request(root + "/api/soils/river/" + path, { headers: { Range: "bytes=0-19" } });
  const upstream = async (url, opts) => {
    assert.equal(
      url,
      "https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/RP100/ID262_S30_E150_RP100_depth_reclass.tif",
    );
    assert.equal(opts.headers.Range, "bytes=0-19");
    return new Response(new Uint8Array(20), {
      status: 206,
      headers: { "Content-Range": "bytes 0-19/320" },
    });
  };
  assert.equal((await handleSoils(river("262"), upstream)).status, 206);
  for (const id of ["0", "001", "272", "122?provider=http://other", "122.tif"]) {
    assert.equal((await handleSoils(river(id), upstream)).status, 404);
  }
  assert.equal((await handleSoils(new Request(river(262), { headers: {} }), upstream)).status, 416);
});
test("GloFAS preserves native-cell extents, marks modeled evidence and leaves zero and NoData unclassified", async (t) => {
  const bytes = tiff(new Uint8Array([0, 255, 0, 0, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (!url.startsWith("/api/soils/river/")) return new Response(null, { status: 404 });
    requests.push(url);
    return handleSoils(
      new Request(root + url, opts),
      async () =>
        new Response(bytes, {
          status: 206,
          headers: { "Content-Range": "bytes 0-" + (bytes.byteLength - 1) + "/" + bytes.byteLength },
        }),
    );
  });
  const d = await loadSoils(frame(10, 51), new AbortController().signal);
  assert.deepEqual(requests, ["/api/soils/river/121"]);
  assert.equal(d.units.length, 0);
  assert.equal(d.zones.length, 1);
  assert.equal(d.zones[0].zone, "Modeled river flood");
  assert.match(d.zones[0].detail, /GloFAS/);
  assert.ok(Math.abs(area(d.zones[0].rings[0]) - 500000) < 0.01);
  assert.match(d.notes.join(" "), /local flood maps/);
});
test("large U.S. study regions avoid fine-scale requests and explain unavailable layers", async (t) => {
  const f = frame();
  f.toGeo = (x, y) => [-80.01 + x / 1000, 36.01 - y / 1000];
  const local = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.startsWith("/api/soils/")) local.push(url);
    return new Response(null, { status: 503 });
  });
  const d = await loadSoils(f, new AbortController().signal);
  assert.deepEqual(local, []);
  assert.match(d.notes.join(" "), /smaller field/);
  assert.deepEqual(d.zones, []);
  assert.deepEqual(d.units, []);
  assert.equal(d.context, undefined);
});
