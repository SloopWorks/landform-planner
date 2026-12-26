import { strict as assert } from "node:assert";
import test from "node:test";
import { canRefine, projectImage } from "../landscape/project-imagery.ts";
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
    getContext: () => ({drawImage() {}, getImageData() {return {data:[23,34,45,mode==="gap"?0:255]};}}),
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
  assert.deepEqual(await projectImage(dataset), {image:fine,refined:true});
  assert.equal(calls,1);
  assert(!canRefine(dataset));
  for (mode of ["shifted","oversample","wrongRatio","gap","mixed","overflow","failure"]) {
    assert.deepEqual(await projectImage(live(),true),{image:base,refined:false});
  }
  assert.equal(calls,8);
  assert.equal(closed,7);
});
