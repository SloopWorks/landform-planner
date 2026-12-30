import assert from "node:assert/strict";
import test from "node:test";
import worker from "../worker/index.mjs";

const scene = "HLS.S30.T17SNV.2024060T154021.v2.0";
const bbox = "-80,36,-79.99,36.01";
const assets = ["B04", "B8A", "B11", "B03", "Fmask"];
const pc = "https://planetarycomputer.microsoft.com/api";
const route = (id = scene, box = bbox) =>
  "http://localhost/api/atlas/crops/hls-native/" + id + "?bbox=" + box;
const execute = (url = route(), init = {}, env = { LOCAL_TERRAIN: "1" }) =>
  worker.fetch(new Request(url, init), env, {});
const tiff = () => new Response(Uint8Array.of(73, 73, 42, 0), { headers: { "Content-Type": "image/tiff" } });

function item() {
  const [w, s, e, n] = [-81.00022231, 35.14889571, -79.77983783, 36.14489841];
  return {
    type: "Feature",
    stac_version: "1.0.0",
    id: scene,
    collection: "hls2-s30",
    properties: {
      datetime: "2024-02-29T15:40:22.000Z",
      platform: "sentinel-2a",
      instruments: ["msi"],
      gsd: 30,
      "proj:epsg": 32617,
      "proj:shape": [3660, 3660],
      "proj:transform": [30, 0, 499980, 0, -30, 4000020, 0, 0, 1],
    },
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [-81.00021959, 35.15489003],
          [-79.79479625, s],
          [e, 36.13868273],
          [w, n],
          [-81.00021959, 35.15489003],
        ],
      ],
    },
    bbox: [w, s, e, n],
    links: [{ rel: "self", href: "https://ignored.invalid/item" }],
    assets: Object.fromEntries(
      assets.map((name) => [name, { href: "https://ignored.invalid/" + scene + "." + name + ".tif" }]),
    ),
  };
}

test("HLS native requests check invitation and rate, then request exactly one snapped UTM crop", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (address, init) => {
    calls.push({ address: String(address), init });
    return calls.length === 1 ? Response.json(item()) : tiff();
  });
  let charges = 0;
  const env = {
    RASTER_RATE: {
      async limit() {
        charges++;
        return { success: false };
      },
    },
  };
  assert.equal((await execute(route(), {}, env)).status, 401);
  assert.equal((await execute(route(), { headers: { Origin: "https://other.invalid" } })).status, 403);
  assert.equal(charges, 0);
  assert.equal((await execute(route(), {}, { ...env, LOCAL_TERRAIN: "1" })).status, 429);
  assert.equal(charges, 1);
  assert.equal((await execute(route(), { method: "POST" })).status, 405);
  for (const url of [
    route() + "&bbox=" + bbox,
    route(scene.replace("v2.0", "v2.1")),
    route(scene.replace("060T", "367T")),
    route(scene, "-80,36,-79,36.01"),
  ])
    assert.equal((await execute(url)).status, 400);
  assert.equal(calls.length, 0);
  const result = await execute();
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("Cache-Control"), "private, no-store");
  assert.equal(result.headers.get("Content-Type"), "image/tiff");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].address, pc + "/stac/v1/collections/hls2-s30/items/" + scene);
  const image = new URL(calls[1].address);
  assert.equal(
    image.origin + image.pathname,
    pc + "/data/v1/item/bbox/590100,3984390,591060,3985530/32x38.tif",
  );
  assert.deepEqual(image.searchParams.getAll("assets"), assets);
  for (const [key, value] of Object.entries({
    item: scene,
    collection: "hls2-s30",
    coord_crs: "EPSG:32617",
    dst_crs: "EPSG:32617",
    resampling: "nearest",
    reproject: "nearest",
    return_mask: "true",
    unscale: "false",
  }))
    assert.equal(image.searchParams.get(key), value);
  for (const { init } of calls) {
    assert.equal(init.redirect, "manual");
    assert.equal(init.cache, "no-store");
    assert.equal(init.signal, calls[0].init.signal);
    assert.equal(init.headers, undefined);
  }
  const { readHlsProof } = await import("../shared/evidence/hls-grid.ts");
  assert.deepEqual(readHlsProof(result.headers, scene, bbox), {
    scene,
    tile: "T17SNV",
    date: "2024-02-29",
    originX: 499980,
    originY: 4000020,
    epsg: 32617,
    frame: { epsg: 32617, west: 590100, south: 3984390, east: 591060, north: 3985530, columns: 32, rows: 38 },
  });
  assert.equal(readHlsProof(result.headers, scene, "-80,36,-79.999,36.001"), undefined);
  for (const [key, value] of [
    ["Scene", scene.replace("060T", "061T")],
    ["Date", "2024-03-01"],
    ["Grid", "v0"],
  ]) {
    const bad = new Headers(result.headers);
    bad.set("X-Landform-HLS-" + key, value);
    assert.equal(readHlsProof(bad, scene, bbox), undefined);
  }
});

test("a conflicting scene, footprint, grid or band prevents both crop and fallback", async (t) => {
  let feature, calls;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json(feature);
  });
  const cases = [
    (f) => (f.id = scene.replace("060T", "061T")),
    (f) => (f.collection = "hls2-l30"),
    (f) => (f.properties.platform = "landsat-9"),
    (f) => (f.properties.datetime = "2024-02-29T15:40:22+01:00"),
    (f) => (f.properties.datetime = "2024-03-01T15:40:22Z"),
    (f) => {
      f.properties.start_datetime = f.properties.datetime = "2024-02-29T15:40:22.0002Z";
      f.properties.end_datetime = "2024-02-29T15:40:22.0001Z";
    },
    (f) => (f.properties.gsd = 10),
    (f) => (f.properties.version = "2.1"),
    (f) => (f.properties["proj:epsg"] = 32717),
    (f) => (f.properties["proj:code"] = "EPSG:26917"),
    (f) => (f.properties["proj:transform"][1] = 1),
    (f) => (f.properties["proj:transform"][2] += 60),
    (f) => (f.properties["proj:transform"][8] = 2),
    (f) => (f.properties["proj:shape"][0] = 3659),
    (f) => (f.geometry.coordinates[0][0][0] = -78),
    (f) => (f.bbox = [10, 20, 11, 21]),
    (f) => (f.assets.B04.href = f.assets.B8A.href),
    (f) => delete f.assets.B11,
    (f) => (f.assets.Fmask["proj:epsg"] = 32618),
    (f) => (f.assets.B03["proj:transform"] = [30, 0, 500010, 0, -30, 4000020]),
    (f) => (f.assets.B8A["proj:shape"] = [10980, 10980]),
    (f) => (f.assets.B04["raster:bands"] = [{ scale: 1 }]),
    (f) => (f.assets.B03["raster:bands"] = [{ nodata: 0 }]),
    (f) => (f.assets.B11["raster:bands"] = [{ offset: 0.1 }]),
    (f) => (f.assets.Fmask["raster:bands"] = [{ data_type: "int16" }]),
    (f) => (f.assets.B04["eo:bands"] = [{ name: "B03" }]),
    (f) => {
      delete f.properties["proj:shape"];
      f.assets.B04["proj:epsg"] = 26917;
    },
  ];
  for (const change of cases) {
    calls = 0;
    feature = item();
    change(feature);
    const result = await execute();
    assert.equal(result.status, 502, String(change));
    assert.equal(result.headers.has("X-Landform-HLS-Reference"), false);
    assert.equal(calls, 1);
  }
});

test("S30 asset identity must match the observation before a crop or visual fallback", async (t) => {
  const feature = item();
  feature.properties.start_datetime = feature.properties.datetime;
  feature.properties.end_datetime = "2024-02-29T15:40:24Z";
  feature.properties.version = "2.0";
  feature.properties["processing:level"] = "L2";
  feature.assets.B11["processing:version"] = "A";
  Object.assign(feature.assets.B04, {
    version: "v2.0", platform: "SENTINEL-2A", instruments: ["MSI"],
    datetime: "2024-02-29T15:40:22Z", start_datetime: feature.properties.datetime,
    end_datetime: "2024-02-29T15:40:24.000Z", "sci:doi": "10.5067/HLS/HLSS30.002",
    "processing:level": "L2",
  });
  let candidate = feature;
  const upstream = t.mock.method(globalThis, "fetch", async (url) =>
    String(url).includes("/stac/") ? Response.json(candidate) : tiff(),
  );
  assert.equal((await execute()).status, 200);
  assert.equal(upstream.mock.callCount(), 2);
  for (const [band, key, conflict] of [
    ["Fmask", "datetime", "2024-03-01T15:40:22Z"],
    ["B04", "datetime", "2024-02-29T15:40:23Z"],
    ["B04", "datetime", "2024-02-29T15:40:22.00001Z"],
    ["B03", "datetime", null],
    ["B04", "version", "2.1"],
    ["B8A", "platform", "sentinel-2b"],
    ["B11", "instruments", ["oli"]],
    ["Fmask", "sci:doi", "10.5067/HLS/HLSL30.002"],
    ["B03", "start_datetime", "2024-02-28T15:40:22Z"],
    ["B04", "end_datetime", "2024-02-29T15:40:25Z"],
    ["B8A", "processing:level", "L1"],
    ["B04", "processing:version", "B"],
    ["B11", "proj:epoch", 2021],
  ]) {
    for (const missingGrid of [false, true]) {
      candidate = structuredClone(feature);
      candidate.assets[band][key] = conflict;
      if (missingGrid) delete candidate.properties["proj:transform"];
      const before = upstream.mock.callCount();
      const result = await execute();
      assert.equal(result.status, 502, band + " " + key);
      assert.equal(result.headers.has("X-Landform-HLS-Reference"), false);
      assert.equal(upstream.mock.callCount(), before + 1);
    }
  }
});

test("incompatible or unsafe processing metadata cannot trigger a crop or visual fallback", async t => {
  let candidate;
  const upstream = t.mock.method(globalThis, "fetch", async url =>
    String(url).includes("/stac/") ? Response.json(candidate) : tiff());
  for (const change of [
    f => { f.properties["processing:level"] = "L1"; },
    f => { f.assets.B11["processing:level"] = "L1C"; },
    f => { f.properties["processing:level"] = "unknown"; },
    f => { f.properties["processing:version"] = "x".repeat(33); },
    f => { f.properties["processing:version"] = "1.0\nX-Limit: 2"; },
    f => { f.assets.Fmask["processing:software"] = {}; },
    f => { f.assets.B04["processing:software"] = { MSI: "2/3" }; },
    f => { f.properties["processing:software"] = { "<MSI>": "1" }; },
    f => { f.properties["processing:software"] = { MSI: 1 }; },
    f => { f.properties["processing:software"] = Object.fromEntries(Array.from("abcdefghi", k => [k,"1"])); },
    f => {
      f.properties["processing:software"] = { MSI: "1" };
      f.assets.B03["processing:software"] = { MSI: "2" };
    },
    f => {
      f.assets.B04["processing:software"] = { MSI: "1" };
      f.assets.B8A["processing:software"] = { Other: "1" };
    },
  ]) {
    for (const missingGrid of [false, true]) {
      candidate = item();
      change(candidate);
      if (missingGrid) delete candidate.properties["proj:transform"];
      const before = upstream.mock.callCount();
      const result = await execute();
      assert.equal(result.status, 502, String(change));
      assert.equal(result.headers.has("X-Landform-HLS-Reference"), false);
      assert.equal(upstream.mock.callCount(), before + 1);
    }
  }
});

test("software fields preserve internal spaces and reject ambiguous names and versions at both ends", async t => {
  const { readHlsProof } = await import("../shared/evidence/hls-grid.ts");
  const candidate = item();
  const upstream = t.mock.method(globalThis, "fetch", async url =>
    String(url).includes("/stac/") ? Response.json(candidate) : tiff());
  const key = "X-Landform-HLS-Grid";
  candidate.properties["processing:software"] = { "Cloud  Masking": "Fmask  v4.7" };
  const { status, headers } = await execute();
  assert.equal(status, 200);
  const software = "Cloud  Masking=Fmask  v4.7";
  assert.deepEqual(readHlsProof(headers, scene, bbox)?.processing, { software });
  for (const invalid of [
    "", " leading", "trailing ", "x".repeat(33), "A/B", "A+B", "A=B", "A\tB", "A\u00a0B", "A,B",
  ]) {
    for (const [name, value] of [[invalid, "1"], ["Cloud Masking", invalid]]) {
      candidate.properties["processing:software"] = { [name]: value };
      const before = upstream.mock.callCount();
      const result = await execute();
      assert.equal(result.status, 502);
      assert.equal(result.headers.has("X-Landform-HLS-Reference"), false);
      assert.equal(upstream.mock.callCount(), before + 1);
      const altered = new Headers(headers);
      altered.set(key, headers.get(key).replace(software, name + "=" + value));
      assert.equal(readHlsProof(altered, scene, bbox), undefined);
    }
  }
});

test("processing proof binds the verified level, version, ordered software and completeness", async t => {
  const { readHlsProof } = await import("../shared/evidence/hls-grid.ts");
  const candidate = item();
  t.mock.method(globalThis, "fetch", async url =>
    String(url).includes("/stac/") ? Response.json(candidate) : tiff());
  const key = "X-Landform-HLS-Grid";
  assert.match((await execute()).headers.get(key), /^v1\//);
  candidate.properties["processing:version"] = "1.0";
  candidate.properties["processing:software"] = { MSI: "v1", Cloud: "2" };
  for (const level of ["L2", "L2A", "L2G", "L3"]) {
    candidate.properties["processing:level"] = level;
    const { headers } = await execute();
    assert.deepEqual(readHlsProof(headers, scene, bbox)?.processing, {
      level, version: "1.0", software: "Cloud=2+MSI=v1",
    });
    const grid = headers.get(key);
    assert.match(grid, /^v2\//);
    for (const bad of [
      grid.replace(/^v2/, "v1"),
      grid.replace("/" + level + "/", "/L1/"),
      grid.replace("1.0", "a".repeat(33)),
      grid.replace("Cloud=2+MSI=v1", "MSI=v1+Cloud=2"),
      grid.replace("MSI=v1", "Cloud=2"),
      grid.replace("MSI=v1", "<other>"),
      grid.replace("MSI=v1", "x".repeat(769)),
      grid.replace("/all", "/other"),
      grid.replace("/all", "/partial/"),
      grid.replace("/all", "/"),
      grid.replace("/all", "/0"),
      grid.slice(0, grid.lastIndexOf("/")),
      grid + "/extra",
      grid + ", " + grid,
    ]) {
      const altered = new Headers(headers);
      altered.set(key, bad);
      assert.equal(readHlsProof(altered, scene, bbox), undefined, bad);
    }
  }
  delete candidate.properties["processing:level"];
  candidate.assets.B11["processing:level"] = "L2";
  const result = await execute();
  assert.deepEqual(readHlsProof(result.headers, scene, bbox).processing, {
    level:"L2", version:"1.0", software:"Cloud=2+MSI=v1", partial:true,
  });
  const names = [..."abcdefgh"].map(s => s.repeat(32));
  candidate.properties["processing:version"] = "c".repeat(32);
  candidate.properties["processing:software"] = Object.fromEntries(names.map(k => [k,k]));
  const max = await execute();
  assert.equal(max.status, 200);
  assert.ok(max.headers.get(key).length <= 768);
  assert.equal(readHlsProof(max.headers, scene, bbox).processing.software, names.map(k => k+"="+k).join("+"));
});

test("HLS requires an intact footprint for the request and every snapped cell edge", async (t) => {
  const { hlsVisualFallback } = await import("../shared/evidence/hls-grid.ts");
  const ring = (w, s, e, n) => [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [w, s],
  ];
  const outer = ring(-80.01, 35.99, -79.98, 36.02);
  const hole = ring(-79.997, 36.003, -79.993, 36.007);
  const away = ring(-80.009, 35.991, -80.008, 35.992);
  const west = ring(-80.01, 35.99, -79.996, 36.02);
  const east = ring(-79.994, 35.99, -79.98, 36.02);
  const feature = item();
  const upstream = t.mock.method(globalThis, "fetch", async (url) =>
    String(url).includes("/stac/") ? Response.json(feature) : tiff(),
  );
  async function check(parts, expected, box = bbox) {
    const points = parts.flat(2);
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    feature.bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    feature.geometry = { type: "MultiPolygon", coordinates: parts };
    const before = upstream.mock.callCount();
    const result = await execute(route(feature.id, box));
    assert.equal(result.status, expected, JSON.stringify(parts));
    assert.equal(result.headers.has("X-Landform-HLS-Grid"), expected === 200);
    assert.equal(hlsVisualFallback(result), expected === 422);
    assert.equal(upstream.mock.callCount() - before, expected === 200 ? 2 : 1);
  }
  await check([[outer, hole]], 502);
  await check([[west], [east]], 502);
  await check([[outer], [outer]], 502);
  await check([[outer], [hole]], 502);
  await check([[outer, [away[0], ...away]]], 502);
  await check([[outer, away, away]], 502);
  await check([[outer, ring(-79.979, 36, -79.978, 36.001)]], 502);
  await check([[outer, [away[0], away[2], away[1], away[3], away[0]]]], 502);
  await check([[outer, [away[0], away[0], away[0], away[0]]]], 502);
  await check([[outer, away]], 200);
  await check([[away], [ring(-80.001, 35.999, -79.989, 36.011)]], 200);
  // A narrow hole is outside the original bbox but inside the snapped west edge.
  await check([[outer, ring(-80.00018, 36.005, -80.0001, 36.006)]], 422);
  await check([[ring(-80, 36, -79.99, 36.01)]], 422);

  // The north edge reaches 36.01020195° at the central meridian, although
  // both northern corners are south of 36.010199°. Keep that sliver too.
  feature.id = scene.replace("T17SNV", "T17SMV");
  for (const asset of Object.values(feature.assets)) asset.href = asset.href.replace(scene, feature.id);
  feature.properties["proj:transform"][2] = 399960;
  const crossing = "-81.03,36,-80.97,36.01";
  await check([[ring(-81.04, 35.99, -80.96, 36.0102)]], 422, crossing);
  await check([[ring(-81.04, 35.99, -80.96, 36.011)]], 200, crossing);
});

test("S30 checks STAC 1.1 band fields and inherited defaults before crop or visual fallback", async (t) => {
  const { hlsVisualFallback } = await import("../shared/evidence/hls-grid.ts");
  const feature = item();
  feature.stac_version = "1.1.0";
  feature.properties["raster:sampling"] = "area";
  feature.properties["raster:spatial_resolution"] = 30;
  feature.properties.bands = [{ "raster:offset": 0 }];
  const common = { B04: "red", B8A: "nir08", B11: "swir16", B03: "green" };
  for (const [name, asset] of Object.entries(feature.assets)) {
    const mask = name === "Fmask";
    asset.data_type = mask ? "uint8" : "int16";
    asset.nodata = mask ? 255 : -9999;
    asset["raster:scale"] = mask ? 1 : 0.0001;
    asset.bands = [{ name, "eo:common_name": common[name], "raster:bits_per_sample": mask ? 8 : 16 }];
  }
  const red = feature.assets.B04;
  red["eo:bands"] = [{ name: "B04", common_name: "red" }];
  red["raster:bands"] = [{ scale: 0.0001, offset: 0, sampling: "area", spatial_resolution: 30 }];
  red.bands[0]["raster:scale"] = 0.0001;
  red.bands[0]["eo:center_wavelength"] = 0.665;
  let candidate = feature;
  const upstream = t.mock.method(globalThis, "fetch", async (url) =>
    String(url).includes("/stac/") ? Response.json(candidate) : tiff(),
  );
  assert.equal((await execute()).status, 200);
  assert.equal(upstream.mock.callCount(), 2);
  for (const change of [
    (f) => (f.assets.B04.bands[0]["raster:scale"] = 1),
    (f) => (f.assets.B04.bands[0]["raster:offset"] = 0.1),
    (f) => (f.assets.B04.bands[0]["eo:common_name"] = "green"),
    (f) => (f.assets.B04.bands[0]["eo:center_wavelength"] = 1.61),
    (f) => (f.assets.B04["eo:bands"][0].center_wavelength = 0.63),
    (f) => (f.assets.B04.bands[0]["eo:full_width_half_max"] = -1),
    (f) => (f.assets.B04.bands[0].common_name = "green"),
    (f) => (f.assets.B04["raster:bands"][0].sampling = "point"),
    (f) => (f.assets.B04["eo:bands"][0]["eo:common_name"] = "blue"),
    (f) => (f.assets.B8A.bands[0]["raster:spatial_resolution"] = 10),
    (f) => (f.assets.B8A.bands[0]["raster:sampling"] = "point"),
    (f) => (f.assets.B11.bands[0]["raster:bits_per_sample"] = 8),
    (f) => (f.assets.B11["raster:scale"] = "0.0001"),
    (f) => (f.assets.B03.nodata = 0),
    (f) => (f.assets.B03.bands[0]["raster:offset"] = null),
    (f) => (f.assets.B03.bands[0].unit = "K"),
    (f) => (f.assets.Fmask.bands[0]["eo:common_name"] = "red"),
    (f) => (f.assets.Fmask.bands[0]["eo:solar_illumination"] = 1),
    (f) => (f.assets.Fmask.bands[0]["raster:scale"] = 0.0001),
    (f) => (f.assets.Fmask.data_type = "int16"),
    (f) => (f.assets.Fmask.nodata = -9999),
    (f) => (f.properties["raster:sampling"] = "nearest"),
    (f) => (f.properties["raster:scale"] = 0.0001), // conflicts with Fmask
    (f) => (f.properties.nodata = -9999),
    (f) => (f.properties.bands[0]["eo:common_name"] = "red"),
    (f) => (f.properties.bands[0]["raster:offset"] = -0.2),
    (f) => (f.properties.bands = [{}]),
    (f) => (f.properties["eo:bands"] = [{ name: "B04", common_name: "blue" }]),
    (f) => (f.properties["raster:bands"] = [{ sampling: "point" }]),
    (f) => {
      delete f.properties["proj:shape"];
      f.properties.bands[0]["raster:scale"] = 0;
    },
  ]) {
    candidate = structuredClone(feature);
    change(candidate);
    const before = upstream.mock.callCount();
    const result = await execute();
    assert.equal(upstream.mock.callCount(), before + 1, String(change));
    assert.equal(result.status, 502, String(change));
    assert.equal(result.headers.has("X-Landform-HLS-Reference"), false);
    assert.equal(hlsVisualFallback(result), false);
  }
});

test("unavailable projection or >192 cells permits just a visual reference", async (t) => {
  const { hlsVisualFallback } = await import("../shared/evidence/hls-grid.ts");
  let feature = item();
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json(feature));
  const wide = await execute(route(scene, "-80,36,-79.93,36.01"));
  assert.equal(wide.status, 422);
  assert.ok(hlsVisualFallback(wide));
  delete feature.properties["proj:transform"];
  const unsupported = await execute();
  assert.equal(unsupported.status, 422);
  assert.ok(hlsVisualFallback(unsupported));
  assert.equal(upstream.mock.callCount(), 2);
  assert.ok(hlsVisualFallback(new Response(null, { status: 404 })));
  assert.ok(!hlsVisualFallback(new Response(null, { status: 422 })));
  for (const status of [401, 403, 410, 429, 502, 503])
    assert.ok(!hlsVisualFallback(new Response(null, { status, headers: unsupported.headers })));
  assert.ok(!hlsVisualFallback(new Response(null, { status: 404, headers: { "Retry-After": "10" } })));
});

test("all assets may supply matching STAC projection fields and the crop uses the same grid", async (t) => {
  const feature = item();
  for (const asset of Object.values(feature.assets)) {
    asset["proj:code"] = "EPSG:32617";
    asset["proj:transform"] = feature.properties["proj:transform"].slice(0, 6);
    asset["proj:shape"] = [3660, 3660];
  }
  for (const field of ["proj:epsg", "proj:shape", "proj:transform"]) delete feature.properties[field];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => (++calls === 1 ? Response.json(feature) : tiff()));
  assert.equal((await execute()).status, 200);
  assert.equal(calls, 2);
});

test("upstream stops are terminal at either stage, including cancellation and oversized responses", async (t) => {
  let fail, trigger, calls;
  t.mock.method(globalThis, "fetch", async () => {
    if (++calls === trigger) return fail();
    return Response.json(item());
  });
  for (trigger of [1, 2]) {
    for (const status of [302, 401, 403, 404, 410, 422, 429, 503]) {
      calls = 0;
      fail = () => new Response("private", { status, headers: { "Retry-After": "60" } });
      const response = await execute();
      assert.equal(
        response.status,
        [401, 403].includes(status) ? 403 : [410, 429, 503].includes(status) ? status : 502,
      );
      assert.equal(calls, trigger);
      assert.equal(response.headers.has("X-Landform-HLS-Reference"), false);
      if (status === 429) assert.equal(response.headers.get("Retry-After"), "60");
      assert.doesNotMatch(await response.text(), /private/);
    }
    const controller = new AbortController();
    for (fail of [
      () =>
        new Response(new Uint8Array(trigger === 1 ? 65537 : 600001), {
          headers: { "Content-Type": trigger === 1 ? "application/json" : "image/tiff" },
        }),
      () => new Response(JSON.stringify(item()), { headers: { "Content-Type": "text/plain" } }),
      () => {
        controller.abort();
        return trigger === 1 ? Response.json(item()) : tiff();
      },
    ]) {
      calls = 0;
      const result = await execute(route(), { signal: controller.signal });
      assert.equal(result.status, 502);
      assert.equal(calls, trigger);
    }
  }
});

test("NASA-shaped MultiPolygon, UTC range, DOI and EO band names must agree with the S30 scene", async (t) => {
  const feature = item();
  feature.geometry = { type: "MultiPolygon", coordinates: [feature.geometry.coordinates] };
  const p = feature.properties;
  p.start_datetime = p.datetime;
  p.end_datetime = "2024-02-29T15:40:28.000Z";
  p["sci:doi"] = "10.5067/HLS/HLSS30.002";
  p["processing:software"] = { "Atmospheric Correction": "LaSRC v3.1.0", "Cloud Masking": "Fmask v4.7" };
  for (const [name, asset] of Object.entries(feature.assets)) {
    asset.type = "image/tiff; application=geotiff; profile=cloud-optimized";
    asset.roles = ["data"];
    asset["eo:bands"] = [{ name }];
  }
  p["eo:bands"] = [
    { name: "B04", common_name: "red" },
    { name: "B8A", common_name: "nir08" },
    { name: "B11", common_name: "swir16" },
    { name: "B03", common_name: "green" },
  ];
  let candidate = feature;
  const upstream = t.mock.method(globalThis, "fetch", async (url) =>
    String(url).includes("/stac/") ? Response.json(candidate) : tiff(),
  );
  assert.equal((await execute()).status, 200);
  for (const change of [
    (f) => (f.properties.start_datetime = "2024-02-28T15:40:22.000Z"),
    (f) => (f.properties.end_datetime = "2024-02-29T15:40:10.000Z"),
    (f) => (f.properties["sci:doi"] = "10.5067/HLS/HLSL30.002"),
    (f) => (f.assets.B04["processing:software"] = { ...p["processing:software"], "Cloud Masking": "Fmask v4.8" }),
    (f) => (f.properties["eo:bands"][1].common_name = "red"),
    (f) => (f.assets.B04["eo:bands"][0].common_name = "green"),
    (f) => (f.assets.B11.roles = ["thumbnail"]),
    (f) => (f.assets.B8A["proj:bbox"] = [499980, 3890220, 609810, 4000020]),
  ]) {
    candidate = structuredClone(feature);
    change(candidate);
    const count = upstream.mock.callCount();
    assert.equal((await execute()).status, 502, String(change));
    assert.equal(upstream.mock.callCount(), count + 1);
  }
});

test("a southern tile needs a matching hemisphere and observed 60 m tile corner", async () => {
  const { hlsProof } = await import("../shared/evidence/hls-grid.ts");
  const south = scene.replace("T17SNV", "T56HKH");
  const box = "150,-34,150.01,-33.99";
  assert.deepEqual(hlsProof(south, box, 32756, 199980, 6300000)?.frame, {
    epsg: 32756,
    west: 222870,
    south: 6233760,
    east: 223860,
    north: 6234930,
    columns: 33,
    rows: 39,
  });
  assert.equal(hlsProof(south, box, 32656, 199980, 6300000), undefined);
  assert.equal(hlsProof(south, box, 32756, 200010, 6300000), undefined);
  assert.equal(hlsProof(south, bbox, 32756, 199980, 6300000), undefined);
});

test("a different tile footprint and alternative projection declarations never permit fallback", async (t) => {
  let feature;
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json(feature));
  for (const change of [
    (f) => (f.properties["proj:geometry"] = { type: "Point", coordinates: [0, 0] }),
    (f) => (f.assets.B11["proj:projjson"] = {}),
    (f) => (f.assets.B11["proj:wkt2"] = "other"),
    (f) => (f.assets.B03["proj:centroid"] = { lat: 0, lon: 0 }),
    (f) => {
      f.bbox = [-82, 35, -79, 37];
      f.geometry.coordinates = [
        [
          [-82, 35],
          [-79, 35],
          [-79, 37],
          [-82, 37],
          [-82, 35],
        ],
      ];
    },
  ]) {
    feature = item();
    change(feature);
    const before = upstream.mock.callCount();
    const result = await execute();
    assert.equal(result.status, 502);
    assert.equal(result.headers.has("X-Landform-HLS-Reference"), false);
    assert.equal(upstream.mock.callCount(), before + 1);
  }
});

test("catalog UTC dates cannot roll over into another day", async (t) => {
  const features = ["2024-02-29T24:00:00Z", "2024-02-29T15:40:22Z"].map((datetime) => ({
    id: scene,
    properties: { datetime, "eo:cloud_cover": 5 },
  }));
  t.mock.method(globalThis, "fetch", async () => Response.json({ features }));
  const result = await execute(route().replace("hls-native/" + scene, "scenes/2024"));
  assert.deepEqual(await result.json(), [{ id: scene, date: "2024-02-29", cloud: 5 }]);
});
