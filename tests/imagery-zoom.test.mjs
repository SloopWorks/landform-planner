import assert from "node:assert/strict";
import test from "node:test";
import { chooseImagery } from "../landscape/imagery-choice.ts";
import { StudyImages } from "../landscape/imagery-discovery.ts";
import { fieldMask } from "../landscape/imagery-window.ts";
import { zoomRead } from "../landscape/imagery-zoom.ts";
import worker from "../worker/index.mjs";
import { colors, imageryService, primaryFrame as frame } from "./fixtures/imagery-service.mjs";

// The 0.8 m preview samples +255.6 and +256.4 m. The last detailed
// center is +255.846 m, just inside the neighboring tile at +255.7 m.
const feet = (m) => m / 0.3048;
const bounds = [248, 248, 256, 256].map(feet);
const collection = "usgs-naip:2023-06-12";

async function neighbors(t, { older = false, newerOverlap = false } = {}) {
  const width = feet(512);
  const dataset = { width, height: width, live: true };
  const site = { dataset, boundary: [[0, 0], [width, 0], [width, width], [0, width]] };
  const signal = new AbortController().signal;
  const zoom = { requests: 32, remaining: 64 * 1024 * 1024 };
  const library = new StudyImages({
    frame, dataset, site, signal, zoom, domestic: true,
    discovery: { requests: 32, remaining: 40 * 1024 * 1024 },
  });
  const { provider, log } = imageryService({
    frame,
    onQuery(id, features) {
      if (id !== "usgs-naip") return;
      for (const { attributes, geometry } of features) {
        if ((older || newerOverlap) && attributes.OBJECTID === 100) {
          if (older) attributes.resolution_value = 0.3;
          attributes.acquisition_date = Date.UTC(2019, 5, 12);
        }
        if (newerOverlap && attributes.OBJECTID === 202) {
          attributes.resolution_value = 0.6;
          attributes.acquisition_date = Date.UTC(2025, 5, 12);
        }
        for (const point of geometry.rings[0]) {
          if (point[0] !== frame.west + 256) continue;
          if (!newerOverlap) point[0] -= 0.3;
          else if (attributes.OBJECTID === 202) point[0] -= 0.35;
        }
      }
    },
  });
  t.mock.method(globalThis, "fetch", (raw, init) =>
    String(raw).startsWith("/api/")
      ? worker.fetch(new Request("http://127.0.0.1" + raw, init), { LOCAL_TERRAIN: "1" }, {})
      : provider(raw, init),
  );
  const previous = { document: globalThis.document, ImageData: globalThis.ImageData };
  t.after(() => Object.assign(globalThis, previous));
  globalThis.ImageData = class { constructor(data) { this.data = data; } };
  globalThis.document = { createElement() {
    const canvas = { getContext: () => ({ putImageData(image) { canvas.data = image.data; } }) };
    return canvas;
  } };
  await library.load("usgs-naip", signal);
  assert.equal(library.items.length, 3);
  const inside = fieldMask(site, library.grid);
  const reads = () => log.filter((r) => r.operation === "image").map((r) => r.id);
  async function crop(preference) {
    log.length = 0;
    const choice = chooseImagery(library.items, inside, preference);
    assert.ok(choice.valid[library.items.findIndex((i) => i.id.endsWith(":202"))] > 0);
    return zoomRead(library, choice, preference, signal)(bounds, 26, signal);
  }
  return { crop, reads, zoom };
}

test("an equal-pitch neighbor with support elsewhere supplies the last zoom column", async (t) => {
  const { crop, reads, zoom } = await neighbors(t);
  for (const preference of [{ priority: "detail" }, { priority: "recent", collection }]) {
    const result = await crop(preference);
    assert.deepEqual(reads(), [201, 202]);
    assert.deepEqual([...result.image.data.slice(-8)], [...colors[201], 255, ...colors[202], 255]);
    assert.match(result.sample(feet(255.85), feet(251)), /usgs-naip:202/);
    assert.equal(result.degraded, false);
    result.close();
  }
  assert.equal(zoom.requests, 28);
});

test("a fully represented older equal-pitch edition stays cached", async (t) => {
  const { crop, reads } = await neighbors(t, { older: true });
  const result = await crop({ priority: "detail" });
  assert.deepEqual(reads(), [201, 202]);
  assert.match(result.sample(feet(255.85), feet(251)), /usgs-naip:202/);
  result.close();
});

test("a spent zoom budget leaves the selected collection empty at the seam", async (t) => {
  const { crop, reads, zoom } = await neighbors(t);
  zoom.requests = 1;
  const result = await crop({ priority: "detail", collection });
  assert.deepEqual(reads(), [201]);
  assert.equal(zoom.requests, 0);
  assert.equal(zoom.stopped?.code, "raster-limit");
  assert.equal(result.image.data.at(-1), 0);
  assert.match(result.sample(feet(255.85), feet(251)), /No eligible sample/);
  assert.equal(result.degraded, true);
  result.close();
});

test("recent checks a newer coarse tile entering between overview centers", async t => {
  const { crop, reads } = await neighbors(t, { newerOverlap: true });
  // The west tile ends at +256 m. The east tile starts at +255.65 m,
  // beyond +255.6 on the preview but before +255.692 on its delivered crop.
  for (const priority of ["recent", "detail"]) {
    const result = await crop({ priority });
    const last = priority === "recent" ? 202 : 201;
    assert.match(result.sample(feet(255.85), feet(251)), new RegExp("usgs-naip:" + last));
    assert.deepEqual([...result.image.data.slice(-4)], [...colors[last], 255]);
    assert.match(result.sample(feet(255), feet(251)), /usgs-naip:201/);
    if (priority === "recent") assert.deepEqual(reads().sort(), [201, 202]);
    result.close();
  }
});
