import assert from "node:assert/strict";
import test from "node:test";
import { fusionCellCenter, prepareFusion, refineFusion } from "../landscape/fusion.ts";
import { fusionPhoto } from "../landscape/fusion-image.ts";
import { training } from "../landscape/fusion-labels.ts";
import { imageAsset } from "../landscape/ar-surfaces.ts";
import { editGrade, replayGrade } from "../landscape/grade.ts";
import { imagerySources } from "../landscape/imagery-regions.ts";
import { overview, photoFeatures } from "../landscape/inference.ts";
import { copySurvey, emptyEvidence, emptyEdits, groundValue } from "../landscape/model.ts";
import { decodeStudy } from "../landscape/study.ts";
import { assembleJob, VisionSession } from "../landscape/vision.ts";
import { desktopOrigin, fingerprint } from "../landscape/vision-contract.ts";
import { maskedPixels } from "../landscape/vision-inspect.ts";

const signal = () => new AbortController().signal;
const rect = (x, y, w, h) => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];
const live = () => ({
  name: "Private study",
  boundary: rect(28, 60, 192, 128),
  dataset: {
    live: true,
    spacing: 3,
    width: 300,
    height: 240,
    aerial: "blob:https://test.invalid/abc",
    aerialType: "Aerial imagery",
    aerialNativeSpacing: 0.3048,
    detailSource: { imagerySpacing: 1, overviewImagerySpacing: 2 },
  },
});
const vegetation = [52, 154, 27, 255],
  water = [28, 50, 182, 255];
const colors = (x) => (x < 103 ? vegetation : water);

// Stub only the browser decoders, encoder and canvas. Capture the unmarked
// pixels handed to the JPEG renderer and the location of the numeric IDs.
function browser(t, color = colors) {
  const seen = { ids: [], requests: [], closed: 0 };
  globalThis.location = new URL("https://test.invalid");
  globalThis.Image = class {
    naturalWidth = 150;
    naturalHeight = 120;
    async decode() {
      seen.overview = this.src;
    }
    removeAttribute() {}
  };
  globalThis.LandformDetail = {
    request: async (_dataset, options, sig) => {
      sig.throwIfAborted();
      seen.requests.push(options);
      return {
        bounds: options.bounds,
        image: { width: 192, height: 128 },
        close() {
          seen.closed++;
        },
      };
    },
  };
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({
        drawImage(image, ...args) {
          if (image instanceof Image) seen.crop = args;
          if (image instanceof Image || args.length === 2) seen.smoothing = this.imageSmoothingEnabled;
        },
        getImageData(_x, _y, w, h) {
          const data = new Uint8ClampedArray(w * h * 4);
          for (let i = 0; i < w * h; i++) data.set(color(i % w, Math.floor(i / w)), 4 * i);
          return { data };
        },
        createImageData(w, h) {
          return { data: new Uint8ClampedArray(w * h * 4) };
        },
        putImageData({ data }) {
          seen.masked = data;
        },
        measureText() {
          return { width: 14 };
        },
        fillText(id, x, y) {
          seen.ids.push({ id: +id, x, y });
        },
        strokeRect() {},
        fillRect() {},
      }),
      toDataURL(format) {
        seen.format = format;
        return seen.jpeg ?? "data:image/jpeg;base64,/9j/AA==";
      },
    }),
  };
  t.after(() => {
    for (const name of [
      "Image",
      "LandformDetail",
      "location",
      "document",
      "window",
      "LandformTransou",
      "LandformStudyData",
    ])
      delete globalThis[name];
  });
  return seen;
}

test("registered detail preserves feet, masks missing pixels and concavities, and sends only numbered context", async (t) => {
  const seen = browser(t, (x) => (x === 8 ? [99, 55, 77, 120] : colors(x)));
  const site = live();
  site.boundary = [
    [28, 60],
    [220, 60],
    [220, 188],
    [124, 188],
    [124, 124],
    [28, 124],
  ];
  const e = emptyEvidence(),
    edits = emptyEdits();
  const grid = { left: 28, top: 60, width: 192, height: 128, columns: 2, rows: 1 };
  e.cover.classes = { ...grid, values: Uint8Array.of(0, 80) };
  e.cover.canopy = { ...grid, values: Float32Array.of(0, NaN) };
  edits.marks.push({ point: [50, 65], label: "private notes", date: "yesterday" });
  const fusion = await prepareFusion(site, e, edits, signal());
  assert.deepEqual(fusion.frame, { ...grid, columns: 192, rows: 128 });
  assert.deepEqual(seen.requests, [
    { bounds: [28, 60, 220, 188], pixels: 1024, imagery: true, elevation: false },
  ]);
  assert.equal(seen.closed, 1);
  assert.equal(seen.overview, undefined);
  assert.equal(seen.format, "image/jpeg");
  const { request } = fusion;
  assert.deepEqual(Object.keys(request).sort(), ["cellFeet", "cells", "columns", "image", "rows"]);
  assert.equal(request.columns, 12);
  assert.equal(request.rows, 8);
  assert.equal(request.cellFeet, 16);
  assert.deepEqual(request.cells[0], { id: 2, heightFt: 0, ndvi: null, map: null });
  assert.deepEqual(request.cells.at(-1), { id: 96, heightFt: null, ndvi: null, map: 80 });
  assert.equal(
    request.cells.some((c) => c.id === 53),
    false,
  );
  assert.deepEqual(
    seen.ids.map((c) => c.id),
    request.cells.map((c) => c.id),
  );
  assert.deepEqual(fusionCellCenter(fusion, 96), [212, 180]);
  assert.throws(() => fusionCellCenter(fusion, 97), /Invalid/);
  for (const i of [8, 100 * 192 + 22]) {
    assert.deepEqual([...seen.masked.slice(i * 4, i * 4 + 4)], [0, 0, 0, 255]);
    assert.equal(fusion.valid[i], 0);
  }
  assert.deepEqual([...seen.masked.slice(0, 4)], vegetation);
  assert.deepEqual([...fusion.rgba.slice(32, 36)], [99, 55, 77, 120]);
  assert.doesNotMatch(JSON.stringify(request), /Private study|private notes|blob:|https:|left|rgba/);
});

for (const mode of ["detail", "overview"])
  test(
    "NAIP " + mode + " excludes opaque fill and fractional coverage from review and training",
    async (t) => {
      const half = mode === "detail" ? 8 : 4;
      const gap = [0, 0, 0, 255],
        partial = [51, 153, 26, 254];
      const seen = browser(t, (x) =>
        x === half ? gap : x === 5 * half ? partial : x === 3 * half ? [0, 0, 1, 255] : vegetation,
      );
      const site = live();
      if (mode === "overview") delete site.dataset.detailSource;
      const data = emptyEvidence(),
        edits = emptyEdits();
      edits.patches.push({ kind: "grass", ring: rect(28, 60, 50, 16) });
      const fusion = await prepareFusion(site, data, edits, signal());
      const { frame, request, valid } = fusion;
      assert.match(fusion.source, new RegExp("NAIP · " + mode));
      assert.equal(request.cells[0].id, 2);
      assert.equal(request.cells[1].id, 4);
      assert.deepEqual(
        assembleJob(fusion, data).cells.map((c) => c.id),
        seen.ids.map((c) => c.id),
      );
      assert.equal(seen.smoothing, false);
      assert.equal(seen.requests.length, mode === "detail" ? 1 : 0);
      const inspected = maskedPixels(fusion);
      const { features } = await photoFeatures(frame, fusion.rgba, valid, undefined, signal());
      const [, , , light, , , fine, wide, mean] = features;
      for (const x of [half, 5 * half]) {
        const i = frame.columns * half + x;
        assert.equal(valid[i], 0);
        assert.deepEqual([...inspected.subarray(4 * i, 4 * i + 4)], [0, 0, 0, 0]);
        assert.deepEqual([...seen.masked.subarray(4 * i, 4 * i + 4)], gap);
        assert.equal(mean[i + 1], light[i + 1]);
        assert.ok(fine[i + 1] < 0.001 && wide[i + 1] < 0.001);
      }
      assert.equal(valid[frame.columns * half + 3 * half], 1);
      const { groups } = await training(fusion, [{ id: 4, code: 30 }], signal());
      assert.equal(groups.length, 1);
      assert.ok(
        groups[0].pixels.every((i) => i % frame.columns !== half && i % frame.columns !== 5 * half),
      );
      await assert.rejects(training(fusion, [{ id: 1, code: 30 }], signal()), /Unknown/);
    },
  );

test("review credits the pinned years used by the detail and counts the JPEG comment toward its cap", async (t) => {
  const seen = browser(t);
  const site = live();
  Object.assign(site.dataset, {
    aerialType: "Satellite imagery",
    aerialDate: "2025-12-28 to 2026-01-02",
    imageryContributions: [{ date: "2025-12-28", percent: 50 }, { date: "2026-01-02", percent: 50 }],
    aerialCredit: "Untrusted sender data",
  });
  const provider = globalThis.LandformDetail.request;
  globalThis.LandformDetail.request = async (...args) =>
    ({ ...(await provider(...args)), contributingDates: ["2025-12-28"] });
  const prefix = "data:image/jpeg;base64,";
  const jpeg = "\xff\xd8\xff\xe0\x00\x04AB\xff\xe2\x00\x03C";
  seen.jpeg = prefix + btoa(jpeg + "\xff\xd9");
  const prepare = () => prepareFusion(site, emptyEvidence(), emptyEdits(), signal());
  const { source, request } = await prepare();
  const text = "Contains modified Copernicus Sentinel data 2025";
  assert.ok(source.includes(text));
  assert.doesNotMatch(source, /2026|Untrusted/);
  assert.equal(atob(request.image.slice(prefix.length)),
    jpeg + "\xff\xfe\x00" + String.fromCharCode(text.length + 2) + text + "\xff\xd9");
  seen.jpeg = prefix + btoa(jpeg + "A".repeat(1_462_456) + "\xff\xd9");
  assert.ok(seen.jpeg.length <= 1_950_000);
  await assert.rejects(prepare(), /smaller study/);
});

test("a black sample with valid satellite coverage remains visible", async (t) => {
  const seen = browser(t, () => [0, 0, 0, 255]);
  const site = live();
  site.dataset.aerialType = "Satellite imagery";
  delete site.dataset.detailSource;
  const fusion = await prepareFusion(site, emptyEvidence(), emptyEdits(), signal());
  assert.match(fusion.source, /Sentinel-2/);
  assert.equal(fusion.request.cells[0].id, 1);
  assert.ok(fusion.valid.every(Boolean));
  assert.deepEqual(seen.requests, []);
});

test("weak centers refine an off-grid boundary using original pixels, abstain in gaps and obey user edits", async (t) => {
  browser(t, (x, y) => (x === 20 ? [0, 0, 0, 0] : y === 40 ? [255, 10, 15, 255] : colors(x)));
  const site = live(),
    e = emptyEvidence(),
    edits = emptyEdits();
  edits.patches.push({ ring: rect(29, 84, 12, 12), kind: "unknown", name: "uncertain" });
  const before = structuredClone({ site, e, edits });
  const fusion = await prepareFusion(site, e, edits, signal());
  const labels = fusion.request.cells
    .filter((c) => c.id <= 24)
    .map((c) => ({ id: c.id, code: c.id % 12 > 0 && c.id % 12 < 7 ? 30 : 80 }));
  const out = await refineFusion(fusion, labels, signal());
  assert.deepEqual(out, await refineFusion(fusion, labels.toReversed(), signal()));
  assert.deepEqual({ site, e, edits }, before);
  assert.equal(out.validation, null);
  assert.deepEqual(out.trainedCodes, [30, 80]);
  assert.ok(out.trainingPixels > 0 && out.trainingPixels <= 640);
  assert.match(out.summary, /NAIP · detail/);
  assert.match(out.summary, /1\.00 ft\/pixel/);
  // Neither pixel was supplied to the forest and both sit inside one model cell.
  assert.equal(groundValue(out.classes, 28 + 102, 60 + 88), 30);
  assert.equal(groundValue(out.classes, 28 + 103, 60 + 88), 80);
  assert.ok(groundValue(out.agreement, 28 + 102, 60 + 88) >= 0.75);
  assert.equal(groundValue(out.classes, 28 + 20, 60 + 88), 0);
  assert.equal(groundValue(out.agreement, 28 + 20, 60 + 88), null);
  assert.equal(groundValue(out.classes, 28 + 32, 60 + 40), 0);
  assert.equal(groundValue(out.classes, 32, 90), 0);
  const sparse = await refineFusion(fusion, [{ id: 1, code: 30 }], signal());
  assert.deepEqual(sparse.trainedCodes, []);
  assert.ok(sparse.agreement.values.every(Number.isNaN));
  assert.match(sparse.summary, /Too few/);
  for (const bad of [[labels[0], labels[0]], [{ id: 99, code: 10 }], [{ id: 1, code: 99 }]]) {
    await assert.rejects(refineFusion(fusion, bad, signal()), /Unknown or repeated/);
  }
});

test("shifted or unavailable detail falls back to native overview and never samples a remote URL", async (t) => {
  const seen = browser(t);
  const site = live();
  globalThis.LandformDetail.request = async () => ({
    bounds: [29, 60, 221, 188],
    image: { width: 192, height: 128 },
    close() {
      seen.closed++;
    },
  });
  const result = await fusionPhoto(site, undefined, signal());
  assert.match(result.source, /overview/);
  assert.equal(seen.closed, 1);
  assert.deepEqual(seen.crop, [14, 30, 96, 64, 0, 0, 96, 64]);
  site.dataset.aerial = "https://other.test/ref.jpg";
  await assert.rejects(fusionPhoto(site, undefined, signal()), /registered/);
  site.dataset.aerial = "blob:https://test.invalid/xyz";
  site.dataset.aerialType = "Satellite imagery";
  site.dataset.aerialNativeSpacing = 10;
  site.dataset.detailSource = undefined;
  site.dataset.width = 4800;
  site.dataset.height = 3840;
  site.boundary = rect(0, 0, 4800, 3840);
  const satellite = await fusionPhoto(site, undefined, signal());
  assert.match(satellite.source, /Sentinel-2/);
  assert.ok(satellite.frame.width / satellite.frame.columns >= 10 / 0.3048);
  await assert.rejects(fusionPhoto(site, undefined, signal(), [-1, 0]), /probe/);
});

test("cancellation releases transient detail and suppresses fallback and stale fits", async (t) => {
  const seen = browser(t);
  const ctrl = new AbortController();
  const fusion = await prepareFusion(live(), emptyEvidence(), emptyEdits(), signal());
  const promise = prepareFusion(live(), emptyEvidence(), emptyEdits(), ctrl.signal);
  ctrl.abort();
  await assert.rejects(promise, { name: "AbortError" });
  assert.equal(seen.closed, 2);
  assert.equal(seen.overview, undefined);
  await assert.rejects(refineFusion(fusion, [], ctrl.signal), { name: "AbortError" });
});

function correct(dataset) {
  Object.defineProperty(dataset, "aerialClipped", { value: true, configurable: true });
}

test("original source metadata can precede a usable model image", async (t) => {
  const seen = browser(t);
  const site = live();
  delete site.dataset.aerial;
  assert.equal(imagerySources(site).display.id, "usda-naip");
  await assert.rejects(fusionPhoto(site, undefined, signal()), /registered/);
  assert.deepEqual(seen.requests, []);
});

test("a correction before the decoded fallback returns invalidates that crop", async (t) => {
  const site = live();
  browser(t, (x, y) => {
    if (!x && !y) correct(site.dataset);
    return colors(x);
  });
  delete globalThis.LandformDetail;
  await assert.rejects(fusionPhoto(site, undefined, signal()), { name: "AbortError" });
});

for (const restriction of ["aerialClipped", "aerialMaskUnknown"])
  test(
    restriction +
      " blocks model and field imagery through grade and undo, preserving separate NC lookup",
    async (t) => {
      const seen = browser(t);
      const site = live();
      site.center = { lat: 36, lon: -80 };
      const original = Object.assign(site.dataset, {
        columns: 100,
        rows: 80,
        elevations: new Int16Array(8000),
        elevationOffset: 0,
        crs: "EPSG:32617",
        planningAllowed: true,
        source: { class: "bare-earth", nativeSpacing: 1 },
      });
      const points = [
        [72, 90],
        [80, 100],
      ];
      site.dataset = replayGrade(site, [{ points, radius: 8, delta: 1 }], () => 0);
      assert.equal(imagerySources(site).display.id, "usda-naip");
      Object.defineProperty(original, restriction, { value: true, configurable: true });
      const restored = editGrade(site, "undo", () => 0);
      assert.equal(restored, original);
      for (const dataset of [site.dataset, restored]) {
        const area = { ...site, dataset };
        assert.equal(dataset.aerial, original.aerial);
        assert.equal(imagerySources(area).analysis.id, "nc-rgbn");
        assert.equal(imagerySources(area).display, undefined);
        assert.equal(imageAsset({ site: area }, "aerial"), undefined);
        await assert.rejects(overview(area, signal()), { name: "AbortError" });
        await assert.rejects(fusionPhoto(area, undefined, signal()), { name: "AbortError" });
      }
      assert.deepEqual(seen.requests, []);
      assert.equal(seen.overview, undefined);
    },
  );

test("a new survey copy cannot restore support to a live aerial without a coverage mask", () => {
  const { dataset } = live();
  dataset.aerialCredit = "Example";
  dataset.aerialDate = "2025-05-02";
  dataset.imageryCoverage = "footprint";
  Object.defineProperty(dataset, "aerialMaskUnknown", { value: true });
  const copy = copySurvey(dataset);
  for (const key of [
    "aerial",
    "aerialType",
    "aerialDate",
    "aerialCredit",
    "aerialNativeSpacing",
    "imageryCoverage",
    "aerialMaskUnknown",
  ])
    assert.equal(copy[key], undefined, key);
  assert.equal(copy.width, dataset.width);
  assert.equal(dataset.aerial, "blob:https://test.invalid/abc");
});

test("an older saved private image keeps its local path without authorizing live detail", async (t) => {
  const seen = browser(t);
  const site = live();
  site.privateProject = true;
  site.dataset.aerial = "data:image/jpeg;base64,/9j/AA==";
  delete site.dataset.detailSource;
  const review = await prepareFusion(site, emptyEvidence(), emptyEdits(), signal());
  assert.match(review.source, /NAIP · overview/);
  assert.equal(seen.overview, site.dataset.aerial);
  assert.equal(copySurvey(site.dataset).aerial, site.dataset.aerial);
  assert.deepEqual(seen.requests, []);
});

for (const mode of ["detail", "fallback"])
  test("correcting the original while waiting for " + mode + " stops model preparation", async (t) => {
    const seen = browser(t);
    const site = live();
    const request = globalThis.LandformDetail.request;
    globalThis.LandformDetail.request = async (...args) => {
      const detail = mode === "detail" ? await request(...args) : null;
      correct(site.dataset);
      return detail;
    };
    await assert.rejects(prepareFusion(site, emptyEvidence(), emptyEdits(), signal()), { name: "AbortError" });
    assert.equal(seen.closed, mode === "detail" ? 1 : 0);
    assert.equal(seen.overview, undefined);
    assert.equal(seen.format, undefined);
  });

async function prepareReview(t) {
  browser(t);
  const site = live(),
    e = emptyEvidence(),
    session = new VisionSession();
  const update = t.mock.fn(() => !!session.prepared);
  const act = (key, file) => session.handle(key, site, e, emptyEdits(), [80, 95], update, file);
  await act("focus");
  assert.ok(session.prepared, session.error);
  return { session, site, e, act, update };
}

test("a corrected original invalidates prepared pixels, label refinement and job download", async (t) => {
  const { session, site, e } = await prepareReview(t);
  const { fusion } = session.prepared;
  correct(site.dataset);
  assert.throws(() => assembleJob(fusion, e), { name: "AbortError" });
  await assert.rejects(refineFusion(fusion, [], signal()), { name: "AbortError" });
  const create = t.mock.method(URL, "createObjectURL", () => assert.fail("Exposed a stale review job"));
  session.download();
  assert.equal(create.mock.callCount(), 0);
  assert.equal(session.prepared, undefined);
});

test("a corrected original never goes to a local reviewer awaiting its handshake", async (t) => {
  const { session, site, act } = await prepareReview(t);
  const sent = [];
  const popup = { postMessage: (item) => sent.push(item.type) };
  globalThis.window = Object.assign(new EventTarget(), { open: () => popup });
  const connected = act("connect");
  try {
    assert.ok(session.controller);
    correct(site.dataset);
    const ready = { source: popup, origin: desktopOrigin, data: { type: "landform-ready" } };
    window.dispatchEvent(Object.assign(new Event("message"), ready));
    assert.deepEqual(sent, ["landform-cancel"]);
  } finally {
    session.cancel();
    await connected;
  }
});

test("a matching file read during an imagery correction cannot restore a stale review", async (t) => {
  const { session, site, act, update } = await prepareReview(t);
  const digest = await fingerprint(session.prepared.job);
  const file = Promise.withResolvers();
  const pending = act("import", { size: 100, text: () => file.promise });
  const previous = update.mock.callCount();
  correct(site.dataset);
  const report = {
    version: 1,
    digest,
    engine: "Codex",
    model: "fixture",
    created: "2026-01-03T00:00:00Z",
    prediction: { labels: [], checks: [], summary: "Fixture", limits: "Fixture" },
  };
  file.resolve(JSON.stringify(report));
  await pending;
  for (const call of update.mock.calls.slice(previous)) {
    assert.equal(call.result, false, "Do not repaint the withdrawn preview");
    assert.equal(call.arguments[0], undefined, "Do not apply a result to withdrawn imagery");
  }
  assert.equal(session.prepared, undefined);
});

test("Transou analysis uses only the packaged RGB+NIR without disclosing a registered crop", async (t) => {
  browser(t);
  const site = {
    boundary: rect(0, 0, 16, 16),
    dataset: {
      width: 16,
      height: 16,
      extent: [1000, 2984, 1016, 3000],
      crs: "EPSG:6543",
      aerial: "assets/transou-aerial.jpg",
    },
  };
  globalThis.LandformTransou = site.dataset;
  const e = emptyEvidence();
  e.photo = {
    left: 0,
    top: 0,
    width: 16,
    height: 16,
    columns: 8,
    rows: 8,
    rgbn: new Uint8Array(8 * 8 * 4).fill(55),
  };
  const network = t.mock.method(globalThis, "fetch", async () => assert.fail("No NC request for packaged data"));
  for (const protocol of ["https:", "file:"]) {
    globalThis.location = new URL(protocol + "//test.invalid/demo.html");
    const fusion = await prepareFusion(site, e, emptyEdits(), signal());
    assert.match(fusion.source, /2026.*flight day unknown.*embedded.*uncalibrated/i);
    assert.equal(fusion.frame.columns, 8);
    assert.equal(fusion.request.cells[0].ndvi, 0);
    assert.deepEqual([...fusion.rgba.slice(0, 4)], [55, 55, 55, 255]);
    assert.equal(network.mock.callCount(), 0);
  }
});

test("the embedded reference uses all 120 centers and focused fallback never widens the selected window", async (t) => {
  browser(t);
  globalThis.window = globalThis;
  await import("../assets/transou-terrain.js");
  await import("../assets/transou-landscape.js");
  const e = decodeStudy(globalThis.LandformStudyData);
  const dataset = globalThis.LandformTransou,
    site = { dataset, boundary: dataset.studyArea };
  const network = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  const reference = await prepareFusion(site, e, emptyEdits(), signal(), undefined, true);
  assert.equal(network.mock.calls.length, 0);
  assert.equal(reference.request.cells.length, 120);
  assert.equal(reference.request.columns, 12);
  assert.equal(reference.request.rows, 10);
  assert.equal(reference.frame.columns, 384);
  assert.equal(reference.frame.rows, 309);
  const detail = await prepareFusion(site, e, emptyEdits(), signal(), dataset.address);
  assert.equal(network.mock.calls.length, 0);
  const [x, y] = dataset.address;
  const { left, top, width, height, columns } = detail.frame;
  assert.ok(left >= x - 256 && left + width <= x + 256 && top >= y - 256 && top + height <= y + 256);
  assert.ok(columns < 100 && width / columns > 5);
  assert.match(detail.source, /embedded/);
});

test("contradictory and mixed centers cannot create a model map using only local evidence", async (t) => {
  browser(t, (x, y) => (x === 88 && y === 8 ? water : colors(x)));
  const edits = emptyEdits();
  edits.patches.push({ kind: "grass", ring: rect(30, 62, 42, 60), name: "grass" });
  const e = emptyEvidence();
  e.cover.water = [[rect(142, 70, 65, 65)]];
  const fusion = await prepareFusion(live(), e, edits, signal());
  const skipped = await refineFusion(
    fusion,
    [
      { id: 1, code: 80 },
      { id: 6, code: 80 },
    ],
    signal(),
  );
  assert.deepEqual(skipped.trainedCodes, []);
  assert.match(skipped.summary, /0\/2 model centers/);
  assert.ok(skipped.classes.values.every((code) => code === 0));
  const ctrl = new AbortController();
  const pending = refineFusion(fusion, [], ctrl.signal);
  ctrl.abort();
  await assert.rejects(pending, { name: "AbortError" });
});
