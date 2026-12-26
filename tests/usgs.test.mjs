import assert from "node:assert/strict";
import test from "node:test";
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

test("missing coverage, invalid frames and upstream errors are distinguishable", async () => {
  const provider = upstream();
  const invalid = await usgsElevation({ ...frame, columns: 9000 }, provider);
  assert.equal(invalid.status, 400);
  assert.equal(provider.calls.length, 0);
  const missing = await usgsImagery(frame, provider);
  assert.equal(missing.status, 404);
  assert.equal(provider.calls.length, 2);
  const limited = await usgsElevation(frame, { fetch: async () => Response.json({}, { status: 429 }) });
  assert.equal(limited.status, 503);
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
