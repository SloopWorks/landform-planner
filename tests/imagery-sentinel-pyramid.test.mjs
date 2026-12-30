import assert from "node:assert/strict";
import test from "node:test";
import { loadGlobalImagery } from "../global-terrain.mjs";
import { prepareFusion, refineFusion } from "../landscape/fusion.ts";
import { guardModelImage } from "../landscape/imagery-regions.ts";
import { retainedBytes } from "../landscape/imagery-window.ts";
import { infer, overview } from "../landscape/inference.ts";
import { emptyEdits, emptyEvidence } from "../landscape/model.ts";
import { canRefine } from "../landscape/project-imagery.ts";
import { feature, frame, install, pyramid, tiff } from "./fixtures/sentinel-scenes.mjs";

const rgb = pyramid(), scl = tiff(true, 4, 1200);
const survey = { ...frame, east:12000, north:12000, columns:400, rows:400 };
const corner = { ...survey, east:100, south:11900, columns:10, rows:10 };

test("a first native gap expires earlier models of the contributing scene only", async t => {
  // The first 384² estimate center is 15.625 m from both edges. Native
  // row and column 1 are absent even though the 20 m overview is complete.
  const data = pyramid(true, 1200 + 1);
  const logs = install(t, [feature(1), feature(2)], (_, mask) => mask ? scl : data);
  const image = await loadGlobalImagery({ frame:survey });
  const { columns, rows, observations, scenes, originalContributors } = image.inspection;
  assert.deepEqual(originalContributors, [feature(2).id]);
  assert.equal(image.sampleSpacing, 20);
  const onConflict = t.mock.fn();
  const fine = (i, frame = corner) => loadGlobalImagery({
    frame, pixels:10, nativeZoom:true, textureOnly:true, scenes:[scenes[i]], onConflict,
    overview:{ grid:{ ...survey, columns, rows }, observations },
  });

  const saved = { Image:globalThis.Image, LandformDetail:globalThis.LandformDetail };
  t.after(() => Object.assign(globalThis, saved));
  globalThis.Image = class {
    naturalWidth = columns;
    naturalHeight = rows;
    async decode() {}
  };
  globalThis.LandformDetail = { request:async () => null };
  const create = document.createElement;
  t.mock.method(document, "createElement", () => ({
    getContext: () => ({
      ...create().getContext(), createImageData:(w,h) => ({ data:new Uint8ClampedArray(4*w*h) }),
      drawImage() {}, getImageData:(_x,_y,w,h) => ({
        data:w === 10 ? logs.displays.at(-1) : new Uint8ClampedArray(w*h*4).fill(255),
      }),
      fillText() {}, strokeRect() {}, fillRect() {}, measureText:() => ({ width:10 }),
    }),
    toDataURL: () => "data:image/jpeg;base64,/9j/AA==",
  }));
  const size = 12000 / .3048;
  const dataset = {
    live:true, crs:"EPSG:32756", referenceFrame:[0,0,12000,12000], width:size, height:size,
    aerial:"data:image/png;base64,AA==", aerialType:"Satellite imagery", aerialDate:image.date,
    aerialNativeSpacing:10, aerialCredit:image.credit, toGeographic:survey.toGeographic,
    detailSource:{ imagerySpacing:10/.3048, overviewImagerySpacing:20/.3048 },
  };
  Object.defineProperty(dataset, "satelliteOverview", { value:image.inspection });
  const square = (a,b) => [[a,a],[b,a],[b,b],[a,b]];
  const site = { dataset, boundary:square(0,size) };
  // Offset the finer numbered review so its first sample hits the same hole.
  const review = { dataset, boundary:square(8/.3048,size) };
  const signal = new AbortController().signal, evidence = emptyEvidence(), edits = emptyEdits();
  edits.patches = [{ kind:"grass", ring:square(0,size/3) }, { kind:"water", ring:square(size/2,size) }];
  const first = await overview(site, signal);
  assert.equal(first.frame.columns, 384);
  assert.equal(first.rgba[3], 255);
  const check = guardModelImage(site);
  const prepared = await prepareFusion(review, evidence, edits, signal);
  assert.equal(prepared.valid[0], 1);

  assert.equal((await fine(1)).coverage, .99, "an unused date has a gap");
  assert.equal((await fine(0, { ...corner, west:100, east:200 })).coverage, 1, "new valid samples");
  check();
  prepared.checkImage();
  const gate = Promise.withResolvers();
  t.mock.method(Image.prototype, "decode", () => gate.promise, { times:1 });
  const pending = infer(site, evidence, edits, signal);
  // A slower crop on the reduced level could have read before the gap
  // was known. Its opaque sample must not survive the later native read.
  const delayed = Promise.withResolvers();
  const close = t.mock.fn();
  t.mock.method(LandformDetail, "request", async (_, { bounds }) => {
    await delayed.promise;
    return { bounds, image:{ width:768, height:768 }, deliveredSpacingFt:20/.3048, close };
  }, { times:1 });
  const staleCrop = prepareFusion(review, evidence, edits, signal);
  const detail = t.mock.method(LandformDetail, "request", async (_, { bounds }) => {
    const native = await fine(0);
    assert.equal(native.coverage, .99);
    return { bounds, image:native.image, deliveredSpacingFt:native.sampleSpacing/.3048 };
  }, { times:1 });
  try {
    const focus = { dataset, boundary:square(0,100/.3048) };
    const fresh = await prepareFusion(focus, evidence, edits, signal);
    assert.equal(detail.mock.callCount(), 1);
    assert.match(fresh.source, /Sentinel-2 · detail/);
    assert.equal(fresh.valid[11], 0, "this review learned the gap during its own detail read");
    assert.equal(fresh.valid[10], 1);
    fresh.checkImage();
  } finally {
    gate.resolve();
    delayed.resolve();
  }
  await assert.rejects(pending, { name:"AbortError" });
  const fallback = await staleCrop;
  assert.match(fallback.source, /Sentinel-2 · overview/);
  assert.equal(fallback.valid[0], 0);
  assert.equal(close.mock.callCount(), 1);
  assert.throws(check, { name:"AbortError" });
  await assert.rejects(refineFusion(prepared, [], signal), { name:"AbortError" });
  const reads = logs.requests.length;
  const next = await infer(site, evidence, edits, signal);
  assert.equal(next.classes.values[0], 0);
  assert.ok(Number.isNaN(next.agreement.values[0]));
  assert.ok(Number.isFinite(next.agreement.values[1]));
  const refreshed = await prepareFusion(review, evidence, edits, signal);
  assert.equal(refreshed.valid[0], 0);
  assert.equal(refreshed.valid[1], 1);
  assert.equal(logs.requests.length, reads);
  assert.equal((await fine(0)).coverage, .99);
  refreshed.checkImage();
  assert.equal(onConflict.mock.callCount(), 0);
  assert.equal(observations[0].rgba[3], 255, "the original remains usable at its own spacing");
});

for (const first of ["overview", "native"]) {
  test("a native TCI gap stays local through zoom, coarser reads and outage, first " + first, async t => {
    let outage = false;
    const logs = install(t, [feature(1)], (_, mask) =>
      mask ? scl : outage ? new Response(null, { status:503 }) : rgb);
    const area = first === "overview" ? survey : corner;
    const image = await loadGlobalImagery({ frame:area });
    const { columns, rows, observations } = image.inspection;
    assert.equal(image.sampleSpacing, first === "overview" ? 20 : 10);
    assert.equal(image.coverage, first === "overview" ? 1 : .99);
    const onConflict = t.mock.fn();
    const options = {
      nativeZoom:true, textureOnly:true, scenes:image.scenes, onConflict,
      overview:{ grid:{ ...area, columns, rows }, observations },
    };
    const memory = retainedBytes(observations);
    const fine = () => loadGlobalImagery({ ...options, frame:corner, pixels:10 });
    const coarse = () => loadGlobalImagery({ ...options, frame:survey, pixels:1024 });
    const native = await fine();
    assert.equal(native.sampleSpacing, 10);
    assert.equal(native.coverage, .99);
    assert.deepEqual([...logs.displays.at(-1).slice(0, 8)], [0,0,0,0,96,96,96,255]);
    const full = await coarse();
    assert.equal(full.sampleSpacing, 20);
    assert.match(full.sample(0,0), /No clear sample/);
    assert.deepEqual([...logs.displays.at(-1).slice(0, 8)], [0,0,0,0,120,120,120,255]);
    if (first === "overview") {
      const withdraw = t.mock.fn();
      const held = { scene:image.scenes[0], support:observations[0].support, withdraw };
      const repeat = await loadGlobalImagery({
        frame:survey, planeBytes:5 * columns * rows, recheck:() => held,
      });
      assert.equal(withdraw.mock.callCount(), 0);
      assert.equal(repeat.inspection.observations[0].support, held.support,
        "reusing an unchanged overview keeps the learned native gap within budget");
    }
    outage = true;
    const fallback = await fine();
    assert.equal(fallback.coverage, .99);
    assert.match(fallback.sample(0,0), /No clear sample/);
    assert.match(fallback.sample(.15,.05), /Overview fallback/);
    assert.equal(onConflict.mock.callCount(), 0);
    assert.equal(retainedBytes(observations), memory);
    assert.equal(memory, 5 * columns * rows + image.inspection.supportBytes);
    if (first === "overview") {
      assert.equal(image.inspection.supportBytes, 1200 * 1200 / 4);
      const d = { live:true, width:12000 / .3048, height:12000 / .3048,
        aerial:image.url, aerialType:"Satellite imagery", imageryCoverage:1,
        imageryContributions:[{ date:"2024-06-01", percent:100 }],
        detailSource:{ imagerySpacing:10 / .3048, overviewImagerySpacing:20 / .3048 } };
      Object.defineProperty(d, "satelliteOverview", { value:image.inspection });
      assert.equal(canRefine(d), false, "a larger JPEG on the same decoded level gains no detail");
    }
  });
}

test("a reduced colour plane without room for its native veto retains only its own samples", async t => {
  let outage = false;
  install(t, [feature(1)], (_, mask) => mask ? scl : outage ? new Response(null, { status:503 }) : rgb);
  const planeBytes = 5 * 768 * 768;
  const image = await loadGlobalImagery({ frame:survey, planeBytes:planeBytes + 1200 * 1200 / 4 - 1 });
  const { observations, columns, rows } = image.inspection;
  assert.equal(observations[0].support, null);
  assert.deepEqual(observations[0].colorStep, [20,20]);
  assert.equal(retainedBytes(observations), planeBytes);
  assert.equal(image.coverage, 1);
  const options = {
    frame:corner, nativeZoom:true, pixels:10, textureOnly:true, scenes:image.scenes,
    overview:{ grid:{ ...survey, columns, rows }, observations },
    onConflict:() => assert.fail("a missing native sample does not contradict an overview"),
  };
  assert.equal((await loadGlobalImagery(options)).coverage, .99);
  outage = true;
  assert.equal((await loadGlobalImagery(options)).coverage, 0);
});

for (const restore of [true, false]) {
  test("a native gap " + (restore ? "restored" : "introduced") + " after a verified zoom retires the scene", async t => {
    const complete = pyramid(false);
    let data = restore ? rgb : complete;
    const logs = install(t, [feature(1)], (_, mask) => mask ? scl : data ?? new Response(null, { status:503 }));
    const image = await loadGlobalImagery({ frame:survey });
    const { columns, rows, observations } = image.inspection;
    const memory = retainedBytes(observations);
    const onConflict = t.mock.fn(() => { observations.length = 0; });
    const fine = () => loadGlobalImagery({
      frame:corner, pixels:10, nativeZoom:true, textureOnly:true, scenes:image.scenes, onConflict,
      overview:{ grid:{ ...survey, columns, rows }, observations },
    });
    const before = restore ? .99 : 1;
    assert.equal((await fine()).coverage, before);
    assert.equal((await fine()).coverage, before);
    assert.equal(retainedBytes(observations), memory);
    const paints = logs.displays.length;
    data = restore ? complete : rgb;
    await assert.rejects(fine(), { name:"AbortError" });
    assert.equal(onConflict.mock.callCount(), 1);
    assert.equal(onConflict.mock.calls[0].arguments[0], feature(1).id);
    data = undefined;
    await assert.rejects(fine());
    assert.equal(logs.displays.length, paints, "an outage cannot restore disputed pixels");
  });
}

test("the original detail window retains the decoded Sentinel spacing separately from output pixels", async t => {
  const edge = pyramid(false);
  install(t, [feature(1)], (_, mask) => mask ? scl : edge);
  const image = await loadGlobalImagery({frame:survey});
  const {columns, rows, observations} = image.inspection;
  for (const [span,pixels,support] of [[12000,1024,20], [11000,920,20], [9000,1024,10]]) {
    const data = await loadGlobalImagery({
      frame:{...survey,east:span,south:12000-span}, pixels, textureOnly:true, nativeZoom:true,
      scenes:image.scenes, overview:{grid:{...survey,columns,rows},observations},
    });
    assert.equal(data.sampleSpacing, support);
    assert.equal(data.contributors[0].delivered, support);
    assert.ok(span / data.image.width <= support);
    assert.ok(data.sample(.51,.49).includes(support + " m delivered"));
  }
});
