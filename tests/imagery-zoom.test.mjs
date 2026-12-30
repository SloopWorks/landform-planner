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

function aerialStudy(t, { older = false, newerOverlap = false, overlap, intercept } = {}) {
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
        if (overlap && attributes.OBJECTID === 202) {
          const strip = (a,b) => geometry.rings[0].map(([x,y]) =>
            [frame.west + (x === frame.west + 256 ? a : b), y]);
          geometry.rings = overlap === "split" ? [strip(251,253), strip(255.7,300)] : [strip(251,300)];
          continue;
        }
        for (const point of geometry.rings[0]) {
          if (point[0] !== frame.west + 256) continue;
          if (!newerOverlap) point[0] -= 0.3;
          else if (attributes.OBJECTID === 202) point[0] -= 0.35;
        }
      }
    },
  });
  t.mock.method(globalThis, "fetch", async (raw, init) => {
    if (!String(raw).startsWith("/api/")) return provider(raw, init);
    return await intercept?.(raw) ?? worker.fetch(new Request("http://127.0.0.1" + raw, init), { LOCAL_TERRAIN: "1" }, {});
  });
  const previous = { document: globalThis.document, ImageData: globalThis.ImageData };
  t.after(() => Object.assign(globalThis, previous));
  globalThis.ImageData = class { constructor(data) { this.data = data; } };
  globalThis.document = { createElement() {
    const canvas = { getContext: () => ({ putImageData(image) { canvas.data = image.data; } }) };
    return canvas;
  } };
  return { library, signal, site, zoom, log };
}

async function neighbors(t, options) {
  const { library, signal, site, zoom, log } = aerialStudy(t, options);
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
  return { crop, reads, zoom, library, signal };
}

test("a pending aerial catalog cannot reload a pin withdrawn by a zoom conflict", async t => {
  const held = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  let repeating = false, zooming = false;
  const { library, signal, crop, reads } = await neighbors(t, { intercept(raw) {
    if (zooming) return new Response(null, {status:409});
    if (repeating && raw.includes("/catalog?")) {
      held.resolve();
      return release.promise;
    }
  } });
  repeating = true;
  const pending = library.load("usgs-naip", signal);
  await Promise.race([held.promise, pending.then(() => assert.fail("catalog did not load"))]);
  zooming = true;
  try {
    await assert.rejects(crop({ priority:"detail", collection }), {name:"AbortError"});
    assert.ok(!library.pins.has("usgs-naip:201"));
  } finally {
    zooming = false;
    release.resolve();
  }
  await pending;
  assert.deepEqual([...library.pins.keys()].sort(), ["usgs-naip:100", "usgs-naip:202"]);
  assert.deepEqual(reads(), []);
  await library.load("usgs-naip", signal);
  assert.deepEqual(reads(), [201]);
  assert.ok(library.pins.has("usgs-naip:201"));
});

for (const delivery of ["usgs-naip", "nc-2024"]) {
  test("an original USGS pin changes during a pending " + delivery + " image read", async t => {
    const same = delivery === "usgs-naip", pin = same ? 201 : 301;
    const held = Promise.withResolvers(), release = Promise.withResolvers();
    t.after(() => release.resolve());
    const { library, signal } = aerialStudy(t, { intercept(raw) {
      if (raw.includes("pins=" + pin + ".")) {
        held.resolve();
        return release.promise;
      }
    } });
    const { context } = library;
    Object.assign(context.dataset, { aerial:"blob:synthetic", aerialDate:"2023-06-12" });
    Object.assign(context, { overviewService:"usgs-naip", overviewPins:[pin,202], overviewNative:.3, overviewAlpha:true });
    const before = globalThis.Image;
    t.after(() => { globalThis.Image = before; });
    globalThis.Image = class { naturalWidth = 512; naturalHeight = 512; async decode() {} };
    globalThis.document.createElement = () => ({ getContext: () => ({
      drawImage() {}, getImageData: () => ({ data:new Uint8ClampedArray(512 * 512 * 4).fill(255) }),
    }) });
    await library.addOriginal(signal);
    assert.ok(library.items[0].overview);
    const pending = library.load(delivery, signal);
    await Promise.race([held.promise, pending.then(() => assert.fail("tile did not load"))]);
    library.onOriginalConflict([pin]);
    release.resolve();
    await pending;
    assert.equal(context.dataset.aerialClipped, true);
    assert.deepEqual(library.items.map(i => i.id).sort(), same ? ["usgs-naip:100", "usgs-naip:202"] : ["nc-2024:301"]);
    if (same) {
      await library.load(delivery, signal);
      assert.ok(library.pins.has("usgs-naip:201"));
      assert.ok(!library.items.some(i => i.overview));
    }
  });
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

for (const overlap of ["continuous", "split"]) for (const priority of ["detail", "recent"])
  test(priority + " checks the last center of an overlapping " + overlap + " footprint", async t => {
    const { crop, reads } = await neighbors(t, { overlap });
    // Both tiles have preview samples here, but 201 wins every preview tie.
    // Only 202 covers the final column on the finer grid.
    const result = await crop({ priority, collection });
    assert.match(result.sample(feet(255.846), feet(252)), /usgs-naip:202.*0\.3077 m delivered/);
    assert.deepEqual([...result.image.data.slice(-8)], [...colors[201], 255, ...colors[202], 255]);
    assert.deepEqual(reads(), [201, 202]);
    assert.equal(result.degraded, false);
    result.close();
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
