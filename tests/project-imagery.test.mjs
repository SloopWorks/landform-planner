import { strict as assert } from "node:assert";
import test from "node:test";
import { beginImagery } from "../landscape/imagery-session.ts";
import { canRefine, guardProjectImage, projectImage, retainProjectImage } from "../landscape/project-imagery.ts";
import { editor } from "../landscape/workspace-ui.ts";

function live() {
  return {
    live: true, width: 640, height: 320, aerial: "blob:example",
    detailSource: { imagerySpacing: 1, overviewImagerySpacing: 4 },
  };
}

test("finer imagery is an optional live-study save choice, never a viewer action", () => {
  assert(canRefine(live()));
  assert(!canRefine({...live(),live:false}));
  assert(!canRefine({...live(),width:6000}));
  assert(!canRefine({...live(),aerial:undefined}));
  assert(!canRefine({...live(), detailSource: undefined}));
  assert.doesNotMatch(editor("Test",""), /name="finer"/);
  assert.doesNotMatch(editor("Test","","viewer",true), /name="finer"/);
  assert.match(editor("Test","","editor",true), /type="checkbox" name="finer">/);
});

test("saving requests the complete registered window only on opt-in and closes rejected images", async t => {
  let calls = 0, closed = 0, mode = "valid";
  const base = "data:image/jpeg;base64,/9j/AAAA";
  const fine = "data:image/jpeg;base64,/9j/BBBB";
  const previous = { Image: globalThis.Image, document: globalThis.document, LandformDetail: globalThis.LandformDetail };
  t.after(() => Object.assign(globalThis, previous));
  globalThis.Image = class {width=160; height=80; async decode() {}};
  globalThis.document = {createElement: () => ({
    getContext() { return {drawImage() {}, getImageData: () => ({data:[23,34,45,mode==="gap" && this.width!==160?0:255]})}; },
    toDataURL() { return this.width===160 ? base : mode==="overflow" ? fine + "X".repeat(2400000) : fine; }
  })};
  globalThis.LandformDetail = {async request(dataset, request, signal) {
    calls++;
    assert.deepEqual(request.bounds, [0,0,640,320]);
    assert.equal(request.pixels, 1024);
    assert.equal(request.elevation, false);
    assert.equal(signal.aborted, false);
    if (mode==="failure") throw new Error("Provider offline");
    return {
      image: {width: mode==="oversample"?800:640, height: mode==="wrongRatio"?240:320},
      bounds: mode==="shifted"?[1,0,641,320]:request.bounds,
      degraded:mode==="mixed", close() {closed++;}
    };
  }};
  const dataset=live();
  assert.deepEqual(await projectImage(dataset), {image:base,refined:false});
  assert.equal(calls,0);
  assert.deepEqual(await projectImage(dataset,true), {image:fine,refined:true});
  // The user cancels or the first write fails. No JPEG was accepted.
  assert.deepEqual(await projectImage(dataset), {image:base,refined:false});
  assert.equal(calls,1);
  assert.ok(canRefine(dataset));
  for (mode of ["shifted","oversample","wrongRatio","gap","mixed","overflow","failure"]) {
    assert.deepEqual(await projectImage(live(),true),{image:base,refined:false});
  }
  assert.equal(calls,8);
  assert.equal(closed,7);
});

function images(t) {
  const calls = [];
  const previous = { Image: globalThis.Image, document: globalThis.document, LandformDetail: globalThis.LandformDetail };
  t.after(() => Object.assign(globalThis, previous));
  globalThis.Image = class {
    width = 160;
    height = 80;
    async decode() { calls.push("decode"); }
  };
  globalThis.document = { createElement: () => ({
    getContext: () => ({ drawImage() { calls.push("draw"); }, getImageData: () => ({ data: [0, 0, 0, 255] }) }),
    toDataURL() { calls.push("encode"); return "data:image/jpeg;base64,/9j/AAAA"; },
  }) };
  return calls;
}

test("finer project imagery requires precisely the original contributing days", async t => {
  images(t);
  const day = "2026-05-27", second = "2026-05-04", other = "2026-05-06";
  const dataset = {
    ...live(), aerialType: "Satellite imagery",
    imageryContributions: [{ date: day, percent: 80 }, { date: second, percent: 20 }],
  };
  for (const dates of [undefined, [], [day], [day, other], [day, second, other], [second, day, day]]) {
    let released = 0;
    globalThis.LandformDetail = { request: async () => ({
      bounds: [0,0,640,320], image: { width: 640, height: 320 }, contributingDates: dates,
      deliveredSpacingFt: 1,
      close() { released++; },
    }) };
    const { image, refined } = await projectImage(dataset, true);
    assert.ok(image);
    assert.equal(refined, dates?.[0] === second);
    assert.equal(released, 1);
  }
});

test("a larger satellite JPEG must improve the actual delivered spacing", async t => {
  const calls = images(t);
  const day = "2024-06-01";
  const feet = m => m / .3048;
  const side = feet(12000);
  const dataset = {
    ...live(), width: side, height: side, aerialType: "Satellite imagery",
    detailSource: { imagerySpacing: feet(10), overviewImagerySpacing: feet(20) },
    imageryContributions: [{ date: day, percent: 100 }],
  };
  const pitch = side / 1024;
  for (const [deliveredSpacingFt, expected] of [
    [undefined, false], [NaN, false], [Infinity, false], [-1, false], [0, false],
    [feet(9), false], [feet(10), false], [String(pitch), false],
    [feet(20), false], [feet(25), false], [feet(19.9), false],
    [feet(15), true], [pitch, true],
  ]) {
    calls.length = 0;
    let closed = 0;
    globalThis.LandformDetail = { request: async () => ({
      bounds: [0, 0, side, side], image: { width: 1024, height: 1024 },
      contributingDates: [day], deliveredSpacingFt, close() { closed++; },
    }) };
    const { image, refined } = await projectImage(dataset, true);
    assert.ok(image);
    assert.equal(refined, expected, "delivered feet " + deliveredSpacingFt);
    assert.equal(calls.includes("decode"), !expected);
    assert.equal(closed, 1);
  }
});

test("a satellite project cannot sharpen a full frame already limited by its decoded pyramid level", async t => {
  images(t);
  const day = "2024-06-01";
  const feet = m => m / .3048;
  const dataset = {
    ...live(), width: feet(12000), height: feet(12000), aerialType: "Satellite imagery",
    detailSource: { imagerySpacing: feet(10), overviewImagerySpacing: feet(20) },
    imageryContributions: [{ date: day, percent: 100 }],
  };
  const coarse = { id: "coarse", date: day, support: { color: { dx: 20, dy: 20 } } };
  const fine = { id: "alternative", date: "2024-06-02", support: { color: { dx: 10, dy: 10 } } };
  const inspection = {
    columns: 768, rows: 768, originalContributors: ["coarse"],
    observations: [coarse, fine],
  };
  Object.defineProperty(dataset, "satelliteOverview", { value: inspection });
  let reads = 0;
  globalThis.LandformDetail = { request: async () => { reads++; return null; } };
  assert.equal(canRefine(dataset), false);
  assert.equal((await projectImage(dataset, true)).refined, false);
  assert.equal(reads, 0, "a finer display crop is still available without a redundant full-frame request");
  coarse.support = null;
  coarse.colorStep = [20, 20];
  assert.equal(canRefine(dataset), false);
  inspection.originalContributors.push(fine.id);
  dataset.imageryContributions = [{ date: day, percent: 80 }, { date: fine.date, percent: 20 }];
  assert.equal(canRefine(dataset), false, "every contributing day needs a finer option");
  coarse.colorStep = [10, 10];
  assert.equal(canRefine(dataset), true);
  dataset.imageryContributions.length = 0;
  assert.equal(canRefine(dataset), false);
});

test("improved satellite pitch and matching days cannot hide an alpha gap", async t => {
  images(t);
  const date = "2024-06-01";
  const dataset = { ...live(), aerialType: "Satellite imagery", imageryContributions: [{ date, percent: 100 }] };
  const base = "data:image/jpeg;base64,/9j/AAAA";
  const encoded = [];
  globalThis.document.createElement = () => ({
    getContext() { return { drawImage() {}, getImageData: () => ({ data: [10,20,30,this.width === 160 ? 255 : 0] }) }; },
    toDataURL() { encoded.push(this.width); return base; },
  });
  globalThis.LandformDetail = { request: async () => ({
    bounds: [0,0,640,320], image: { width: 640, height: 320 },
    deliveredSpacingFt: 1, contributingDates: [date],
  }) };
  assert.deepEqual(await projectImage(dataset, true), { image: base, refined: false });
  assert.deepEqual(encoded, [160]);
});

test("only a recoverable refinement error may fall back to the original", async t => {
  const calls = images(t);
  for (const error of [
    Object.assign(Error(), { reason: "denied", status: 401 }),
    Object.assign(Error(), { reason: "denied", status: 403 }),
    Object.assign(Error(), { reason: "retired", status: 410 }),
    Object.assign(Error(), { reason: "denied" }),
    Object.assign(Error(), { status: 403 }),
    new DOMException("Study changed", "AbortError"),
  ]) {
    globalThis.LandformDetail = { request: async () => { throw error; } };
    await assert.rejects(projectImage(live(), true), e => e === error);
    assert.deepEqual(calls, []);
  }
  globalThis.LandformDetail = { request: async () => { throw new DOMException("Timeout", "TimeoutError"); } };
  assert.deepEqual(await projectImage(live(), true), { image: "data:image/jpeg;base64,/9j/AAAA", refined: false });
  assert.deepEqual(calls, ["decode", "draw", "encode"]);
});

test("a late refinement is closed without encoding, caching or reopening a replaced overview", async t => {
  const calls = images(t);
  for (const mode of ["detail", "empty", "offline"]) {
    const study = live();
    const source = study.aerial;
    const pending = Promise.withResolvers();
    globalThis.LandformDetail = { request: () => pending.promise };
    const saving = projectImage(study, true);
    delete study.aerial;
    if (mode === "offline") pending.reject(Error("Connection lost"));
    else pending.resolve(mode === "empty" ? null : {
      bounds: [0, 0, 640, 320], image: { width: 640, height: 320 }, close() { calls.push("close"); },
    });
    await assert.rejects(saving, /changed/i);
    assert.deepEqual(calls.splice(0), mode === "detail" ? ["close"] : []);
    study.aerial = source;
    assert.ok(canRefine(study), "A stale result must never seed the refinement cache");
  }
});

test("overview decode checks the original again on both success and failure", async t => {
  const calls = images(t);
  for (const failed of [false, true]) {
    const study = live();
    const pending = Promise.withResolvers();
    globalThis.Image.prototype.decode = () => pending.promise;
    const saving = projectImage(study);
    study.aerial = "blob:replacement";
    if (failed) pending.reject(Error("Decode failed"));
    else pending.resolve();
    await assert.rejects(saving, /changed/i);
    assert.deepEqual(calls, []);
  }
});

test("a detail bitmap is released and the source is checked before caching its JPEG", async t => {
  const calls = images(t);
  const study = live();
  const source = study.aerial;
  globalThis.LandformDetail = { request: async () => ({
    bounds: [0, 0, 640, 320],
    image: { width: 640, height: 320, close() { calls.push("close"); delete study.aerial; } },
  }) };
  await assert.rejects(projectImage(study, true), /changed/i);
  assert.deepEqual(calls, ["draw", "encode", "close"]);
  study.aerial = source;
  assert.ok(canRefine(study));
});

test("a prepared refinement cannot outlive its original live imagery session", async t => {
  const calls = images(t);
  const study = live();
  const start = () => beginImagery({
    dataset: study, site: { dataset: study, boundary: [[0, 0], [640, 0], [640, 320], [0, 320]] },
    frame: { epsg: 32617, west: 500000, south: 4000000, east: 500195.072, north: 4000097.536 },
    signal: new AbortController().signal,
  }, () => {});
  globalThis.LandformDetail = { request: async () => ({
    bounds: [0, 0, 640, 320], image: { width: 640, height: 320 }, close() { calls.push("close"); },
  }) };
  const first = start();
  assert.ok((await projectImage(study, true)).refined);
  first.context.onDenied(403);
  await assert.rejects(projectImage(study), /changed/i);
  assert.deepEqual(calls.splice(0), ["draw", "encode", "close"]);
  const second = start();
  t.after(second.dispose);
  assert.ok(canRefine(study));
  assert.equal((await projectImage(study)).refined, false);
  assert.deepEqual(calls, ["decode", "draw", "encode"]);
});

test("only the accepted original survives the change from live study to saved property", async t => {
  const calls = images(t);
  const study = live();
  const start = () => beginImagery({
    dataset: study, site: { dataset: study, boundary: [[0, 0], [640, 0], [640, 320], [0, 320]] },
    frame: { epsg: 32617, west: 500000, south: 4000000, east: 500195.072, north: 4000097.536 },
    signal: new AbortController().signal,
  }, () => {});
  globalThis.LandformDetail = { request: async () => ({
    bounds: [0, 0, 640, 320], image: { width: 640, height: 320 }, close() { calls.push("close"); },
  }) };
  const session = start();
  const check = guardProjectImage(study);
  const approved = await projectImage(study, true);
  assert.ok(approved.refined);
  assert.ok(retainProjectImage(study, approved.image, approved.refined, check));
  session.dispose();
  assert.deepEqual(await projectImage(study), approved);
  assert.deepEqual(calls.splice(0), ["draw", "encode", "close"]);

  const replacement = start();
  t.after(replacement.dispose);
  assert.ok(canRefine(study), "a new live session cannot use the saved copy");
  assert.ok(!retainProjectImage(study, approved.image, true, check), "earlier grant ended");
  const checkAgain = guardProjectImage(study);
  replacement.context.onDenied(403);
  assert.ok(!retainProjectImage(study, approved.image, true, checkAgain), "access ended during POST");
  const empty = { live:true };
  const before = guardProjectImage(empty);
  empty.aerial = "blob:late";
  assert.ok(!retainProjectImage(empty, undefined, false, before));
});

test("a project JPEG never flattens a gapped original or reintroduces it on update", async t => {
  const calls = images(t);
  let pixel;
  globalThis.document.createElement = () => ({
    getContext: () => ({ drawImage() {}, getImageData: () => ({ data: pixel }) }),
    toDataURL() { calls.push("encode"); return "data:image/jpeg;base64,/9j/AAAA"; },
  });
  for (pixel of [[5,10,40,0], [90,0,0,254], [0,0,0,255]]) {
    const dataset = { ...live(), aerialType: "Aerial imagery", imageryCoverage: "footprint" };
    const check = guardProjectImage(dataset);
    const omitted = await projectImage(dataset);
    assert.deepEqual(omitted, { image:undefined, refined:false });
    assert.ok(retainProjectImage(dataset, omitted.image, omitted.refined, check));
    assert.equal(canRefine(dataset), false);
    assert.deepEqual(await projectImage(dataset,true), omitted);
    assert.equal(dataset.imageryCoverage,"footprint");
  }
  const satellite = { ...live(), aerialType:"Satellite imagery", imageryCoverage:.75 };
  pixel = [0,0,0,0];
  assert.equal((await projectImage(satellite)).image, undefined);
  assert.equal(calls.filter(c => c==="encode").length, 0);
  pixel = [0,46,10,255];
  assert.ok((await projectImage({ ...live(), aerialType:"Aerial imagery" })).image);
});

test("a gapped original may only be replaced by a complete, explicitly requested image", async t => {
  images(t);
  const dataset = { ...live(), aerialType:"Aerial imagery" };
  let color = [110,35,140,255];
  globalThis.document.createElement = () => ({
    getContext() { return { drawImage() {}, getImageData: () => ({ data: this.width===160 ? [0,0,0,0] : color }) }; },
    toDataURL: () => "data:image/jpeg;base64,/9j/AAAA",
  });
  globalThis.LandformDetail = { request: async () => ({
    bounds: [0,0,640,320], image: {width:640,height:320}, close() {},
  }) };
  assert.equal((await projectImage(dataset)).image, undefined);
  assert.equal((await projectImage(dataset,true)).refined, true);
  color = [0,0,0,255];
  assert.equal((await projectImage(dataset,true)).image, undefined);
});

test("a shallow frame accepts the exact registered rows and columns, including the rounded short edge", async t => {
  images(t);
  for (const rotate of [false, true]) {
    const [width,height] = rotate ? [3150,16260] : [16260,3150];
    const study = { ...live(), width, height, detailSource:{imagerySpacing:10,overviewImagerySpacing:21} };
    for (const short of [197,198,199]) {
      const image = rotate ? { width:short, height:1024 } : { width:1024, height:short };
      globalThis.LandformDetail = { request:async (_d, {bounds}) => ({bounds,image}) };
      assert.equal((await projectImage(study, true)).refined, short === 198, "short edge " + short);
    }
  }
});
