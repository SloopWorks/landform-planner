// Node 24. Local synthetic inputs only. Pass --root twice to alternate two checkouts.
// No files written. Each stdout line is one trial, indexed in argument order.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { colors, imageryService, primaryFrame } from "../../tests/fixtures/imagery-service.mjs";
import { imagerySearch } from "../../tests/fixtures/imagery-search.mjs";

const here = resolve(import.meta.dirname, "../..");
const MiB = 1024 ** 2;
const budget = (mb = 40) => ({ requests: 32, remaining: mb * MiB });
const elapsed = start => Number((performance.now() - start).toFixed(2));
const packed = id => new Uint32Array(Uint8ClampedArray.of(...colors[id], 255).buffer)[0];
const byColor = new Map([100, 201, 202].map(id => [packed(id), id]));

// The original JPEG is the fixture's four-byte marker. Supply its known solid
// color at draw time, and keep actual pixels from the TIFF decode for zoom.
function canvas() {
  const element = {
    toDataURL: () => "data:image/png,fixture",
    getContext: () => ({
      putImageData({ data }) { element.pixels = data; },
      drawImage() {},
      getImageData(x, y, width, height) {
        const data = new Uint8ClampedArray(width * height * 4);
        new Uint32Array(data.buffer).fill(packed(100));
        return { data };
      },
    }),
  };
  return element;
}

async function aerialTrial({ worker, rasterRequest, read }, scenario) {
  let session;
  const frame = primaryFrame;
  const { log, provider } = imageryService({
    frame,
    fail: scenario === "outage" ? { 202: 503 } : {},
    shift: scenario === "shift" ? { 202: 2 } : {},
    delay(id) { if (scenario === "cancel" && id === 201) session.cancel(); },
  });
  let reads = 0, fixtureMs = 0;
  globalThis.fetch = async (raw, init) => {
    if (!String(raw).startsWith("/api/")) {
      const time = performance.now();
      try {
        return await provider(raw, init);
      } finally {
        fixtureMs += performance.now() - time;
      }
    }
    reads++;
    return worker.fetch(new Request("http://127.0.0.1" + raw, init), { LOCAL_TERRAIN: "1" }, {});
  };
  // Report the two boundaries independently. One planner read can require
  // both a catalog recheck and a raster call. Only consumed bytes hit budget.
  const discovery = budget(), zoom = budget(64);
  function start(counter) {
    const time = performance.now(), calls = log.length, count = reads, fixtureStart = fixtureMs;
    const { remaining, requests } = counter;
    return () => {
      const entries = log.slice(calls);
      assert.equal(requests - counter.requests, reads - count);
      assert.ok(entries.every(entry => entry.delivery === "usgs-naip"));
      return {
        ms: elapsed(time), fixtureMs: Number((fixtureMs - fixtureStart).toFixed(2)),
        reads: reads - count, bytes: remaining - counter.remaining,
        calls: entries.length, providerBytes: entries.reduce((n, entry) => n + entry.bytes, 0),
        images: entries.filter(entry => entry.operation === "image").map(entry => entry.id),
      };
    };
  }
  const signal = new AbortController().signal;
  const url = "/api/us/imagery?" + new URLSearchParams({ ...frame, lat: 36.1, lon: -80.3, mask: 1 });
  const original = start(discovery);
  const reply = await rasterRequest(url, signal, discovery, 8 * MiB);
  const h = reply.headers;
  assert.equal((await reply.arrayBuffer()).byteLength, 4);
  const pin = {
    ...original(), format: h.get("Content-Type"), id: h.get("X-Raster-Source-Ids"), recordDate: h.get("X-Acquisition-Date"),
    nativeM: +h.get("X-Imagery-Native-Meters"), deliveredM: +h.get("X-Imagery-Sample-Meters"),
  };
  const report = { original: pin };
  const overviewService = h.get("X-Imagery-Delivery");
  if (!overviewService) return report; // WI-637 cannot request same-service intersections.
  const { beginImagery } = await read("landscape/imagery-session.ts");
  const { retainedBytes } = await read("landscape/imagery-window.ts");
  const side = (frame.east - frame.west) / .3048;
  const dataset = { width: side, height: side, live: true, aerial: "blob:fixture", aerialDate: pin.recordDate };
  const site = { dataset, boundary: [[0,0], [side,0], [side,side], [0,side], [0,0]] };
  const selection = start(discovery);
  session = beginImagery({
    dataset, site, frame, signal, discovery, zoom, domestic: true, overviewService,
    overviewPins: [Number(pin.id)], overviewNative: pin.nativeM, overviewSampling: pin.deliveredM,
    overviewAlpha: pin.format === "image/png",
  }, () => {});
  await session.ready();
  const { choice, items } = session;
  report.selection = {
    ...selection(), ids: items.map(o => o.id), recordDates: items.map(o => o.recordDate),
    nativeM: items.map(o => o.native), deliveredM: items.map(o => o.delivered),
    selected: choice.selected, total: choice.total, fallback: choice.fallback.reduce((a, b) => a + b, 0),
    planeBytes: retainedBytes(items),
  };
  if (session.view?.request) {
    const patch = start(zoom);
    const crop = await session.view.request([160, 160, 352, 352].map(m => m / .3048), 640, signal);
    const { width, height, pixels } = crop.image;
    const detail = {
      ...patch(), replace: !!crop.replace, deliveredM: 192 / width, bytesRGBA: pixels.byteLength,
      total: width * height, opaque: 0, degraded: crop.degraded,
    };
    const samples = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.byteLength / 4);
    const halves = [new Set(), new Set()];
    for (let i = 0; i < samples.length; i++) {
      if (pixels[4 * i + 3] !== 255) continue;
      detail.opaque++;
      halves[Number(i % width >= width / 2)].add(byColor.get(samples[i]) ?? "unknown");
    }
    report.zoom = { ...detail, halves: halves.map(ids => [...ids]) };
    crop.close();
    assert.equal(crop.image.width, 0);
  }
  const before = reads;
  session.select({ priority: "recent" });
  report.recent = session.choice.selected;
  session.restore();
  report.localReads = reads - before;
  session.dispose();
  return report;
}

async function satelliteTrial({ loadGlobalImagery, handleGlobalMedia }, scenario, count, pixels = 8) {
  const fixture = imagerySearch(handleGlobalMedia, scenario, count, pixels);
  const { frame, stats, masks, colors } = fixture;
  globalThis.fetch = fixture.fetch;
  const transfer = budget(), total = pixels * pixels;
  const start = performance.now();
  let first, image, error;
  const preview = view => {
    first ??= { firstMs: elapsed(start), firstReads: stats.requests, firstBytes: stats.bytes, firstClear: view.coverage * total };
  };
  try {
    image = await loadGlobalImagery({ frame, pixels, signal: fixture.signal, budget: transfer, onPreview: preview });
    if (image) preview(image);
  } catch (e) {
    if (scenario === "shift" && e.code === "raster-grid") error = e.code;
    else if (scenario === "stalled" && e.name === "AbortError") error = e.name;
    else throw e;
  }
  const ms = elapsed(start), reads = stats.requests;
  assert.equal(reads, 32 - transfer.requests);
  assert.equal(stats.bytes, 40 * MiB - transfer.remaining);
  const info = image?.inspection;
  const dates = info?.dates ?? [];
  // WI-637 holds its five-byte planes in a closure. Each fixture date
  // has exactly one scene. Phase 2 exposes the actual retained arrays.
  const planeBytes = info?.observations?.reduce((n, o) => n + o.rgba.byteLength + o.classes.byteLength, 0)
    ?? dates.length * total * 5;
  const firstDay = info?.preview("2024-06-01");
  return {
    ...first, ms, reads, bytes: stats.bytes, masks: masks.size, colors: colors.size,
    clear: (image?.coverage ?? 0) * total, total, contributions: image?.contributions, dates,
    nativeM: image?.nativeSpacing, deliveredM: image?.sampleSpacing, planeBytes,
    supportBytes: info?.supportBytes ?? 0,
    dayOneClear: firstDay ? firstDay.coverage * total : null, localReads: stats.requests - reads,
    stop: info?.stop, error,
  };
}

export async function transferBenchmark(root = here) {
  const read = path => import(pathToFileURL(resolve(root, path)));
  const names = ["fetch", "document", "Image", "ImageData"];
  const previous = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  try {
    globalThis.fetch = () => { throw Error("Unexpected request outside a fixture"); };
    globalThis.document = { createElement: canvas };
    globalThis.Image = class {
      naturalWidth = primaryFrame.columns;
      naturalHeight = primaryFrame.rows;
      async decode() {}
    };
    globalThis.ImageData = class { constructor(data) { this.data = data; } };
    const { default: worker } = await read("worker/index.mjs");
    const { loadGlobalImagery, rasterRequest } = await read("global-terrain.mjs");
    const { handleGlobalMedia } = await read("worker/global-media.mjs");
    const aerial = {}, satellite = {};
    for (const name of ["adjacent", "outage", "shift", "cancel"])
      aerial[name] = await aerialTrial({ worker, rasterRequest, read }, name);
    const loaders = { loadGlobalImagery, handleGlobalMedia };
    const original = ["Later", "Complete", "Shift", "Sparse"];
    for (const scenario of original)
      satellite["six" + scenario] = await satelliteTrial(loaders, scenario.toLowerCase(), 6);
    for (const scenario of [...original, "Last", "Outage", "Stalled"])
      satellite["twelve" + scenario] = await satelliteTrial(loaders, scenario.toLowerCase(), 12);
    satellite.full = await satelliteTrial(loaders, "complete", 12, 1024);
    return { aerial, satellite };
  } finally {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    root: { type: "string", multiple: true }, iterations: { type: "string", default: "1" },
  } });
  const roots = values.root ?? [here], iterations = Number(values.iterations);
  assert(Number.isSafeInteger(iterations) && iterations > 0 && iterations <= 30);
  const order = [...roots.keys()];
  for (let trial = 1; trial <= iterations; trial++) {
    for (const root of order)
      console.log(JSON.stringify({ node: process.version, trial, root, ...await transferBenchmark(roots[root]) }));
    order.reverse();
  }
}
