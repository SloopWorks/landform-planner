import assert from "node:assert/strict";
import test from "node:test";
import { canRefine, guardProjectImage, projectImage } from "../landscape/project-imagery.ts";
import { cachedEdgeGrid, cachedEdgeSpacing, finestSpacing, zoomRead } from "../landscape/imagery-zoom.ts";
import worker from "../worker/index.mjs";
import { StudyImages } from "../landscape/imagery-discovery.ts";
import { fieldMask, planeLimit, retainedBytes } from "../landscape/imagery-window.ts";
import { imageryProbe, exposureOptions } from "../landscape/imagery-inspect.ts";
import { chooseImagery } from "../landscape/imagery-choice.ts";
import { atlasDates } from "../landscape/atlas-imagery.ts";
import { refusals, simultaneous } from "./fixtures/imagery-refusals.mjs";
import { imageryService, primaryFrame } from "./fixtures/imagery-service.mjs";

function study(t, options={}) {
  const frame=options.frame??primaryFrame;
  const width=(frame.east-frame.west)/.3048, height=(frame.north-frame.south)/.3048;
  const dataset={width,height,spacing:1,live:true};
  const site={name:"Clover",dataset,boundary:[[0,0],[width,0],[width,height],[0,height],[0,0]]};
  const {provider,log}=imageryService({...options,frame});
  const controller=new AbortController();
  const signal=controller.signal;
  const context={dataset,site,frame,signal,domestic:true,
    discovery:{requests:32,remaining:40*1024*1024},zoom:{requests:32,remaining:64*1024*1024}};
  const library=new StudyImages(context);
  const hits=[];
  t.mock.method(globalThis,"fetch",async (raw,init)=>{
    if(!String(raw).startsWith("/api/")) return provider(raw,init);
    hits.push(raw);
    if (options.refuse===hits.length) return new Response(null,{status:options.status});
    return worker.fetch(new Request("http://127.0.0.1"+raw,init),{LOCAL_TERRAIN:"1"},{});
  });
  const mask=fieldMask(site,library.grid);
  const choice=(preference={})=>chooseImagery(library.items,mask,{priority:"detail",...preference});
  return {context,controller,library,signal,log,hits,choice};
}

for (const reverse of [true,false]) test("finds adjacent flights through real Worker contracts, input reversed "+reverse,async t=>{
  const {library,signal,hits,context,choice}=study(t,{reverse});
  assert.deepEqual(library.targets.map(t=>t.id).sort(),["fpac-naip","nc-2020","nc-2024","sentinel-2","usgs-naip"]);
  assert.equal(hits.length,0);
  await library.load("usgs-naip",signal);
  assert.equal(library.items.length,3,library.reports.join(" "));
  assert.equal(hits.length,4);
  assert.equal(context.discovery.requests,28);
  const finest=choice(), recent=choice({priority:"recent"});
  assert.equal(finest.covered,finest.total);
  assert.ok(finest.total>0);
  assert.match(imageryProbe(library.items,finest,0),/usgs-naip:201/);
  assert.match(imageryProbe(library.items,finest,finest.source.length-1),/usgs-naip:202/);
  assert.match(imageryProbe(library.items,recent,0),/usgs-naip:100/);
  assert.equal(library.pins.size,3);
  assert.ok(retainedBytes(library.items)<=planeLimit);
  assert.equal(library.items.find(x=>x.id.endsWith(":100")).delivered,1);
  assert.equal(library.items.find(x=>x.id.endsWith(":201")).native,.3);
  assert.ok(library.items.every(i=>i.elapsedMs>=0 && i.bytes>0));
  assert.equal(hits.some(u=>!u.startsWith("/api/imagery/usgs-naip/")),false);
  await library.load("usgs-naip",signal);
  assert.equal(hits.length,5,"no duplicate data transfers");
});

for(const failure of [{fail:{202:503}},{shift:{202:2}}]) test("partial or displaced tile preserves other half and honest fallback "+JSON.stringify(failure),async t=>{
  const {library,signal,choice}=study(t,failure);
  await library.load("usgs-naip",signal);
  const full=choice(), exact=choice({date:"2023-06-12"});
  assert.equal(library.items.length,2,library.reports.join(" "));
  assert.equal(full.covered,full.total);
  assert.equal(exact.covered,0,"a NAIP tile record does not date each pixel");
  const record=choice({collection:"usgs-naip:2023-06-12"});
  assert.equal(record.covered,full.total/2);
  assert.match(imageryProbe(library.items,record,0),/Tile date 2023-06-12.*local day unknown/);
  assert.ok(!exposureOptions(library.items).some(o=>o.preference.date));
  assert.match(imageryProbe(library.items,full,full.source.length-1),/usgs-naip:100.*Fallback/i);
  assert.match(library.reports.join(" "),/unavailable|rejected|mismatch/i);
});

test("NC acquisition polygons are per-sample and distinct from the program period",async t=>{
  const {library,signal,choice,log}=study(t);
  await library.load("nc-2024",signal);
  await library.load("nc-2020",signal);
  const pairs=exposureOptions(library.items).map(x=>x.key);
  assert.ok(pairs.includes("2026-02-28") && pairs.includes("2026-03-02"),library.reports.join(" "));
  assert.ok(pairs.includes("2022-03-05") && pairs.includes("2022-03-06"));
  const west=choice({date:"2026-02-28"});
  assert.equal(west.covered,west.total/2);
  assert.equal(west.source.at(-1),255);
  assert.equal(log.some(x=>x.delivery==="usgs-naip"),false);
});

test("rejects operation, region, retired and unknown entries without disclosing the study",async t=>{
  const {library,signal,hits}=study(t);
  for(const id of ["nc-rgbn","ct-2016","massgis-2025","nope"]) await assert.rejects(library.load(id,signal),/eligible/i);
  assert.equal(hits.length,0);
});

for (const status of [401,403,410,429]) test("terminal status ends discovery and never falls through "+status,async t=>{
  const {library,signal,hits,context}=study(t,{refuse:2,status});
  await assert.rejects(library.load("usgs-naip",signal),e=>e.status===status);
  assert.equal(library.items.length,0);
  assert.equal(hits.length,2);
  assert.ok(context.discovery.stopped);
  await assert.rejects(library.load("nc-2024",signal));
  assert.equal(hits.length,2);
});

test("pre-abort and late cancellation never populate observations",async t=>{
  const {library,signal,hits,controller}=study(t,{delay:()=>controller.abort()});
  await assert.rejects(library.load("usgs-naip",signal),{name:"AbortError"});
  await assert.rejects(library.load("usgs-naip",signal),{name:"AbortError"});
  assert.equal(hits.length,2);
  assert.equal(library.items.length,0);
  assert.equal(library.pins.size,0);
});

const originalJpeg = "data:image/jpeg;base64,/9j/AAAA";
function images(t, drawing = {}){
  const before={document:globalThis.document,ImageData:globalThis.ImageData};
  globalThis.ImageData=class{constructor(data){this.data=data}};
  globalThis.document = {createElement: () => {
    const canvas = {toDataURL: type => type === "image/jpeg" ? originalJpeg : "data:image/png,local"};
    canvas.getContext = () => ({...drawing, putImageData: image => {canvas.image = image;}});
    return canvas;
  }};
  t.after(()=>Object.assign(globalThis,before));
}

test("a crop by tile date reads intersecting original pins and preserves masks and lineage after release",async t=>{
  images(t);
  const {library,signal,hits,context,choice}=study(t);
  await library.load("usgs-naip",signal);
  const n=hits.length, before=context.discovery.requests;
  const preference={priority:"detail",collection:"usgs-naip:2023-06-12"};
  const read=zoomRead(library,choice(preference),preference,signal);
  const crop=await read([0,0,100,100],100,signal);
  assert.equal(hits.length,n+1);
  assert.match(hits.at(-1),/pins=201\./);
  assert.equal(context.zoom.requests,31);
  assert.equal(context.discovery.requests,before);
  assert.equal(crop.image.width,100);
  assert.deepEqual([...crop.image.image.data.slice(0,4)],[10,141,83,255]);
  crop.close();
  assert.equal(crop.image.width,0);
  assert.match(crop.sample(10,10),/2023-06-12.*201.*0\.3048 m delivered/);
  assert.equal(crop.sample(120,10),"");
  await assert.rejects(read([-1,0,100,100],100,signal));
  await assert.rejects(read([0,0,100,100],1025,signal));
  assert.equal(hits.length,n+1);
});

test("one zoom tile fails and the underlying selected view fills only eligible pixels",async t=>{
  images(t);
  const fail={};
  const {library,signal,context,choice}=study(t,{fail});
  await library.load("usgs-naip",signal);
  fail[202]=503;
  const middle=context.dataset.width/2;
  const read=zoomRead(library,choice(),{priority:"detail"},signal);
  const crop=await read([middle-50,0,middle+50,100],100,signal);
  assert.equal(crop.degraded,true);
  assert.deepEqual([...crop.image.image.data.slice(0,4)],[10,141,83,255]);
  assert.equal(crop.replace,true);
  assert.deepEqual([...crop.image.image.data.slice(-4)],[62,81,188,255]);
  assert.match(crop.sample(middle-25,5),/201/);
  assert.match(crop.sample(middle+20,5),/202.*Overview fallback/);
  assert.equal(context.zoom.requests,30);
});

test("no pan or forced crop after view cancellation or zoom refusal",async t=>{
  images(t);
  const {library,signal,context,hits,choice}=study(t,{refuse:5,status:403});
  await library.load("usgs-naip",signal);
  const controller=new AbortController();
  const read=zoomRead(library,choice(),{priority:"detail"},controller.signal);
  const revoked=[];
  context.onDenied=status=>revoked.push(status);
  await assert.rejects(read([0,0,100,100],100,signal));
  assert.deepEqual(revoked,[403]);
  await assert.rejects(read([0,0,100,100],100,signal));
  controller.abort();
  await assert.rejects(read([0,0,100,100],100,signal),{name:"AbortError"});
  assert.equal(hits.length,5);
});

import {beginImagery,imageryView,imagerySession} from "../landscape/imagery-session.ts";
function partialOriginal(t, decode = async () => {}) {
  const setup = study(t);
  const { context } = setup;
  const { columns, rows } = context.frame;
  context.overviewAlpha = true;
  Object.assign(context.dataset, { aerial: "blob:partial", aerialDate: "2025-06-18", aerialCredit: "Fixture NAIP" });
  const before = globalThis.Image;
  t.after(() => { globalThis.Image = before; });
  globalThis.Image = class {
    naturalWidth = columns;
    naturalHeight = rows;
    decode = decode;
  };
  images(t, {
    drawImage() {},
    getImageData(_x, _y, w, h) {
      const data = new Uint8ClampedArray(w * h * 4).fill(255);
      for (let i = 0; i < w * h; i++) {
        const x = Math.floor(((i % w) + .5) * columns / w);
        const y = Math.floor((Math.floor(i / w) + .5) * rows / h);
        if (x >= 257 || y === rows - 1) data[4*i + 3] = x === 257 ? 127 : 0;
      }
      return { data };
    },
  });
  return setup;
}

test("original probes distinguish adjacent PNG pixels in one preview cell, including after restore", async t => {
  const {context, hits} = partialOriginal(t);
  const {width, height} = context.dataset;
  const session = beginImagery(context, () => {});
  t.after(() => session.dispose());
  const check = () => {
    // Both locations share one 640-wide comparison cell, but have different
    // support in the 512-wide PNG. Fractional alpha is not an opaque sample.
    const at = x => session.probe(x / 512 * width, height / 2);
    assert.match(at(256.95), /Overview pixel.*Tile date 2025-06-18.*local day unknown.*Fixture NAIP/);
    assert.match(at(257.05), /No clear sample/);
    assert.match(at(400), /No clear sample/);
    assert.doesNotMatch(at(400), /pixel|2025|Fixture/);
    assert.match(session.probe(0, height * .999), /No clear sample/);
    for (const [x,y] of [[-1,0],[0,-1],[width,0],[0,height],[NaN,0],[0,Infinity]])
      assert.match(session.probe(x,y), /Outside the image/);
  };
  await session.ready();
  assert.equal(session.grid.columns, 640);
  check();
  await session.search("usgs-naip");
  assert.match(session.probe(.75 * width, .5 * height), /usgs-naip:202/);
  const calls = hits.length;
  session.restore();
  check();
  assert.equal(hits.length, calls);
  context.dataset.aerial = "blob:changed";
  assert.match(session.probe(0,0), /No clear sample/);
  context.onDenied(403);
  assert.equal(session.probe(0,0), "");
});

test("an unavailable or pending original decode cannot supply a point or date", async t => {
  const gate = Promise.withResolvers();
  const {context} = partialOriginal(t, () => gate.promise);
  const session = beginImagery(context, () => {});
  t.after(() => session.dispose());
  const ready = session.ready();
  assert.match(session.probe(0,0), /No clear sample/);
  gate.reject(Error("decode failed"));
  await ready;
  session.restore();
  assert.match(session.probe(0,0), /No clear sample/);
  assert.doesNotMatch(session.probe(0,0), /pixel|2025|Fixture/);
});

test("revocation during original decode cannot restore the image or its mask", async t => {
  const gate = Promise.withResolvers();
  const {context, hits} = partialOriginal(t, () => gate.promise);
  context.overviewService = "usgs-naip";
  const session = beginImagery(context, () => {});
  t.after(() => session.dispose());
  const ready = session.ready();
  context.onDenied(403);
  gate.resolve();
  await ready;
  assert.equal(session.items.length, 0);
  assert.equal(session.probe(0,0), "");
  assert.equal(hits.length, 0);
});

test("original support consumes a bit per delivered pixel and is released on clear", async t => {
  const {context, library, signal} = partialOriginal(t);
  await library.addOriginal(signal);
  const {columns, rows} = context.frame;
  const required = retainedBytes(library.items) + Math.ceil(columns * rows / 8);
  assert.equal(planeLimit - library.remainingBytes, required);
  assert.equal(library.hasOriginalSample(0,0), true);
  library.clear();
  assert.equal(library.remainingBytes, planeLimit);
  assert.equal(library.hasOriginalSample(0,0), false);

  const tight = new StudyImages(context);
  tight.analysisBytes = planeLimit - required + 1;
  await tight.addOriginal(signal);
  assert.equal(tight.items.length, 0);
  assert.equal(tight.hasOriginalSample(0,0), false);
  assert.match(tight.reports.at(-1), /limit/);
});

test("bounds apply before an analysis or satellite lookup, retaining the supported satellite day", t => {
  const {context} = study(t);
  const session = beginImagery(context, () => {});
  t.after(() => session.dispose());
  const {width, height} = context.dataset;
  const dispose = t.mock.fn();
  session.analysis = {sample: () => "analysis sample", dispose};
  session.preference = {priority:"analysis"};
  assert.equal(session.probe(0,0), "analysis sample");
  assert.match(session.probe(width,0), /Outside the image/);
  session.restore();
  context.satellite = {sample: () => "2026-06-01 · Vegetation"};
  assert.match(session.probe(0,0), /Overview pixel.*2026-06-01.*Vegetation/);
  assert.match(session.probe(0,height), /Outside the image/);
  session.dispose();
  assert.equal(dispose.mock.callCount(), 1);
});

test("the study owns one local view, never the saved overview or a second network lookup",async t=>{
  images(t);
  const {context,hits}=study(t);
  const state=JSON.stringify(context.dataset);
  const changes=[];
  const session=beginImagery(context,e=>changes.push(e));
  assert.equal(imagerySession(context.dataset),session);
  await session.ready();
  assert.equal(hits.length,0);
  await session.search("usgs-naip");
  assert.equal(session.items.length,3);
  const lookupCount=hits.length;
  assert.equal(session.choice.covered,session.choice.total);
  assert.match(session.probe(10,10),/201/);
  session.select({priority:"recent"});
  assert.match(session.probe(10,10),/100/);
  session.select({priority:"detail",date:"2001-01-01"});
  assert.equal(imageryView(context.dataset).url,null);
  assert.equal(session.choice.covered,0);
  session.select({priority:"analysis"});
  assert.match(session.choice.reason,/RGB/);
  session.restore();
  assert.equal(imageryView(context.dataset),undefined);
  assert.equal(hits.length,lookupCount);
  assert.equal(JSON.stringify(context.dataset),state);
  const old=beginImagery(context,()=>{});
  assert.equal(session.items.length,0);
  assert.equal(imagerySession(context.dataset),old);
  old.dispose();
  assert.equal(imagerySession(context.dataset),undefined);
});

test("denial invalidates alternatives, map, active zoom and any further disclosure",async t=>{
  images(t);
  const {context,hits}=study(t,{refuse:5,status:403});
  const events=[];
  const session=beginImagery(context,event=>events.push(event));
  await session.search("usgs-naip");
  const old=imageryView(context.dataset);
  await session.search("nc-2024");
  assert.equal(session.items.length,0);
  assert.equal(session.targets.length,0);
  assert.equal(session.context.denied,403);
  assert.equal(events.at(-1),"revoked");
  assert.equal(imageryView(context.dataset).url,null);
  assert.doesNotMatch(session.notice,/sign in/i);
  await assert.rejects(old.request([0,0,100,100],100,new AbortController().signal));
  await session.search("nc-2020");
  session.restore();
  assert.equal(hits.length,5);
  assert.equal(imageryView(context.dataset).url,null);
});

test("aborted study, cancelled and late lookups cannot replace the displayed view",async t=>{
  images(t);
  const {context,hits,controller}=study(t,{delay:()=>session.cancel()});
  const session=beginImagery(context,()=>{});
  await session.search("usgs-naip");
  assert.equal(session.items.length,0);
  assert.equal(session.busy,"");
  assert.match(session.notice,/cancel/i);
  assert.equal(hits.length,2);
  controller.abort();
  assert.equal(imagerySession(context.dataset),undefined);
  await session.search("nc-2020");
  assert.equal(hits.length,2);
});

test("original-only projects, offline and private files never start a live image session",t=>{
  const {context,hits}=study(t);
  for(const key of ["privateProject","localImport","snapshot"]) {
    const dataset={...context.dataset,localImport:key==="localImport",live:key!=="snapshot"};
    const site={...context.site,dataset,privateProject:key==="privateProject"};
    assert.throws(()=>beginImagery({...context,site,dataset},()=>{}),/live study/i);
    assert.equal(imagerySession(dataset),undefined);
  }
  assert.equal(hits.length,0);
});

test("a non-US study cannot disclose even an overlapping US window to either NAIP host", async t=>{
  const {context,signal,hits}=study(t);
  const library=new StudyImages({...context,domestic:false});
  for(const id of ["usgs-naip","fpac-naip"]){
    assert.equal(library.targets.some(d=>d.id===id),false);
    await assert.rejects(library.load(id,signal),/eligible/i);
  }
  assert.equal(hits.length,0);
});

test("Ontario imagery has a regional display grid while Sentinel retains its own samples and memory",async t=>{
  const {context}=study(t);
  const {default:proj4}=await import("proj4");
  const [x,y]=proj4("EPSG:4326","EPSG:32617",[-81.25,42.99]).map(Math.round);
  const frame={...primaryFrame,west:x-465,south:y-465,east:x+465,north:y+465};
  for(const count of [1,12]){
    const satellite={
      columns:93,rows:93,scenes:[],observations:[],checked:count,available:count,
      stop:"Synthetic limit",dates:[],
    };
    for(let i=0;i<count;i++){
      const rgba=new Uint8ClampedArray(93*93*4).fill(255);
      rgba.fill(0,0,4);
      const classes=new Uint8Array(93*93).fill(4);
      classes[0]=9;
      satellite.observations.push({id:"scene"+i,classes,rgba,native:10,delivered:10});
      satellite.scenes.push({date:"2025-06-01",epsg:frame.epsg,grid:{...frame,epoch:null}});
    }
    const library=new StudyImages({...context,domestic:false,frame,satellite});
    await library.addOriginal(context.signal);
    assert.ok(library.targets.some(d=>d.id==="on-swoop-2025"));
    assert.ok(!library.targets.some(d=>d.id.endsWith("naip")));
    assert.equal(library.items.length,count);
    const {rows,columns}=library.grid;
    assert.equal(rows,columns);
    assert.ok(columns>=580, "The 10 m overview cannot cap a regional photograph");
    if(count===1) assert.equal(columns,640);
    assert.equal(library.items[0].delivered,10, "No invented spectral detail");
    assert.equal(library.items[0].classes[0],9);
    assert.equal(library.items[0].rgba[3],0);
    assert.equal(library.items[0].classes.at(-1),4);
    assert.equal(satellite.observations[0].rgba.length,93*93*4);
    assert.equal(planeLimit-library.remainingBytes,retainedBytes([...satellite.observations,...library.items]));
    assert.ok(library.remainingBytes>=2*5*columns*rows, "room for two local editions");
  }
});

const seamBounds = [248,248,264,264].map(m=>m/0.3048);
const atSeam = x => (248 + (x+.5)*.2) / .3048;
const onSeam = (crop,x) => [...crop.image.image.data.slice((15*80+x)*4,(15*80+x+1)*4)];

for(const unavailable of [false,true]) test("known NC flight boundary cuts the displayed day even between coarse centers, outage "+unavailable,async t=>{
  images(t);
  const fail={};
  const {library,signal,choice}=study(t,{fail,onQuery(id,features){
    if(id==="seams") for(const {geometry} of features) for(const point of geometry.rings[0])
      if(point[0]===primaryFrame.west+256) point[0]-=.18;
  }});
  await library.load("nc-2024",signal);
  if(unavailable) fail[301]=503;
  const p={priority:"detail",date:"2026-02-28"};
  // The 255.9 m center is on March 2. Its old 0.8 m pixel is dated February 28.
  assert.equal(choice(p).source[319],0);
  const crop=await zoomRead(library,choice(p),p,signal)(seamBounds,80,signal);
  assert.equal(crop.replace,true, "an exact mask can veto the coarse underlay");
  assert.equal(crop.image.width,80);
  assert.equal(onSeam(crop,38)[3],255);
  assert.equal(onSeam(crop,39)[3],0);
  assert.match(crop.sample(atSeam(39),atSeam(15)),/No eligible sample/);
  assert.match(crop.sample(atSeam(38),atSeam(15)),/2026-02-28/);
  assert.equal(!!crop.degraded,unavailable);
});

test("a reviewed sliver without any preview center becomes visible on zoom, with its own credit",async t=>{
  images(t);
  const {library,signal,choice,log}=study(t,{onQuery(id,features){
    if(id!=="nc-2024")return;
    for(const p of features[0].geometry.rings[0])
      p[0]=primaryFrame.west+(p[0]===primaryFrame.west?256.16:256.37);
  }});
  await library.load("usgs-naip",signal);
  await library.load("nc-2024",signal);
  const before=choice();
  assert.equal(before.selected[3],0);
  const crop=await zoomRead(library,before,{priority:"detail"},signal)(seamBounds,80,signal);
  assert.equal(crop.replace,true);
  assert.deepEqual(onSeam(crop,41),[204,130,70,255]);
  assert.deepEqual(onSeam(crop,42),[62,81,188,255]);
  assert.match(crop.sample(atSeam(41),atSeam(15)),/NC OneMap.*2026-03-02/);
  assert.equal(crop.degraded,true,"different native supports must not report one pitch");
  assert.ok(crop.credits.some(c=>c.includes("NC OneMap")));
  assert.equal(log.filter(row=>row.operation==="image"&&row.id===301).length,2);
});

test("an entire zoom window inside the other exposure clears the overview without a read",async t=>{
  images(t);
  const {library,signal,choice,hits}=study(t,{onQuery(id,features){
    if(id==="seams") for(const {geometry} of features) for(const point of geometry.rings[0])
      if(point[0]===primaryFrame.west+256) point[0]-=.18;
  }});
  await library.load("nc-2024",signal);
  const before=hits.length;
  const p={priority:"detail",date:"2026-02-28"};
  const crop=await zoomRead(library,choice(p),p,signal)([255.83,250,257.83,252].map(m=>m/.3048),10,signal);
  assert.equal(hits.length,before);
  assert.equal(crop.replace,true);
  assert.ok(!crop.image.image.data.some(v=>v));
  assert.match(crop.sample(255.93/.3048,251/.3048),/No eligible/);
});

test("a single selected strip with no overview center can still supply native detail",async t=>{
  images(t);
  const {context,signal,hits}=study(t,{onQuery(id,features){
    if(id!=="nc-2024")return;
    for(const p of features[0].geometry.rings[0])
      p[0]=primaryFrame.west+(p[0]===primaryFrame.west?256.16:256.37);
  }});
  const session=beginImagery(context,()=>{});
  await session.search("nc-2024");
  session.select({priority:"detail",acquisition:"nc-2024:301"});
  assert.equal(session.choice.covered,0);
  const before=hits.length;
  const view=imageryView(context.dataset);
  assert.ok(view.url && view.request);
  const options=exposureOptions(session.items,session.mappedDays);
  assert.ok(options.some(o=>o.key==="2026-03-02" && /zoom/i.test(o.label)));
  assert.ok(!options.some(o=>o.key==="2026-02-28"),"nearby exposures cannot add a day");
  assert.match(view.label,/Zoom/);
  const crop=await view.request(seamBounds,80,signal);
  assert.deepEqual(onSeam(crop,41),[204,130,70,255]);
  assert.equal(onSeam(crop,42)[3],0);
  assert.equal(hits.length,before+1);
  session.select({priority:"detail",date:"2026-03-02"});
  const exact=await session.view.request(seamBounds,80,signal);
  assert.match(exact.sample(atSeam(41),atSeam(15)),/2026-03-02/);
  session.select({priority:"detail",date:"2026-02-28"});
  assert.equal(session.view.url,null);
  assert.equal(hits.length,before+2);
  session.dispose();
  assert.equal(session.mappedDays.size,0);
});

for (const columns of [256, 800]) {
  test("a mixed zoom uses original PNG support and color at its actual centers, original width " + columns, async t => {
    const {context,library,signal,hits,choice} = study(t,{
      fail:{201:503},frame:{...primaryFrame,columns,rows:columns},
    });
    Object.assign(context.dataset,{aerial:"blob:registered",aerialDate:"2025-06-18",aerialCredit:"Fixture NAIP"});
    Object.assign(context,{overviewService:"usgs-naip",overviewPins:[100],overviewNative:1,overviewSampling:512/columns,overviewAlpha:true});
    const before = globalThis.Image;
    t.after(()=>{ globalThis.Image=before; });
    globalThis.Image = class {
      naturalWidth=columns;
      naturalHeight=columns;
      async decode(){}
    };
    const gap = Math.floor(201*columns/512);
    images(t,{
      drawImage(){},
      getImageData(_x,_y,w,h) {
        assert.equal(w,columns);
        const data = new Uint8ClampedArray(w*h*4);
        for (let i=0;i<w*h;i++) {
          const x=i%w;
          if (x===gap) continue;
          data[4*i]=1+x%250;
          data[4*i+3]=255;
        }
        return {data};
      },
    });
    await library.addOriginal(signal);
    await library.load("usgs-naip",signal);
    assert.deepEqual(library.items.map(o=>o.id),["usgs-naip:100","usgs-naip:202"]);
    assert.equal(library.grid.columns,640);
    const count=hits.length;
    context.zoom.stopped=Error("No zoom reads left");
    const crop=await zoomRead(library,choice(),{priority:"detail"},signal,.3)(
      [198,198,206,206].map(m=>m/.3048),100,signal);
    const w=crop.image.width;
    assert.equal(w,26);
    for (let i=0;i<w;i++) {
      const x=198+(i+.5)*8/w;
      const source=Math.floor(x*columns/512);
      const expected=source===gap ? [0,0,0,0] : [1+source%250,0,0,255];
      assert.deepEqual([...crop.image.image.data.slice(i*4,i*4+4)],expected,"wrong original pixel at "+x);
      assert.match(crop.sample(x/.3048,199/.3048),source===gap ? /No eligible/ : /Fixture NAIP|Original aerial overview/);
    }
    assert.equal(hits.length,count);
    crop.close();
  });
}

test("a repeated NC lookup preserves agreed days and vetoes a moving exposure seam on both grids", async t=>{
  images(t);
  let boundary=256;
  const {library,signal,choice,hits,context}=study(t,{onQuery(id,features) {
    if (id!=="seams") return;
    for (const {geometry} of features) for (const p of geometry.rings[0])
      if (p[0]===primaryFrame.west+256) p[0]=primaryFrame.west+boundary;
  }});
  const west={priority:"detail",date:"2026-02-28"},east={priority:"detail",date:"2026-03-02"};
  await library.load("nc-2024",signal);
  const first=choice(west);
  assert.equal(first.covered,first.total/2);
  const before=hits.length;
  for (boundary of [128,128,256,192]) {
    await library.load("nc-2024",signal);
    assert.equal(library.items.length,1);
    assert.equal(choice(west).covered,first.total/4);
    assert.equal(choice(east).covered,first.total/2);
    const all=choice();
    assert.equal(all.covered,first.total);
    assert.match(imageryProbe(library.items,all,240),/Exposure day unknown/);
    assert.match(imageryProbe(library.items,all,100),/2026-02-28/);
    assert.match(imageryProbe(library.items,all,400),/2026-03-02/);
  }
  assert.equal(hits.length,before+4,"a changed seam does not require another photo");
  for(const stopped of [false,true]){
    if(stopped) context.zoom.stopped=Error("No zoom reads left");
    for (const p of [west,east,{priority:"detail"}]) {
      // Includes the undisputed portions on either side, requiring a crop.
      const read=zoomRead(library,choice(p),p,signal,.3);
      const crop=await read([96,96,288,288].map(m=>m/.3048),640,signal);
      const at=m=>crop.sample(m/.3048,100/.3048);
      assert.match(at(180),p.date ? /No eligible/ : /Exposure day unknown/);
      if (p!==east) assert.match(at(110),/2026-02-28/);
      if (p!==west) assert.match(at(275),/2026-03-02/);
      crop.close();
    }
  }
});

function shiftedNaip(id, features) {
  if (id !== "usgs-naip") return;
  for (const {geometry,attributes} of features) for (const point of geometry.rings[0]) {
    if (point[0] === primaryFrame.west + 256 || (attributes.OBJECTID === 100 && point[0] === primaryFrame.west))
      point[0] = primaryFrame.west + 257.35;
  }
}

test("a clipped comparison center cannot remove the delivered fallback beside the fine tile", async t => {
  images(t);
  const {library,signal,choice} = study(t,{fail:{202:503},onQuery:shiftedNaip});
  await library.load("usgs-naip",signal);
  const pref = {priority:"detail"};
  const crop = await zoomRead(library,choice(pref),pref,signal,.3)(
    [253,248,261,256].map(m=>m/.3048),26,signal);
  assert.match(crop.sample(257.46/.3048,252/.3048),/usgs-naip:100.*Fallback/);
  assert.equal(crop.image.image.data.filter((a,i)=>i%4===3 && !a).length,0);
  crop.close();
});

for (const aligned of [false,true]) test("a clipped original decodes its authorized PNG again only for lost centers, aligned " + aligned, async t => {
  const {context,library,signal,hits,choice} = study(t,{fail:{201:503,202:503},onQuery(id,features) {
    if (!aligned) return shiftedNaip(id,features);
    for (const {geometry,attributes} of features) if (attributes.OBJECTID === 100)
      for (const point of geometry.rings[0]) if (point[0] === primaryFrame.west) point[0] += 256;
  }});
  Object.assign(context.dataset,{aerial:"blob:original",aerialDate:"2025-06-18"});
  Object.assign(context,{overviewService:"usgs-naip",overviewPins:[100],overviewNative:1,overviewAlpha:true});
  const before = globalThis.Image;
  t.after(()=>{ globalThis.Image=before; });
  let decodes = 0;
  globalThis.Image = class {
    naturalWidth=512;
    naturalHeight=512;
    async decode(){ decodes++; }
  };
  images(t,{drawImage(){},getImageData:()=>({data:new Uint8ClampedArray(512*512*4).fill(255)})});
  await library.addOriginal(signal);
  await library.load("usgs-naip",signal);
  const count = hits.length;
  const crop = await zoomRead(library,choice(),{priority:"detail"},signal,.3)(
    [253,248,261,256].map(m=>m/.3048),26,signal);
  assert.match(crop.sample((aligned ? 255.15 : 257.15)/.3048,252/.3048),/No eligible/);
  assert.match(crop.sample(257.46/.3048,252/.3048),/usgs-naip:100/);
  assert.equal(hits.length,count);
  assert.equal(decodes,aligned ? 1 : 2);
  assert.equal(cachedEdgeSpacing(library,{priority:"detail"}),aligned ? Infinity : 1);
  assert.deepEqual(cachedEdgeGrid(library,{priority:"detail"}),aligned ? undefined : {columns:512,rows:512,spacing:1});
  crop.close();
});

test("an oblique Ontario seam checks both cell centers and preserves all eligible pixels", async t => {
  images(t);
  const {default:proj4} = await import("proj4");
  const [x,y] = proj4("EPSG:4326","EPSG:32617",[-81.25,42.99]).map(Math.round);
  const frame = {...primaryFrame,west:x-51.2,south:y-51.2,east:x+51.2,north:y+51.2};
  const seam = row => 257.35+.15*(row-256);
  const {library,signal,choice,hits} = study(t,{frame,onQuery(id,features) {
    if (!id.startsWith("on-swoop-")) return;
    for (const {geometry} of features) for (const point of geometry.rings[0])
      if (point[0] === (id.endsWith("2015") ? frame.west : x))
        point[0] = frame.west + .2*seam((frame.north-point[1])/.2);
  }});
  await library.load("on-swoop-2015",signal);
  await library.load("on-swoop-2025",signal);
  const count = hits.length;
  const crop = await zoomRead(library,choice(),{priority:"detail"},signal,.16)(
    [245,245,269,269].map(v=>v*.2/.3048),30,signal);
  assert.equal(crop.image.width,30);
  const colors = crop.image.image.data;
  let missing = 0, extra = 0, expected = 0;
  for (let row=0;row<30;row++) for (let col=0;col<30;col++) {
    const u = 245+(col+.5)*.8, v = 245+(row+.5)*.8;
    const eligible = u >= seam(v) && Math.floor(u)+.5 >= seam(Math.floor(v)+.5);
    const used = colors[(row*30+col)*4] === 92;
    if (eligible) expected++;
    if (eligible && !used) missing++;
    if (used && !eligible) extra++;
  }
  // Three of 432 eastern crop centers use a source cell west of the seam.
  assert.deepEqual({expected,missing,extra},{expected:429,missing:0,extra:0});
  assert.equal(hits.length,count);
  crop.close();
});

test("unmapped NC centers keep their date precision when a crop misses the last exposure", async t => {
  images(t);
  const {library,signal,choice} = study(t,{onQuery(id,features) {
    if (id === "seams") features.splice(1);
  }});
  await library.load("usgs-naip",signal);
  await library.load("nc-2024",signal);
  const pref = {priority:"recent"};
  const read = zoomRead(library,choice(pref),pref,signal,600/3937);
  for (const left of [252,256]) {
    const crop = await read([left,248,left+16,264].map(m=>m/.3048),100,signal);
    assert.match(crop.sample(264/.3048,252/.3048),/usgs-naip:100/);
    crop.close();
  }
});

function enlargedNc(t) {
  const frame = {...primaryFrame,east:primaryFrame.west+78.1,north:primaryFrame.south+78.1};
  const step = 78.1/512;
  const seam = {column:257.35};
  const setup = study(t,{frame,onQuery(id,features) {
    if (id !== "seams") return;
    if (seam.withdrawn) features.length = 0;
    for (const {geometry} of features) for (const point of geometry.rings[0]) {
      if (point[0] === (frame.west+frame.east)/2) point[0] = frame.west+seam.column*step;
      else if (point[0] === frame.east && seam.end) point[0] = frame.west+seam.end*step;
    }
  }});
  return {...setup,seam,step};
}

test("a delivered flight day survives a displaced preview center until its source is disputed", async t => {
  images(t);
  const {library,signal,choice,hits,seam,step} = enlargedNc(t);
  const pref = {priority:"detail",date:"2026-03-02"};
  const feet = v => v*step/.3048;
  for (seam.column of [257.35,257.6,257.35]) {
    await library.load("nc-2024",signal);
    const count = hits.length;
    const read = zoomRead(library,choice(pref),pref,signal,600/3937);
    for (const shift of [0,.22]) {
      const crop = await read([253+shift,248,261+shift,256].map(feet),8,signal);
      assert.match(crop.sample(feet(256.5+shift),feet(252)),/No eligible/);
      assert.match(crop.sample(feet(257.5+shift),feet(252)),library.evidenceChanges ? /No eligible/ : /2026-03-02/);
      assert.match(crop.sample(feet(258.5+shift),feet(252)),/2026-03-02/);
      crop.close();
    }
    assert.equal(hits.length,count);
  }
});

test("a clipped flight fits only when the retained budget includes its lost source centers", async t => {
  const {library,signal,context} = enlargedNc(t);
  await library.load("nc-2024",signal);
  const bytes = retainedBytes(library.items);
  const preview = 5*library.grid.columns*library.grid.rows;
  assert.equal(bytes,preview + 512*8);
  assert.equal(library.remainingBytes,planeLimit-bytes);
  library.clear();
  assert.equal(library.remainingBytes,planeLimit);
  for (const short of [0,1]) {
    const tight = new StudyImages(context);
    tight.analysisBytes = planeLimit-bytes+short;
    await tight.load("nc-2024",signal);
    assert.equal(tight.items.length,1-short);
    assert.equal(tight.pins.size,1-short);
    assert.equal(tight.remainingBytes,short ? bytes-1 : 0);
    if (short) assert.match(tight.reports.join(" "),/limit/);
  }
});

test("a full cache still confirms uncontested days after the flight seam moves", async t => {
  const {library,signal,choice,seam} = enlargedNc(t);
  seam.column = 256;
  await library.load("nc-2024",signal);
  library.analysisBytes = library.remainingBytes;
  seam.column = 257.35;
  await library.load("nc-2024",signal);
  assert.equal(library.remainingBytes,0);
  assert.match(library.reports.join(" "),/limit/);
  assert.match(imageryProbe(library.items,choice(),100),/2026-02-28/);
  assert.match(imageryProbe(library.items,choice(),320),/Exposure day unknown/);
  assert.match(imageryProbe(library.items,choice(),400),/2026-03-02/);
});

test("withdrawal releases the saved centers used only to verify a disputed day", async t => {
  const {library,signal,seam} = enlargedNc(t);
  await library.load("nc-2024",signal);
  assert.ok(Number.isFinite(cachedEdgeSpacing(library,{priority:"detail"})));
  seam.withdrawn = true;
  await library.load("nc-2024",signal);
  assert.equal(cachedEdgeSpacing(library,{priority:"detail"}),Infinity);
  assert.equal(retainedBytes(library.items),4*library.grid.columns*library.grid.rows);
});

test("a native flight with zero comparison centers reappears at delivered pitch without another lookup", async t => {
  images(t);
  const {library,signal,choice,hits,seam,step} = enlargedNc(t);
  seam.end = 257.65;
  await library.load("nc-2024",signal);
  const pref = {priority:"detail",date:"2026-03-02"};
  const initial = choice(pref), count = hits.length;
  assert.equal(initial.covered,0);
  const [item] = library.items;
  assert.equal(finestSpacing(library,pref,[]),item.delivered);
  assert.equal(cachedEdgeSpacing(library,pref),item.delivered);
  assert.equal(cachedEdgeSpacing(library,{priority:"detail",date:"2000-01-01"}),Infinity);
  assert.deepEqual(cachedEdgeGrid(library,pref),{columns:512,rows:512,spacing:item.delivered});
  const feet = v => v*step/.3048;
  const crop = await zoomRead(library,initial,pref,signal)([253,248,261,256].map(feet),8,signal);
  assert.match(crop.sample(feet(257.5),feet(252)),/2026-03-02/);
  assert.match(crop.sample(feet(258.5),feet(252)),/No eligible/);
  assert.equal(hits.length,count);
  crop.close();
});

test("a cached aerial window keeps the requested grid and never rereads competing imagery", async t => {
  images(t);
  const frame = {...primaryFrame,lat:36,lon:-80.4,
    toGeographic:(x,y)=>[-80.4+(x-primaryFrame.west)/1e5,36+(y-primaryFrame.north)/1e5]};
  const {library,signal,choice,hits,context} = study(t,{frame,internationalFrame:frame,fail:{202:503},
    onQuery(id,features) {
      shiftedNaip(id,features);
      for (const {attributes,geometry} of features) if (attributes.OBJECTID === 201)
        for (const point of geometry.rings[0]) if (point[0]>frame.west) point[0] = frame.west+255;
    }});
  await library.load("usgs-naip",signal);
  await library.load("sentinel-2",signal,{start:"2026-06-01",end:"2026-06-01"});
  const satellite = library.items.find(i=>i.product==="satellite");
  assert.ok(satellite?.support,library.reports.join(" "));
  const count = hits.length, requests = context.zoom.requests;
  const pref = {priority:"detail"}, read = zoomRead(library,choice(pref),pref,signal,.3);
  const bounds = [253,248,261,253].map(m=>m/.3048);
  const support = satellite.support;
  const cloudy = {...support,classes:undefined,uniform:9};
  const reduced = {...support,nativeColor:{...support.color,bits:new Uint8Array(1024)}};
  for (const mask of [support,undefined,null,{...support,changed:true},cloudy,reduced]) {
    satellite.support = mask;
    const crop = await read(bounds,26,signal,{columns:8,rows:5});
    assert.equal(hits.length,count);
    assert.equal(context.zoom.requests,requests);
    assert.deepEqual([crop.image.width,crop.image.height],[8,5]);
    assert.match(crop.sample(253.5/.3048,250/.3048),/usgs-naip:201/);
    assert.match(crop.sample(257.5/.3048,250/.3048),/usgs-naip:100/);
    assert.match(crop.sample(256.5/.3048,250/.3048),
      mask===support ? /Sentinel-2/ : mask===cloudy ? /No clear sample.*Cloud/ : /No eligible/);
    assert.equal(crop.image.image.data[(2*8+3)*4+3],mask===support ? 255 : 0);
    crop.close();
  }
  // An aligned two-row crop can round down to one when a display limit
  // differs from its native column count by one pixel.
  const thin = await read([253,248,261,250].map(m=>m/.3048),7,signal,{columns:8,rows:2});
  assert.deepEqual([thin.image.width,thin.image.height],[8,2]);
  thin.close();
  for (const dimensions of [{columns:1,rows:2},{columns:3,rows:1.5},{columns:641,rows:3},{columns:2,rows:1025}])
    await assert.rejects(read(bounds,26,signal,dimensions),/Invalid imagery window/);
  const worker = globalThis.Worker;
  let starts = 0;
  globalThis.Worker = class { constructor() { starts++; throw Error("No worker script allowed."); } };
  t.after(()=>{ globalThis.Worker=worker; });
  satellite.support = support;
  library.scenes.get(satellite.id).epsg = 32618;
  const cross = await read([220,215,292,287].map(m=>m/.3048),72,signal,{columns:72,rows:72});
  assert.equal(starts,0);
  assert.match(cross.sample(256.5/.3048,250/.3048),/No eligible/);
  cross.close();
  assert.equal(hits.length,count);
});

test("an enlarged NAIP tile keeps its delivered sample centers in a later mixed window", async t => {
  images(t);
  const {library,signal,choice,context,hits} = study(t,{fail:{201:503}});
  await library.load("usgs-naip",signal);
  const coarse=library.items.find(item=>item.id==="usgs-naip:100");
  const pin=library.pins.get(coarse.id);
  const {columns,rows}=pin.frame;
  assert.equal(columns,512);
  assert.equal(library.grid.columns,640);
  // A black source column decoded as missing beside a synthetic colour ramp.
  const {mapPlane}=await import("../landscape/imagery-sampling.ts");
  const rgba=new Uint8ClampedArray(4*columns*rows);
  for(let i=0;i<columns*rows;i++) {
    const x=i%columns;
    if(x===201) continue;
    rgba[i*4]=1+x%250;
    rgba[i*4+3]=255;
  }
  coarse.rgba=mapPlane({...coarse,rgba},columns,rows,library.grid).rgba;
  context.zoom.stopped=Error("No zoom reads left");
  const count=hits.length;
  const crop=await zoomRead(library,choice(),{priority:"detail"},signal,.3)(
    [198,198,206,206].map(m=>m/.3048),100,signal);
  for(let i=0;i<26;i++){
    const x=198+(i+.5)*8/26;
    const src=Math.floor(x);
    assert.deepEqual([...crop.image.image.data.slice(i*4,i*4+4)],
      src===201 ? [0,0,0,0] : [1+src,0,0,255],"wrong delivered pixel at "+x);
    assert.match(crop.sample(x/.3048,199/.3048),src===201 ? /No eligible/ : /usgs-naip:100/);
  }
  assert.equal(hits.length,count);
  crop.close();
});

test("a withdrawn flight can no longer schedule a zoom or lend its former cells to the other day", async t=>{
  images(t);
  let revised=false;
  const {library,signal,choice,context,hits}=study(t,{onQuery(id,features) {
    if (id!=="seams" || !revised) return;
    features.shift();
    for (const p of features[0].geometry.rings[0])
      if (p[0]===primaryFrame.west+256) p[0]=primaryFrame.west;
  }});
  const west={priority:"detail",date:"2026-02-28"},east={priority:"detail",date:"2026-03-02"};
  await library.load("nc-2024",signal);
  const initial=choice(west);
  assert.equal(initial.covered,initial.total/2);
  for (revised of [true,false]) {
    await library.load("nc-2024",signal);
    assert.equal(choice(west).covered,0);
    assert.equal(choice(east).covered,initial.total/2);
    assert.equal(choice().covered,initial.total);
    assert.deepEqual([...library.mappedDays],[east.date]);
    assert.ok(!exposureOptions(library.items,library.mappedDays).some(o=>o.key===west.date));
    assert.equal(finestSpacing(library,west,[]),Infinity);
    const start=hits.length;
    const read=zoomRead(library,choice(west),west,signal,.3);
    const crop=await read(seamBounds,640,signal);
    assert.equal(crop.image,undefined);
    assert.equal(hits.length,start);
  }
  for (const stopped of [false,true]) {
    if (stopped) context.zoom.stopped=Error("No zoom reads left");
    const read=zoomRead(library,choice(east),east,signal,.3);
    const crop=await read(seamBounds,640,signal);
    assert.match(crop.sample(252/.3048,253/.3048),/No eligible/);
    assert.match(crop.sample(260/.3048,253/.3048),/2026-03-02/);
    crop.close();
  }
});

for (const partial of [true, false]) test("NAIP save after a failed preview decode with a " +
  (partial ? "half" : "full") + " footprint", async t => {
  const {context} = study(t, {onQuery(id, features) {
    if (id !== "usgs-naip") return;
    features.splice(1); // Keep only the original ID 100, including its date and sampling.
    if (partial) for (const point of features[0].geometry.rings[0])
      if (point[0] === primaryFrame.east) point[0] -= 256;
  }});
  const {dataset} = context;
  Object.assign(dataset, {aerial:"blob:fixture", aerialDate:"2025-06-18", aerialType:"Aerial imagery",
    detailSource:{imagerySpacing:1, overviewImagerySpacing:6}});
  Object.assign(context, {overviewService:"usgs-naip", overviewPins:[100], overviewNative:1, overviewSampling:1, overviewAlpha:true});
  const before = globalThis.Image;
  t.after(() => {globalThis.Image = before;});
  let decodes = 0;
  globalThis.Image = class {
    width = 512; height = 512; naturalWidth = 512; naturalHeight = 512;
    async decode() {
      if (this.src === dataset.aerial && ++decodes === 1) throw Error("Preview decode failed");
    }
  };
  images(t, {drawImage() {}, getImageData(_x,_y,w,h) {return {data:new Uint8ClampedArray(w*h*4).fill(255)};}});
  const session = beginImagery(context, () => {});
  t.after(() => session.dispose());
  const check = guardProjectImage(dataset);
  await session.ready();
  assert.equal(decodes, 1);
  assert.equal(session.choice.covered, partial ? session.choice.total / 2 : session.choice.total);
  assert.equal((await projectImage(dataset)).image, partial ? undefined : originalJpeg);
  assert.equal(canRefine(dataset), !partial);
  if (partial) {
    assert.throws(check, /changed/i);
    assert.equal(dataset.aerialClipped, true);
  } else {
    assert.doesNotThrow(check);
    assert.equal(dataset.aerialClipped, undefined);
  }
});

test("a matched NAIP overview respects the reviewed footprint, padding and coarser neighbors", async t=>{
  const {context,hits,signal}=study(t,{onQuery(id,features){
    if(id!=="usgs-naip") return;
    const {west,south}=primaryFrame;
    for(const {geometry,attributes} of features) {
      if (attributes.OBJECTID!==100) attributes.resolution_value=2;
      else geometry.rings.push([[200,48],[211,48],[211,466],[200,466],[200,48]].map(([x,y])=>[west+x,south+y]));
    }
  }});
  Object.assign(context.dataset,{aerial:"blob:fixture",aerialDate:"2025-06-18",aerialCredit:"Original NAIP"});
  Object.assign(context,{overviewService:"usgs-naip",overviewPins:[100],overviewNative:1,overviewSampling:1,overviewAlpha:true});
  const before=globalThis.Image;
  t.after(()=> {globalThis.Image=before;});
  globalThis.Image=class{naturalWidth=512; naturalHeight=512; async decode(){}};
  images(t,{drawImage(){},getImageData(_x,_y,w,h){
    const data=new Uint8ClampedArray(w*h*4).fill(255);
    for(let y=0;y<h;y++) data.fill(0,4*(y*w+99),4*(y*w+99)+3);
    return {data};
  }});
  context.dataset.detailSource={imagerySpacing:1,overviewImagerySpacing:6};
  const session=beginImagery(context,()=>{});
  t.after(()=>session.dispose());
  const check=guardProjectImage(context.dataset);
  await session.ready();
  assert.throws(check,/changed/i,"a new footprint invalidates a staged JPEG");
  assert.equal(context.dataset.aerialClipped,true);
  assert.ok(!Object.keys(context.dataset).includes("aerialClipped"));
  assert.equal(canRefine(context.dataset),false);
  assert.equal((await projectImage(context.dataset,true)).image,undefined);
  assert.equal(hits.length,3);
  const probe=x=>session.probe(x/.3048,250/.3048);
  for (const priority of ["detail","recent"]) {
    session.select({priority});
    assert.match(probe(203), /usgs-naip:201.*Fallback/);
    assert.match(probe(99.5), /usgs-naip:201.*Fallback/);
    assert.match(probe(139), /usgs-naip:100/);
    const crop=await zoomRead(session.library,session.choice,{priority},signal,.5)(
      [96,220,224,284].map(m=>m/.3048),256,signal);
    for (const x of [203,99.5]) assert.match(crop.sample(x/.3048,250/.3048),/usgs-naip:201/);
    assert.match(crop.sample(139/.3048,250/.3048),/usgs-naip:100/);
    crop.close();
  }
  const {defaultsAtlas}=await import("../landscape/atlas.ts");
  const {startAtlasImagery,imagePair,imageAt}=await import("../landscape/atlas-imagery.ts");
  const atlas=defaultsAtlas(false);
  atlas.lens="field";
  const review=startAtlasImagery(atlas,context.site);
  review.index=review.dates.findIndex(d=>d.preference.collection==="usgs-naip:2025-06-18");
  assert.ok(review.index>=0);
  const pane=imagePair(atlas)[0];
  for (const x of [203,99.5]) assert.match(imageAt(review,pane,[x/.3048,250/.3048]),/No eligible/);
  session.restore();
  for (const x of [203,99.5]) assert.match(probe(x),/No clear sample/);
  assert.match(probe(139),/Tile date 2025-06-18/);
  assert.equal(context.dataset.aerial,"blob:fixture");
  session.dispose();
  // A grade operation can release the displays before the underlying survey is saved.
  assert.equal(canRefine(context.dataset),false);
  assert.equal((await projectImage(context.dataset,true)).image,undefined);
});

for (const alpha of [false,undefined]) test("an unverified original stays separate from coverage, alpha " + alpha, async t=>{
  const {context}=partialOriginal(t);
  context.overviewAlpha=alpha;
  const session=beginImagery(context,()=>{});
  t.after(()=>session.dispose());
  await session.ready();
  assert.equal(session.choice.covered,0);
  assert.match(session.reports.join(" "),/coverage mask/i);
  assert.equal(context.dataset.aerial,"blob:partial");
  assert.match(session.probe(20,30),/support unknown/i);
  await session.search("usgs-naip");
  assert.ok(session.items.length && !session.items.some(i=>i.overview));
  session.restore();
  assert.match(session.probe(20,30),/support unknown/i);
});

for (const revision of ["footprint","year","removed"]) {
  test("the same delivery cannot keep a withdrawn NC " + revision + " at overview or zoom", async t => {
    images(t);
    let later = false;
    const {context,hits} = study(t,{onQuery(id,features) {
      if (!later) return;
      if (id === "seams") features.shift();
      if (id !== "nc-2024") return;
      if (revision === "removed") { features.length = 0; return; }
      for (const {attributes:a, geometry:g} of features) {
        if (revision === "year") {
          a.date = Date.UTC(2025,0,1);
          a.name = a.name.replace("20260228","20250228");
        } else for (const pt of g.rings[0]) if (pt[0] === primaryFrame.west) pt[0] += 256;
      }
    }});
    const session = beginImagery(context,()=>{});
    t.after(()=>session.dispose());
    await session.ready();
    await session.search("nc-2024");
    const preference = {priority:"detail",date:"2026-02-28"};
    const at = m => session.probe(m/.3048,80/.3048);
    session.select(preference);
    assert.equal(session.choice.covered,204800);
    assert.match(at(80),/2026-02-28.*301/);
    const old = session.view.request;
    const version = session.version;
    later = true;
    await session.search("nc-2024");
    assert.equal(session.choice.covered,0);
    assert.equal(session.preference.date,preference.date);
    assert.ok(session.version>version);
    assert.ok(!session.mappedDays.has(preference.date));
    assert.match(at(80),/No eligible/);
    const count = hits.length;
    await assert.rejects(old([0,0,100,100],192,context.signal),{name:"AbortError"});
    assert.equal(hits.length,count);
    if (revision === "footprint") {
      session.select({priority:"detail",date:"2026-03-02"});
      assert.equal(session.choice.covered,204800);
      assert.match(at(380),/2026-03-02.*301/);
    }
    if (revision === "removed") assert.equal(session.items.length,0);
  });
}

for (const status of [409,503]) test("stale NC zoom pin versus a temporary outage, HTTP " + status, async t=>{
  images(t);
  const {context,hits} = study(t,{refuse:3,status});
  const session = beginImagery(context,()=>{});
  t.after(()=>session.dispose());
  await session.ready();
  await session.search("nc-2024");
  session.select({priority:"detail",date:"2026-02-28"});
  assert.equal(hits.length,2);
  const read = session.view.request;
  const window = () => read([50,60,100,100].map(v=>v/.3048),400,context.signal);
  if (status===409) {
    await assert.rejects(window(),{name:"AbortError"});
    assert.equal(session.choice.covered,0);
    assert.equal(session.items.length,0);
    assert.equal(session.mappedDays.size,0);
    assert.equal(session.view.url,null);
    assert.match(session.notice,/changed|withdrawn|no longer/i);
    await assert.rejects(window(),{name:"AbortError"});
    assert.equal(hits.length,3);
    assert.equal(context.denied,undefined);
  } else {
    const crop = await window();
    assert.match(crop.sample(80/.3048,80/.3048),/2026-02-28.*301.*fallback/i);
    crop.close();
    assert.equal(session.choice.covered,204800);
  }
});

function naipMosaic(t,{single=false,change,refuse,status,onCatalog}) {
  let repeat=false;
  const {context,hits}=study(t,{refuse,status,onQuery(id,features) {
    if (id!=="usgs-naip") return;
    for (let i=features.length-1;i>=0;i--) {
      const row=features[i], oid=row.attributes.OBJECTID;
      if (oid===100 || (oid===202 && (single || (repeat && change==="remove")))) features.splice(i,1);
      else if (oid===202 && repeat && change==="revision")
        for (const point of row.geometry.rings[0]) if (point[0]===primaryFrame.west+256) point[0]+=128;
    }
    onCatalog?.(features);
  }});
  Object.assign(context.dataset,{aerial:"blob:fixture",aerialDate:"2023-06-12",aerialCredit:"Original NAIP"});
  Object.assign(context,{overviewService:"usgs-naip",overviewPins:single?[202]:[201,202],overviewNative:.3,overviewSampling:1,overviewAlpha:true});
  const before=globalThis.Image;
  t.after(()=>{globalThis.Image=before;});
  globalThis.Image=class{naturalWidth=512;naturalHeight=512;async decode(){}};
  images(t,{drawImage(){},getImageData(_x,_y,w,h){return {data:new Uint8ClampedArray(w*h*4).fill(255)};}});
  const session=beginImagery(context,()=>{});
  t.after(()=>session.dispose());
  const check=guardProjectImage(context.dataset);
  const refresh=()=>{repeat=true;return session.search("usgs-naip");};
  return {session,check,hits,context,refresh};
}

for (const change of ["single missing on startup","remove","revision","409 on discovery","409 on zoom","503 on refresh"]) {
  test("a USGS overview depends on every original tile, " + change, async t=>{
    const single=change.startsWith("single");
    const refused=change.includes(" on ") && !single;
    const {session,check,context,refresh}=naipMosaic(t,{single,change,
      refuse:refused?(change.endsWith("discovery")?3:4):undefined,status:parseInt(change)});
    await session.ready();
    if (!single && !change.endsWith("discovery")) {
      assert.equal(context.dataset.aerialClipped,undefined);
      assert.equal(session.choice.covered,session.choice.total);
      assert.doesNotThrow(check);
      if (change.endsWith("zoom")) {
        const read=session.view.request;
        await assert.rejects(read([320,120,410,180].map(v=>v/.3048),400,context.signal),{name:"AbortError"});
      } else await refresh();
    }
    if (change.startsWith("503")) {
      assert.doesNotThrow(check);
      assert.equal(session.choice.covered,session.choice.total);
      assert.ok(session.items.some(o=>o.overview));
      return;
    }
    assert.throws(check,/changed/i);
    assert.equal(context.dataset.aerialClipped,true);
    assert.ok(!session.items.some(o=>o.overview));
    assert.equal(session.choice.covered,session.choice.total*(change==="revision"?.75:.5));
    assert.match(session.probe(50/.3048,230/.3048),/usgs-naip:201/);
    assert.match(session.probe(320/.3048,230/.3048),/No eligible|No clear/);
    session.restore();
    assert.match(session.probe(320/.3048,230/.3048),/no longer verified/i);
    assert.equal((await projectImage(context.dataset)).image,undefined);
  });
}

test("a composite NAIP footprint can have overlapping tiles and an uncovered strip", async t=>{
  const {session,context}=naipMosaic(t,{onCatalog(features) {
    for(const row of features) {
      const dx=row.attributes.OBJECTID===201?64:-48;
      for(const point of row.geometry.rings[0]) if (point[0]>primaryFrame.west) point[0]+=dx;
    }
  }});
  await session.ready();
  const overview=session.items.find(o=>o.overview);
  assert.equal(overview.rgba[(300*640+300)*4+3],255,"a real overlap is not a parity hole");
  assert.equal(overview.rgba[(300*640+610)*4+3],0);
  assert.equal(session.choice.covered,session.choice.total*(512-48)/512);
  assert.equal(context.dataset.aerialClipped,true);
  session.restore();
  assert.match(session.probe(485/.3048,250/.3048),/No clear sample/);
  assert.match(session.probe(260/.3048,250/.3048),/Tile date/);
});

for (const status of [409, 503]) test("an NC photo recheck after a flight outage returns HTTP " + status, async t => {
  images(t);
  let outage = true;
  const {context,hits} = study(t,{refuse:4,status,onQuery(id) {
    if (id === "seams" && outage) throw Error("Temporary flight service failure");
  }});
  const session = beginImagery(context,()=>{});
  t.after(()=>session.dispose());
  await session.ready();
  await session.search("nc-2024");
  const initial = session.items[0];
  session.select({priority:"detail",acquisition:initial.id});
  const version = session.version, crop = session.view.request;
  assert.equal(session.choice.covered,session.choice.total);
  assert.match(session.probe(80,80),/day unknown/);
  outage = false;
  await session.search("nc-2024");
  assert.equal(hits.length,4);
  assert.match(hits.at(-1),/pins=301\./);
  assert.equal(session.mappedDays.size,0);
  if (status === 409) {
    assert.equal(session.items.length,0);
    assert.equal(session.library.pins.size,0);
    assert.equal(session.choice.covered,0);
    assert.equal(session.view.url,null);
    assert.equal(session.preference.withdrawnAcquisition,initial.id);
    assert.ok(session.version > version);
    assert.match(session.notice,/changed|withdrawn/i);
    await assert.rejects(crop([0,0,100,100],192,context.signal),{name:"AbortError"});
    assert.equal(hits.length,4);
  } else {
    assert.ok(session.items[0] === initial);
    assert.equal(session.version,version);
    assert.equal(session.choice.covered,session.choice.total);
    assert.match(session.probe(80,80),/day unknown/);
  }
});

for (const first of ["unavailable", "complete empty"]) {
  test("an NC lookup can recover a missing flight map only after an incomplete first read · " + first, async t => {
    images(t);
    let phase = "first";
    const fail = {};
    const {library,signal,choice,hits} = study(t,{fail,onQuery(id,features) {
      if (id !== "seams") return;
      if (phase === "first" && first === "unavailable") throw Error("Temporary flight service failure");
      if (phase === "first" || phase === "withdrawn") features.length = 0;
    }});
    const dated = { priority:"detail", date:"2026-02-28" };
    const search = () => library.load("nc-2024",signal);
    await search();
    const total = choice().total;
    assert.equal(choice().covered,total);
    assert.equal(choice(dated).covered,0);
    assert.equal(library.mappedDays.size,0);
    const initial = library.items[0];
    const before = hits.length;
    phase = "recovery";
    fail[301] = 503;
    await search();
    assert.ok(library.items[0] === initial);
    assert.equal(choice(dated).covered,0);
    delete fail[301];
    await search();
    assert.equal(library.items.length,1);
    assert.equal(choice().covered,total);
    if (first === "complete empty") {
      assert.ok(library.items[0] === initial);
      assert.equal(hits.length,before+2);
      assert.equal(choice(dated).covered,0);
      return;
    }
    assert.equal(hits.length,before+4);
    assert.ok(library.items[0] !== initial);
    assert.equal(choice(dated).covered,total/2);
    assert.match(imageryProbe(library.items,choice(),50),/2026-02-28/);
    assert.equal(library.mappedDays.size,2);
    assert.equal(planeLimit-library.remainingBytes,retainedBytes(library.items));
    phase = "withdrawn";
    await search();
    assert.equal(choice(dated).covered,0);
    phase = "replay";
    await search();
    assert.equal(choice(dated).covered,0);
    assert.equal(library.mappedDays.size,0);
    assert.equal(hits.length,before+6);
  });
}

test("a flight service outage after an NC lookup cannot erase or expand an earlier exposure", async t => {
  let phase = "ok";
  const {library, signal, choice, hits} = study(t,{onQuery(id, features) {
    if (id !== "seams") return;
    if (phase === "outage") throw Error("Flight lookup unavailable.");
    if (phase === "empty") features.length = 0;
  }});
  const exact = {priority:"detail", date:"2026-02-28"};
  await library.load("nc-2024",signal);
  const initial = choice(exact);
  assert.equal(initial.covered, initial.total/2);
  const before = hits.length;
  const days = library.items[0].days;
  for (phase of ["outage", "ok"]) {
    await library.load("nc-2024",signal);
    assert.ok(library.items[0].days === days);
    assert.equal(choice(exact).covered, initial.covered);
    assert.equal(library.mappedDays.size,2);
    if (phase === "outage") assert.match(library.reports.at(-1),/incomplete/);
  }
  for (phase of ["empty", "outage", "ok"]) {
    await library.load("nc-2024",signal);
    assert.equal(choice(exact).covered,0);
    assert.equal(library.mappedDays.size,0);
  }
  assert.equal(hits.length,before+5);
});

// The 12 returned tiles cover only the east. Tile 301 falls past the cap.
function capNcTiles(features, otherYear = false) {
  const east = structuredClone(features[0]);
  for (const p of east.geometry.rings[0]) if (p[0] === primaryFrame.west) p[0] += 256;
  if (otherYear) {
    features.length = 0;
    east.attributes.date = Date.UTC(2025,0,1);
    east.attributes.name = east.attributes.name.replace("20260228","20250228");
  }
  for (let objectid=200; features.length<13; objectid++)
    features.push({...east, attributes:{...east.attributes,objectid}});
}

for (const correction of ["moved","empty"]) test("a capped NC catalog checks an omitted pin against its own footprint · " + correction, async t => {
  images(t);
  let phase = "initial";
  const {library,signal,choice,hits} = study(t,{onQuery(id,features,{selected}) {
    if (phase === "initial" || selected) return;
    if (id === "nc-2024") capNcTiles(features,phase === "other year");
    if (id !== "seams") return;
    if (phase === "outage") throw Error("2026 unavailable");
    if (phase === "other year" || phase === "empty") features.length = 0;
    if (phase === "moved") for (const f of features) for (const p of f.geometry.rings[0])
      if (p[0] === primaryFrame.west+256) p[0] -= 128;
  }});
  const load = () => library.load("nc-2024",signal);
  const west = {priority:"detail",date:"2026-02-28"}, east = {priority:"detail",date:"2026-03-02"};
  await load();
  const initial = library.items[0], total = choice().total;
  library.analysisBytes = library.remainingBytes; // No room for more photographs.
  for (phase of ["other year","outage"]) {
    await load();
    assert.equal(choice(west).covered,total/2);
    assert.equal(choice(east).covered,total/2);
    assert.equal(library.evidenceChanges,0);
  }
  phase = correction;
  await load();
  assert.equal(hits.length,5);
  assert.ok(library.items[0] === initial);
  assert.equal(choice().covered,total);
  assert.equal(choice(west).covered,correction === "empty" ? 0 : total/4);
  assert.equal(choice(east).covered,correction === "empty" ? 0 : total/2);
  assert.equal(library.mappedDays.size,correction === "empty" ? 0 : 2);
  assert.equal(library.evidenceChanges,1);
  const crop = await zoomRead(library,choice(),{priority:"detail"},signal,.3)(
    [96,96,288,288].map(m=>m/.3048),640,signal);
  assert.match(crop.sample(180/.3048,100/.3048),/day unknown/);
  crop.close();
});

test("an omitted NC footprint and a new flight map can exceed the catalog limit together", async t => {
  let repeat = false;
  // Each catalog fits on its own. The old 1,800 vertices and the new
  // 10,800 cannot form a validated mask for this pin.
  function densify(feature) {
    const ring = feature.geometry.rings[0], [x,y] = ring[0];
    ring.splice(1,0,...Array.from({length:1795},(_,i)=>[x,y+(i+1)/4]));
  }
  const {library,signal,choice} = study(t,{onQuery(id,features,{selected}) {
    if (id === "nc-2024") {
      if (!repeat) densify(features[0]);
      else if (!selected) capNcTiles(features);
    }
    if (repeat && id === "seams") {
      features.shift();
      densify(features[0]);
      features.push(...Array(5).fill(features[0]));
    }
  }});
  await library.load("nc-2024",signal);
  assert.equal(library.mappedDays.size,2);
  library.analysisBytes = library.remainingBytes;
  repeat = true;
  await library.load("nc-2024",signal);
  assert.equal(library.mappedDays.size,0);
  assert.equal(choice().covered,choice().total);
  assert.equal(choice({date:"2026-02-28"}).covered,0);
});

for (const layer of ["available","empty"]) test("a flight layer alone cannot date an omitted NC photo · " + layer, async t => {
  let phase = "outage";
  const {library,signal,choice,hits} = study(t,{onQuery(id,features,{selected}) {
    if (phase === "outage" && id === "seams") throw Error("2026 unavailable");
    if (phase !== "capped" || selected) return;
    if (id === "nc-2024") capNcTiles(features);
    if (id === "seams" && layer === "empty") features.length = 0;
  }});
  const load = () => library.load("nc-2024",signal);
  await load();
  const initial = library.items[0];
  phase = "capped";
  await load();
  assert.ok(library.items[0] === initial);
  assert.equal(choice().covered,choice().total);
  assert.equal(library.mappedDays.size,0);
  assert.equal(hits.filter(url => url.includes("pins=301.")).length,1);
  phase = "returned";
  await load();
  const reverified = layer === "available";
  assert.equal(hits.filter(url => url.includes("pins=301.")).length,reverified ? 2 : 1);
  assert.equal(choice({date:"2026-02-28"}).covered,reverified ? choice().total/2 : 0);
});

for (const first of ["ok","outage"]) test("NC checks each flight year independently of the tile list, first " + first, async t => {
  let phase = first, tile;
  const {library, signal, choice, hits} = study(t,{onQuery(id, features, {service,selected}) {
    if (id === "nc-2024") {
      if (!selected) {
        tile = structuredClone(features[0]);
        Object.assign(tile.attributes,{ objectid:302, date:Date.UTC(2025,0,1),
          name:tile.attributes.name.replace("20260228","20250228") });
      }
      if (!selected || selected === 302) features.push(tile);
      if (phase === "deleted") features.splice(0,1);
    }
    if (id !== "seams") return;
    if (service.includes("/16/query")) {
      if (phase === "deleted" || phase === "empty") throw Error("2025 unavailable");
      for (const f of features) f.attributes = { imagedate:Date.UTC(2025,1,5) };
    } else if (phase === "outage") throw Error("2026 unavailable");
    else if (phase === "empty") features.length = 0;
  }});
  const load = () => library.load("nc-2024", signal);
  const exact = date => choice({priority:"detail",date}).covered;
  const recent = "2026-02-28", old = "2025-02-05";
  await load();
  assert.equal(library.items.length,2);
  const total = choice().total;
  assert.equal(exact(recent), first === "ok" ? total/2 : 0);
  assert.equal(exact(old), total);
  if (first === "outage") {
    const mask = new Uint8Array(choice().source.length).fill(1);
    const dates = atlasDates(library.items, mask);
    assert.equal(dates.length, 2, "a known flight and a year-only record are both available");
    assert.deepEqual(atlasDates([...library.items].reverse(), mask), dates);
    assert.equal(dates[0].preference.date, old);
    assert.match(dates[1].label, /2026-01-01 to 2026-12-31 · day unknown/);
    for (const [i, id] of ["nc-2024:302", "nc-2024:301"].entries()) {
      const selected = choice(dates[i].preference);
      assert.equal(selected.covered, total);
      assert.equal(selected.valid[library.items.findIndex(item => item.id === id)], total);
      assert.equal(selected.valid.filter(Boolean).length, 1);
    }
  }
  const before = hits.length;
  phase = first === "ok" ? "outage" : "ok";
  await load();
  assert.equal(exact(recent),total/2,"a flight service failure cannot erase verified dates or block a fresh recheck");
  assert.equal(exact(old),total);
  assert.equal(hits.length,before + (first === "ok" ? 1 : 2));
  phase = "empty";
  await load();
  assert.equal(exact(recent),0,"a complete empty 2026 layer withdraws the old day");
  assert.equal(exact(old),total,"unavailable 2025 layer preserves the confirmed flight map");
  phase = "deleted";
  await load();
  assert.deepEqual(library.items.map(o=>o.id),["nc-2024:302"],"an unrelated outage cannot keep a deleted tile");
  assert.equal(exact(old),total);
});

for (const { pair, expected } of refusals) {
  test("preview lookups apply the strongest simultaneous refusal " + pair, async t => {
    images(t);
    const { context, signal, library, choice } = study(t);
    context.reads = new AbortController();
    await library.load("usgs-naip", signal);
    const notices = [];
    context.onDenied = status => notices.push(status);
    const start = globalThis.fetch.mock.callCount();
    globalThis.fetch.mock.mockImplementation(simultaneous(pair));
    const read = zoomRead(library, choice(), { priority: "detail" }, signal);
    const results = await Promise.allSettled([
      read([0, 0, 100, 100], 100, signal),
      read([5, 5, 105, 105], 100, signal),
    ]);
    assert.ok(results.every(r => r.status === "rejected"));
    assert.deepEqual(notices, [expected]);
    assert.equal(context.zoom.stopped.status, expected);
    assert.equal(context.denied, expected);
    await assert.rejects(read([0, 0, 100, 100], 100, signal), { status: expected });
    assert.equal(globalThis.fetch.mock.callCount() - start, 2);
  });
}

test("choosing the original while it decodes survives automatic discovery", async t => {
  const gate = Promise.withResolvers();
  const {context, hits} = partialOriginal(t, () => gate.promise);
  Object.assign(context, { overviewService:"usgs-naip", overviewPins:[100], overviewNative:1, overviewSampling:1 });
  const session = beginImagery(context, () => {});
  t.after(() => session.dispose());
  const ready = session.ready();
  assert.equal(session.preparing,true);
  session.restore();
  assert.equal(session.original,true);
  gate.resolve();
  await ready;
  assert.equal(session.preparing,false);
  assert.equal(session.items.length,3);
  assert.equal(session.original,true);
  assert.equal(session.view,undefined);
  assert.match(session.probe(1,1),/Overview pixel.*Fixture NAIP/);
  const count = hits.length;
  session.select({priority:"detail"});
  assert.equal(session.original,false);
  assert.ok(session.view.url);
  assert.match(session.probe(1,1),/usgs-naip:201/);
  assert.equal(hits.length,count);
});

for (const reverse of [false, true]) for (const gap of [false, true])
  test("equal-pitch flight " + (gap ? "gap" : "strip") + " between overview centers, reversed " + reverse, async t => {
    images(t);
    const { library, signal, choice, hits } = study(t, { onQuery(id, features) {
      if (id !== "seams") return;
      const newer = "imagedate" in features[0].attributes;
      const { west, east } = primaryFrame;
      const middle = west + 256;
      if (!newer || !gap) features.splice(1);
      for (const [index, { geometry }] of features.entries()) for (const p of geometry.rings[0]) {
        if (!newer) p[0] = p[0] === west ? west : east;
        else if (!gap) p[0] = middle + (p[0] === west ? -.3 : .3);
        else if (p[0] === middle) p[0] += index === 0 ? -.3 : .3;
      }
    }});
    const editions = ["nc-2020", "nc-2024"];
    for (const id of reverse ? editions.toReversed() : editions) await library.load(id, signal);
    // A 0.6 m gap or strip falls between both 0.8 m preview centers.
    const latest = /2026-02-28.*nc-2024:301/, earlier = /2022-03-05.*nc-2020:302/;
    for (const priority of ["detail", "recent"]) {
      const pref = { priority };
      const preview = choice(pref);
      assert.match(imageryProbe(library.items, preview, 319), gap ? latest : earlier);
      const before = hits.length;
      const crop = await zoomRead(library, preview, pref, signal)(
        [248, 248, 256, 256].map(m => m / .3048), 52, signal);
      try {
        assert.match(crop.sample(255.9 / .3048, 252 / .3048), gap ? earlier : latest);
        assert.match(crop.sample(255.5 / .3048, 252 / .3048), gap ? latest : earlier);
        assert.deepEqual(hits.slice(before).map(url => url.split("?")[0]).sort(),
          editions.map(id => "/api/imagery/" + id + "/image"));
      } finally {
        crop.close();
      }
    }
  });
