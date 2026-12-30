import test from "node:test";
import assert from "node:assert/strict";
import { handleFieldData } from "../worker/field-data.mjs";
import { handleGlobalMedia } from "../worker/global-media.mjs";
import { usgsImagery, usgsElevation } from "../worker/usgs.mjs";
import worker from "../worker/index.mjs";
import { defineSources, sourceFor } from "../shared/sources/atlas.ts";
import { handleRemote, registerProviders } from "../worker/providers/remote.ts";

const base = "http://127.0.0.1/api/remote/";
const req = (path, headers, signal) => new Request(base + path, { headers, signal });
const range = { Range: "bytes=0-65535" };
const soil = "soilgrids?lon=12.345678&lat=-22&property=sand&depth=5-15cm&statistic=Q0.05";
const earth = "earth?bbox=179.5,-34,180,-33.5";
const swiss = "swiss?bbox=7.124,46.123,7.125,46.124";
const canada = "canada?lon=-110&lat=56.8";
const ofm = "planet?version=20260901_020000_pt&x=8191&y=0";
const tile = "swiss-tile?id=swissalti3d_2023_2600-1200";
const bytes = Uint8Array.of(73, 73, 42, 0);
const partial = () =>
  new Response(bytes, {
    status: 206,
    headers: { "content-range": "bytes 0-3/4", "content-length": "4", "set-cookie": "synthetic" },
  });
const catalog = () => Response.json({ features: [] });

test("hosted access and rate checks precede remote providers, with no cross-origin or private upstream headers", async (t) => {
  let calls = 0,
    quota = 0;
  t.mock.method(globalThis, "fetch", async (address, init) => {
    calls++;
    assert.equal(new URL(address).hostname, "earth-search.aws.element84.com");
    const headers = new Headers(init.headers);
    for (const h of ["Cookie", "Authorization", "Referer", "X-Landform-Profile", "Origin"])
      assert.equal(headers.has(h), false);
    assert.equal(init.redirect, "manual");
    return catalog();
  });
  const env = {
    RASTER_RATE: {
      limit() {
        quota++;
        return { success: quota === 1 };
      },
    },
  };
  for (const route of [earth, swiss, canada, soil, "planet", ofm, tile, "gem?lat=-34&lon=150", "hihydro"]) {
    assert.equal((await worker.fetch(req(route), env)).status, 401);
  }
  const local = { ...env, LOCAL_TERRAIN: "1" };
  assert.equal((await worker.fetch(req(earth, { Origin: "https://outside.example" }), local)).status, 403);
  assert.equal((await worker.fetch(new Request(base + earth, { method: "POST" }), local)).status, 405);
  assert.equal(quota, 0);
  const response = await worker.fetch(
    req(earth, {
      Cookie: "private=example",
      Authorization: "Bearer fixture",
      Referer: "https://private.example",
    }),
    local,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(response.headers.get("Cross-Origin-Resource-Policy"), "same-origin");
  assert.equal((await worker.fetch(req(earth), local)).status, 429);
  assert.equal(calls, 1);
});

test("catalogs use fixed collections and limits with one approved point or area per lookup", async () => {
  for (const [path, host, collection, limit] of [
    [earth, "earth-search.aws.element84.com", "sentinel-2-l2a", "12"],
    [canada, "datacube.services.geo.ca", "hrdem-lidar", "8"],
    [swiss, "data.geo.admin.ch", "ch.swisstopo.swissalti3d", "100"],
  ]) {
    let target;
    const response = await handleRemote(req(path), async (address, init) => {
      target = new URL(address);
      assert.equal(init.redirect, "manual");
      assert.ok(init.signal);
      return catalog();
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).features, []);
    assert.equal(target.origin, "https://" + host);
    assert.equal(target.searchParams.get("collections"), collection);
    assert.equal(target.searchParams.get("limit"), limit);
    if (path === canada)
      assert.deepEqual(JSON.parse(target.searchParams.get("intersects")), {
        type: "Point",
        coordinates: [-110, 56.8],
      });
    else assert.equal(target.searchParams.get("bbox"), path.split("=")[1]);
    if (path === earth)
      assert.match(target.searchParams.get("datetime"), /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\dZ\/\.\.$/);
  }
});

test("raw external destinations, unapproved fallback and surplus precision cause zero calls", async () => {
  let calls = 0;
  const provider = async () => {
    calls++;
    return catalog();
  };
  for (const path of [
    "https://example.org",
    "earth?url=https://example.org",
    earth + "&bbox=1,2,3,4",
    earth + "&limit=500",
    "earth?bbox=0,-1,10,1",
    "earth?bbox=10,1,9,2",
    "earth?bbox=-181,0,-180,1",
    "earth?bbox=0,0,1.0000001,1",
    "swiss?bbox=-110,36,-109.9,36.1",
    "canada?lon=7&lat=47",
    "canada?lon=-110&lat=53.0000001",
    "canada?lon=-110&lat=NaN",
    soil + "&lat=0",
    soil.replace("sand", "foo"),
    soil.replace("5-15cm", "5-20cm"),
    soil.replace("Q0.05", "Q0.42"),
    "planet?version=..&x=1&y=0",
    ofm.replace("8191", "16384"),
    "planet?version=abc",
    "planet?x=1&x=2&x=3",
    "unknown",
    "hihydro?key=x",
    "constructor",
    "gem?lat=0.5&lon=2",
    "gem?lat=-61&lon=20",
    "gem?lon=180&lat=84",
    tile + "&version=x",
    tile.replace("2600", "4000"),
    tile + "%2fmore",
  ]) {
    const result = await handleRemote(req(path), provider);
    assert.ok([400, 404].includes(result.status), path + " " + result.status);
  }
  for (const path of [earth, canada, swiss, soil, ofm, "planet", tile, "hihydro", "gem?lat=50&lon=0"]) {
    assert.equal((await handleRemote(req(path, range), provider, new Set())).status, 403);
  }
  assert.equal(calls, 0);
});

test("bounded range reads use exact published keys and retain byte coordinates", async () => {
  const prefix = "https://data.geo.admin.ch/ch.swisstopo.swissalti3d/swissalti3d_2023_2600-1200";
  for (const [path, expected] of [
    [tile, prefix + "/swissalti3d_2023_2600-1200_2_2056_5728.tif"],
    [
      "gem?lat=-34&lon=150",
      "https://storage.googleapis.com/storage/v1/b/climate-and-sustainability/o/" +
        encodeURIComponent("gem-15_v1.1.0/m40_p150/w150sm34/dtm/zall/mosaic.tif") +
        "?alt=media",
    ],
    [
      "hihydro",
      "https://data.naturalcapitalalliance.stanford.edu/download/global/HiHydroSoilv2/HiHydroSoilV2_Soil_Groups_250m_reclassified.tif",
    ],
  ]) {
    let target;
    const response = await handleRemote(req(path, range), async (address, init) => {
      assert.equal(init.redirect, "manual");
      target = String(address);
      assert.deepEqual([...new Headers(init.headers)], [["range", "bytes=0-65535"]]);
      return partial();
    });
    assert.equal(target, expected);
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("Content-Type"), "image/tiff");
    assert.equal(response.headers.get("Content-Range"), "bytes 0-3/4");
    assert.equal(response.headers.get("Content-Length"), "4");
    assert.equal(response.headers.has("set-cookie"), false);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
  }
  let calls = 0;
  for (const value of ["", "bytes=-1", "bytes=0-1,2-3", "bytes=9-0", "bytes=0-25165824"]) {
    const response = await handleRemote(req("hihydro", { Range: value }), async () => {
      calls++;
      return partial();
    });
    assert.equal(response.status, 416);
  }
  assert.equal(calls, 0);
  for (const content of ["bytes 1-4/5", "bytes 0-4/5", "bytes 0-1/2", "bytes 5-1/2"]) {
    const response = await handleRemote(
      req(tile, range),
      async () => new Response(bytes, { status: 206, headers: { "Content-Range": content } }),
    );
    assert.equal(response.status, 502);
  }
  assert.equal(
    (await handleRemote(req(tile, range), async () => new Response(null, { status: 404 }))).status,
    404,
  );
});

test("one bounded soil coverage and fixed edition vector tiles retain the expected formats", async () => {
  const targets = [];
  const fetcher = async (address) => {
    const url = new URL(address);
    targets.push(url);
    if (url.hostname === "maps.isric.org")
      return new Response(bytes, { headers: { "Content-Type": "image/tiff" } });
    if (url.pathname === "/planet")
      return Response.json({
        tiles: ["https://tiles.openfreemap.org/planet/20260901_020000_pt/{z}/{x}/{y}.pbf"],
      });
    return new Response(Uint8Array.of(1, 2, 3), { headers: { "Content-Type": "application/x-protobuf" } });
  };
  for (const path of [soil, "planet", ofm]) {
    const r = await handleRemote(req(path), fetcher);
    assert.equal(r.status, 200);
    if (path === soil) assert.equal(r.headers.get("Content-Type"), "image/tiff");
    if (path === "planet") assert.equal((await r.json()).tiles.length, 1);
    if (path === ofm) assert.deepEqual(new Uint8Array(await r.arrayBuffer()), Uint8Array.of(1, 2, 3));
  }
  assert.equal(targets[0].origin, "https://maps.isric.org");
  const q = targets[0].searchParams;
  assert.equal(q.get("map"), "/map/sand.map");
  assert.equal(q.get("COVERAGEID"), "sand_5-15cm_Q0.05");
  assert.deepEqual(q.getAll("SUBSET"), ["Lat(-22.005600,-21.994400)", "Long(12.340078,12.351278)"]);
  assert.equal(targets[1].href, "https://tiles.openfreemap.org/planet");
  assert.equal(targets[2].href, "https://tiles.openfreemap.org/planet/20260901_020000_pt/14/8191/0.pbf");
});

test("remote failures are bounded, sanitized and preserve cooldowns", async () => {
  for (const path of [earth, soil, ofm, tile]) {
    const request = req(path, path === tile ? range : undefined);
    for (const status of [302, 429, 503]) {
      const response = await handleRemote(
        request,
        async () =>
          new Response("private upstream error", {
            status,
            headers: { "Retry-After": "31", Location: "https://irrelevant.example" },
          }),
      );
      assert.equal(response.status, status === 302 ? 502 : status);
      assert.equal(response.headers.has("Location"), false);
      assert.doesNotMatch(await response.text(), /private/);
      if (status !== 302) assert.equal(response.headers.get("Retry-After"), "31");
    }
  }
  for (const bad of [
    () => new Response("{}", { headers: { "Content-Type": "application/json" } }),
    () => Response.json({ features: Array(13).fill({}) }),
    () => new Response(new Uint8Array(3 * 1024 * 1024), { headers: { "Content-Type": "application/json" } }),
  ])
    assert.equal((await handleRemote(req(earth), bad)).status, 502);
  const c = new AbortController();
  c.abort();
  let calls = 0;
  assert.equal(
    (
      await handleRemote(req(earth, {}, c.signal), async () => {
        calls++;
        return catalog();
      })
    ).status,
    502,
  );
  assert.equal(calls, 0);
});

test("an independently installed registration can be disabled or removed without falling through to a legacy handler", async () => {
  const weather = sourceFor("gridmet");
  const fixture = { ...weather, id: "synthetic", route: "fixture", region: [0, 0, 3, 3] };
  let calls = 0;
  const adapter = {
    ...fixture,
    load: async () => {
      calls++;
      return new Response(null, { status: 204 });
    },
  };
  const weatherRequest = (family = "climate", lon = 1) =>
    new Request("https://example.test/api/atlas/" + family + "/synthetic?lat=1&lon=" + lon);
  for (const entries of [
    [],
    [{ ...fixture, enabled: false }],
    [{ ...fixture, route: "changed" }],
    [{ ...fixture, family: "crops" }],
  ]) {
    const run = registerProviders([adapter], defineSources(entries).lookup);
    assert.equal((await run(weatherRequest())).status, 404);
  }
  const run = registerProviders([adapter], defineSources([fixture]).lookup);
  assert.equal((await run(weatherRequest("vectors"))).status, 404);
  assert.equal((await run(weatherRequest("climate", 4))).status, 400);
  assert.equal(calls, 0);
  assert.equal((await run(weatherRequest())).status, 204);
  assert.equal(calls, 1);
  assert.throws(() => registerProviders([adapter, adapter]));
});

test("unknown and misplaced pilot requests never dispatch upstream", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return catalog();
  });
  for (const path of [
    "climate/nlcd?lon=-80&lat=35",
    "crops/unregistered/2025?bbox=-80,35,-79.99,35.01",
    "vectors/wbd?bbox=-80,35,-79.99,35.01",
    "climate/gridmet?lon=120&lat=35",
  ]) {
    const r = await worker.fetch(new Request("http://127.0.0.1/api/atlas/" + path), { LOCAL_TERRAIN: "1" });
    assert.ok([400, 404].includes(r.status));
  }
  assert.equal(calls, 0);
});

test("a missing year from a registered NLCD adapter stays a 404", async () => {
  const adapter = { ...sourceFor("nlcd"), load: async () => new Response(null, { status: 404 }) };
  const request = new Request("https://example.test/api/atlas/crops/nlcd/2025?bbox=-80,35,-79.99,35.01");
  assert.equal((await registerProviders([adapter])(request)).status, 404);
});

test("retired pilot IDs remain unavailable when both metadata and adapter are removed", async () => {
  const empty = registerProviders([], defineSources([]).lookup);
  assert.equal((await empty(new Request("https://example.test/api/atlas/crops/nlcd/2025"))).status, 410);
  for (const path of ["climate/nlcd", "vectors/hydrobasins", "vectors/wbd", "climate/gridmet"]) {
    assert.equal((await empty(new Request("https://example.test/api/atlas/" + path))).status, 404);
  }
});

test("remote cancellation releases an interrupted or late response body", async () => {
  for (const delayed of [true, false]) {
    const c = new AbortController();
    let cancelled = false;
    const output = await handleRemote(req(earth, {}, c.signal), async () => {
      const response = new Response(
        new ReadableStream({
          cancel() {
            cancelled = true;
          },
        }),
      );
      if (delayed) c.abort();
      else setImmediate(() => c.abort());
      return response;
    });
    assert.equal(output.status, 502);
    assert.equal(cancelled, true);
  }
});

test("raster services propagate safe cooldowns and NAIP does not hedge a throttled lookup", async () => {
  const frame = {
    epsg: 32615,
    west: 500000,
    south: 4000000,
    east: 500100,
    north: 4000100,
    columns: 100,
    rows: 100,
  };
  for (const run of [
    (fetch) => usgsImagery(frame, { fetch }),
    (fetch) => usgsElevation(frame, { fetch }),
    (fetch) =>
      handleFieldData(
        req("../reference/roads?epsg=6543&bbox=100000,20000,104000,22200&width=1024&height=563"),
        fetch,
      ),
    (fetch) => handleGlobalMedia(req("../global/copernicus/30/N01_00_E001_00", range), fetch),
  ]) {
    for (const [status, token] of [
      [429, "12"],
      [429, "private"],
      [503, "45"],
    ]) {
      let calls = 0;
      const result = await run(async (_, init) => {
        ++calls;
        assert.equal(init.redirect, "manual");
        return new Response("private", { status, headers: { "Retry-After": token } });
      });
      assert.equal(result.status, status);
      assert.equal(result.headers.get("Retry-After"), token === "private" ? null : token);
      assert.doesNotMatch(await result.text(), /private/);
      assert.equal(calls, 1);
    }
  }
  let calls = 0;
  for (const [sourceIds, status] of [[undefined, 502], [[2 ** 31 + 42], 429]]) {
    calls = 0;
    const result = await usgsImagery({ ...frame, sourceIds }, {
      fetch: async () => {
        calls++;
        return new Response("private", { status, headers: { "Retry-After": "5" } });
      },
    });
    assert.equal(calls, 1);
    assert.equal(result.status, status === 502 ? 503 : 429);
    assert.equal(result.headers.get("Retry-After"), "5");
  }
});

test("the WBD retry gate requires an independently approved footprint", async () => {
  const primary = sourceFor("hydrobasins");
  const request = req("../atlas/vectors/hydrobasins?bbox=-80,35,-79.999,35.001&part=wbd");
  let calls = 0;
  const route = registerProviders(
    [
      {
        ...primary,
        load: async () => {
          calls++;
          return new Response();
        },
      },
    ],
    defineSources([primary, { ...sourceFor("wbd"), region: [-79, 30, -70, 40] }]).lookup,
  );
  assert.equal((await route(request)).status, 404);
  assert.equal(calls, 0);
});

test("precise requests never check or populate the shared Worker cache", async (t) => {
  const previous = globalThis.caches;
  t.after(() => {
    if (previous) globalThis.caches = previous;
    else delete globalThis.caches;
  });
  let cacheOperations = 0;
  globalThis.caches = {
    default: {
      match: async () => {
        cacheOperations++;
      },
      put: async () => {
        cacheOperations++;
      },
    },
  };
  const url = "http://127.0.0.1/api/";
  const frame =
    "?west=500000&south=4000000&east=500100&north=4000100&epsg=32615&columns=100&rows=100&lat=36&lon=-93";
  const box = "?bbox=-80,35,-79.999,35.001";
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 429 }));
  for (const path of [
    "us/elevation" + frame,
    "us/imagery" + frame,
    "regional/ca?epsg=3857&bbox=1000,1000,2000,2000&width=16&height=16",
    "reference/roads?epsg=3857&bbox=1000,1000,2000,2000&width=16&height=16",
    "remote/" + earth,
    "atlas/vectors/hydrobasins" + box,
    "atlas/crops/nlcd/2025" + box,
    "atlas/climate/gridmet?lat=35&lon=-80&format=series-v1",
    "soils/fema" + box,
    "soils/ssurgo" + box,
  ]) {
    const count = fetch.mock.callCount();
    const response = await worker.fetch(new Request(url + path), { LOCAL_TERRAIN: "1" });
    assert.ok(fetch.mock.callCount() > count, path);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(cacheOperations, 0, path);
    assert.ok(
      fetch.mock.calls.slice(count).every((call) => call.arguments[1].cache === "no-store"),
      path,
    );
  }
  fetch.mock.mockImplementation(async () => Response.json({ features: [] }));
  for (let i = 0; i < 2; i++) {
    const search = new Request(url + "search", {
      method: "POST",
      body: JSON.stringify({ query: "Synthetic place" }),
    });
    const response = await worker.fetch(search, { LOCAL_TERRAIN: "1" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(cacheOperations, 0);
    assert.equal(fetch.mock.calls.at(-1).arguments[1].cache, "no-store");
  }
});

test("workerd refetches successful, precise crops and catalogs without a shared copy", async (t) => {
  const { build } = await import("esbuild");
  const { Miniflare, convertV4MiniflareOptions, Response: Upstream } = await import("miniflare");
  const entry = await build({
    entryPoints: ["worker/index.mjs"],
    external: ["node:crypto"],
    bundle: true,
    format: "esm",
    write: false,
  });
  let catalogs = 0,
    crops = 0;
  const worker = new Miniflare(
    convertV4MiniflareOptions({
      script: entry.outputFiles[0].text,
      modules: true,
      compatibilityDate: "2026-12-11",
      compatibilityFlags: ["nodejs_compat"],
      bindings: { LOCAL_TERRAIN: "1" },
      outboundService(request) {
        const url = new URL(request.url);
        if (url.hostname === "earth-search.aws.element84.com") {
          catalogs++;
          return Upstream.json({ features: [] });
        }
        if (url.hostname === "elevation.nationalmap.gov") {
          if (url.pathname.endsWith("/query"))
            return Upstream.json({
              features: [{ attributes: { OBJECTID: 7, title: "USGS 1/3 Arc Second n37w081" } }],
            });
          if (url.pathname.endsWith("/exportImage")) {
            crops++;
            return new Upstream(bytes, { headers: { "Content-Type": "image/tiff" } });
          }
        }
        throw Error("Unexpected local request");
      },
    }),
  );
  t.after(() => worker.dispose());
  for (let i = 1; i <= 2; i++) {
    for (const path of [
      base + earth,
      "http://127.0.0.1/api/us/elevation?west=500000&south=4000000&east=500100&north=4000100&epsg=32615&columns=100&rows=100&lat=36&lon=-93",
    ]) {
      const response = await worker.dispatchFetch(path);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("Cache-Control"), "private, no-store");
      await response.arrayBuffer();
    }
    assert.equal(catalogs, i);
    assert.equal(crops, i);
  }
});
