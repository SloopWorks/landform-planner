import assert from "node:assert/strict";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import { loadLiveProperty, makeArea, makeFrame, normalizeElevation, projectDetailFrame, registeredDetailElevation, requestPropertyDetail } from "../live-terrain.mjs";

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
  const bytes = new DataView(new ArrayBuffer(24));
  bytes.setUint32(0, 0x89504e47);
  bytes.setUint32(4, 0x0d0a1a0a);
  bytes.setUint32(12, 0x49484452);
  bytes.setUint32(16, width);
  bytes.setUint32(20, height);
  return bytes.buffer;
}

test("live viewport loads are independently bounded and pinned, and old cached overviews degrade safely", async t => {
  const requested = [];
  let oldCache = false;
  let wrongElevation = false;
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
        "X-Terrain-Native-Meters": surveySpacing, "X-Terrain-Vertical-Datum": "NAVD88",
        ...(!oldCache && { "X-Raster-Source-Ids": pin && wrongElevation ? "99" : "41" })
      } });
    }
    assert.equal(url.pathname, "/api/us/imagery");
    return new Response(imageryHeader(width, height), { headers: {
      "Content-Type": "image/png", "X-Imagery-Native-Meters": .3,
      ...(!oldCache && { "X-Raster-Source-Ids": "42" })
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
  assert.equal(disposed, 1);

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
  assert.equal(disposed, 3);
  holdElevation = false;
  const priorInvalid = requested.length;
  assert.equal(await requestPropertyDetail(dataset, { bounds, pixels: 1025, imagery: true }), null);
  assert.deepEqual(await requestPropertyDetail(dataset, { bounds, pixels: 1, imagery: true }), { bounds });
  assert.equal(requested.length, priorInvalid);
  surveySpacing = .5;
  const finerSurvey = await loadLiveProperty({ lat: 36.16849, lon: -80.36104 });
  assert.equal(finerSurvey.dataset.detailSource.elevationSpacing, .75 * ft);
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

test("a fallback elevation grid retries only successful aerial crops with changed bounds", async t => {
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
    if (url.pathname === "/api/us/elevation") return new Response(null, { status: 404 });
    if (url.pathname === "/api/us/imagery") {
      const p = url.searchParams;
      photos.push(["west", "south", "east", "north"].map(key => Number(p.get(key))));
      return available ? new Response(imageryHeader(+p.get("columns"), +p.get("rows")), {
        headers: { "Content-Type": "image/png" }
      }) : new Response(null, { status: 503 });
    }
    if (url.hostname === "storage.googleapis.com") return new Response(tile, { status: 206, headers: {
      "Content-Range": `bytes 0-${tile.byteLength-1}/${tile.byteLength}`, "Content-Length": tile.byteLength
    } });
    satelliteQueries++;
    return Response.json({ features: [] });
  });
  const fallback = await loadLiveProperty(point);
  assert.equal(fallback.dataset.aerial, undefined);
  assert.equal(photos.length, 1);
  assert.equal(satelliteQueries, 1);
  available = true;
  photos.length = 0;
  const aligned = await loadLiveProperty(point);
  assert.equal(photos.length, 2);
  assert.notDeepEqual(photos[0], photos[1]);
  assert.deepEqual(photos[1], aligned.dataset.referenceFrame);
  assert.equal(aligned.dataset.aerialType, "Aerial imagery");
  URL.revokeObjectURL(aligned.dataset.aerial);
});
