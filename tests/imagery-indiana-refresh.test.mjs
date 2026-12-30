import assert from "node:assert/strict";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import { chooseImagery } from "../landscape/imagery-choice.ts";
import { StudyImages } from "../landscape/imagery-discovery.ts";
import { fieldMask } from "../landscape/imagery-window.ts";
import { zoomRead } from "../landscape/imagery-zoom.ts";
import worker from "../worker/index.mjs";

const frame = { epsg: 32616, west: 585000, south: 4428000, east: 585128, north: 4428016, columns: 128, rows: 16 };
const { west, south, east, north } = frame;
const geometry = { rings: [[[west,south],[west,north],[east,north],[east,south],[west,south]]] };
const fine = "in-current:7", coarse = "in-current:8";
const preference = { priority: "detail" };

function tile(OBJECTID, Image_Year, Pixel_Size = "6 inch", LowPS = 0.1524) {
  return { geometry, attributes: {
    OBJECTID, Name: "Synthetic_" + OBJECTID, Category: 1, Collection: "Synthetic county",
    Image_Year, Pixel_Size, LowPS,
  } };
}

function raster(params) {
  const [width, height] = params.get("size").split(",").map(Number);
  const [x, y, right, top] = params.get("bbox").split(",").map(Number);
  const [id] = JSON.parse(params.get("mosaicRule")).lockRasterIds;
  const bytes = writeArrayBuffer(new Uint8Array(width * height * 3).fill(id * 10), {
    width, height, BitsPerSample: [8,8,8], SampleFormat: [1,1,1], SamplesPerPixel: 3, PhotometricInterpretation: 2,
    GTRasterTypeGeoKey: 1, GTModelTypeGeoKey: 1, ProjectedCSTypeGeoKey: frame.epsg,
    ModelTiepoint: [0,0,0,x,top,0], ModelPixelScale: [(right-x)/width,(top-y)/height,0],
  });
  return new Response(bytes, { headers: { "Content-Type": "image/tiff" } });
}

async function study(t, change) {
  const width = (east - west) / 0.3048, height = (north - south) / 0.3048;
  const dataset = { width, height, live: true };
  const site = { dataset, boundary: [[0,0],[width,0],[width,height],[0,height]] };
  const signal = new AbortController().signal;
  const library = new StudyImages({
    frame, dataset, site, signal, domestic: true,
    discovery: { requests: 32, remaining: 40 * 1024 * 1024 },
    zoom: { requests: 32, remaining: 64 * 1024 * 1024 },
  });
  let repeat = false;
  const statuses = new Map();
  t.mock.method(globalThis, "fetch", async (raw, init) => {
    if (String(raw).startsWith("/api/")) {
      const url = new URL(raw, "http://127.0.0.1");
      const response = await worker.fetch(new Request(url, init), { LOCAL_TERRAIN: "1" }, {});
      if (repeat) statuses.set(url.searchParams.get("pins")?.split(".")[0] ?? "catalog", response.status);
      return response;
    }
    const url = new URL(raw);
    assert.equal(url.hostname, "di-ingov.img.arcgis.com");
    if (url.pathname.endsWith("/exportImage")) return raster(url.searchParams);
    assert.ok(url.pathname.endsWith("/query"));
    if (repeat && change === "outage") return new Response(null, { status: 502 });
    const selected = / IN \((\d+)\)/.exec(url.searchParams.get("where"));
    const rows = [tile(8, 2023), tile(7, 2024, "3-inch", repeat ? 1 : 0.0762)];
    // Twelve newer eligible tiles push the still-valid six-inch pin off the page.
    if (repeat && change === "limited") rows.unshift(...Array.from({ length: 12 }, (_, i) => tile(10 + i, 2024)));
    const features = selected ? rows.filter(f => f.attributes.OBJECTID === +selected[1]) : rows;
    return Response.json({ features, spatialReference: { wkid: frame.epsg } });
  });
  const previous = { document: globalThis.document, ImageData: globalThis.ImageData };
  t.after(() => Object.assign(globalThis, previous));
  globalThis.ImageData = class {};
  globalThis.document = { createElement: () => ({ getContext: () => ({ putImageData() {} }) }) };

  const refresh = () => library.load("in-current", signal);
  const mask = fieldMask(site, library.grid);
  const choose = () => chooseImagery(library.items, mask, preference);
  const zoom = () => zoomRead(library, choose(), preference, signal)([0,0,20,20], 80, signal);
  await refresh();
  assert.deepEqual(library.items.map(i => [i.id, i.native]), [[fine, 0.0762], [coarse, 0.1524]]);
  assert.deepEqual([...library.pins.keys()], [fine, coarse]);
  const initial = choose();
  assert.ok(initial.total > 0);
  assert.deepEqual(initial.valid, [initial.total, initial.total]);
  assert.deepEqual(initial.selected, [initial.total, 0]);
  repeat = true;
  return { library, statuses, refresh, zoom, choose };
}

test("Indiana zoom rejects contradictory LowPS with 409 and keeps the six-inch alternative", async t => {
  const { library, statuses, zoom, choose } = await study(t, "conflict");
  await assert.rejects(zoom(), { name: "AbortError" });
  assert.equal(statuses.get("7"), 409);
  assert.deepEqual([...library.pins.keys()], [coarse]);
  assert.deepEqual(library.items.map(i => i.id), [coarse]);
  const choice = choose();
  assert.deepEqual(choice.selected, [choice.total]);
});

for (const change of ["complete", "limited"]) {
  test("Indiana " + change + " catalog withdraws only the pin with contradictory LowPS", async t => {
    const { library, refresh, choose } = await study(t, change);
    const alternative = library.pins.get(coarse);
    await refresh();
    assert.match(library.reports.join("\n"), /Skipped 1 tile .*pixel sizes disagree/i);
    assert.equal(library.pins.has(fine), false);
    assert.equal(library.items.some(i => i.id === fine), false);
    assert.equal(library.pins.get(coarse), alternative);
    assert.equal(library.pins.size, change === "limited" ? 13 : 1);
    const choice = choose();
    assert.equal(choice.valid[library.items.findIndex(i => i.id === coarse)], choice.total);
    if (change === "complete") assert.deepEqual(choice.selected, [choice.total]);
  });
}

test("an Indiana provider 502 preserves both pins on zoom and repeat discovery", async t => {
  const { library, statuses, zoom, refresh, choose } = await study(t, "outage");
  const crop = await zoom();
  assert.equal(crop.degraded, true);
  assert.match(crop.sample(10, 10), /in-current:7/);
  crop.close();
  assert.deepEqual([...library.pins.keys()], [fine, coarse]);
  assert.equal(statuses.get("7"), 502);
  await assert.rejects(refresh(), { status: 502 });
  assert.equal(statuses.get("catalog"), 502);
  assert.doesNotMatch(library.reports.join("\n"), /pixel sizes disagree/i);
  assert.deepEqual([...library.pins.keys()], [fine, coarse]);
  const choice = choose();
  assert.deepEqual(choice.valid, [choice.total, choice.total]);
  assert.deepEqual(choice.selected, [choice.total, 0]);
});
