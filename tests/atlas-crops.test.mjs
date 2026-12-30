import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { writeArrayBuffer } from "geotiff";
import { cropHistory, loadCrop, sampleCrops, cropIds } from "../landscape/atlas-crops.ts";
import { layout, indicesFor, radarClass, raster } from "../landscape/atlas-crops-raster.ts";
import { defaultsAtlas } from "../landscape/atlas.ts";
import { atlasCaption, atlasPanel } from "../landscape/atlas-view.ts";
import { atlasSections } from "../landscape/legend-study-atlas.ts";
import { providerError } from "../shared/evidence/transport.ts";
import { handleAtlasCrops } from "../worker/atlas-crops.ts";
import { study } from "../scripts/atlas-crops-frame.mjs";

const sample = Object.fromEntries(sampleCrops(study).map((x) => [x.id, x]));
const origin = "https://planner.example/api/atlas/crops/";
const query = "?bbox=-80.365,36.165,-80.356,36.171";
const request = (key, headers) => new Request(origin + key, { headers });
const signal = new AbortController().signal;

test("registered Transou grids preserve class values, native resolution changes and clipped blocks", () => {
  assert.deepEqual(Object.keys(sample), cropIds);
  for (const [id, first] of [
    ["nlcd", 1985],
    ["cdl", 2008],
  ]) {
    const frames = sample[id].frames;
    assert.equal(frames.length, 2026 - first);
    assert.notDeepEqual(frames[0].grid.values, frames.at(-1).grid.values);
    for (const [i, { date, grid }] of frames.entries()) {
      assert.equal(date, String(first + i));
      assert.equal(grid.columns, id === "cdl" && +date >= 2024 ? 61 : 20);
      assert.equal(grid.rows, id === "cdl" && +date >= 2024 ? 49 : 16);
      assert.equal(grid.values.length, grid.columns * grid.rows);
      assert.ok(grid.values.every((v) => v === null || grid.legend.some((x) => x.value === v)));
    }
  }
  assert.equal(sample.csb.features.length, 3);
  for (const f of sample.csb.features)
    for (const point of f.paths.flat()) {
      assert.ok(point[0] >= study.left - 0.001 && point[0] <= study.left + study.width + 0.001);
      assert.ok(point[1] >= study.top - 0.001 && point[1] <= study.top + study.height + 0.001);
    }
  assert.deepEqual(sampleCrops({ ...study, boundary: study.boundary.slice(0, 3) }), []);
  assert.deepEqual(sampleCrops({ ...study, toGeo: () => [-81, 36] }), []);
  sampleCrops(study)[0].frames[0].grid.values.fill(null);
  assert.deepEqual(sampleCrops(study)[0], sample.cdl);
});

test("spectral ratios distinguish missing reflectance, cloud, snow, water, haze and true zero", () => {
  assert.deepEqual(indicesFor(1000, 3000, 3000, 64, 255), [0.5, 0]);
  assert.deepEqual(indicesFor(1000, 3000, -9999, 0, 255), [0.5, null]);
  assert.deepEqual(indicesFor(0, 0, 0, 0, 255), [null, null]);
  for (const mask of [1, 2, 4, 8, 16, 32, 192, 255])
    assert.deepEqual(indicesFor(1000, 3000, 2000, mask, 255), [null, null]);
  assert.deepEqual(indicesFor(1000, 3000, 2000, 0, 0), [null, null]);
  const hls = sample.hls;
  assert.equal(hls.frames.length, 24);
  assert.ok(hls.series[0].values.includes(null));
  hls.frames.forEach(({ grid }, i) => {
    const nonnull = grid.values.filter((n) => n !== null);
    assert.ok(nonnull.every((n) => n >= -1 && n <= 1));
    assert.equal(hls.series[2].values[i], Math.round((100 * nonnull.length) / grid.values.length));
    assert.equal(hls.series[0].values[i] === null, nonnull.length === 0);
  });
});

test("water and production preserve actual zero separately from masked or future values", () => {
  assert.equal(radarClass(0, 0, 0), null);
  assert.equal(radarClass(200, 200, 200), null);
  assert.equal(radarClass(255, 255, 255), 0);
  assert.equal(radarClass(0, 0, 255), 1);
  assert.equal(radarClass(0, 255, 0), 3);
  assert.equal(radarClass(0, 1, 255), null);
  assert.ok(sample.jrc.frames[0].grid.values.every((n) => n === 0));
  assert.ok(sample.opera.frames.length > 1);
  assert.equal(sample.rap.scope, "nearby");
  for (const series of sample.rap.series) {
    assert.ok(series.values.length > 900);
    assert.ok(series.values.every((n) => n === null || n >= 0));
    assert.ok(series.values.includes(null));
  }
});

function radarImage() {
  const [w, s, e, n] = layout(study, 31.25).bbox.split(",").map(Number);
  const blue = writeArrayBuffer(Uint8Array.of(0, 0, 255), {
    width: 1,
    height: 1,
    BitsPerSample: [8, 8, 8],
    SampleFormat: [1, 1, 1],
    SamplesPerPixel: 3,
    PhotometricInterpretation: 2,
    ModelPixelScale: [e - w, n - s, 0],
    ModelTiepoint: [0, 0, 0, w, n, 0],
    GTRasterTypeGeoKey: 1,
    GTModelTypeGeoKey: 2,
    GeographicTypeGeoKey: 4326,
  });
  return new Response(blue, { headers: { "Content-Type": "image/tiff" } });
}

test("radar credits separate GIBS retrieval from requested catalog days and omit failed years", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-02T00:01:00Z") });
  const days = ["2025-01-08", "2024-12-27", "2023-12-20"];
  t.mock.method(globalThis, "fetch", async (path) => {
    if (path.includes("/radar?")) return Response.json(days);
    if (path.includes("/opera/2023-")) return new Response(null, { status: 502 });
    assert.match(path, /^\/api\/atlas\/crops\/opera\//);
    return radarImage();
  });
  const layer = await loadCrop("opera", study, signal);
  assert.equal(layer.evidence, "mapped");
  assert.equal(layer.date, "2024-12-27 – 2025-01-08");
  assert.deepEqual(
    layer.frames.map((f) => f.date),
    ["2024-12-27", "2025-01-08"],
  );
  assert.deepEqual(layer.metrics[0], ["Preview", "30 m source · 31.25 m target"]);
  assert.match(layer.credit, /OPERA DSWx-S1 v1.*10\.5067\/OPDSWS1-L3V1/);
  assert.match(
    layer.credit,
    /NASA.*Global Imagery Browse Services \(GIBS\).*Earth Science Data and Information System \(ESDIS\)/,
  );
  assert.match(layer.credit, /Contains modified Copernicus Sentinel data 2024, 2025/);
  assert.match(layer.credit, /Retrieved 2026-01-02 UTC/);
  assert.match(layer.credit, /requested catalog.*NASA CMR/i);
  assert.doesNotMatch(layer.credit, /2023|Preview dates from/);
  assert.deepEqual(layer.metrics[1], ["Catalog days checked", "3"]);
  assert.match(layer.summary, /2 radar previews/);
  assert.match(layer.note, /depth.*change/);
  assert.match(layer.note, /1 source request/);
  assert.ok(layer.frames.every((f) => f.summary === "320 water or inundated vegetation samples out of 320 mapped"));

  days.length = 1;
  const single = await loadCrop("opera", study, signal);
  assert.equal(single.date, days[0]);
  const view = radarView(single);
  const panel = atlasPanel(view, []);
  assert.match(panel, /pa-time.*Requested catalog day 2025-01-08.*observation day unverified/is);
  assert.doesNotMatch(panel, /data-atlas="compare"/);
  assert.match(atlasCaption(view), /Requested catalog day 2025-01-08.*observation day unverified/is);
  days.length = 0;
  const empty = await loadCrop("opera", study, signal);
  assert.equal(empty.empty, true);
  assert.doesNotMatch(empty.credit, /Retrieved|Contains modified/);
  assert.doesNotMatch(atlasPanel(radarView(empty), []), /pa-time|Requested catalog day No dates/);
});

test("OPERA retirement discards an earlier mapped day and stops later catalog and image reads", async (t) => {
  const scope = new AbortController().signal;
  const days = ["2025-01-01", "2025-01-02", "2025-01-03"];
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path) => {
    const key = path.split("?")[0].split("/").at(-1);
    calls.push(key);
    if (key === "radar") return Response.json(days);
    // The third read starts only once a preceding TIFF has decoded.
    if (key === days[2]) return new Response(null, { status: 410 });
    return radarImage();
  });
  await assert.rejects(loadCrop("opera", study, scope), { reason: "retired" });
  await assert.rejects(loadCrop("opera", study, scope), { reason: "retired" });
  await assert.rejects(raster("opera/" + days[0], layout(study, 31.25), scope), { reason: "retired" });
  assert.deepEqual(calls, ["radar", ...days]);
});

test("concurrent crop failures preserve access changes, retirement and rate limits in either order", async (t) => {
  let failures;
  t.mock.method(globalThis, "fetch", async () => {
    assert.ok(failures.length, "no later fetch after a refusal");
    return new Response(null, { status: failures.shift() });
  });
  for (const [lesser, stronger] of [
    [400, 429],
    [429, 410],
    [410, 403],
    [410, 401],
    [403, 401],
  ]) {
    const { reason, sessionExpired } = providerError(new Response(null, { status: stronger }));
    for (failures of [
      [lesser, stronger],
      [stronger, lesser],
    ]) {
      const signal = new AbortController().signal;
      await assert.rejects(loadCrop("hls", study, signal), { reason, sessionExpired });
      await assert.rejects(loadCrop("hls", study, signal), { reason, sessionExpired });
      if (sessionExpired) await assert.rejects(loadCrop("opera", study, signal), { reason, sessionExpired });
      assert.deepEqual(failures, []);
    }
  }
});

test("a late native 404 cannot reopen retired HLS through the legacy route or disable OPERA", async (t) => {
  const scope = new AbortController().signal;
  const calls = [];
  let scene;
  t.mock.method(globalThis, "fetch", async (path) => {
    const [route, key] = path.split("?")[0].split("/").slice(4);
    calls.push(route);
    if (route === "radar") return Response.json([]);
    if (route === "scenes") {
      const id = "HLS.S30.T17SNA." + key + "001T000000.v2.0";
      return Response.json([{ id, date: key + "-01-01", cloud: 0 }]);
    }
    if (!scene) {
      scene = key;
      return new Response(null, { status: 410 });
    }
    await turn();
    return new Response(null, { status: 404 });
  });
  await assert.rejects(loadCrop("hls", study, scope), { reason: "retired" });
  await assert.rejects(loadCrop("hls", study, scope), { reason: "retired" });
  await assert.rejects(raster("hls/" + scene, layout(study, 30), scope), { reason: "retired" });
  assert.equal((await loadCrop("opera", study, scope)).empty, true);
  await turn();
  assert.deepEqual(calls, ["scenes", "scenes", "hls-native", "hls-native", "radar"]);
});

function radarView(layer) {
  const atlas = defaultsAtlas(false);
  atlas.id = "opera";
  atlas.visible = ["opera"];
  atlas.layers.opera = layer;
  atlas.origin.opera = "sample";
  return { atlas, demo: true, site: study, probe: [0, 0], data: {}, maps: {}, edits: { marks: [] } };
}

test("the bundled radar source keeps its collection day separate from the requested range", () => {
  const view = radarView(sample.opera);
  const panel = atlasPanel(view, []);
  assert.match(panel, /pa-credit-opera.*nearest available.*GIBS.*ESDIS.*Retrieved 2026-12-19/s);
  assert.match(panel, /Requested catalog days 2026-11-12 – 2026-12-06/);
  assert.doesNotMatch(panel, /dated radar previews|Preview dates from|Retrieved 2026-12-19 UTC/);
  assert.match(panel, /30 m source · 31.25 m target/);
  assert.match(panel, /3 radar previews/);
  assert.deepEqual(sample.opera.metrics[1], ["Catalog days checked", "7"]);
  assert.match(panel, /0 water or inundated vegetation samples out of 320 mapped/);
  assert.equal(sample.opera.date, "2026-11-12 – 2026-12-06");
});

test("radar captions and legend label both requested days and follow visible sides", () => {
  const view = radarView(sample.opera);
  const { atlas } = view;
  atlas.pin = 0;
  atlas.index = 2;
  const caption = atlasCaption(view);
  assert.match(caption, /Radar water preview.*Requested catalog days 2026-11-12\s*\/\s*2026-12-06/is);
  assert.match(caption, /observation day unverified/i);
  const sections = atlasSections(atlas);
  assert.match(sections[0].title, /Left.*Requested catalog day 2026-11-12/);
  assert.match(sections[1].title, /Right.*Requested catalog day 2026-12-06/);
  for (const { note } of sections) assert.match(note, /preview.*observation day unverified/i);
  atlas.split = 100;
  assert.match(atlasCaption(view), /Requested catalog day 2026-11-12/);
  assert.doesNotMatch(atlasCaption(view), /2026-12-06/);
  atlas.opacity = 0;
  assert.doesNotMatch(atlasCaption(view), /Requested catalog|unverified/);
});

test("the Worker accepts only bounded study exports or fixed single-range archives", async () => {
  let calls = 0;
  const unexpected = async () => {
    calls++;
    throw Error();
  };
  assert.equal(
    (await handleAtlasCrops(new Request(origin + "rap" + query, { method: "POST" }), unexpected)).status,
    405,
  );
  for (const path of [
    "cdl/2026",
    "nlcd/1984",
    "scenes/1900",
    "hls/test",
    "opera/2022-01-05",
    "radar/extra",
    "other",
    "cdl/2025/extra",
    "jrc/90W_40N",
    "csb",
  ])
    assert.ok([400, 404].includes((await handleAtlasCrops(request(path + query), unexpected)).status));
  for (const path of [
    "rap" + query + "&bbox=1",
    "rap" + query + "&url=x",
    "rap?bbox=-80,36,-80,36",
    "rap?bbox=-81,36,-80,37",
    "cdl/2022?bbox=151,-34,151.01,-33.99",
    "jrc/190W_40N",
    "jrc/90W_41N",
    "csb/foo",
  ])
    assert.equal((await handleAtlasCrops(request(path), unexpected)).status, 400, path);
  for (const Range of ["", "bytes=0-1048576", "bytes=10-0", "bytes=1-10,12-14"])
    assert.equal((await handleAtlasCrops(request("csb", { Range }), unexpected)).status, 416);
  assert.equal(calls, 0);
  for (const path of ["jrc/90W_40N", "csb"]) {
    const r = await handleAtlasCrops(request(path, { Range: "bytes=0-2" }), async (url, init) => {
      assert.equal(init.redirect, "manual");
      assert.equal(init.headers.Range, "bytes=0-2");
      assert.match(url, path === "csb" ? /us_usda_cropland\.pmtiles$/ : /occurrence_90W_40N_v1_5_2024\.tif$/);
      return new Response("abc", { status: 206, headers: { "Content-Range": "bytes 0-2/20" } });
    });
    assert.equal(r.status, 206);
    assert.equal(await r.text(), "abc");
  }
});

test("map exports lock year and nearest sampling, reject redirects and enforce byte caps", async () => {
  const call = (fn) => handleAtlasCrops(request("cdl/2024" + query), fn);
  let options;
  const res = await call(async (url, init) => {
    options = { url: new URL(url), init };
    return new Response(Uint8Array.of(73, 73, 42, 0));
  });
  assert.equal(res.status, 200);
  assert.equal(options.url.hostname, "pdi.scinet.usda.gov");
  assert.equal(options.url.searchParams.get("interpolation"), "RSP_NearestNeighbor");
  assert.deepEqual(JSON.parse(options.url.searchParams.get("mosaicRule")), { where: "Year=2024" });
  assert.equal(options.init.redirect, "manual");
  for (const response of [
    Response.redirect("https://example.org"),
    new Response("error"),
    new Response(new Uint8Array(600001)),
  ])
    assert.equal((await call(async () => response)).status, 502);
});

test("study projections sample only valid cell centres and fail closed on a shifted export", async (t) => {
  const frame = {
    left: 0,
    top: 0,
    width: 394,
    height: 394,
    boundary: [
      [0, 0],
      [394, 0],
      [394, 394],
      [0, 394],
    ],
    toGeo: (x, y) => [-80 + x / 98500, 36 - y / 98500],
  };
  const plan = layout(frame, 30);
  const bytes = (west) =>
    writeArrayBuffer(Uint8Array.from([0, 1, 1, 5, 1, 1, 5, 5, 5, 5, 1, 0, 5, 1, 5, 255]), {
      width: 4,
      height: 4,
      BitsPerSample: [8],
      SampleFormat: [1],
      SamplesPerPixel: 1,
      PhotometricInterpretation: 1,
      ModelPixelScale: [0.001, 0.001, 0],
      ModelTiepoint: [0, 0, 0, west, 36, 0],
      GTRasterTypeGeoKey: 1,
      GTModelTypeGeoKey: 2,
      GeographicTypeGeoKey: 4326,
    });
  let data = bytes(-80);
  t.mock.method(globalThis, "fetch", async () => new Response(data));
  const result = await raster("cdl/2022", plan, signal);
  assert.deepEqual(result.values, [null, 1, 1, 5, 1, 1, 5, 5, 5, 5, 1, null, 5, 1, 5, null]);
  assert.ok(layout({ ...frame, boundary: frame.boundary.slice(0, 3) }, 30).indices.length < 16);
  data = bytes(-79);
  await assert.rejects(raster("cdl/2022", plan, signal), /Unexpected/);
  await assert.rejects(loadCrop("cdl", frame, AbortSignal.abort()), { name: "AbortError" });
  await assert.rejects(loadCrop("nlcd", { ...frame, toGeo: () => [152, -33] }, signal), /contiguous/);
});

test("field history excludes holes and reports absent years and ties", () => {
  const ring = [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
  ];
  const hole = [
    [2, 2],
    [4, 2],
    [4, 4],
    [2, 4],
  ];
  const feature = { kind: "polygon", label: "Block", paths: [ring, hole], properties: { field: "x" } };
  const blocks = { id: "csb", features: [feature] };
  const frame = (date, values) => ({
    date,
    grid: {
      columns: 2,
      rows: 2,
      width: 4,
      height: 4,
      left: 0,
      top: 0,
      values,
      legend: [
        { value: 1, label: "Corn" },
        { value: 5, label: "Soybeans" },
      ],
    },
  });
  const cdl = {
    id: "cdl",
    frames: [
      frame("2023", [1, 5, 1, 5]),
      frame("2021", [null, null, null, 1]),
      frame("2022", [5, 1, null, 1]),
    ],
  };
  assert.equal(cropHistory(cdl, blocks, [3, 3]), null);
  assert.equal(cropHistory(cdl, blocks, [-1, -2]), null);
  assert.deepEqual(cropHistory(cdl, blocks, [1, 1]), {
    field: "x",
    label: "Block",
    years: [
      { date: "2021", code: null, label: "No samples", share: null, samples: 0, total: 3 },
      { date: "2022", code: null, label: "Mixed", share: 50, samples: 2, total: 3 },
      { date: "2023", code: 1, label: "Corn", share: 66.7, samples: 3, total: 3 },
    ],
  });
});

test("WorldCereal preserves the 2021 positive-only mask and uses WMS latitude-first bounds", async () => {
  const grid = sample.worldcereal.frames[0].grid;
  assert.equal(grid.columns, 61);
  assert.deepEqual(new Set(grid.values), new Set([null, 100]));
  assert.ok(grid.values.filter((v) => v === 100).length > 0);
  let q;
  await handleAtlasCrops(request("worldcereal" + query), async (url) => {
    q = new URL(url).searchParams;
    return new Response(Uint8Array.of(73, 73, 42, 0));
  });
  assert.equal(q.get("bbox"), "36.165,-80.365,36.171,-80.356");
  assert.equal(q.get("version"), "1.3.0");
  assert.equal(q.get("transparent"), "true");
  assert.equal(q.get("time"), "2021-01-01");
});
