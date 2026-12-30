import assert from "node:assert/strict";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import { refusals, simultaneous } from "./fixtures/imagery-refusals.mjs";
import { loadLiveProperty, loadLiveTerrain, makeArea, makeFrame, normalizeElevation, projectDetailFrame, registeredDetailElevation, requestPropertyDetail } from "../live-terrain.mjs";

test("aligns a default U.S. preview and converts valid numeric elevation to the existing atlas units", () => {
  const area = makeArea({ lat: 36.16849, lon: -80.36104 });
  const frame = makeFrame(area, 1);
  assert.equal(frame.epsg, 32617);
  assert.equal(frame.spacing, 1);
  assert.equal(frame.east - frame.west, frame.columns);
  assert.equal(frame.north - frame.south, frame.rows);
  const values = normalizeElevation({
    elevations: Float32Array.of(0, 1, 2, 3, Infinity, -9999), nodata: -9999
  }, { columns: 3, rows: 2 });
  assert.ok(Math.abs(values.feet[1] - 1 / .3048) < 1e-6);
  assert.equal(values.feet[0], 0);
  assert.equal(values.feet[4], -32768);
  assert.equal(values.feet[5], -32768);
  assert.equal(values.coverage, 4 / 6);
});

test("projects a property across the antimeridian into a small shared frame", () => {
  const boundary = [[[179.999, 12], [-179.999, 12], [-179.999, 12.002], [179.999, 12.002], [179.999, 12]]];
  const frame = makeFrame(makeArea({ lat: 12.001, lon: 179.9999, boundary }), 30);
  assert.equal(frame.epsg, 32660);
  assert.ok(frame.east - frame.west < 500);
  assert.ok(frame.north - frame.south < 500);
  assert.equal(frame.spacing, 30);
});

test("uses a polar frame and rejects crossing or unsupported outlines", () => {
  assert.equal(makeArea({ lat: 88, lon: 5 }).epsg, 32661);
  assert.equal(makeArea({ lat: -84, lon: 5 }).epsg, 32761);
  const boundary = [[[0, 0], [.02, .02], [.02, 0], [0, .02], [0, 0]]];
  assert.throws(() => makeArea({ lat: .01, lon: .01, boundary }), /edges that do not cross/);
  assert.throws(() => makeArea({ lat: .01, lon: .01, boundary: [boundary[0], boundary[0]] }), /one property outline/);
});

test("detail sizing honors native spacing and the per-layer pixel limit", () => {
  const frame = makeFrame(makeArea({ lat: 36.16849, lon: -80.36104 }), 2);
  const ft = 1 / .3048;
  const bounds = [14.1 * ft, 25.6 * ft, 170.9 * ft, 501.3 * ft];
  const crop = projectDetailFrame(frame, bounds, 512, .6 * ft, 2 * ft);
  assert(crop.spacing > .6);
  assert(crop.rows <= 512 && crop.columns <= 512);
  assert.equal(crop.north, frame.north - bounds[1] / ft);
  assert.equal(crop.west, frame.west + bounds[0] / ft);
  assert.equal(projectDetailFrame(frame, bounds, 512, 2 * ft, 2 * ft), null);
  assert.equal(projectDetailFrame(frame, [0, 0, 1, 1], 512, ft, 2 * ft), null);
});

test("detail values are in feet, north-up, located at exact-bounds cell centers, and preserve holes", () => {
  const data = { elevations: Float32Array.of(0, 1, 2, 10, 11, 12, 20, 21, -32768), nodata: -32768 };
  const crop = { columns: 3, rows: 3, outputColumns: 2, outputRows: 2, width: 2.5, height: 2.5, spacing: 1 };
  const { columns, rows, values } = registeredDetailElevation(data, crop);
  assert.equal(columns, 2);
  assert.equal(rows, 2);
  assert.equal(values.length, 4);
  assert(Math.abs(values[0] - 1.375 / .3048) < 1e-5);
  assert(values[2] > values[1]);
  assert(Number.isNaN(values[3]));
  const exact = registeredDetailElevation({ elevations: Float32Array.of(5, -32768, 6, 7), nodata: -32768 },
    { columns: 2, rows: 2, outputColumns: 2, outputRows: 2, width: 2, height: 2, spacing: 1 });
  assert(Math.abs(exact.values[0] - 5 / .3048) < 1e-5);
  assert(Number.isNaN(exact.values[1]));
});

function imageryHeader(width, height) {
  const bytes = new DataView(new ArrayBuffer(26));
  bytes.setUint32(0, 0x89504e47);
  bytes.setUint32(4, 0x0d0a1a0a);
  bytes.setUint32(8, 13);
  bytes.setUint32(12, 0x49484452);
  bytes.setUint8(24, 8);
  bytes.setUint8(25, 6);
  bytes.setUint32(16, width);
  bytes.setUint32(20, height);
  return bytes.buffer;
}

test("live viewport loads are independently bounded and pinned, and old cached overviews degrade safely", async t => {
  const requested = [];
  let oldCache = false;
  let wrongElevation = false, wrongUnits = false;
  let dated = true;
  let changedDay = false;
  let surveySpacing = 1;
  let holdElevation = false;
  let imageReady;
  let disposed = 0;
  t.mock.method(globalThis, "fetch", async (address, options) => {
    const url = new URL(address, "https://test.invalid");
    const params = url.searchParams;
    const pin = params.get("sourceIds");
    requested.push(url);
    const west = Number(params.get("west")), north = Number(params.get("north"));
    const width = Number(params.get("columns")), height = Number(params.get("rows"));
    const step = (Number(params.get("east")) - west) / width;
    if (url.pathname === "/api/us/elevation") {
      if (pin && holdElevation) {
        return new Promise((resolve, reject) => {
          options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
        });
      }
      return new Response(writeArrayBuffer(new Uint8Array(width * height).fill(150), {
        width, height, ProjectedCSTypeGeoKey: 32617, ModelTiepoint: [0, 0, 0, west, north, 0], ModelPixelScale: [step, step, 0]
      }), { headers: {
        "Content-Type": "image/tiff", "X-Terrain-Quality": "bare-earth",
        "X-Terrain-Units": pin && wrongUnits ? "ft" : "m",
        "X-Terrain-Native-Meters": surveySpacing, "X-Terrain-Vertical-Datum": "NAVD88",
        ...(!oldCache && { "X-Raster-Source-Ids": pin && wrongElevation ? "99" : "41" })
      } });
    }
    assert.equal(url.pathname, "/api/us/imagery");
    assert.deepEqual(params.getAll("mask"), ["1"]);
    return new Response(imageryHeader(width, height), { headers: {
      "Content-Type": "image/png", "X-Imagery-Native-Meters": .3,
      ...(dated && {"X-Acquisition-Date": changedDay ? "2025-04-01" : "2024-04-01"}),
      ...(!oldCache && { "X-Raster-Source-Ids": dated ? "42" : "42,43" })
    } });
  });
  const priorBitmap = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async blob => {
    const image = new DataView(await blob.arrayBuffer());
    imageReady?.();
    return { width: image.getUint32(16), height: image.getUint32(20), close: () => disposed++ };
  };
  t.after(() => {
    if (!priorBitmap) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = priorBitmap;
  });
  const { dataset } = await loadLiveProperty({ lat: 36.16849, lon: -80.36104 });
  const ft = 1 / .3048;
  assert.equal(dataset.detailSource.elevationSpacing, ft);
  assert.equal(dataset.detailSource.imagerySpacing, .3 * ft);
  assert.equal(dataset.detailSource.overviewImagerySpacing, 2 * ft);
  assert.equal(disposed, 1, "the validated overview releases its temporary bitmap");
  const bounds = [30 * ft, 60 * ft, 60 * ft, 90 * ft];
  const result = await requestPropertyDetail(dataset, { bounds, pixels: 512, elevation: true, imagery: true });
  assert.deepEqual(result.bounds, bounds);
  assert.deepEqual([result.elevation.columns, result.elevation.rows], [30, 30]);
  assert.deepEqual([result.image.width, result.image.height], [100, 100]);
  assert.equal(result.elevation.values.length, 900);
  assert.equal(result.elevation.values[0], Math.fround(150 * ft));
  const details = requested.filter(url => url.searchParams.has("sourceIds"));
  assert.deepEqual(details.map(url => [url.pathname, url.searchParams.get("sourceIds")]),
    [["/api/us/elevation", "41"], ["/api/us/imagery", "42"]]);
  assert(details.every(url => Number(url.searchParams.get("columns")) < 512));
  result.close();
  assert.equal(disposed, 2);

  wrongUnits = true;
  const mismatch = await requestPropertyDetail(dataset, { bounds, pixels: 512, elevation: true });
  assert.equal(mismatch.elevation, undefined, "a mismatched zoom response cannot replace approved ground");
  wrongUnits = false;
  wrongElevation = true;
  const independent = await requestPropertyDetail(dataset, { bounds, pixels: 1024, elevation: true, imagery: true });
  assert.equal(independent.elevation, undefined);
  assert.equal(independent.image.width, 100);
  independent.close();

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(requestPropertyDetail(dataset, { bounds, pixels: 512, elevation: true, imagery: true }, controller.signal), { name: "AbortError" });
  const midflight = new AbortController();
  const decoded = new Promise(resolve => { imageReady = resolve; });
  holdElevation = true;
  const pending = requestPropertyDetail(dataset, { bounds, pixels: 512, elevation: true, imagery: true }, midflight.signal);
  await decoded;
  midflight.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(disposed, 4);
  holdElevation = false;
  const priorInvalid = requested.length;
  assert.equal(await requestPropertyDetail(dataset, { bounds, pixels: 1025, imagery: true }), null);
  assert.deepEqual(await requestPropertyDetail(dataset, { bounds, pixels: 1, imagery: true }), { bounds });
  assert.equal(requested.length, priorInvalid);
  surveySpacing = .5;
  const finerSurvey = await loadLiveProperty({ lat: 36.16849, lon: -80.36104 });
  assert.equal(finerSurvey.dataset.detailSource.elevationSpacing, .75 * ft);
  changedDay = true;
  const changed = await requestPropertyDetail(dataset, { bounds, pixels: 512, imagery: true });
  assert.equal(changed.image, undefined, "a revised flight date cannot replace pinned detail");
  dated = false;
  const mixed = await loadLiveProperty(study);
  assert.equal(mixed.dataset.detailSource.imagerySpacing, null, "a mixed-date overview has no common day to confirm");
  assert.ok(mixed.dataset.aerial);
  oldCache = true;
  const legacy = await loadLiveProperty({ lat: 36.16849, lon: -80.36104 });
  assert.equal(legacy.dataset.detailSource.elevationSpacing, null);
  assert.equal(legacy.dataset.detailSource.imagerySpacing, null);
  const prior = requested.length;
  assert.deepEqual(await requestPropertyDetail(legacy.dataset, { bounds, pixels: 512, elevation: true, imagery: true }), { bounds });
  assert.equal(requested.length, prior);
});

test("border elevations preserve observed cells and qualify vertical continuity before adding gaps", async () => {
  const {borderElevation}=await import("../live-terrain.mjs");
  const make=(name,values,datum)=>({source:{name,class:"bare-earth",nativeSpacing:2,verticalDatum:datum},
    elevations:Float32Array.from(values),nodata:-9999});
  const us=make("US", [300,301,302,303,304,-9999], "NAVD88");
  const ca=make("CA",[300.1,301.1,302.1,303.1,-9999,305],"CGVD2013");
  assert.equal(borderElevation(us,ca).elevations[5],-9999);
  ca.source.verticalDatum=undefined;
  assert.match(borderElevation(us,ca).source.seamNote,/unconfirmed/);
  ca.source.verticalDatum="NAVD88";
  assert.deepEqual(Array.from(borderElevation(us,ca).elevations),[300,301,302,303,304,305]);
  // Only the eastern half actually belongs to the property. A survey covering only the
  // western padding must never outrank the field's own dataset, even if it is finer.
  const fieldFrame={columns:4,rows:2,west:0,north:2,spacing:1,outline:[[2,0],[4,0],[4,2],[2,2]]};
  const west=make("West", [1,1,-9999,-9999,1,1,-9999,-9999],"NAVD88");
  const east=make("East", [-9999,-9999,2,2,-9999,-9999,2,2],"CGVD2013");
  east.source.nativeSpacing=10;
  assert.equal(borderElevation(west,east,fieldFrame).source.name,"East");
  ca.elevations[0]=355;
  assert.equal(borderElevation(us,ca).elevations[5],-9999);
});
test("Canadian border candidates use the field outline on either side of the 49th parallel",async()=>{
  const {sourcesForArea}=await import("../regional-terrain.mjs");
  for(const lat of [48.999,49.001]){
    const a=makeArea({lat,lon:-110,boundary:[[[-110.02,48.995],[-109.98,48.995],[-109.98,49.005],[-110.02,49.005],[-110.02,48.995]]]});
    const ca=(await sourcesForArea(a)).find(s=>s.id==="ca");
    assert.equal(ca?.crossesBorder,true);
  }
});

test("a fallback grid requests imagery once on the final terrain frame", async t => {
  const point = { lat: 36.16849, lon: -80.36104 };
  const frame = makeFrame(makeArea(point), 15);
  const width = frame.columns, height = frame.rows;
  const tile = writeArrayBuffer(new Uint8Array(width * height).fill(150), {
    width, height, ProjectedCSTypeGeoKey: 32617, ModelTiepoint: [0, 0, 0, frame.west, frame.north, 0],
    ModelPixelScale: [15, 15, 0], GTRasterTypeGeoKey: 1, GTModelTypeGeoKey: 1
  });
  const photos = [];
  let available = false, satelliteQueries = 0;
  t.mock.method(globalThis, "fetch", async address => {
    const url = new URL(address, "https://test.invalid");
    if (url.pathname === "/api/us/elevation") return new Response(null, { status: available ? 404 : 502 });
    if (url.pathname === "/api/us/imagery") {
      const p = url.searchParams;
      photos.push(["west", "south", "east", "north"].map(key => Number(p.get(key))));
      return available ? new Response(imageryHeader(+p.get("columns"), +p.get("rows")), {
        headers: { "Content-Type": "image/png" }
      }) : new Response(null, { status: 503 });
    }
    if (url.pathname === "/api/remote/gem") {
      assert.equal(url.search, "?lat=36&lon=-81");
      return new Response(tile, { status: 206, headers: {
      "Content-Range": `bytes 0-${tile.byteLength-1}/${tile.byteLength}`, "Content-Length": tile.byteLength
    } });
    }
    assert.equal(url.pathname, "/api/remote/earth");
    satelliteQueries++;
    return Response.json({ features: [] });
  });
  const fallback = await loadLiveProperty(point);
  assert.equal(fallback.dataset.aerial, undefined);
  assert.match(fallback.dataset.source.fallbackNote, /Coverage from that source is unknown/);
  assert.equal(photos.length, 1);
  assert.equal(satelliteQueries, 0, "an unavailable US overview cannot disclose location to Earth Search");
  available = true;
  photos.length = 0;
  const aligned = await loadLiveProperty(point);
  assert.equal(aligned.dataset.source.fallbackNote, undefined);
  assert.deepEqual(photos, [aligned.dataset.referenceFrame]);
  assert.equal(aligned.dataset.aerialType, "Aerial imagery");
  URL.revokeObjectURL(aligned.dataset.aerial);
});

const study = { lat: 36.16849, lon: -80.36104 };
function surveyResponse(url, wrongCrs = false) {
  const p = url.searchParams;
  const west = +p.get("west"), north = +p.get("north"), width = +p.get("columns"), height = +p.get("rows");
  const step = (+p.get("east") - west) / width;
  const values = new Uint8Array(width * height).fill(95);
  values[1] = 255;
  return new Response(writeArrayBuffer(values, {
    width, height, ProjectedCSTypeGeoKey: wrongCrs ? 32616 : +p.get("epsg"), ModelTiepoint: [0, 0, 0, west, north, 0],
    ModelPixelScale: [step, step, 0], GDAL_NODATA: "255",
  }), { headers: { "Content-Type": "image/tiff", "X-Terrain-Quality": "bare-earth",
    "X-Terrain-Native-Meters": "1", "X-Raster-Source-Ids": "41" } });
}

test("validated terrain is usable before imagery and only current, registered imagery can commit", async t => {
  const { loadLiveTerrain } = await import("../live-terrain.mjs");
  const requests = [];
  let release;
  t.mock.method(globalThis, "fetch", async raw => {
    const url = new URL(raw, "https://test.invalid");
    requests.push(url.pathname);
    if (url.pathname === "/api/us/elevation") return surveyResponse(url);
    if (url.pathname === "/api/remote/earth") return Response.json({ features: [] });
    const { promise, resolve } = Promise.withResolvers();
    release = (offset = 0) => resolve(new Response(imageryHeader(+url.searchParams.get("columns") + offset, +url.searchParams.get("rows")), {
      headers: { "Content-Type": "image/png", "X-Imagery-Credit": "Test imagery", "X-Imagery-Coverage": "partial",
        "X-Acquisition-Date": "2025-07-04", "X-Imagery-Native-Meters": "0.6", "X-Raster-Source-Ids": "22" }
    }));
    return promise;
  });
  for (const mode of ["ok", "cancelled", "superseded", "resized", "misregistered"]) {
    const controller = new AbortController();
    requests.length = 0;
    const { site, loadImagery } = await loadLiveTerrain({ ...study, signal: controller.signal });
    const { dataset } = site;
    assert.deepEqual(requests, ["/api/us/elevation"]);
    assert.equal(dataset.planningAllowed, true);
    assert.equal(dataset.elevations[1], dataset.noData);
    const detail = dataset.detailSource;
    assert.ok(detail.elevationSpacing);
    let current = true;
    const pending = loadImagery(() => current);
    assert.equal(requests[1], "/api/us/imagery");
    assert.equal(dataset.aerial, undefined);
    if (mode === "cancelled") controller.abort();
    if (mode === "superseded") current = false;
    if (mode === "resized") dataset.referenceFrame[0]++;
    release(mode === "misregistered" ? 1 : 0);
    if (mode === "cancelled") await assert.rejects(pending, { name: "AbortError" });
    else await pending;
    if (mode === "ok") {
      assert.match(dataset.aerial, /^blob:/);
      assert.equal(dataset.aerialCredit, "Test imagery");
      assert.equal(dataset.aerialDate, "2025-07-04");
      assert.equal(dataset.imageryCoverage, "partial");
      assert.ok(dataset.detailSource.imagerySpacing);
      assert.equal(dataset.detailSource.elevationSpacing, detail.elevationSpacing);
      URL.revokeObjectURL(dataset.aerial);
    } else {
      assert.equal(dataset.aerial, undefined);
      assert.equal(dataset.detailSource, detail);
      assert.equal(dataset.aerialCredit, undefined);
    }
  }
});

test("denial, cooldown and invalid elevation stop the selection without another provider or imagery", async t => {
  let status;
  const calls = [];
  t.mock.method(globalThis, "fetch", async raw => {
    const url = new URL(raw, "https://test.invalid");
    calls.push(url.pathname);
    if (status === "crs") return surveyResponse(url, true);
    return new Response(null, { status, headers: { "Retry-After": "35" } });
  });
  for (status of [401, 403, 429, 413, 400, 503, "crs"]) {
    calls.length = 0;
    await assert.rejects(loadLiveProperty(study));
    assert.deepEqual(calls, ["/api/us/elevation"], String(status));
  }
});

test("a provider outage followed by empty alternatives is distinct from a confirmed gap", async t => {
  let outage;
  const requests = [];
  t.mock.method(globalThis, "fetch", async raw => {
    const url = new URL(raw, "https://test.invalid");
    requests.push(url.pathname);
    return new Response(null, { status: outage && url.pathname === "/api/us/elevation" ? 502 : 404 });
  });
  for (outage of [false, true]) {
    requests.length = 0;
    await assert.rejects(loadLiveProperty(study), outage ? /temporarily unavailable/ : /No public|No usable/);
    assert.equal(requests.filter(path => path === "/api/us/elevation").length, 1);
    assert.equal(requests.filter(path => path === "/api/remote/gem").length, 1);
    assert.equal(requests.length, 4);
  }
});

test("a failed point survey reports an outage independently of a valid no-data response", async t => {
  const { surveyAtPoint } = await import("../live-terrain.mjs");
  let status = 404;
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status }));
  assert.equal(await surveyAtPoint(study), null);
  status = 502;
  await assert.rejects(surveyAtPoint(study), /unavailable/);
  status = 403;
  await assert.rejects(surveyAtPoint(study), { reason: "denied" });
});

test("the imagery deadline covers all optional work and rules out a late alternate request", async t => {
  const { loadLiveTerrain } = await import("../live-terrain.mjs");
  const timer = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", ms => ms === 35_000 ? timer.signal : timeout(ms));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (raw, init) => {
    const url = new URL(raw, "https://test.invalid");
    calls.push(url.pathname);
    if (url.pathname === "/api/us/elevation") return surveyResponse(url);
    timer.abort(new DOMException("Deadline reached", "TimeoutError"));
    init.signal.throwIfAborted();
  });
  const { site, loadImagery } = await loadLiveTerrain(study);
  assert.match(await loadImagery(), /temporarily unavailable/);
  assert.deepEqual(calls, ["/api/us/elevation", "/api/us/imagery"]);
  assert.equal(site.dataset.planningAllowed, true);
  assert.equal(site.dataset.aerial, undefined);
});

test("no unreviewed recipient after empty, slow or failed USGS imagery", async t => {
  const {loadLiveTerrain}=await import("../live-terrain.mjs");
  const calls=[];
  let status;
  t.mock.method(globalThis,"fetch",async (raw,init)=>{
    const url = new URL(raw, "https://test.invalid");
    calls.push(url.pathname);
    if(url.pathname==="/api/us/elevation")return surveyResponse(url);
    if(status===0)throw new DOMException("Delayed","TimeoutError");
    return new Response(null,{status});
  });
  for(status of [404,503,0]){
    calls.length=0;
    const task=await loadLiveTerrain(study);
    await task.loadImagery();
    assert.deepEqual(calls,["/api/us/elevation","/api/us/imagery"]);
    assert.equal(task.imageryContext.dataset,task.site.dataset);
    assert.equal(task.imageryContext.discovery.requests,31);
    assert.equal(task.imageryContext.zoom.requests,32);
    assert.equal("imageryContext" in task.site.dataset,false);
    assert.equal("imageryContext" in task.site,false);
  }
});

for (const status of [401, 403, 410]) {
  test("no further provider receives the frame after " + status, async t => {
    const { loadLiveTerrain } = await import("../live-terrain.mjs");
    const calls = [];
    let allowTerrain = false;
    t.mock.method(globalThis, "fetch", async raw => {
      const url = new URL(raw, "https://test.invalid");
      calls.push(url.pathname);
      if (allowTerrain && url.pathname === "/api/us/elevation") return surveyResponse(url);
      return new Response(null, {status});
    });
    await assert.rejects(loadLiveTerrain(study), {status});
    assert.deepEqual(calls, ["/api/us/elevation"]);
    allowTerrain = true;
    calls.length = 0;
    const { loadImagery } = await loadLiveTerrain(study);
    if (status === 410) await loadImagery();
    else await assert.rejects(loadImagery(), {status});
    assert.deepEqual(calls, ["/api/us/elevation", "/api/us/imagery"]);
  });
}

function photoResponse(url) {
  const p = url.searchParams;
  return new Response(imageryHeader(+p.get("columns"), +p.get("rows")), { headers: {
    "Content-Type":"image/png", "X-Imagery-Credit":"Test imagery", "X-Imagery-Coverage":"partial",
    "X-Acquisition-Date":"2025-07-04", "X-Imagery-Native-Meters":"0.6", "X-Raster-Source-Ids":"22",
  } });
}
const detailRequest = { bounds:[0,0,200,200], pixels:128, elevation:true, imagery:true, display:true };

test("only current display imagery reports a failed zoom, without retrying or removing the original", async t => {
  const {loadLiveTerrain} = await import("../live-terrain.mjs");
  const notices = [], crops = [];
  let fail = false, cancel;
  t.mock.method(globalThis,"fetch",async raw => {
    const url = new URL(raw,"https://test.invalid");
    if (!fail) return url.pathname === "/api/us/elevation" ? surveyResponse(url) : photoResponse(url);
    crops.push(url.pathname);
    cancel?.abort();
    return new Response(null,{status:503});
  });
  const {loadImagery,imageryContext,site:{dataset}} = await loadLiveTerrain(study);
  await loadImagery();
  const original = dataset.aerial;
  t.after(() => URL.revokeObjectURL(original));
  imageryContext.onLimit = error => notices.push(error.status);
  const photo = {...detailRequest,elevation:false};
  fail = true;
  await requestPropertyDetail(dataset,{...detailRequest,imagery:false});
  await requestPropertyDetail(dataset,{...photo,display:false});
  cancel = new AbortController();
  await assert.rejects(requestPropertyDetail(dataset,photo,cancel.signal), {name:"AbortError"});
  assert.deepEqual(notices,[]);
  cancel = undefined;
  const frame = await requestPropertyDetail(dataset,photo);
  assert.deepEqual(notices,[503]);
  assert.deepEqual(crops,["/api/us/elevation","/api/us/imagery","/api/us/imagery","/api/us/imagery"]);
  assert.equal(frame.image,undefined);
  assert.equal(dataset.aerial,original);
  assert.ok(!dataset.aerialClipped);
});

test("a cancelled or dimension-changing aerial decode cannot publish an overview", async t => {
  const { loadLiveTerrain } = await import("../live-terrain.mjs");
  t.mock.method(globalThis, "fetch", async raw => {
    const url = new URL(raw, "https://test.invalid");
    return url.pathname === "/api/us/elevation" ? surveyResponse(url) : photoResponse(url);
  });
  const before = { createImageBitmap: globalThis.createImageBitmap, document: globalThis.document };
  t.after(() => Object.assign(globalThis, before));
  const preparing = Promise.withResolvers();
  let resized = false, closed = 0, canvas, normalized;
  globalThis.createImageBitmap = async blob => {
    const view = new DataView(await blob.arrayBuffer());
    return { width: view.getUint32(16) + Number(resized), height: view.getUint32(20), close() { closed++; } };
  };
  globalThis.document = { createElement() {
    return canvas = {
      getContext: () => ({
        drawImage() {},
        getImageData(x, y, w, h) {
          const data = new Uint8ClampedArray(w * h * 4);
          data.set([0, 0, 255, 127, 0, 0, 0, 255, 0, 0, 1, 255]);
          return { data };
        },
        putImageData({ data }) { normalized = [...data.slice(0, 12)]; },
      }),
      toBlob(done) { preparing.resolve(done); },
    };
  } };
  const controller = new AbortController();
  const { site, loadImagery } = await loadLiveTerrain({ ...study, signal: controller.signal });
  const pending = loadImagery();
  const finishEncoding = await Promise.race([preparing.promise, pending.then(() => assert.fail("published before coverage validation"))]);
  assert.deepEqual(normalized, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 255]);
  assert.deepEqual([canvas.width, canvas.height], [465, 465]);
  controller.abort();
  finishEncoding(new Blob(["cleaned"], { type: "image/png" }));
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(site.dataset.aerial, undefined);
  assert.deepEqual([canvas.width, canvas.height, closed], [0, 0, 1]);
  resized = true;
  globalThis.document.createElement = () => assert.fail("resized pixels must fail before canvas allocation");
  const second = await loadLiveTerrain(study);
  assert.match(await second.loadImagery(), /did not match the requested grid/);
  assert.equal(second.site.dataset.aerial, undefined);
  assert.equal(closed, 2);
});

test("only the registered display crop reports USGS pixels, with transparent holes and measured pitch", async t => {
  const {loadLiveTerrain} = await import("../live-terrain.mjs");
  t.mock.method(globalThis, "fetch", async raw => {
    const url = new URL(raw, "https://test.invalid");
    return url.pathname === "/api/us/elevation" ? surveyResponse(url) : photoResponse(url);
  });
  const before = {createImageBitmap:globalThis.createImageBitmap, document:globalThis.document,ImageData:globalThis.ImageData};
  t.after(() => Object.assign(globalThis,before));
  globalThis.ImageData = class { constructor(data) { this.data=data; } };
  let closed = 0;
  globalThis.createImageBitmap = async blob => {
    const image = new DataView(await blob.arrayBuffer());
    return {width:image.getUint32(16), height:image.getUint32(20), close:() => closed++};
  };
  const reads = [];
  let painted, empty = false;
  globalThis.document = {createElement: () => {
    const ctx = {
      drawImage() {},
      getImageData(x,y,w,h) {
        reads.push([x,y,w,h]);
        const data = new Uint8ClampedArray(w*h*4);
        if (empty) return {data};
        data.fill(255);
        if (w===4) {
          data[7] = 0;
          data[11] = 127;
          data[19] = 0;
        }
        return {data};
      },
      putImageData({data}) { painted = data; },
    };
    ctx.canvas = {getContext: () => ctx};
    return ctx.canvas;
  }};
  const controller = new AbortController();
  const {site:{dataset}, loadImagery} = await loadLiveTerrain({...study,signal:controller.signal});
  await loadImagery();
  t.after(() => URL.revokeObjectURL(dataset.aerial));
  assert.deepEqual(reads.splice(0), [[0,0,465,465]], "check the original before publishing the blob");
  // The 4 × 3 padded 0.6 m request is clipped to 3 × 2 display cells.
  const [left,top,right,bottom] = [30,60,32.15,61.55].map(m => m/.3048);
  const options = {bounds:[left,top,right,bottom],pixels:256,imagery:true};
  const original = await requestPropertyDetail(dataset,options);
  assert.equal(original.sample, undefined);
  assert.equal(original.credits, undefined);
  assert.deepEqual(reads, [[0,0,4,3]], "read the supplied pixels before removing padding");
  assert.equal(original.degraded,true, "the complete source grid is required for a sharper JPEG");
  assert.equal(painted[11],127, "raw detail preserves alpha for model validation");
  original.close();
  const tile = await requestPropertyDetail(dataset,{...options,display:true});
  assert.equal(typeof tile.sample, "function");
  assert.deepEqual(reads, [[0,0,4,3],[0,0,4,3]]);
  assert.equal(painted[11], 0, "fractional alpha cannot tint an overview fallback");
  assert.deepEqual(tile.credits, ["Test imagery"]);
  assert.equal(tile.degraded, true);
  assert.ok(!tile.replace, "transparent detail must reveal the overview");
  assert.equal(closed, 3);
  const label = tile.sample(left,top);
  assert.match(label, /Detail pixel.*Tile date 2025-07-04.*local day unknown.*Test imagery.*0\.6 m at source.*0\.775 m delivered/);
  const center = [(left+right)/2, (top+bottom)/2];
  assert.equal(tile.sample(center[0],top), "");
  assert.equal(tile.sample(right-.01,top), "");
  assert.equal(tile.sample(left,bottom-.01), "");
  assert.equal(tile.sample(right-.01,bottom-.01), label);
  for (const point of [[left-1,top],[right,top],[left,top-1],[left,bottom],[NaN,top]]) assert.equal(tile.sample(...point),"");
  tile.close();
  assert.equal(tile.image.width,0);
  assert.equal(tile.sample(left,top), label, "Map and 3D release each tile after composing it");
  empty = true;
  const gap = await requestPropertyDetail(dataset,{...options,display:true});
  assert.deepEqual(gap.credits, []);
  assert.equal(gap.sample(left,top), "");
  assert.ok(!gap.replace);
  gap.close();
  controller.abort();
  assert.equal(tile.sample(left,top), "");
});

test("rejected overviews block every following image and elevation crop, including a retry", async t => {
  let status, calls;
  t.mock.method(globalThis, "fetch", async raw => {
    const url = new URL(raw, "https://test.invalid");
    calls++;
    if (url.pathname === "/api/us/elevation") return surveyResponse(url);
    return new Response(null, { status });
  });
  const { loadLiveTerrain } = await import("../live-terrain.mjs");
  for (status of [401,403,410]) {
    calls = 0;
    const { site, loadImagery } = await loadLiveTerrain(study);
    if (status === 410) assert.match(await loadImagery(), /no longer/);
    else await assert.rejects(loadImagery(), { status });
    await assert.rejects(requestPropertyDetail(site.dataset, detailRequest), { status });
    if (status === 410) assert.match(await loadImagery(), /no longer/);
    else await assert.rejects(loadImagery(), { status });
    assert.equal(calls, 2);
  }
});

for (const mode of ["overview pending", "elevation refused", "imagery refused"]) {
  test("a refusal immediately invalidates an in-flight sibling with " + mode, async t => {
    const { loadLiveTerrain } = await import("../live-terrain.mjs");
    const slow = Promise.withResolvers();
    let ready = false, delayed, calls = 0;
    const refused = mode === "imagery refused" ? "/api/us/imagery" : "/api/us/elevation";
    const status = mode === "imagery refused" ? 403 : 401;
    t.mock.method(globalThis, "fetch", async (raw, init) => {
      const url = new URL(raw, "https://test.invalid");
      calls++;
      if (ready) {
        if (url.pathname === refused) return new Response(null, {status});
        delayed = init.signal;
        await slow.promise; // synthetic transport deliberately ignores cancellation
      }
      return url.pathname === "/api/us/elevation" ? surveyResponse(url) : photoResponse(url);
    });
    const { site:{dataset}, loadImagery, imageryContext } = await loadLiveTerrain(study);
    const notices = [];
    imageryContext.onDenied = value => notices.push(value);
    if (mode !== "overview pending") {
      await loadImagery();
      assert.ok(dataset.detailSource.imagerySpacing);
      t.after(() => URL.revokeObjectURL(dataset.aerial));
    }
    ready = true;
    const overview = mode === "overview pending" ? assert.rejects(loadImagery(), { status }) : null;
    const reads = assert.rejects(requestPropertyDetail(dataset, detailRequest), { status });
    await new Promise(resolve => setImmediate(resolve));
    try {
      assert.deepEqual(notices, [status]);
      assert.equal(delayed?.aborted, true);
    } finally {
      slow.resolve();
      await Promise.all([reads, overview]);
    }
    if (mode === "overview pending") assert.equal(dataset.aerial, undefined);
    const previous = calls;
    await assert.rejects(requestPropertyDetail(dataset, detailRequest), { status });
    assert.equal(calls, previous);
    assert.deepEqual(notices, [status]);
  });
}

test("abandoning a live study fences terrain detail even before its overview arrives", async t => {
  const { loadLiveTerrain } = await import("../live-terrain.mjs");
  let calls = 0;
  t.mock.method(globalThis, "fetch", async raw => {
    calls++;
    const url = new URL(raw, "https://test.invalid");
    return url.pathname === "/api/us/elevation" ? surveyResponse(url) : photoResponse(url);
  });
  for (const loaded of [false, true]) {
    const controller = new AbortController();
    const { site:{dataset}, loadImagery } = await loadLiveTerrain({...study,signal:controller.signal});
    if (loaded) {
      await loadImagery();
      URL.revokeObjectURL(dataset.aerial);
    }
    const previous = calls;
    controller.abort();
    assert.ok(!dataset.detailSource?.imagerySpacing);
    await assert.rejects(requestPropertyDetail(dataset, detailRequest), { name:"AbortError" });
    await assert.rejects(loadImagery(), { name:"AbortError" });
    assert.equal(calls, previous);
  }
});

test("a cross-border terrain survey outside the imagery mask keeps the reviewed lookup available", async t => {
  const {loadLiveTerrain} = await import("../live-terrain.mjs");
  const {StudyImages} = await import("../landscape/imagery-discovery.ts");
  const calls = [];
  t.mock.method(globalThis,"fetch", async raw => {
    const url = new URL(raw,"https://test.invalid");
    calls.push(url.pathname);
    if (url.pathname === "/api/us/elevation") return surveyResponse(url);
    if (url.pathname === "/api/remote/earth") return Response.json({features:[]});
    return new Response(null,{status:url.pathname === "/api/us/imagery" ? 400 : 404});
  });
  const {loadImagery,imageryContext: context} = await loadLiveTerrain({
    lat:48.999, lon:-110,
    boundary:[[[-110.02,48.995],[-109.98,48.995],[-109.98,49.005],[-110.02,49.005],[-110.02,48.995]]],
  });
  assert.equal(context.domestic,true);
  const notice = await loadImagery();
  assert.ok(!calls.includes("/api/us/imagery") && !calls.includes("/api/remote/earth"));
  assert.match(notice,/outside|eligible/i);
  assert.equal(context.discovery.stopped,undefined);
  const library = new StudyImages(context);
  assert.ok(library.targets.some(t => t.id === "sentinel-2"));
  await library.load("sentinel-2",context.signal,{start:"2024-06-01", end:"2024-06-02"});
  assert.equal(calls.filter(path => path === "/api/remote/earth").length,1);
  assert.match(library.reports.at(-1),/2024-06-01 to 2024-06-02 UTC.*0 records returned.*No eligible scenes.*No usable/i);
});

test("the initial USGS overview, catalog and tiles share one 35 s deadline, later explicit searches are independent", async t => {
  const {loadLiveTerrain} = await import("../live-terrain.mjs");
  const {beginImagery} = await import("../landscape/imagery-session.ts");
  const {parseImageryRequest} = await import("../shared/providers/imagery-contract.ts");
  const clocks=[], starts=[];
  let now=0, later=false;
  t.mock.method(AbortSignal,"timeout",ms=>{
    const owner=new AbortController();
    clocks.push({owner,at:now+ms});
    return owner.signal;
  });
  function advance(seconds) {
    now+=seconds*1000;
    for(const {at,owner} of clocks)
      if(now>=at) owner.abort(new DOMException("Time limit","TimeoutError"));
  }
  t.mock.method(globalThis,"fetch", async raw=>{
    const url=new URL(raw,"https://test.invalid");
    if (url.pathname==="/api/us/elevation") return surveyResponse(url);
    starts.push(now/1000);
    if (url.pathname==="/api/us/imagery") {
      advance(7);
      const response=photoResponse(url);
      response.headers.set("X-Imagery-Delivery","usgs-naip");
      return response;
    }
    const {pins,frame,delivery}=parseImageryRequest(url);
    assert.equal(delivery.id,"usgs-naip");
    if (later) return new Response(null,{status:404});
    if (pins) {
      advance(19);
      return new Response(null,{status:503});
    }
    advance(10);
    const {west,south,east,north}=frame;
    const rings=[[[west,south],[west,north],[east,north],[east,south],[west,south]]];
    const items=[41,42].map(id=>({id,revision:"a".repeat(64),native:.3,year:2024,date:"2024-06-01",rings}));
    return Response.json({version:1,delivery:delivery.id,frame,items,exposures:[],limited:false});
  });
  const {loadImagery,imageryContext:context}=await loadLiveTerrain(study);
  await loadImagery();
  assert.equal(context.overviewService,"usgs-naip");
  const session=beginImagery(context,()=>{});
  t.after(()=>{session.dispose();URL.revokeObjectURL(context.dataset.aerial);});
  await session.ready();
  assert.deepEqual(starts,[0,7,17],"no new automatic tile at second 36");
  assert.equal(context.discovery.requests,29);
  assert.match(session.notice,/time limit/i);
  assert.ok(context.dataset.aerial.startsWith("blob:"));
  later=true;
  await session.search("usgs-naip");
  assert.deepEqual(starts,[0,7,17,36]);
  assert.equal(context.discovery.requests,28);
});

test("US original asks for an alpha mask and distinguishes older opaque responses", async t => {
  const {loadLiveTerrain}=await import("../live-terrain.mjs");
  const requests=[];
  let kind;
  t.mock.method(globalThis,"fetch",async raw=>{
    const url=new URL(raw,"https://test.invalid");
    if(url.pathname==="/api/us/elevation") return surveyResponse(url);
    requests.push(url);
    const w=+url.searchParams.get("columns"), h=+url.searchParams.get("rows");
    const bytes=new Uint8Array(32), view=new DataView(bytes.buffer);
    if (kind==="jpeg") {
      bytes.set([255,216,255,192,0,17,8]);
      view.setUint16(7,h);
      view.setUint16(9,w);
    } else {
      bytes.set(new Uint8Array(imageryHeader(w,h)));
      view.setUint32(8,13);
      bytes.set([8,kind==="rgba" ? 6 : 2],24);
    }
    return new Response(bytes,{headers:{"Content-Type":kind==="jpeg"?"image/jpeg":"image/png",
      "X-Imagery-Coverage":"footprint","X-Imagery-Native-Meters":"0.6","X-Raster-Source-Ids":"41",
      "X-Acquisition-Date":"2025-06-18","X-Imagery-Delivery":"usgs-naip"}});
  });
  for(kind of ["rgba","jpeg","rgb"]) {
    const {loadImagery,imageryContext:context}=await loadLiveTerrain(study);
    await loadImagery();
    t.after(()=>URL.revokeObjectURL(context.dataset.aerial));
    assert.ok(context.dataset.aerial.startsWith("blob:"));
    assert.deepEqual(requests.at(-1).searchParams.getAll("mask"),["1"]);
    assert.equal(context.overviewAlpha,kind==="rgba");
    assert.equal(!!context.dataset.aerialMaskUnknown,kind!=="rgba");
    assert.ok(!Object.keys(context.dataset).includes("aerialMaskUnknown"));
    if (kind !== "rgba") {
      const {encodeGrid} = await import("../landscape/project-grid.ts");
      const {projectImage,canRefine} = await import("../landscape/project-imagery.ts");
      const {modelImage} = await import("../landscape/imagery-regions.ts");
      assert.equal(modelImage(context.dataset),undefined);
      assert.equal(canRefine(context.dataset),false);
      assert.deepEqual(await projectImage(context.dataset,true),{image:undefined,refined:false});
      const grid = encodeGrid(context.dataset, "data:image/jpeg;base64,/9j/AA==");
      assert.equal(grid.aerial,undefined);
      assert.equal(grid.aerialDate,undefined);
    }
    assert.equal(context.dataset.detailSource.imagerySpacing !== null,kind==="rgba");
    assert.equal(context.overviewService,"usgs-naip");
    assert.equal(context.discovery.requests,31);
  }
  assert.equal(requests.length,3);
  // Even if the overview was masked, an intervening Worker change must
  // not silently introduce an opaque detail or project replacement.
  kind="rgba";
  const {loadImagery,site:{dataset}}=await loadLiveTerrain(study);
  await loadImagery();
  t.after(()=>URL.revokeObjectURL(dataset.aerial));
  kind="jpeg";
  const previous=globalThis.createImageBitmap;
  let decoded=0;
  globalThis.createImageBitmap=async()=>{ decoded++; throw Error("unexpected image decode"); };
  t.after(()=>{globalThis.createImageBitmap=previous;});
  for (const display of [false,true]) {
    const {image}=await requestPropertyDetail(dataset,{ ...detailRequest,elevation:false,display });
    assert.equal(image,undefined);
  }
  assert.equal(requests.length,6);
  assert.equal(decoded,0);
  dataset.aerialClipped=true;
  await requestPropertyDetail(dataset,{...detailRequest,elevation:false});
  assert.equal(requests.length,6,"a catalog exclusion blocks an unverified direct crop");
});

for (const { pair, expected } of refusals) {
  test("live detail applies the strongest simultaneous refusal " + pair, async t => {
    const fetch = t.mock.method(globalThis, "fetch", async raw => {
      const url = new URL(raw, "https://test.invalid");
      return url.pathname === "/api/us/elevation" ? surveyResponse(url) : photoResponse(url);
    });
    const { site: { dataset }, loadImagery, imageryContext } = await loadLiveTerrain(study);
    const notices = [];
    imageryContext.onDenied = status => notices.push(status);
    await loadImagery();
    t.after(() => URL.revokeObjectURL(dataset.aerial));
    const start = fetch.mock.callCount();
    fetch.mock.mockImplementation(simultaneous(pair));
    await assert.rejects(requestPropertyDetail(dataset, detailRequest), { status: expected });
    assert.deepEqual(notices, [expected]);
    assert.equal(imageryContext.denied, expected);
    await assert.rejects(requestPropertyDetail(dataset, detailRequest), { status: expected });
    assert.equal(fetch.mock.callCount() - start, 2);
  });
}
