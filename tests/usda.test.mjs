import assert from "node:assert/strict";
import test from "node:test";
import { parseRasterSourceIds, usgsElevation, usgsImagery } from "../worker/usgs.mjs";

const frame = { epsg: 32617, west: 557166, south: 4002526, east: 557766, north: 4003126, columns: 600, rows: 600 };
const tile = { OBJECTID: 94823, Name: "m_3608054_sw_17_030_20250627", QQNAME: "3608054SW030", QQDATE: Date.UTC(2025, 5, 27) };
const pin = 2 ** 31 + tile.OBJECTID;
const usgs = "imagery.nationalmap.gov";
const fpac = "apps.geo.fpac.usda.gov";

function provider(rows = [tile], primary = () => new Response(null, { status: 503 })) {
  const requests = [];
  const fetch = async (url, options) => {
    requests.push({ url, options });
    if (url.host === usgs) return primary(url, options);
    if (url.pathname.endsWith("/query")) return Response.json({ features: rows.map(attributes => ({ attributes })) });
    const type = url.searchParams.get("format") === "jpg" ? "image/jpeg" : "image/png";
    return new Response(new Uint8Array([7, 8, 9]), { headers: { "Content-Type": type } });
  };
  return { requests, fetch };
}

test("a legacy FPAC NAIP pin requests its exact crop, with a distinct public pin", async () => {
  const upstream = provider();
  const image = await usgsImagery({ ...frame, sourceIds: [pin] }, upstream);
  assert.equal(image.status, 200);
  assert.deepEqual(upstream.requests.map(request => request.url.host), [fpac, fpac]);
  assert.ok(upstream.requests.every(request => request.options.redirect === "manual"));
  const [{ url: catalog }, { url: crop }] = upstream.requests;
  assert.equal(catalog.pathname, "/geo-imagery/rest/services/naip/conus_naip/ImageServer/query");
  assert.equal(catalog.searchParams.get("where"), "Category=1 AND QQDATE IS NOT NULL AND OBJECTID IN (94823)");
  assert.equal(catalog.searchParams.get("inSR"), "32617");
  assert.equal(catalog.searchParams.get("geometry"), "557166,4002526,557766,4003126");
  assert.equal(crop.searchParams.get("bbox"), catalog.searchParams.get("geometry"));
  assert.equal(crop.searchParams.get("size"), "600,600");
  assert.equal(crop.searchParams.get("imageSR"), "32617");
  assert.equal(crop.searchParams.get("bandIds"), "0,1,2");
  assert.deepEqual(JSON.parse(crop.searchParams.get("mosaicRule")).lockRasterIds, [tile.OBJECTID]);
  assert.equal(image.headers.get("X-Imagery-Native-Meters"), "0.3");
  assert.equal(image.headers.get("X-Imagery-Sample-Meters"), "1");
  assert.equal(image.headers.get("X-Acquisition-Date"), "2025-06-27");
  assert.equal(image.headers.get("X-Imagery-Coverage"), "footprint");
  assert.match(image.headers.get("X-Imagery-Credit"), /USDA Farm Production and Conservation/);
  assert.deepEqual(parseRasterSourceIds(image.headers.get("X-Raster-Source-Ids")), [pin]);
  assert.deepEqual([...new Uint8Array(await image.arrayBuffer())], [7, 8, 9]);
});

test("an offline USGS overview never sends coordinates to FPAC", async () => {
  const upstream = provider();
  const image = await usgsImagery(frame, upstream);
  assert.equal(image.status, 503);
  assert.deepEqual(upstream.requests.map(request => request.url.host), [usgs]);
});

test("a slow USGS overview stops at its own deadline", async t => {
  const controller = new AbortController();
  const timeout = t.mock.method(AbortSignal, "timeout", () => controller.signal);
  const upstream = provider([tile], (_url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  const pending = usgsImagery(frame, upstream);
  assert.equal(upstream.requests.length, 1);
  controller.abort();
  assert.equal((await pending).status, 503);
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments[0]), [8000]);
  assert.equal(upstream.requests[0].options.signal.aborted, true);
  assert.equal(upstream.requests.length, 1);
});

test("cancellation stops the overview without starting the fallback", async () => {
  const controller = new AbortController();
  const upstream = provider([tile], (_url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  const pending = usgsImagery(frame, { ...upstream, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(upstream.requests.length, 1);
});

test("saved USGS and USDA detail requests never cross providers, even when a catalog is offline", async () => {
  const upstream = provider();
  const legacy = await usgsImagery({ ...frame, sourceIds: [tile.OBJECTID] }, upstream);
  assert.equal(legacy.status, 503);
  assert.deepEqual(upstream.requests.map(request => request.url.host), [usgs]);
  const detail = await usgsImagery({ ...frame, sourceIds: [pin] }, upstream);
  assert.deepEqual(upstream.requests.slice(1).map(request => request.url.host), [fpac, fpac]);
  assert.match(upstream.requests[1].url.searchParams.get("where"), /OBJECTID IN \(94823\)$/);
  assert.equal(detail.headers.get("X-Raster-Source-Ids"), String(pin));
  await detail.arrayBuffer();
});

test("a pinned FPAC mosaic keeps its order and omits a mixed acquisition date and resolution", async () => {
  const adjacent = { OBJECTID: 94824, Name: "m_3608054_se_17_060_20240701", QQNAME: "3608054SE060", QQDATE: Date.UTC(2024, 6, 1) };
  const upstream = provider([tile, adjacent, { ...tile, OBJECTID: 111 }]);
  const image = await usgsImagery({ ...frame, sourceIds: [pin + 1, pin] }, upstream);
  const crop = upstream.requests[1].url.searchParams;
  assert.deepEqual(JSON.parse(crop.get("mosaicRule")).lockRasterIds, [94824, 94823]);
  assert.equal(crop.get("format"), "png32");
  assert.equal(image.headers.get("X-Raster-Source-Ids"), [pin + 1, pin].join(","));
  assert.equal(image.headers.get("X-Imagery-Coverage"), "partial");
  assert.equal(image.headers.get("X-Acquisition-Date"), null);
  assert.equal(image.headers.get("X-Imagery-Native-Meters"), null);
  await image.arrayBuffer();
});

test("unverified FPAC quarter quads and conflicting provider pins never reach an export", async () => {
  const upstream = provider([
    { ...tile, Name: "Overview" }, { ...tile, QQDATE: null }, { ...tile, QQDATE: Date.UTC(2024, 6, 1) },
    { ...tile, QQNAME: "3608054SW060" }, { ...tile, OBJECTID: 123 }
  ]);
  const missing = await usgsImagery({ ...frame, sourceIds: [pin] }, upstream);
  assert.equal(missing.status, 404);
  assert.equal(upstream.requests.length, 2);
  assert.ok(upstream.requests.every(({ url }) => url.host === fpac && url.pathname.endsWith("/query")));
  for (const sourceIds of [[pin, 1], [1, pin], [2 ** 31], [2 ** 32], [pin, pin]]) {
    assert.equal((await usgsImagery({ ...frame, sourceIds }, upstream)).status, 400);
  }
  assert.equal((await usgsElevation({ ...frame, sourceIds: [pin] }, upstream)).status, 400);
  assert.equal(upstream.requests.length, 2);
  assert.deepEqual(parseRasterSourceIds("2147483647"), [2147483647]);
});
