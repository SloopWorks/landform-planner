import assert from "node:assert/strict";
import test from "node:test";
import { sourceFor } from "../shared/sources/atlas.ts";
import { handleAtlasCrops } from "../worker/atlas-crops.ts";
import { handleAtlasClimate } from "../worker/atlas-climate.ts";
import { handleAtlasVectors } from "../worker/atlas-vectors.ts";

const host = "https://planner.example/api/atlas/";
const bbox = "bbox=-80,35,-79.999,35.001";
const cell = { lat: 35, lon: -80 };
const annual = "crops/nlcd/2025?" + bbox;
const weather = "climate/gridmet?lat=35&lon=-80&format=series-v1";
const basin = "vectors/hydrobasins?" + bbox;
const req = (path, signal) => new Request(host + path, { signal });
const features = (...properties) =>
  Response.json({
    type: "FeatureCollection",
    features: properties.map((p) => ({ type: "Feature", properties: p })),
  });
const primary = () => features({ FID: 1, HYBAS_ID: 123, PFAF_ID: 77, NEXT_DOWN: 0, SUB_AREA: 10 });
const supplement = () => features({ OBJECTID: 7, HUC12: "010101010101", NAME: "Sample" });
const raster = () =>
  new Response(Uint8Array.of(73, 73, 42, 0), { headers: { "Content-Type": "image/tiff" } });
const days = () =>
  Array.from({ length: 365 }, (_, i) => `[${i}][0], ${i === 90 ? 32767 : i === 0 ? 0 : 254}`);

test("an upstream cooldown survives crops, vectors and climate without carrying the provider body", async () => {
  const time = new Date(Date.now() + 60000).toUTCString();
  for (const [handler, path] of [
    [handleAtlasCrops, annual],
    [handleAtlasClimate, weather],
    [handleAtlasVectors, "vectors/nwi?" + bbox],
  ]) {
    for (const token of ["60", time, "private info"]) {
      let count = 0;
      const response = await handler(req(path), async () => {
        count++;
        return new Response("private info", { status: 429, headers: { "Retry-After": token } });
      });
      assert.equal(response.status, 429);
      assert.equal(count, 1);
      assert.equal(response.headers.get("Retry-After"), token === "private info" ? null : token);
      assert.match(response.headers.get("Cache-Control"), /no-store/);
      assert.doesNotMatch(await response.text(), /private info/);
    }
  }
});

test("NLCD checks a catalog item separately and locks the single image to that item", async () => {
  const calls = [];
  const response = await handleAtlasCrops(req(annual), async (address) => {
    const url = new URL(address);
    calls.push(url);
    if (url.pathname.endsWith("/query"))
      return Response.json({ features: [{ attributes: { OBJECTID: 82, Year: 2025, Version: "1.2" } }] });
    return raster();
  });
  assert.equal(response.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].origin, calls[1].origin);
  assert.equal(calls[0].searchParams.get("returnGeometry"), "false");
  assert.equal(calls[0].searchParams.has("bbox"), false);
  const rule = JSON.parse(calls[1].searchParams.get("mosaicRule"));
  assert.equal(rule.mosaicMethod, "esriMosaicLockRaster");
  assert.deepEqual(rule.lockRasterIds, [82]);
  assert.equal(response.headers.get("Content-Type"), "image/tiff");
  const { readAnnualProof } = await import("../shared/evidence/annual.ts");
  assert.deepEqual(readAnnualProof(response.headers, 2025), { year: 2025, item: 82, release: "1.2" });
  assert.throws(() => readAnnualProof(response.headers, 2024));
  assert.throws(() => readAnnualProof(new Headers({ "X-Landform-Annual-Item": "82" }), 2025));
});

test("a conflicting NLCD year prevents the image request, and missing item identity never certifies a year", async () => {
  const run = async (attrs) => {
    let rasters = 0;
    const response = await handleAtlasCrops(req(annual), async (address) => {
      if (new URL(address).pathname.endsWith("/query"))
        return Response.json({ features: attrs.map((attributes) => ({ attributes })) });
      rasters++;
      return raster();
    });
    return { rasters, response };
  };
  for (const attrs of [
    [{ OBJECTID: 4, Year: 2024 }],
    [
      { OBJECTID: 33, Year: 2025 },
      { OBJECTID: 31, Year: 2022 },
    ],
  ]) {
    const { rasters, response } = await run(attrs);
    assert.equal(rasters, 0);
    assert.equal(response.status, 502);
  }
  const { response } = await run([]);
  assert.equal(response.status, 200);
  const { readAnnualProof } = await import("../shared/evidence/annual.ts");
  assert.equal(readAnnualProof(response.headers, 2025), undefined);
});

test("gridMET retains exact monthly quantities and valid day counts before legacy display rounding", async () => {
  const response = await handleAtlasClimate(req(weather), async () => new Response(days().join("\n")));
  assert.equal(response.status, 200);
  const raw = await response.json();
  assert.equal(raw.unit, "mm");
  assert.equal(raw.quantity, "precipitationDepth");
  assert.equal(raw.period, "2025");
  assert.deepEqual(raw.months[0], { sum: 762, dailyMax: 25.4, validDays: 31 });
  assert.deepEqual(raw.months[3], { sum: null, dailyMax: null, validDays: 29 });
  const { parseClimate } = await import("../shared/evidence/climate.ts");
  const result = parseClimate("gridmet", raw, cell);
  assert.deepEqual(result.weather, raw);
  assert.deepEqual(result.series[0].values.slice(0, 4), [30, 28, 31, null]);
  assert.throws(() => parseClimate("gridmet", raw, { ...cell, lon: -90 }));
  assert.throws(() => parseClimate("gridmet", { id: "gridmet", credit: "X" }, cell));
  assert.throws(() => parseClimate("gridmet", { ...raw, unit: "mm/h" }, cell));
  assert.throws(() => parseClimate("gridmet", { ...raw, period: "2024" }, cell));
  raw.months[3].sum = 0;
  assert.throws(() => parseClimate("gridmet", raw, cell));
  assert.throws(() => parseClimate("atlas14", { id: "atlas14", credit: "X" }, cell));
});

test("gridMET refuses reordered or incomplete arrays and unexpected request fields", async () => {
  let calls = 0;
  for (const path of [weather + "&lat=35", weather + "&url=x", weather.replace("gridmet", "prism")])
    assert.equal(
      (
        await handleAtlasClimate(req(path), async () => {
          calls++;
          return new Response("");
        })
      ).status,
      400,
    );
  assert.equal(calls, 0);
  const rows = days();
  rows[24] = rows[25];
  for (const data of [rows, rows.slice(1), [...days(), "[365][0], 0"]]) {
    const result = await handleAtlasClimate(req(weather), async () => new Response(data.join("\n")));
    assert.equal(result.status, 502);
  }
});

test("optional WBD expiry preserves the primary while caller cancellation stops the whole request", async (t) => {
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms) => timeout(ms < 14000 ? 10 : 100));
  const upstream = async (url, { signal }) => {
    if (!url.includes("/wbd/")) return primary();
    await new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    );
  };
  const guard = setTimeout(() => {}, 500);
  try {
    const response = await handleAtlasVectors(req(basin), upstream);
    assert.equal(response.status, 200);
    const raw = await response.json();
    assert.equal(raw.records[0].fields.hybas_id, 123);
    assert.equal(raw.wbd.state, "failed");
    assert.equal(raw.wbd.reason, "timeout");
    const c = new AbortController();
    const job = handleAtlasVectors(req(basin, c.signal), upstream);
    c.abort();
    assert.notEqual((await job).status, 200);
  } finally {
    clearTimeout(guard);
  }
});

test("WBD-only recovery validates each part and preserves the original basin", async () => {
  const fetcher = async (url) => (url.includes("/wbd/") ? new Response(null, { status: 503 }) : primary());
  const initial = await (await handleAtlasVectors(req(basin), fetcher)).json();
  assert.equal(initial.wbd.state, "failed");
  const { parseBasin } = await import("../shared/evidence/basin.ts");
  const previous = parseBasin(initial);
  const calls = [];
  const retry = await (
    await handleAtlasVectors(req(basin + "&part=wbd"), async (url) => {
      calls.push(url);
      return supplement();
    })
  ).json();
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\/wbd\//);
  const merged = parseBasin(retry, previous);
  assert.deepEqual(merged.records, previous.records);
  assert.equal(merged.wbd.state, "ready");
  assert.equal(merged.subwatersheds[0].huc12, "010101010101");
  assert.equal(previous.subwatersheds, undefined);
  assert.throws(() => parseBasin(retry));
  assert.throws(() => parseBasin(initial, previous));
  assert.throws(() => parseBasin({ ...initial, records: [{ fields: { fid: 3 } }] }));
  let dispatched = 0;
  for (const path of [
    basin + "&part=other",
    basin + "&part=wbd&part=wbd",
    basin.replace("hydrobasins", "nwi") + "&part=wbd",
    "vectors/hydrobasins?bbox=150,-34,150.001,-33.999&part=wbd",
  ]) {
    const result = await handleAtlasVectors(req(path), async () => {
      dispatched++;
      return supplement();
    });
    assert.equal(result.status, 400);
  }
  assert.equal(dispatched, 0);
});

test("WBD empty, invalid, unavailable and throttled are distinguishable", async () => {
  for (const [run, state, reason] of [
    [() => features(), "empty"],
    [() => features({ OBJECTID: 1, HUC12: "bad" }), "failed", "invalid"],
    [() => new Response(null, { status: 503 }), "failed", "unavailable"],
    [() => new Response(null, { status: 429, headers: { "Retry-After": "30" } }), "failed", "throttled"],
  ]) {
    const result = await handleAtlasVectors(req(basin), async (url) =>
      url.includes("/wbd/") ? run() : primary(),
    );
    assert.equal(result.status, 200);
    const body = await result.json();
    assert.equal(body.wbd.state, state);
    assert.equal(body.wbd.reason, reason);
    assert.equal(body.records.length, 1);
    if (reason === "throttled") assert.ok(body.wbd.retryAt > Date.now());
  }
});

test("NLCD includes the publisher's release and declines an item labeled with a different year", async () => {
  const call = (Version) =>
    handleAtlasCrops(req(annual), async (url) =>
      url.includes("/query?")
        ? Response.json({ features: [{ attributes: { OBJECTID: 41, Year: 2025, Version } }] })
        : raster(),
    );
  assert.equal(
    (await call("Annual NLCD Collection 1.2: 2025")).headers.get("X-Landform-Annual-Release"),
    "Annual NLCD Collection 1.2: 2025",
  );
  assert.equal((await call("Annual NLCD Collection 1.1: 2024")).status, 502);
});

test("gridMET packed domain preserves largest valid source value and rejects out-of-range codes", async () => {
  const run = (raw) =>
    handleAtlasClimate(req(weather), async () => {
      const data = days();
      data[0] = "[0][0], " + raw;
      return new Response(data.join("\n"));
    });
  const last = await run(32766);
  assert.equal(last.status, 200);
  assert.equal((await last.json()).months[0].dailyMax, 3276.6);
  assert.equal((await run(32768)).status, 502);
});

test("client rejects invalid units, switched statistics and missing source dates", async () => {
  const { parseClimate } = await import("../shared/evidence/climate.ts");
  const r = await handleAtlasClimate(req("climate/prism?lat=35&lon=-80"), async () =>
    Response.json({
      result: { data: { ppt: Array(12).fill(1), tmean: Array(12).fill(70) }, annual_normals: { ppt: 11 } },
    }),
  );
  const raw = await r.json();
  assert.equal(parseClimate("prism", raw, cell).series[1].unit, "°F");
  assert.throws(() => parseClimate("prism", { ...raw, date: "" }, cell));
  raw.series[0].unit = "mm";
  assert.throws(() => parseClimate("prism", raw, cell));
  raw.series[0].unit = "in";
  raw.series[0].label = "Daily maximum";
  assert.throws(() => parseClimate("prism", raw, cell));
});

test("if the enclosing budget expires after the basin arrives the optional request cannot erase it", async (t) => {
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms) => timeout(ms === 14000 ? 15 : ms));
  const guard = setTimeout(() => {}, 500);
  try {
    const response = await handleAtlasVectors(req(basin), async (url, { signal }) => {
      if (!url.includes("/wbd/")) return primary();
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      );
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.records[0].fields.hybas_id, 123);
    assert.equal(data.wbd.reason, "timeout");
  } finally {
    clearTimeout(guard);
  }
});

test("a disabled, changed or out-of-region WBD registration never receives the primary footprint", async () => {
  for (const registration of [
    undefined,
    { enabled: false },
    { family: "crops" },
    { route: "replacement" },
    { region: [-80, 35, -79.9995, 35.001] },
    { region: [-80, 35, -79.999, 35.0005] },
  ]) {
    const lookup = (id) =>
      id === "wbd" ? registration && { ...sourceFor(id), ...registration } : sourceFor(id);
    const calls = [];
    const provider = async (address) => {
      calls.push(address);
      return address.includes("/wbd/") ? supplement() : primary();
    };
    const result = await (await handleAtlasVectors(req(basin), provider, lookup)).json();
    assert.equal(result.records.length, 1);
    assert.equal(result.wbd.state, "failed");
    const retry = await (await handleAtlasVectors(req(basin + "&part=wbd"), provider, lookup)).json();
    assert.equal(retry.wbd.state, "failed");
    assert.equal(calls.length, 1);
    assert.doesNotMatch(calls[0], /\/wbd\//);
  }
});
