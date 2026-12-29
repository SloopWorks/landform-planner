import test from "node:test";
import assert from "node:assert/strict";
import { loadGlobalImagery } from "../global-terrain.mjs";
import { beginImagery } from "../landscape/imagery-session.ts";
import { planeLimit, retainedBytes } from "../landscape/imagery-window.ts";
import { feature, frame, install, studyImages, tiff } from "./fixtures/sentinel-scenes.mjs";

const day = "2024-06-01";
const period = {start:day,end:day};
const at = (session,x=5,y=5) => session.probe(x/.3048,y/.3048);
const grid = {...frame,east:40,north:40,columns:4,rows:4};

// One native SCL center controls four of the sixteen 10 m display centers.
// A repeat uses the same ID and day and can change the quality or color.
async function study(t, change, original=true) {
  let refresh=false;
  const logs = install(t,[feature(1)],(_id,mask)=>{
    if (refresh && !mask && change.endsWith("outage")) return new Response(null,{status:503});
    return tiff(mask,i=>{
      if (!refresh) return mask ? 4 : 110;
      if (mask) {
        if (change==="cloud") return 9;
        if (i===0 && change.startsWith("partial cloud")) return 9;
        if (change==="water") return 6;
        return 4;
      }
      if (change==="fill" || (i<3 && change==="partial fill")) return 0;
      return change==="color" ? 145 : 110;
    },4);
  });
  const initial=original ? await loadGlobalImagery({frame:grid,...period}) : undefined;
  const context=studyImages(grid,initial?.inspection).context;
  if (initial) context.dataset.aerial=initial.url;
  const session=beginImagery(context,()=>{});
  t.after(()=>session.dispose());
  await session.ready();
  if (!initial) await session.search("sentinel-2",period);
  assert.equal(session.choice.clear,session.choice.total);
  assert.match(at(session),/Vegetation/);
  const version=session.version;
  refresh=true;
  await session.search("sentinel-2",period);
  return {session,context,version,initial,logs};
}

for (const original of [true,false]) {
  for (const change of ["partial cloud","partial fill","water","color"]) {
    test("a refreshed Sentinel-2 ID replaces its " + change + " evidence, original " + original, async t=>{
      const {session,version,context,initial}=await study(t,change,original);
      assert.equal(session.items.length,1);
      const expected=({"partial cloud":12,"partial fill":15}[change] ?? 16)*session.choice.total/16;
      assert.equal(session.choice.clear,expected);
      assert.equal(session.choice.covered,expected);
      assert.ok(session.version>version);
      if (change==="partial cloud") assert.match(at(session),/No clear sample.*Cloud/);
      if (change==="partial fill") assert.match(at(session),/No clear sample/);
      if (change==="water") assert.match(at(session),/Water/);
      if (change==="color") assert.equal(session.items[0].rgba[0],145);
      assert.match(at(session,35),change==="water"?/Water/:/Vegetation/);
      assert.ok(session.view?.url);
      const planes=[...session.items,...(initial?.inspection.observations??[])];
      assert.equal(planeLimit-session.library.remainingBytes,retainedBytes(planes));
      assert.ok(session.library.remainingBytes>=0);
      if (original) {
        session.restore();
        assert.equal(context.dataset.aerial,initial.url);
        assert.match(initial.inspection.sample(.05,.05),/Vegetation/);
        assert.equal(initial.inspection.observations[0].rgba[0],110);
        assert.doesNotMatch(at(session),/Vegetation/);
        session.select({priority:"detail",date:day});
        assert.equal(session.choice.clear,expected);
      }
    });
  }
}

for (const change of ["cloud","fill","partial cloud then outage"]) {
  test("a fresh mask or confirmed fill withdraws a previous clear scene, " + change, async t=>{
    const {session,context,version,logs}=await study(t,change);
    assert.equal(session.choice.clear,0);
    assert.ok(session.version>version);
    assert.equal(session.items.length,0);
    assert.equal(session.view.url,null);
    assert.equal(context.denied,undefined);
    assert.doesNotMatch(at(session),/Vegetation/);
    assert.equal(logs.requests.length, change==="cloud" ? 5 : 6);
  });
}

test("a temporary color outage without a contradictory mask preserves earlier support", async t=>{
  const {session,context}=await study(t,"ordinary outage");
  assert.equal(session.choice.clear,16);
  assert.equal(session.items.length,1);
  assert.match(at(session),/Vegetation/);
  assert.equal(context.dataset.aerialClipped,undefined);
});

test("an unchanged Sentinel recheck keeps the verified plane, budget and version", async t=>{
  const {session,version,initial,context}=await study(t,"unchanged");
  assert.equal(session.version,version);
  assert.equal(context.dataset.aerialClipped,undefined);
  assert.equal(session.choice.clear,16);
  assert.equal(session.items[0].rgba,initial.inspection.observations[0].rgba);
  assert.equal(planeLimit-session.library.remainingBytes,retainedBytes(session.items));
});

test("the imagery session shows checked and excluded counts when every grid fails",async t=>{
  install(t,[feature(1),feature(2)],(_,mask) => tiff(mask,mask?4:110,4,
    mask ? {} : { ModelTiepoint:[0,0,0,2,40,0] }));
  const session=beginImagery(studyImages(grid).context,()=>{});
  t.after(()=>session.dispose());
  await session.ready();
  await session.search("sentinel-2",{start:day,end:"2024-06-02"});
  assert.equal(session.items.length,0);
  assert.match(session.notice,/2 of 2 eligible scenes.*2 scenes excluded.*grid.*No usable imagery/);
  assert.equal(session.reports.at(-1),session.notice);
});

for (const conflict of ["SCL","color","grid"]) {
  test("a pinned zoom withdraws a contradicted " + conflict + " scene from the active session",async t=>{
    const area={...grid,east:120,north:120};
    let zoom=false;
    install(t,[feature(1),feature(2)],(id,mask)=>{
      const changed=zoom && id===feature(1).id;
      return tiff(mask, mask ? (changed && conflict==="SCL" ? 9 : 4) :
        (changed && conflict==="color" ? 0 : 110),12,
        changed && conflict==="grid" ? { ModelTiepoint:[0,0,0,2,120,0] } : {});
    });
    const initial=await loadGlobalImagery({frame:area,pixels:4,start:day,end:"2024-06-02"});
    const context=studyImages(area,initial.inspection).context;
    context.dataset.aerial=initial.url;
    const session=beginImagery(context,()=>{});
    t.after(()=>session.dispose());
    await session.ready();
    session.select({priority:"detail",date:day});
    const version=session.version;
    assert.equal(session.choice.clear,16);
    const read=session.view.request;
    zoom=true;
    const crop=()=>read([0,0,40,40].map(m=>m/.3048),32,context.signal);
    await assert.rejects(crop(),{name:"AbortError"});
    assert.equal(session.choice.clear,0);
    assert.equal(session.view.url,null);
    assert.equal(context.dataset.aerialClipped,true);
    assert.match(session.notice,/changed.*Search again/);
    assert.ok(session.version>version);
    assert.deepEqual(session.items.map(o=>o.id),[feature(2).id]);
    assert.ok(initial.inspection.observations.every(o=>!o.support.changed));
    await assert.rejects(crop(),{name:"AbortError"});
    session.select({priority:"detail"});
    assert.equal(session.choice.clear,16);
    assert.match(at(session),/2024-06-02/);
    session.restore();
    assert.equal(context.dataset.aerial,initial.url);
    assert.doesNotMatch(at(session),/Vegetation/);
  });
}
