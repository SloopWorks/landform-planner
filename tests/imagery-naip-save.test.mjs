import assert from "node:assert/strict";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import { loadLiveTerrain, requestPropertyDetail } from "../live-terrain.mjs";
import { beginImagery } from "../landscape/imagery-session.ts";
import { encodeGrid } from "../landscape/project-grid.ts";
import { canRefine, guardProjectImage, projectImage, retainProjectImage } from "../landscape/project-imagery.ts";
import worker from "../worker/index.mjs";
import { imageryService } from "./fixtures/imagery-service.mjs";

const study = { lat: 36, lon: -81, boundary: [[[-81,36],[-80.999,36],[-80.999,36.001],[-81,36.001]]] };
const overview = "data:image/jpeg;base64,/9j/AAAA", sharper = "data:image/jpeg;base64,/9j/BBBB";
const changed = { message: "Map imagery changed. Review it and save again." };
const fpacPin = 2 ** 31 + 100;

function survey(p) {
  const width = +p.get("columns"), height = +p.get("rows"), west = +p.get("west");
  const dx = (+p.get("east") - west) / width;
  const bytes = writeArrayBuffer(new Uint8Array(width * height).fill(150), {
    width, height, ProjectedCSTypeGeoKey: +p.get("epsg"), ModelTiepoint: [0,0,0,west,+p.get("north"),0],
    ModelPixelScale: [dx,dx,0],
  });
  return new Response(bytes, { headers: {
    "Content-Type": "image/tiff", "X-Terrain-Quality": "bare-earth", "X-Terrain-Native-Meters": "2",
  } });
}

// Use real header parsing, geometry, registration and save logic. Stub the
// browser codecs so a JPEG identifies which of the two frames was encoded.
function codecs(t, gap) {
  const before = { Image: globalThis.Image, ImageData: globalThis.ImageData, document: globalThis.document,
    createImageBitmap: globalThis.createImageBitmap, LandformDetail: globalThis.LandformDetail };
  t.after(() => Object.assign(globalThis, before));
  let columns, rows;
  globalThis.LandformDetail = { request: requestPropertyDetail };
  globalThis.Image = class {
    naturalWidth = columns; naturalHeight = rows;
    width = columns; height = rows;
    async decode() {}
  };
  globalThis.ImageData = class { constructor(data) { this.data = data; } };
  globalThis.createImageBitmap = async blob => {
    const b = new DataView(await blob.arrayBuffer());
    return { width: b.getUint32(16), height: b.getUint32(20), close() {} };
  };
  globalThis.document = { createElement: () => ({
    getContext() {
      return { canvas: this, drawImage() {}, putImageData() {}, getImageData(x, y, w, h) {
        const data = new Uint8ClampedArray(w * h * 4).fill(255);
        if (gap && w !== columns) data[3] = 0;
        return { data };
      } };
    },
    toDataURL(type) {
      if (type === "image/jpeg") return this.width === columns ? overview : sharper;
      return "data:image/png,preview";
    },
  }) };
  return (width, height, alpha = true) => {
    columns ??= width;
    rows ??= height;
    const png = new DataView(new ArrayBuffer(26));
    png.setUint32(0, 0x89504e47);
    png.setUint32(4, 0x0d0a1a0a);
    png.setUint32(8, 13);
    png.setUint32(12, 0x49484452);
    png.setUint32(16, width);
    png.setUint32(20, height);
    png.setUint8(24, 8);
    png.setUint8(25, alpha ? 6 : 2);
    return new Uint8Array(png.buffer);
  };
}

async function openStudy(t, mode, onCrop) {
  const fpac = mode.includes("FPAC");
  const mosaic = mode.includes("mosaic");
  const image = codecs(t, ["gap", "reduced footprint", "missing mosaic tile"].includes(mode));
  const crops = [], unexpected = [];
  let loaded = false, saving = false, catalog;
  const { provider } = imageryService({
    overviewImage: (w,h) => image(w,h, !(saving && mode === "legacy RGB")),
    onQuery(_id, features) {
      for (let i = features.length - 1; i >= 0; i--) {
        const row = features[i].attributes;
        // Keep either the one covering record or the two adjacent half tiles.
        const wanted = mosaic ? row.OBJECTID !== 100 : row.OBJECTID === 100;
        if (!wanted || (saving && mode === "missing mosaic tile" && row.OBJECTID === 202)) {
          features.splice(i, 1);
          continue;
        }
        // The 0.5 m pitch divides both study axes, so the full crop needs no padding.
        row.resolution_value = saving && mode === "native spacing" ? 1 : 0.5;
        if (saving && mode === "record date") row.acquisition_date = Date.UTC(2025,5,19);
        if (saving && mode === "reduced footprint") {
          const ring = features[i].geometry.rings[0];
          for (const point of ring) if (point[0] > ring[0][0]) point[0] = (point[0] + ring[0][0]) / 2;
        }
        if ((saving && mode === "record revision") || (loaded && mode === "first catalog revision"))
          row.download_url = "https://earthexplorer.usgs.gov/download/options/naip/999";
      }
    },
  });

  t.mock.method(globalThis, "fetch", async (raw, init) => {
    const url = new URL(raw, "http://127.0.0.1");
    const p = url.searchParams;
    if (saving && url.pathname.endsWith("/query") &&
        url.hostname === (fpac ? "apps.geo.fpac.usda.gov" : "imagery.nationalmap.gov")) {
      if (mode.startsWith("empty ")) return Response.json({ features: [] });
      if (mode === "limited pin") return Response.json({
        features: [], exceededTransferLimit: p.get("spatialRel") === "esriSpatialRelIntersects",
      });
    }
    if (url.hostname === "imagery.nationalmap.gov" && !fpac) {
      if (saving && mode === "reduced footprint" && p.get("spatialRel") === "esriSpatialRelWithin")
        return Response.json({ features: [] });
      return provider(url, init);
    }
    if (url.hostname === "apps.geo.fpac.usda.gov" && fpac) {
      const day = saving && mode === "FPAC date" ? "2025-06-19" : "2025-06-18";
      if (url.pathname.endsWith("/query")) return Response.json({ features: [{ attributes: {
        OBJECTID: 100, Category: 1, QQDATE: Date.parse(day), QQNAME: "1234567NE060",
        Name: "m_1234567_ne_17_060_" + day.replaceAll("-", "") + ".tif",
      } }] });
      const [w,h] = p.get("size").split(",").map(Number);
      return new Response(image(w,h), { headers: { "Content-Type": "image/png" } });
    }
    const direct = url.pathname === "/api/us/imagery";
    if (!String(raw).startsWith("/api/") || (!direct && url.pathname !== "/api/us/elevation" &&
        !["/api/imagery/usgs-naip/catalog", "/api/imagery/usgs-naip/image"].includes(url.pathname))) {
      unexpected.push(url.hostname + url.pathname);
      throw Error("Unexpected provider.");
    }
    if (url.pathname === "/api/us/elevation") return survey(p);
    if (url.pathname.endsWith("/catalog")) {
      if (saving && mode === "catalog outage") return new Response(null, { status: 503 });
      if (saving && mode === "limited catalog") return Response.json({ ...catalog, limited: true, items: [] });
    }
    const crop = direct && p.has("sourceIds");
    // Reproduce an inherited FPAC overview without adding automatic FPAC discovery.
    if (fpac && direct && !crop) p.set("sourceIds", String(fpacPin));
    if (crop) {
      crops.push(p.get("sourceIds"));
      if (mode === "legacy 404") return new Response(null, { status: 404 });
      if (mode === "invalid marker") return new Response(null, { status: 404, headers: { "X-Imagery-Pins": "empty-v2" } });
      if (mode === "unrelated failure") return new Response(null, { status: 503, headers: { "X-Imagery-Pins": "empty-v1" } });
      if (mode === "conflict") return new Response(null, { status: 409 });
      if (mode === "refusal") return new Response(null, { status: 403 });
      if (["outage", "catalog outage", "limited catalog"].includes(mode)) return new Response(null, { status: 503 });
    }
    const response = await worker.fetch(new Request(url, init), { LOCAL_TERRAIN: "1" }, {});
    if (url.pathname.endsWith("/catalog")) catalog = await response.clone().json();
    if (mode === "legacy masked" || (crop && mode === "missing record list"))
      response.headers.delete("X-Imagery-Records");
    if (crop) {
      onCrop?.();
      // An old response can still explicitly contradict the requested identity.
      if (mode === "different pin") {
        response.headers.delete("X-Imagery-Records");
        response.headers.set("X-Raster-Source-Ids", "999");
      }
      if (mode === "unknown date") response.headers.delete("X-Acquisition-Date");
      if (mode === "unknown spacing") response.headers.delete("X-Imagery-Native-Meters");
    }
    return response;
  });
  t.after(() => assert.deepEqual(unexpected, []));
  const { loadImagery, imageryContext: context } = await loadLiveTerrain(study);
  assert.equal(await loadImagery(), undefined);
  loaded = true;
  const { dataset, overviewPins } = context;
  const original = dataset.aerial;
  assert.equal(dataset.aerialDate, mosaic ? "2023-06-12" : "2025-06-18");
  assert.equal(dataset.aerialNativeSpacing, fpac ? 0.6 : 0.5);
  assert.equal(dataset.imageryCoverage, mosaic ? "partial" : "footprint");
  assert.deepEqual(overviewPins, fpac ? [fpacPin] : mosaic ? [202,201] : [100]);
  const session = beginImagery(context, () => {});
  t.after(() => { session.dispose(); URL.revokeObjectURL(original); });
  const check = guardProjectImage(dataset);
  assert.ok(canRefine(dataset));
  await session.ready();
  if (!fpac) assert.deepEqual(catalog.items.map(item => item.id), mosaic ? [201,202] : [100]);
  saving = true;
  if (mode === "limited catalog" || mode === "catalog outage") await session.search("usgs-naip");
  return { dataset, session, check, crops, pins: overviewPins.join(",") };
}

async function withdrawn({ dataset, session, check }) {
  assert.throws(check, changed);
  assert.equal(dataset.aerialClipped, true);
  assert.equal(session.context.denied, undefined);
  assert.ok(!session.items.some(o => o.overview));
  assert.ok(!canRefine(dataset));
  assert.ok(!retainProjectImage(dataset, overview, false, check));
  const next = await projectImage(dataset);
  assert.deepEqual(next, { image: undefined, refined: false });
  const grid = encodeGrid(dataset, next.image);
  for (const key of ["aerial", "aerialCredit", "aerialType", "aerialDate", "aerialNativeSpacing", "imageryCoverage"])
    assert.equal(grid[key], undefined, key);
}

for (const mode of ["record date", "native spacing", "record revision", "reduced footprint", "missing mosaic tile",
  "empty pin", "empty mosaic", "empty FPAC", "FPAC date", "different pin", "conflict"]) {
  test("a contradictory NAIP crop blocks the staged first save and withdraws the original · " + mode, async t => {
    const state = await openStudy(t, mode);
    const { dataset, check, crops, pins } = state;
    check();
    await assert.rejects(projectImage(dataset, true, check), changed);
    await withdrawn(state);
    assert.deepEqual(crops, [pins]);
  });
}

test("an empty NAIP subwindow keeps the original until a full-frame repeat is empty", async t => {
  const state = await openStudy(t, "empty mosaic");
  const { dataset, check, crops, pins } = state;
  const bounds = [0, 0, dataset.width / 2, dataset.height / 2];
  const detail = await requestPropertyDetail(dataset, { bounds, imagery: true, display: true, pixels: 512 });
  assert.equal(detail.image, undefined);
  assert.deepEqual(crops, [pins]);
  check();
  assert.ok(canRefine(dataset));
  await assert.rejects(projectImage(dataset, true, check), changed);
  await withdrawn(state);
  assert.deepEqual(crops, [pins, pins]);
});

test("only an active full-frame NAIP display check can withdraw the original", async t => {
  const controller = new AbortController();
  const state = await openStudy(t, "empty pin", () => controller.abort());
  const { dataset, check, crops, pins } = state;
  const request = { bounds: [0, 0, dataset.width, dataset.height], imagery: true, display: true, pixels: 512 };
  await assert.rejects(requestPropertyDetail(dataset, request, controller.signal), { name: "AbortError" });
  check();
  assert.ok(canRefine(dataset));
  const detail = await requestPropertyDetail(dataset, request);
  assert.equal(detail.image, undefined);
  await withdrawn(state);
  assert.deepEqual(crops, [pins, pins]);
});

test("the first NAIP catalog withdraws a changed source record even when the ID matches", async t => {
  const state = await openStudy(t, "first catalog revision");
  await withdrawn(state);
  assert.deepEqual(state.crops, []);
});

for (const mode of ["unchanged", "unchanged mosaic", "unchanged FPAC", "outage", "gap", "legacy RGB", "unknown date",
  "unknown spacing", "limited pin", "legacy 404", "invalid marker", "unrelated failure",
  "limited catalog", "catalog outage", "legacy masked", "missing record list"]) {
  test("a first save keeps the authorized NAIP frame · " + mode, async t => {
    const { dataset, session, check, crops, pins } = await openStudy(t, mode);
    const refined = mode.startsWith("unchanged") || mode === "legacy masked";
    const result = await projectImage(dataset, true, check);
    assert.deepEqual(result, { image: refined ? sharper : overview, refined });
    assert.deepEqual(crops, [pins]);
    assert.ok(!dataset.aerialClipped);
    const grid = encodeGrid(dataset, result.image);
    assert.equal(grid.aerial, result.image);
    assert.equal(grid.aerialDate, dataset.aerialDate);
    assert.equal(grid.imageryCoverage, dataset.imageryCoverage);
    assert.ok(retainProjectImage(dataset, result.image, result.refined, check));
    session.dispose();
    assert.deepEqual(await projectImage(dataset), result);
  });
}

test("a refused NAIP refinement ends access instead of falling back to a JPEG", async t => {
  const { dataset, session, check } = await openStudy(t, "refusal");
  await assert.rejects(projectImage(dataset, true, check), { status: 403 });
  assert.equal(session.context.denied, 403);
  assert.throws(check, changed);
});
