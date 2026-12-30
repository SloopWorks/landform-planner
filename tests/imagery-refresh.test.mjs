import test from "node:test";
import assert from "node:assert/strict";
import { loadGlobalImagery } from "../global-terrain.mjs";
import { satelliteModelPixels } from "../landscape/imagery-model.ts";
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
        assert.equal(initial.inspection.sample(.05,.05),"No clear sample");
        assert.equal(initial.inspection.preview(day),null);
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

for (const conflict of ["SCL","color","color bytes","native fill restored","grid"]) {
  test("a pinned zoom withdraws a contradicted " + conflict + " scene from the active session",async t=>{
    const area={...grid,east:120,north:120};
    let zoom=false;
    install(t,[feature(1),feature(2)],(id,mask)=>{
      const changed=zoom && id===feature(1).id;
      return tiff(mask, mask ? (changed && conflict==="SCL" ? 9 : 4) :
        changed && conflict==="color" ? 0 :
        changed && conflict==="color bytes" ? 145 :
        !zoom && conflict==="native fill restored" ? i => i < 3 ? 0 : 110 : 110,12,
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
    // The rejected day never contributed to the newer original.
    assert.equal(context.dataset.aerialClipped,undefined);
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
    assert.match(at(session),/2024-06-02.*Vegetation/);
  });
}

// The later acquisition wins the original everywhere, or the earlier
// acquisition owns exactly one center. On one day, stable ID breaks the tie.
for (const sameDay of [false, true]) for (const ownsOne of [false, true]) {
  test("a changed observation affects only its own original · same day " + sameDay + ", one winner " + ownsOne, async t => {
    const winner = sameDay ? feature(1) : feature(2);
    const other = sameDay ? feature(1, 1) : feature(1);
    let repeat = false;
    const period = { start: day, end: "2024-06-02" };
    install(t, [other, winner], (id, mask) => tiff(mask, i => {
      if (mask) return repeat && id === other.id ? 9 : 4;
      return ownsOne && id === winner.id && i < 3 ? 0 : 110;
    }, 4));
    const image = await loadGlobalImagery({ frame:grid, ...period });
    const context = studyImages(grid, image.inspection).context;
    context.dataset.aerial = image.url;
    const session = beginImagery(context, () => {});
    t.after(() => session.dispose());
    await session.ready();
    assert.deepEqual(image.contributions.map(row => row.pixels), ownsOne ? [15, 1] : [16]);
    repeat = true;
    await session.search("sentinel-2", period);
    assert.deepEqual(session.items.map(o => o.id), [winner.id]);
    assert.equal(!!context.dataset.aerialClipped, ownsOne);
    assert.equal(session.choice.clear, ownsOne ? 15 : 16);
    assert.deepEqual(image.inspection.originalContributors, ownsOne ? [winner.id, other.id] : [winner.id]);
    assert.equal(image.inspection.preview(other.id), null);
    const winnerDay = winner.properties.datetime.slice(0,10);
    assert.deepEqual(image.inspection.dates, [winnerDay]);
    assert.equal(image.inspection.preview(winnerDay).coverage, ownsOne ? 15 / 16 : 1);
  });
}

for (const replacement of [false, true]) {
  test("Original overview forgets a withdrawn alternative · same ID replacement " + replacement, async t => {
    const winner = feature(2), older = feature(1);
    const newerDay = "2024-06-02";
    let repeat = false;
    const logs = install(t, () => repeat ? [older] : [winner, older], (id, mask) => {
      if (id === winner.id) return tiff(mask, mask ? 4 : 110, 4);
      return tiff(mask, mask ? i => {
        const southwest = [8, 9, 12, 13].includes(i);
        if (repeat) return replacement && southwest ? 6 : 3;
        return southwest ? 4 : 9;
      } : 110);
    });
    let first;
    const image = await loadGlobalImagery({
      frame, start:day, end:newerDay, onPreview:preview => { first = preview.inspection; },
    });
    const originalPixels = logs.displays.at(-1);
    const { inspection } = image;
    const { context } = studyImages(frame, inspection);
    const { dataset, signal } = context;
    Object.assign(dataset, {aerial:image.url, aerialType:"Satellite imagery", crs:"EPSG:32756", referenceFrame:[0,0,80,80]});
    Object.defineProperty(dataset, "satelliteOverview", {value:inspection});
    const session = beginImagery(context, () => {});
    t.after(() => session.dispose());
    await session.ready();
    assert.deepEqual(image.contributions, [{date:newerDay, pixels:16}]);
    assert.deepEqual(inspection.originalContributors, [winner.id]);
    assert.equal(inspection.preview(older.id).coverage, .25);
    assert.equal(first.preview(older.id).coverage, .25);
    assert.match(at(session, 65, 5), /2024-06-01 · Cloud ·/);
    const original = session.items[0];
    repeat = true;
    await session.search("sentinel-2", period);
    assert.equal(session.items[0], original);
    assert.equal(context.dataset.aerialClipped, undefined);
    assert.equal(session.choice.clear, 16);
    if (replacement) {
      assert.match(at(session, 65, 5), /Cloud shadow/);
      session.select({priority:"detail", acquisition:older.id});
      assert.match(at(session, 5, 65), /Water/);
    }
    session.restore();
    assert.equal(context.dataset.aerial, image.url);
    assert.equal(at(session, 65, 5), "Overview pixel · No clear sample");
    assert.match(at(session, 5, 65), /2024-06-02 · Vegetation/);
    assert.equal(inspection.sample(.05, .8, older.id), "No clear sample");
    assert.equal(inspection.preview(older.id), null);
    assert.equal(first.preview(older.id), null);
    assert.equal(inspection.preview(day), null);
    assert.deepEqual(inspection.dates, [newerDay]);
    assert.equal(inspection.preview(newerDay).coverage, .25);
    assert.equal(planeLimit - session.library.remainingBytes, retainedBytes([...inspection.observations, ...session.items]));
    const requests = logs.requests.length;
    assert.equal(await loadGlobalImagery({frame, scenes:inspection.scenes, acquisition:older.id, nativeZoom:true,
      textureOnly:true, overview:{grid:frame, observations:inspection.observations}}), null);
    const model = await satelliteModelPixels(dataset, inspection, {
      left:0, top:0, width:dataset.width, height:dataset.height, columns:8, rows:8,
    }, signal);
    assert.deepEqual(inspection.originalContributors, [winner.id]);
    assert.deepEqual(model, originalPixels);
    assert.equal(logs.requests.length, requests);
  });
}

for (const staleClass of [4, 9]) {
  test("an earlier detail response cannot confirm or withdraw a replacement · class " + staleClass, async t => {
    const held = Promise.withResolvers(), release = Promise.withResolvers();
    t.after(() => release.resolve());
    let phase = "initial";
    install(t, [feature(1)], async (_, mask) => {
      if (!mask) return tiff(false, 110);
      if (phase !== "detail") return tiff(true, phase === "initial" ? 4 : 6);
      held.resolve();
      await release.promise;
      return tiff(true, staleClass);
    });
    const image = await loadGlobalImagery({frame, ...period});
    const { context } = studyImages(frame, image.inspection);
    context.dataset.aerial = image.url;
    const session = beginImagery(context, () => {});
    t.after(() => session.dispose());
    await session.ready();
    phase = "detail";
    const detail = loadGlobalImagery({frame, scenes:image.scenes, nativeZoom:true, textureOnly:true,
      overview:{grid:frame, observations:image.inspection.observations}, onConflict:context.onSceneConflict});
    await Promise.race([held.promise, detail.then(() => assert.fail("detail did not start"))]);
    phase = "refresh";
    await session.search("sentinel-2", period);
    assert.match(at(session), /Water/);
    release.resolve();
    await assert.rejects(detail, {name:"AbortError"});
    assert.match(at(session), /Water/);
  });
}

for (const revised of [false, true]) {
  test("an identical native mask is shared at the study limit · revised " + revised, async t => {
    const area = { ...grid, east:8400, north:8400, columns:768, rows:768 };
    const budget = { requests:32, remaining:40 * 1024 * 1024 };
    const features = Array.from({length:7}, (_,i) => feature(i + 1));
    const newest = features.at(-1);
    // Two partial tiles keep the first pass at 27 reads. The five remaining
    // reads fetch all of the newest scene, including its unchanged support.
    const masks = features.map((_,i) => tiff(true, p => p === 9 ? 6 : 4, i < 2 ? 490 : 840));
    const photos = features.map((_,i) => tiff(false, p => p === i * 3 ? 0 : 110, i < 2 ? 490 : 840));
    let repeat = false;
    const logs = install(t, () => repeat ? [newest] : features, (id, mask) =>
      (mask ? masks : photos)[features.findIndex(f => f.id === id)]);
    const last = "2024-06-07";
    const image = await loadGlobalImagery({ frame:area, start:day, end:last, budget });
    const context = studyImages(area, image.inspection).context;
    context.discovery = budget;
    context.dataset.aerial = image.url;
    const session = beginImagery(context, () => {});
    t.after(() => session.dispose());
    await session.ready();
    const prior = session.items.find(o => o.id === newest.id);
    const before = session.library.remainingBytes;
    assert.ok(prior.support.classes && prior.support.gaps);
    assert.equal(session.items.length, 7);
    assert.equal(logs.requests.length, 27);
    assert.ok(before >= 768 ** 2 * 5 && before < 768 ** 2 * 5 + prior.support.classes.length);
    if (revised) masks[6] = tiff(true, p => p === 9 ? 9 : 4, 840);
    repeat = true;
    await session.search("sentinel-2", { start:last, end:last });
    assert.equal(logs.requests.length, 32);
    assert.equal(budget.requests, 0);
    assert.ok(budget.remaining > 0 && session.library.remainingBytes >= 0);
    assert.equal(!!context.dataset.aerialClipped, revised);
    const current = session.items.find(o => o.id === newest.id);
    if (revised) {
      assert.notEqual(current, prior);
      assert.notEqual(current?.support, prior.support);
    } else {
      assert.equal(current, prior);
      assert.equal(session.library.remainingBytes, before);
    }
  });
}

for (const split of [false,true]) for (const reverse of [false,true]) {
  test("incompatible duplicate grids cannot schedule Sentinel reads, split " + split + ", reversed " + reverse, async t=>{
    const a=feature(1), b=feature(1), c=feature(2);
    b.assets.scl["proj:transform"]=[20,0,2,0,-20,80];
    if (split) b.properties["eo:cloud_cover"]=0;
    const [first,second]=reverse?[b,a]:[a,b];
    const logs=install(t, url=>split
      ? url.searchParams.get("bbox").startsWith("-180") ? [first,c] : [second,a]
      : [first,c,second,a]);
    const area=split ? {...frame,lon:180,toGeographic:(x,y)=>[179.9996+x/1e5,-33+y/1e5]} : frame;
    const image=await loadGlobalImagery({frame:area});
    assert.deepEqual(image.inspection.observations.map(o=>o.id),[c.id]);
    assert.equal(image.inspection.checked,1);
    assert.match(image.inspection.stop,/conflicting.*ID/i);
    assert.equal(logs.requests.length,split?4:3);
    assert.ok(!logs.requests.some(u=>u.pathname.includes(a.id)));
  });
}

test("conflicting scene identities invalidate an earlier acquisition and leave the selected day empty",async t=>{
  let repeat=false;
  const a=feature(1), b=feature(1);
  b.properties.datetime=day+"T18:23:41.782Z";
  const log=install(t,()=>repeat?[a,b]:[a]);
  const initial=await loadGlobalImagery({frame,...period});
  const context=studyImages(frame,initial.inspection).context;
  context.dataset.aerial=initial.url;
  const session=beginImagery(context,()=>{});
  t.after(()=>session.dispose());
  await session.ready();
  session.select({priority:"recent",date:day});
  assert.equal(session.choice.clear,64);
  repeat=true;
  await session.search("sentinel-2",period);
  assert.equal(session.choice.clear,0);
  assert.equal(session.view.url,null);
  assert.equal(session.preference.date,day);
  assert.equal(context.dataset.aerialClipped,true);
  assert.match(session.notice,/conflicting.*ID/i);
  assert.equal(log.requests.length,4);
});

test("identical scene claims deduplicate even when timestamps and transform lengths use equivalent forms",async t=>{
  const a=feature(1), b=feature(1);
  a.assets.scl["proj:transform"]=[20,0,0,0,-20,80];
  b.assets.scl["proj:transform"]=[20,0,0,0,-20,80,0,0,1];
  b.properties.datetime=day+"T11:23:41.782+01:00";
  const logs=install(t,[a,b]);
  const image=await loadGlobalImagery({frame});
  assert.equal(image.inspection.checked,1);
  assert.equal(logs.requests.length,3);
});

test("the analysis probe abstains without calling a verified clear RGB sample cloudy", async t => {
  install(t,[feature(1)]);
  const image = await loadGlobalImagery({ frame });
  const { context } = studyImages(frame, image.inspection);
  const session = beginImagery(context, () => {});
  t.after(() => session.dispose());
  await session.ready();
  assert.match(session.probe(10,10), /Vegetation/);
  session.select({ priority: "analysis" });
  assert.match(session.probe(10,10), /RGB.*calibrated/);
  assert.doesNotMatch(session.probe(10,10), /No clear|Vegetation/);
});

for (const asset of ["visual", "scl"]) for (const field of ["datetime", "gsd", "platform", "proj:code"]) {
  test("the " + asset + " " + field + " must agree with the Sentinel acquisition before scheduling", async t => {
    const a = feature(1), b = feature(1), good = feature(2);
    b.assets[asset][field] = { datetime: day + "T10:23:41.782000001Z", gsd: 60,
      platform: "sentinel-2b", "proj:code": "EPSG:32755" }[field];
    const logs = install(t, [a, b, good]);
    const image = await loadGlobalImagery({ frame });
    assert.deepEqual(image.inspection.observations.map(o => o.id), [good.id]);
    assert.equal(logs.requests.length, 3);
    assert.match(image.inspection.stop, /conflicting.*ID/i);
  });
}

test("equivalent metadata agrees. A submillisecond conflict removes both claims in either order", async t => {
  const a = feature(1), b = feature(1), good = feature(2);
  Object.assign(a.assets.scl, { datetime: day + "T11:23:41.782000000+01:00", gsd: 20 });
  Object.assign(a.assets.visual, { datetime: a.properties.datetime, gsd: 10, platform: "sentinel-2a" });
  let entries = [a, b, good];
  const logs = install(t, () => entries);
  const image = await loadGlobalImagery({ frame });
  assert.equal(image.inspection.checked, 2);
  assert.equal(logs.requests.length, 5);
  b.properties.datetime = day + "T10:23:41.782000999Z";
  for (entries of [[a,b,good],[b,a,good]]) {
    const start = logs.requests.length;
    const next = await loadGlobalImagery({ frame });
    assert.deepEqual(next.inspection.observations.map(o => o.id), [good.id]);
    assert.equal(logs.requests.length - start, 3);
  }
});

for (const part of ["properties", "scl", "visual"]) {
  test("only an ordered " + part + " interval covering the instant on its UTC day can support a scene", async t => {
    const row = feature(1);
    const fields = row.assets[part] ?? row.properties;
    // UTC offsets, nanosecond precision and legacy items without an interval.
    const start = day + "T11:23:41.782000000+01:00";
    const end = day + "T06:23:41.782000001-04:00";
    let rows = [feature(1), row];
    const logs = install(t, () => rows);
    Object.assign(fields, { start_datetime: start, end_datetime: end });
    assert.equal((await loadGlobalImagery({ frame, ...period })).coverage, 1);
    assert.equal(logs.requests.length, 3);
    for (const [from, to] of [
      ["2024-06-02T10:23:41.782Z", "2024-06-02T10:24:41.782Z"],
      ["2024-05-31T23:59:59Z", end], [start, "2024-06-02T00:00:00Z"],
      [end, end], [end, start], [day + "T10:00:00Z", day + "T10:23:41.781999999Z"],
      [start, undefined], [undefined, end], [null, end], ["invalid", end],
    ]) {
      Object.assign(fields, { start_datetime: from, end_datetime: to });
      for (rows of [[row], [row, feature(1)], [feature(1), row]]) {
        let stop;
        const before = logs.requests.length;
        assert.equal(await loadGlobalImagery({ frame, ...period, onEmpty: s => { stop = s; } }), null,
          part + " " + from + " to " + to);
        assert.equal(logs.requests.length - before, 1, "Catalog only");
        assert.match(stop, /conflicting.*ID/i);
      }
    }
  });
}

for (const change of ["asset date", "asset interval", "item interval", "asset resolution", "item instant", "item day", "item projection",
    "conflicting codes", "item epoch", "asset epoch", "mask fill", "color fill"]) {
  test("a rechecked " + change + " conflict withdraws the original even without a replacement", async t => {
    const a = feature(1);
    let repeat = false;
    const logs = install(t, [a], (_id, mask) => repeat ? new Response(null,{status:503}) : tiff(mask, mask ? 4 : 120));
    const image = await loadGlobalImagery({ frame, ...period });
    const { context } = studyImages(frame, image.inspection);
    context.dataset.aerial = image.url;
    const session = beginImagery(context, () => {});
    t.after(() => session.dispose());
    await session.ready();
    repeat = true;
    if (change === "asset date") a.assets.scl.datetime = "2024-06-30T10:23:41.782Z";
    else if (change.endsWith(" interval")) Object.assign(change === "asset interval" ? a.assets.scl : a.properties,
      { start_datetime: "2024-06-02T10:23:41.782Z", end_datetime: "2024-06-02T10:24:41.782Z" });
    else if (change === "asset resolution") a.assets.visual.gsd = 20;
    else if (change === "item day") a.properties.datetime = "2024-06-02T10:23:41.782Z";
    else if (change === "item projection") a.properties["proj:epsg"] = 32755;
    else if (change === "conflicting codes") a.properties["proj:code"] = "EPSG:32755";
    else if (change === "item epoch") a.properties["proj:epoch"] = 2021.5;
    else if (change === "asset epoch") a.assets.scl["proj:epoch"] = 2021.5;
    else if (change === "mask fill") a.assets.scl["raster:bands"] = [{ nodata: 4 }];
    else if (change === "color fill") a.assets.visual.bands = Array(3).fill({ nodata: 120 });
    else a.properties.datetime = day + "T10:23:41.782000001Z";
    await session.search("sentinel-2",period);
    assert.equal(session.choice.clear, 0);
    assert.equal(context.dataset.aerialClipped, true);
    assert.equal(logs.requests.length, change === "item instant" || change.endsWith("fill") ? 5 : 4);
  });
}

test("zoom cannot resolve conflicting pins with identical IDs by array order", async t => {
  const logs = install(t,[feature(1)]);
  const first = (await loadGlobalImagery({frame})).scenes[0];
  assert.equal(first.instant, day + "T10:23:41.782000000Z");
  for (const edit of [
    { instant: day + "T10:23:41.782000001Z" },
    { instant: "2024-06-03T10:23:41.782Z" },
    { rgbNoData: 27 },
    { maskNoData: 4 },
    { maskNoData: -1 },
    { grid: { ...first.grid, east:first.grid.east + 20 } },
  ]) {
    const second = { ...first, ...edit };
    for (const scenes of [[first, second], [second, first]])
      await assert.rejects(loadGlobalImagery({frame, scenes}), { code:"raster-grid" });
  }
  assert.equal(logs.requests.length, 3);
  assert.equal((await loadGlobalImagery({frame, scenes:[first,first]})).inspection.checked, 1);
  assert.equal(logs.requests.length, 5);
});

for (const stop of ["outage", "one catalog read"]) for (const change of [
    "same", "shape", "mask affine", "color affine", "item bounds", "asset bounds"]) {
  test("a repeated projected " + change + " claim is checked before a raster " + stop, async t => {
    const a = feature(1);
    let repeat = false;
    const logs = install(t, [a], (_id, mask) => repeat ? new Response(null,{ status:503 }) : tiff(mask, mask ? 4 : 120));
    const image = await loadGlobalImagery({ frame, ...period });
    const { context } = studyImages(frame, image.inspection);
    context.dataset.aerial = image.url;
    const session = beginImagery(context, () => {});
    t.after(() => session.dispose());
    await session.ready();
    repeat = true;
    if (stop === "one catalog read") context.discovery.requests = 1;
    const { scl, visual } = a.assets;
    scl["proj:shape"] = [4,change === "shape" ? 5 : 4];
    scl["proj:transform"] = [20,0,change === "mask affine" ? 2 : 0,0,-20,80];
    visual["proj:transform"] = [10,0,change === "color affine" ? 2 : 0,0,-10,80,0,0,1];
    a.properties["proj:bbox"] = change === "item bounds" ? [2,0,82,80] : [0,0,80,80];
    visual["proj:bbox"] = change === "asset bounds" ? [0,0,80,81] : [0,0,80,80];
    await session.search("sentinel-2",period);
    assert.equal(session.choice.clear, change === "same" ? session.choice.total : 0);
    assert.equal(!!context.dataset.aerialClipped, change !== "same");
    assert.equal(logs.requests.length, stop === "outage" && !change.endsWith("bounds") ? 5 : 4);
  });
}

test("projected bounds must agree with the decoded grid, duplicate assets and the item", async t => {
  const a=feature(1), b=feature(1), good=feature(2);
  const box=[0,0,80,80], shifted=[2,0,82,80];
  let rows = [a];
  const logs=install(t,()=>rows);
  a.assets.visual["proj:bbox"]=a.assets.scl["proj:bbox"]=shifted;
  await assert.rejects(loadGlobalImagery({frame}), {code:"raster-grid"});
  a.assets.visual["proj:bbox"]=a.assets.scl["proj:bbox"]=box;
  a.properties["proj:bbox"]=box;
  b.properties["proj:bbox"]=shifted;
  assert.equal((await loadGlobalImagery({frame})).coverage,1);
  for (rows of [[a,b,good],[b,a,good]]) {
    const before = logs.requests.length;
    assert.deepEqual((await loadGlobalImagery({frame})).inspection.observations.map(o=>o.id),[good.id]);
    assert.equal(logs.requests.length-before,3);
  }
  a.properties["proj:bbox"]=shifted;
  rows=[a,good];
  assert.deepEqual((await loadGlobalImagery({frame})).inspection.observations.map(o=>o.id),[good.id]);
});

for (const key of ["visual", "scl"]) {
  test("omitting a previous " + key + " fill cannot revive invalid samples", async t => {
    const entry = feature(1);
    entry.assets[key].nodata = key === "visual" ? 17 : 6;
    install(t, [entry], (_, mask) => mask
      ? tiff(true, i => i === 15 ? 6 : 4)
      : tiff(false, i => i === 0 ? 17 : 120));
    const image = await loadGlobalImagery({ frame, ...period });
    const { context } = studyImages(frame, image.inspection);
    context.dataset.aerial = image.url;
    const session = beginImagery(context, () => {});
    t.after(() => session.dispose());
    await session.ready();
    const before = session.items[0];
    const count = key === "visual" ? 63 : 60;
    assert.equal(session.choice.clear, count);
    delete entry.assets[key].nodata;
    await session.search("sentinel-2", period);
    assert.equal(session.choice.clear, count);
    assert.equal(session.items[0], before);
    assert.ok(!context.dataset.aerialClipped);
  });
}

test("a repeat search cannot restore an earlier scene contradicted by zoom while another scene loads", async t => {
  const area = { ...grid, east:120, north:120 };
  const [a,b] = [feature(1),feature(2)];
  const until = "2024-06-02";
  const held = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  let repeating = false, zoom = false;
  install(t,[a,b],async (id,mask) => {
    if (repeating && id === b.id && mask) {
      held.resolve();
      await release.promise;
    }
    return tiff(mask, mask ? (zoom && id === a.id ? 9 : 4) : 110,12);
  });
  const initial = await loadGlobalImagery({frame:area,pixels:4,start:day,end:until});
  const context = studyImages(area,initial.inspection).context;
  context.dataset.aerial = initial.url;
  const session = beginImagery(context,()=>{});
  t.after(() => session.dispose());
  await session.ready();
  session.select({priority:"detail",date:day});
  assert.equal(session.choice.clear,16);
  repeating = true;
  const pending = session.search("sentinel-2",{start:day,end:until});
  await Promise.race([held.promise,pending.then(() => assert.fail("second scene did not load"))]);
  zoom = true;
  try {
    await assert.rejects(session.view.request([0,0,40,40].map(m=>m/.3048),32,context.signal),{name:"AbortError"});
    assert.equal(session.choice.clear,0);
  } finally {
    release.resolve();
  }
  await pending;
  assert.equal(session.choice.clear,0);
  assert.equal(session.view.url,null);
  assert.deepEqual(session.items.map(o=>o.id),[b.id]);
  assert.match(session.notice,/changed/);
  session.select({priority:"detail"});
  assert.match(at(session),/2024-06-02/);
  zoom = false;
  await session.search("sentinel-2",period);
  session.select({priority:"detail",date:day});
  assert.equal(session.choice.clear,16);
});
