import assert from "node:assert/strict";
import test from "node:test";
import worker from "../worker/index.mjs";
import { usgsElevation, usgsImagery } from "../worker/usgs.mjs";

const frame = { epsg: 32617, west: 557212, south: 4002571, east: 557724, north: 4003083, columns: 256, rows: 256 };
const navd88 = "North American Vertical Datum of 1988 (NAVD 88)";
const acquisition = Date.UTC(2017, 9, 30);
const project = { OBJECTID: 121558, title: "USGS 1 Meter 17 x55y401 NC_Phase4_2017_A17", VerticalDatum: navd88, AcquisitionDate: acquisition };
const medium = { OBJECTID: 4387, title: "USGS 1/3 Arc Second n37w081 20240611", VerticalDatum: navd88 };
const fineImagery = {
  OBJECTID: 112944,
  download_url: "https://earthexplorer.usgs.gov/download/options/naip/3243048",
  resolution_value: 0.6,
  resolution_units: "METER",
  acquisition_date: Date.UTC(2022, 8, 16)
};

function catalogue(rows) {
  return Response.json({ features: rows.map(attributes => ({ attributes })) });
}

function upstream({ covering = [], overlapping = [], contentType = "image/tiff" } = {}) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, "manual");
    if (url.pathname.endsWith("/query")) {
      return catalogue(url.searchParams.get("spatialRel") === "esriSpatialRelWithin" ? covering : overlapping);
    }
    assert.ok(url.pathname.endsWith("/exportImage"));
    return new Response(new Uint8Array([73, 73, 42, 0]), { headers: { "Content-Type": contentType } });
  };
  return { calls, fetch };
}

test("the numeric elevation crop pins the best proven project and the exact requested frame", async () => {
  const provider = upstream({ covering: [medium, project] });
  const output = await usgsElevation(frame, provider);
  assert.equal(output.status, 200);
  assert.equal(output.headers.get("Content-Type"), "image/tiff");
  assert.equal(output.headers.get("X-Terrain-Native-Meters"), "1");
  assert.equal(output.headers.get("X-Terrain-Sample-Meters"), "2");
  assert.equal(output.headers.get("X-Terrain-Vertical-Datum"), "NAVD88");
  assert.equal(output.headers.get("X-Terrain-Quality"), "bare-earth");
  assert.equal(output.headers.get("X-Acquisition-Date"), "2017-10-30");
  assert.equal(provider.calls.length, 2);
  const [query, request] = provider.calls;
  assert.equal(query.host, "elevation.nationalmap.gov");
  assert.equal(query.searchParams.get("inSR"), "32617");
  assert.equal(request.searchParams.get("bbox"), "557212,4002571,557724,4003083");
  assert.equal(request.searchParams.get("bboxSR"), "32617");
  assert.equal(request.searchParams.get("imageSR"), "32617");
  assert.equal(request.searchParams.get("size"), "256,256");
  assert.equal(request.searchParams.get("pixelType"), "F32");
  assert.equal(request.searchParams.get("noData"), "-32768");
  assert.deepEqual(JSON.parse(request.searchParams.get("renderingRule")), { rasterFunction: "None" });
  assert.deepEqual(JSON.parse(request.searchParams.get("mosaicRule")).lockRasterIds, [121558]);
  assert.deepEqual([...new Uint8Array(await output.arrayBuffer())], [73, 73, 42, 0]);
});

test("request pixel size never upgrades coarse, mixed, or only overlapping elevation", async () => {
  let provider = upstream({ covering: [medium] });
  const coarse = await usgsElevation(frame, provider);
  assert.equal(coarse.headers.get("X-Terrain-Native-Meters"), "10");
  assert.equal(coarse.headers.get("X-Terrain-Quality"), "reconnaissance");
  await coarse.arrayBuffer();
  provider = upstream({
    covering: [{ ...project, title: "USGS Seamless 1 Meter S1M 100" }]
  });
  const mixed = await usgsElevation(frame, provider);
  assert.equal(mixed.headers.get("X-Terrain-Native-Meters"), null);
  assert.equal(mixed.headers.get("X-Terrain-Quality"), "reconnaissance");
  await mixed.arrayBuffer();
  provider = upstream({
    overlapping: [medium, project, { ...project, OBJECTID: 121559, VerticalDatum: "NGVD29" }]
  });
  const partial = await usgsElevation(frame, provider);
  assert.equal(partial.headers.get("X-Terrain-Coverage"), "partial");
  assert.equal(partial.headers.get("X-Terrain-Quality"), "reconnaissance");
  const pinned = JSON.parse(provider.calls.at(-1).searchParams.get("mosaicRule")).lockRasterIds;
  assert.deepEqual(pinned, [121559]);
  await partial.arrayBuffer();
  provider = upstream({ covering: [project] });
  const decimated = await usgsElevation({ ...frame, columns: 128, rows: 128 }, provider);
  assert.equal(decimated.headers.get("X-Terrain-Quality"), "reconnaissance");
  await decimated.arrayBuffer();
});

test("the aerial crop selects only public USDA scenes and uses natural color", async () => {
  const provider = upstream({
    covering: [fineImagery, { ...fineImagery, OBJECTID: 121558, download_url: "https://example.com/commercial", acquisition_date: Date.UTC(2025, 8, 16) }],
    contentType: "image/jpeg"
  });
  const imagery = await usgsImagery(frame, provider);
  assert.equal(imagery.status, 200);
  assert.match(imagery.headers.get("X-Imagery-Credit"), /USDA/);
  assert.equal(imagery.headers.get("X-Imagery-Delivery"), "usgs-naip");
  assert.equal(imagery.headers.get("X-Imagery-Native-Meters"), "0.6");
  assert.equal(imagery.headers.get("X-Acquisition-Date"), "2022-09-16");
  const request = provider.calls.at(-1);
  assert.equal(request.host, "imagery.nationalmap.gov");
  assert.equal(request.searchParams.get("format"), "jpg");
  assert.deepEqual(JSON.parse(request.searchParams.get("renderingRule")), { rasterFunction: "NaturalColor" });
  assert.deepEqual(JSON.parse(request.searchParams.get("mosaicRule")).lockRasterIds, [112944]);
  await imagery.arrayBuffer();
});

test("the adjacent imagery fallback preserves alpha and omits mixed acquisition dates", async () => {
  const provider = upstream({
    overlapping: [fineImagery, { ...fineImagery, OBJECTID: 112945, acquisition_date: Date.UTC(2022, 8, 15) }],
    contentType: "image/png"
  });
  const imagery = await usgsImagery(frame, provider);
  assert.equal(imagery.status, 200);
  assert.equal(imagery.headers.get("Content-Type"), "image/png");
  assert.equal(imagery.headers.get("X-Imagery-Coverage"), "partial");
  assert.equal(imagery.headers.get("X-Acquisition-Date"), null);
  assert.equal(provider.calls.at(-1).searchParams.get("format"), "png32");
  await imagery.arrayBuffer();
});

const overview = "http://localhost/api/us/imagery?" + new URLSearchParams({ ...frame, lat: 36, lon: -80 });
const local = { LOCAL_TERRAIN: "1" };

test("only a complete empty masked pin lookup marks the NAIP 404", async t => {
  for (const [suffix, marked, queries] of [
    ["&mask=1", false, 2],
    ["&sourceIds=100", false, 2],
    ["&mask=1&sourceIds=100", true, 2],
    ["&mask=1&sourceIds=202,201", true, 1],
    ["&mask=1&sourceIds=" + (2 ** 31 + 100), true, 2],
  ]) {
    const provider = upstream();
    const transport = t.mock.method(globalThis, "fetch", provider.fetch);
    const result = await worker.fetch(new Request(overview + suffix), local);
    transport.mock.restore();
    assert.equal(result.status, 404);
    assert.equal(result.headers.get("X-Imagery-Pins"), marked ? "empty-v1" : null, suffix);
    assert.equal(result.headers.get("Cache-Control"), "private, no-store");
    assert.deepEqual(provider.calls.map(url => url.searchParams.get("spatialRel")),
      ["esriSpatialRelWithin", "esriSpatialRelIntersects"].slice(-queries));
  }
});

test("filtered rows, incomplete pages and provider errors cannot prove missing NAIP pins", async () => {
  const pinned = { ...frame, sourceIds: [100] };
  for (const [first, second, status] of [
    [catalogue([{ OBJECTID: 100 }]), catalogue([]), 404],
    [catalogue([]), catalogue([fineImagery]), 404],
    [catalogue([]), Response.json({ features: [], exceededTransferLimit: true }), 502],
    [catalogue([]), Response.json({ features: Array(65).fill({}) }), 502],
    [catalogue([]), Response.json({ features: [] }, { headers: { "Content-Length": String(256 * 1024 + 1) } }), 502],
    [catalogue([]), Response.json({ features: [] }, { status: 206 }), 502],
    [catalogue([]), Response.json({ features: [], error: { code: 500 } }), 502],
    [catalogue([]), new Response(null, { status: 404, headers: { "X-Imagery-Pins": "empty-v1" } }), 502],
  ]) {
    const result = await usgsImagery(pinned, { mask: true, fetch: async url =>
      url.searchParams.get("spatialRel") === "esriSpatialRelWithin" ? first : second });
    assert.equal(result.status, status);
    assert.equal(result.headers.has("X-Imagery-Pins"), false);
  }
});

test("the NAIP mask changes only the format of a complete overview or pinned crop", async t => {
  const fpac = { OBJECTID: 42, Name: "m_3608054_sw_17_030_20250627", QQNAME: "3608054SW030", QQDATE: Date.UTC(2025, 5, 27) };
  const usgs = "imagery.nationalmap.gov";
  for (const [host, row, pin, partial] of [
    [usgs, fineImagery, "", false],
    [usgs, fineImagery, "112944", false],
    ["apps.geo.fpac.usda.gov", fpac, String(2 ** 31 + 42), false],
    [usgs, fineImagery, "", true],
  ]) {
    const url = overview + (pin ? "&sourceIds=" + pin : "");
    const requests = [];
    for (const mask of ["", "&mask=1"]) {
      const png = partial || !!mask;
      const contentType = png ? "image/png" : "image/jpeg";
      const provider = upstream({ [partial ? "overlapping" : "covering"]: [row], contentType });
      const transport = t.mock.method(globalThis, "fetch", provider.fetch);
      const result = await worker.fetch(new Request(url + mask, {
        headers: { "X-Landform-Profile": "fixture" },
      }), local);
      transport.mock.restore();
      assert.equal(result.status, 200);
      assert.equal(result.headers.get("Content-Type"), contentType);
      assert.equal(result.headers.get("Cache-Control"), "private, no-store");
      assert.equal(result.headers.get("X-Imagery-Coverage"), partial ? "partial" : "footprint");
      assert.equal(result.headers.get("X-Raster-Source-Ids"), pin || "112944");
      await result.arrayBuffer();
      assert.equal(provider.calls.length, partial ? 3 : 2);
      for (const { arguments: [address, init] } of transport.mock.calls) {
        assert.equal(address.host, host);
        assert.equal(init.cache, "no-store");
        assert.equal(init.headers, undefined);
        for (const key of ["lat", "lon", "mask"]) assert.equal(address.searchParams.has(key), false);
      }
      const exportParams = provider.calls.at(-1).searchParams;
      assert.equal(exportParams.get("format"), png ? "png32" : "jpg");
      assert.deepEqual(JSON.parse(exportParams.get("mosaicRule")).lockRasterIds, [row.OBJECTID]);
      exportParams.delete("format");
      requests.push(provider.calls.map(address => address.href));
    }
    assert.deepEqual(requests[0], requests[1]);
  }
});

test("a NAIP mask requires one exact 1 and preserves origin, access, quota and frame checks", async t => {
  const transport = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  const limit = t.mock.fn(async () => ({ success: false }));
  const request = new Request(overview + "&mask=1");
  assert.equal((await worker.fetch(request, { RASTER_RATE: { limit } })).status, 401);
  const crossSite = new Request(request, { headers: { Origin: "https://outside.invalid" } });
  assert.equal((await worker.fetch(crossSite, { ...local, RASTER_RATE: { limit } })).status, 403);
  assert.equal(limit.mock.callCount(), 0);
  assert.equal((await worker.fetch(request, { ...local, RASTER_RATE: { limit } })).status, 429);
  assert.equal(limit.mock.callCount(), 1);
  for (const suffix of ["mask", "mask=", "mask=0", "mask=01", "mask=1+", "mask=true", "mask=1&mask=1",
    "mask=1&mask=0", "mask=private", "mask=1&sourceIds=42,42"]) {
    const result = await worker.fetch(new Request(overview + "&" + suffix), local);
    assert.equal(result.status, 400, suffix);
    assert.equal(result.headers.get("Cache-Control"), "private, no-store");
    assert.doesNotMatch(await result.text(), /private|557212/);
  }
  assert.equal((await worker.fetch(new Request(request.url.replace("columns=256", "columns=1401")), local)).status, 400);
  assert.equal(transport.mock.callCount(), 0);
});

test("masked NAIP export never retries a JPEG, oversized PNG or provider denial", async t => {
  for (const [type, status, expected] of [["image/jpeg", 200, 502], ["image/png", 200, 502], ["text/plain", 403, 403]]) {
    const transport = t.mock.method(globalThis, "fetch", async url => {
      if (url.pathname.endsWith("/query")) return catalogue([fineImagery]);
      const headers = { "Content-Type": type, "X-Private": "private" };
      if (type === "image/png") headers["Content-Length"] = String(8 * 1024 * 1024 + 1);
      return new Response("private", { status, headers });
    });
    const result = await worker.fetch(new Request(overview + "&mask=1"), local);
    transport.mock.restore();
    assert.equal(result.status, expected);
    assert.equal(result.headers.has("X-Private"), false);
    assert.doesNotMatch(await result.text(), /private/);
    assert.deepEqual(transport.mock.calls.map(call => call.arguments[0].host),
      ["imagery.nationalmap.gov", "imagery.nationalmap.gov"]);
  }
});

test("missing coverage, invalid frames and upstream errors are distinguishable", async () => {
  const provider = upstream();
  const invalid = await usgsElevation({ ...frame, columns: 9000 }, provider);
  assert.equal(invalid.status, 400);
  assert.equal(provider.calls.length, 0);
  const missing = await usgsImagery(frame, provider);
  assert.equal(missing.status, 404);
  assert.equal(provider.calls.length, 2);
  const limited = await usgsElevation(frame, { fetch: async () => Response.json({}, { status: 429 }) });
  assert.equal(limited.status, 429);
  const catalogError = await usgsElevation(frame, { fetch: async () => Response.json({ error: { code: 400 } }) });
  assert.equal(catalogError.status, 502);
  const exportError = await usgsElevation(frame, { fetch: async url =>
    url.pathname.endsWith("query") ? catalogue([project]) : Response.json({ error: { code: 400 } })
  });
  assert.equal(exportError.status, 502);
});

test("oversized or mismatched upstream assets are never reported as imagery", async () => {
  const output = await usgsImagery(frame, {
    fetch: async url => url.pathname.endsWith("query") ? catalogue([fineImagery]) :
      new Response(new Uint8Array([1]), { headers: { "Content-Type": "image/jpeg", "Content-Length": String(9 * 1024 * 1024) } })
  });
  assert.equal(output.status, 502);
});

test("detail cannot reselect a finer elevation tile or unauthorized image", async () => {
  const elevation = upstream({ covering: [{ ...project, OBJECTID: 121559 }, project] });
  const dem = await usgsElevation({ ...frame, sourceIds: [project.OBJECTID] }, elevation);
  assert.match(elevation.calls[0].searchParams.get("where"), /OBJECTID IN \(121558\)$/);
  assert.deepEqual(JSON.parse(elevation.calls[1].searchParams.get("mosaicRule")).lockRasterIds, [121558]);
  assert.equal(dem.headers.get("X-Raster-Source-Ids"), "121558");
  await dem.arrayBuffer();

  const excluded = { ...fineImagery, download_url: "https://example.com/non-public-source" };
  const imagery = upstream({ covering: [excluded] });
  const missing = await usgsImagery({ ...frame, sourceIds: [excluded.OBJECTID] }, imagery);
  assert.equal(missing.status, 404);
  assert.equal(imagery.calls.every(url => url.pathname.endsWith("query")), true);
  const invalid = await usgsImagery({ ...frame, sourceIds: [42, 42] }, imagery);
  assert.equal(invalid.status, 400);
});

test("the original order and coverage survive a pinned detail mosaic", async () => {
  const adjacent = { ...fineImagery, OBJECTID: 112945, acquisition_date: Date.UTC(2022, 8, 17) };
  const provider = upstream({ overlapping: [adjacent, fineImagery], contentType: "image/png" });
  const result = await usgsImagery({ ...frame, sourceIds: [fineImagery.OBJECTID, adjacent.OBJECTID] }, provider);
  assert.equal(result.headers.get("X-Raster-Source-Ids"), "112944,112945");
  assert.equal(result.headers.get("X-Imagery-Coverage"), "partial");
  assert.deepEqual(JSON.parse(provider.calls[1].searchParams.get("mosaicRule")).lockRasterIds, [112944, 112945]);
  await result.arrayBuffer();
});

test("NAIP shares one short overview deadline across catalog checks and export", async t => {
  const timer = t.mock.method(AbortSignal, "timeout");
  const provider = upstream({ overlapping: [fineImagery], contentType: "image/png" });
  const imagery = await usgsImagery(frame, provider);
  await imagery.arrayBuffer();
  assert.equal(imagery.status, 200);
  assert.equal(provider.calls.length, 3);
  assert.deepEqual(timer.mock.calls.map(call => call.arguments[0]), [8000]);
  const detail = await usgsImagery({ ...frame, sourceIds: [fineImagery.OBJECTID] }, provider);
  await detail.arrayBuffer();
  assert.equal(detail.status, 200);
  assert.deepEqual(timer.mock.calls.slice(1).map(call => call.arguments[0]), [20000, 20000, 20000]);
});

const east = { ...project, OBJECTID: 121559, title: project.title.replace("x55", "x56") };

test("a covering reconnaissance DEM retains its pins and advertises a compatible project only", async () => {
  const others = [
    { ...east, OBJECTID: 5, VerticalDatum: "NGVD29" },
    { ...east, OBJECTID: 6, title: east.title.replace("Phase4", "Phase3") },
    { ...east, OBJECTID: 7, AcquisitionDate: null },
    { ...east, OBJECTID: 8, AcquisitionDate: acquisition + 86400000 },
  ];
  for (const overlapping of [[project, east, ...others], [...others, east, project]]) {
    const provider = upstream({ covering: [medium], overlapping });
    const result = await usgsElevation(frame, provider);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("X-Raster-Source-Ids"), String(medium.OBJECTID));
    assert.equal(result.headers.get("X-Terrain-Quality"), "reconnaissance");
    assert.deepEqual(JSON.parse(result.headers.get("X-Terrain-Candidates")), {
      version: 1, ids: [east.OBJECTID, project.OBJECTID], survey: "NC_Phase4_2017_A17", date: "2017-10-30",
    });
    assert.equal(provider.calls.length, 3);
    await result.arrayBuffer();
  }
  const pinned = upstream({ overlapping: [project, east] });
  const single = await usgsElevation({ ...frame, sourceIds: [east.OBJECTID] }, pinned);
  assert.equal(single.headers.get("X-Terrain-Survey"), "NC_Phase4_2017_A17");
  assert.equal(single.headers.get("X-Terrain-Candidates"), null);
  assert.equal(single.headers.get("X-Raster-Source-Ids"), String(east.OBJECTID));
  await single.arrayBuffer();
});

test("unknown references, coarse sampling and pinned views skip discovery", async () => {
  for (const [request, cover] of [
    [frame, { ...medium, VerticalDatum: "Unknown" }],
    [{ ...frame, columns: 128, rows: 128 }, medium],
    [{ ...frame, sourceIds: [medium.OBJECTID] }, medium],
  ]) {
    const provider = upstream({ covering: [cover], overlapping: [project, east] });
    const result = await usgsElevation(request, provider);
    assert.equal(provider.calls.length, 2);
    assert.equal(result.headers.get("X-Terrain-Candidates"), null);
    await result.arrayBuffer();
  }
});

test("partial terrain stays single and pinned detail cannot combine changed surveys", async () => {
  for (const incompatible of [
    { ...east, title: east.title.replace("Phase4", "Phase5") },
    { ...east, AcquisitionDate: acquisition - 86400000 },
    { ...east, VerticalDatum: "NGVD29" },
    { ...east, title: east.title + "\ninvalid" },
  ]) {
    const provider = upstream({ overlapping: [project, incompatible] });
    const single = await usgsElevation(frame, provider);
    assert.equal(single.headers.get("X-Raster-Source-Ids").split(",").length, 1);
    await single.arrayBuffer();
    const detail = await usgsElevation({ ...frame, sourceIds: [project.OBJECTID, east.OBJECTID] }, provider);
    assert.equal(detail.status, 404);
    assert.equal(provider.calls.filter(url => url.pathname.endsWith("/exportImage")).length, 1);
  }
  const provider = upstream({ overlapping: [east, project] });
  const detail = await usgsElevation({ ...frame, sourceIds: [project.OBJECTID, east.OBJECTID] }, provider);
  assert.equal(detail.headers.get("X-Raster-Source-Ids"), "121558,121559");
  assert.equal(detail.headers.get("X-Terrain-Survey"), "NC_Phase4_2017_A17");
  await detail.arrayBuffer();
});

test("candidate discovery tolerates an outage but stops on cooldown or cancellation", async () => {
  for (const [status, hint, expected] of [
    [502, null, 200], [502, "invalid", 200], [503, null, 200], [503, "invalid", 200],
    [502, "8", 502], [503, "8", 503], [429, "8", 429],
    [401, "8", 403], [403, "8", 403], [410, "8", 410], [0],
  ]) {
    const controller = new AbortController();
    const provider = upstream({ covering: [medium] });
    const work = usgsElevation(frame, {
      signal: controller.signal,
      fetch(url, init) {
        if (url.searchParams.get("spatialRel") !== "esriSpatialRelIntersects") return provider.fetch(url, init);
        if (!status) {
          controller.abort();
          throw controller.signal.reason;
        }
        return new Response(null, { status, headers: hint ? { "Retry-After": hint } : {} });
      }
    });
    if (!status) await assert.rejects(work, { name: "AbortError" });
    else {
      const result = await work;
      assert.equal(result.status, expected);
      assert.equal(result.headers.get("Retry-After"), [429, 502, 503].includes(expected) ? hint : null);
      assert.equal(result.headers.get("X-Terrain-Candidates"), null);
      await result.arrayBuffer();
    }
    assert.equal(provider.calls.length, expected === 200 ? 2 : 1);
  }
});

test("elevation catalog, candidate discovery and raster export honor embedded ArcGIS retry hints", async () => {
  for (const stage of ["catalog", "discovery", "export"]) {
    for (const [code, hint] of [[429, "120"], [503, "Wed, 01 Jan 2031 00:00:00 GMT"], [502, "120"]]) {
      const calls = [];
      const result = await usgsElevation(frame, {
        async fetch(url) {
          const step = url.pathname.endsWith("/exportImage") ? "export" :
            url.searchParams.get("spatialRel") === "esriSpatialRelWithin" ? "catalog" : "discovery";
          calls.push(step);
          if (step !== stage) return catalogue([stage === "discovery" ? medium : project]);
          return Response.json({ error: { code, message: "supplier details" } }, {
            headers: { "Content-Type": step === "export" ? "image/tiff" : "application/json", "Retry-After": hint },
          });
        },
      });
      assert.deepEqual(calls, stage === "catalog" ? [stage] : ["catalog", stage]);
      assert.equal(result.status, code);
      assert.equal(result.headers.get("Retry-After"), hint);
      assert.doesNotMatch(await result.text(), /supplier details/);
    }
  }
});

test("a dated fine NAIP footprint wins over a newer coarse alternative, with explicit provenance", async () => {
  const recent = { ...fineImagery, OBJECTID: 112945, resolution_value: 1, acquisition_date: Date.UTC(2025, 8, 16) };
  const provider = upstream({ covering: [recent, fineImagery], contentType: "image/jpeg" });
  const image = await usgsImagery(frame, provider);
  assert.equal(image.headers.get("X-Raster-Source-Ids"), "112944");
  assert.deepEqual(JSON.parse(image.headers.get("X-Imagery-Alternative")), {
    version: 1, id: recent.OBJECTID, native: 1, date: "2025-09-16",
  });
  await image.arrayBuffer();

  const partial = upstream({ overlapping: [recent, fineImagery], contentType: "image/png" });
  const sparse = await usgsImagery(frame, partial);
  assert.equal(sparse.headers.get("X-Raster-Source-Ids"), "112944");
  assert.equal(sparse.headers.get("X-Imagery-Coverage"), "partial");
  await sparse.arrayBuffer();
});

test("terrain and imagery refusals stop before fallback and never disclose provider details", async () => {
  for (const status of [401, 403, 410]) {
    for (const provider of [usgsElevation, usgsImagery]) {
      for (const failOn of ["query", "exportImage"]) {
        const calls = [];
        const result = await provider(frame, {
          async fetch(url) {
            calls.push(url);
            if (url.pathname.endsWith("/" + failOn))
              return new Response("private refusal", { status, headers: { "X-Private": "secret" } });
            return catalogue([provider === usgsElevation ? project : fineImagery]);
          },
        });
        assert.equal(result.status, status === 401 ? 403 : status, "only the local session can return 401");
        assert.equal(calls.length, failOn === "query" ? 1 : 2);
        assert.equal(result.headers.has("X-Private"), false);
        assert.doesNotMatch(await result.text(), /private refusal/);
      }
    }
  }
});

test("a delayed USGS refusal cannot send the window to a second service", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const result = usgsImagery(frame, {
    async fetch(url) {
      calls.push(url.host);
      await new Promise(resolve => setImmediate(resolve));
      return new Response("private", { status: 403 });
    },
  });
  t.mock.timers.tick(1200);
  assert.equal((await result).status, 403);
  assert.deepEqual(calls, ["imagery.nationalmap.gov"]);
});

test("truncated catalogs cannot determine a pin set, including optional project discovery", async () => {
  const incomplete = () => Response.json({
    exceededTransferLimit: true,
    features: [project, east].map(attributes => ({ attributes })),
  });
  for (const request of [frame, { ...frame, sourceIds: [project.OBJECTID, east.OBJECTID] }]) {
    let calls = 0;
    const result = await usgsElevation(request, { fetch: async () => { calls++; return incomplete(); } });
    assert.equal(result.status, 502);
    assert.equal(calls, 1);
  }
  const provider = upstream({ covering: [medium] });
  const result = await usgsElevation(frame, { fetch: async (url, init) =>
    url.searchParams.get("spatialRel") === "esriSpatialRelIntersects" ? incomplete() : provider.fetch(url, init) });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("X-Raster-Source-Ids"), String(medium.OBJECTID));
  assert.equal(result.headers.get("X-Terrain-Candidates"), null);
  await result.arrayBuffer();
});

test("legacy FPAC pins preserve provider refusals during catalog and export", async () => {
  for (const status of [401, 403, 410]) {
    for (const failOn of ["query", "exportImage"]) {
      const calls = [];
      const result = await usgsImagery({ ...frame, sourceIds: [2 ** 31 + 42] }, {
        async fetch(url) {
          calls.push(url);
          assert.equal(url.host, "apps.geo.fpac.usda.gov");
          if (url.pathname.endsWith("/" + failOn)) return new Response("private", { status });
          return catalogue([{
            OBJECTID: 42, Name: "m_3608054_sw_17_030_20250627", QQNAME: "3608054SW030", QQDATE: Date.UTC(2025, 5, 27),
          }]);
        },
      });
      assert.equal(result.status, status === 401 ? 403 : status, "only the local session can return 401");
      assert.equal(calls.length, failOn === "query" ? 1 : 2);
      assert.doesNotMatch(await result.text(), /private/);
    }
  }
});
