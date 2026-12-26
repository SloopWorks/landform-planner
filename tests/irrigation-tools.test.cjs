"use strict";
const test=require("node:test"), assert=require("node:assert/strict"), fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const context=vm.createContext({window:{}});
vm.runInContext(fs.readFileSync(path.join(__dirname,"../irrigation-tools.js"),"utf8"),context);
const irrigation=context.window.LandformIrrigation;
const boundary=[[0,0],[320,0],[320,320],[0,320]];
function grid(fn) {
  const cells=[],step=4,rows=80,cols=80;
  for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
    const px=(x+.5)*step,py=(y+.5)*step,z=fn(px,py);
    if(Number.isFinite(z))cells.push({x:px,y:py,z,i:y*cols+x});
  }
  return {cells,cols,rows,step,left:0,top:0,at:fn};
}
test("rice levees follow the chosen surface and stop at missing data",()=>{
  const g=grid((x,y)=>x>145&&x<173?NaN:100+.05*y);
  const out=irrigation.levees(g,{interval:2});
  assert.ok(out.routes.length>4);
  for (const r of out.routes){
    assert.ok(r.points.length>=2);
    assert.ok(r.points.every(([x,y])=>Math.abs(g.at(x,y)-r.elevation)<1e-7));
    assert.ok(r.points.every(p=>p[0]<145)||r.points.every(p=>p[0]>173));
  }
  const design=irrigation.levees(g,{interval:.5,surface:"Grading design"},(x,y)=>123+x*.01);
  assert.ok(design.routes.length>0);
  assert.ok(design.routes.every(r=>r.points.every(p=>Math.abs(123+p[0]*.01-r.elevation)<1e-7)));
  assert.equal(irrigation.levees(g,{surface:"Grading design"},()=>NaN).routes.length,0);
  assert.equal(irrigation.levees(grid(()=>100),{style:"Straight"}).routes.length,0);
});
test("tile network connects uphill laterals to its collector and estimates coverage, capacity and cost",()=>{
  const g=grid((x,y)=>100+.03*y);
  const opts={spacing:40,depth:3,grade:.1,control:true,rise:2,price:1.8,outletDepth:4,hours:36};
  const out=irrigation.tile(g,boundary,opts,{outlet:[160,6]});
  assert.ok(out.pipes.filter(r=>r.kind==="lateral").length>=8);
  assert.equal(out.disconnected,0);
  assert.ok(out.coverage>.7 && out.coverage<=1);
  assert.ok(out.controls>=2 && out.diameter>=4);
  assert.ok(out.withTile<out.drained);
  assert.equal(out.cost,out.lengthFt*opts.price);
  const main=out.pipes[0];
  for(const r of out.pipes) {
    assert.ok(r.profile.every((p,i,all)=>!i||p.invert>=all[i-1].invert));
    if (r.kind!=="lateral") continue;
    const nearest=main.profile.reduce((best,p,i)=> Math.abs(main.points[i][1]-r.points[0][1])<Math.abs(main.points[best][1]-r.points[0][1])?i:best,0);
    assert.ok(Math.abs(main.profile[nearest].invert-r.profile[0].invert)<.05);
  }
  const excluded=[[230,0],[280,0],[280,320],[230,320]];
  const limited=irrigation.tile(g,boundary,opts,{outlet:[160,6],exclusions:[excluded]});
  assert.ok(limited.lengthFt<out.lengthFt);
  const pump=irrigation.tile(g,boundary,{...opts,depth:5,outletDepth:2,outletType:"Pump"},{outlet:[160,6]});
  assert.equal(pump.pipes[0].profile[0].invert,g.at(160,6)-5);
});
test("custom tile, redraw, missing connections and installed alignments",()=>{
  const g=grid((x,y)=>200+.015*y);
  const out=irrigation.tile(g,boundary,{pattern:"Custom"},{outlet:[10,10],drawn:[
    {kind:"main",points:[[10,10],[10,145]],name:"Collector A"},
    {kind:"lateral",points:[[120,100],[208,111]],name:"Disconnected"},
    {kind:"lateral",points:[[10,80],[140,80]],name:"Lateral B"}],
    replaced:{"Lateral B":[[10,80],[210,90]]},installed:[{kind:"installed",points:[[220,20],[220,280]],name:"Installed"}]});
  assert.equal(out.disconnected,1);
  assert.ok(out.pipes.find(r=>r.name==="Lateral B").length>195);
  assert.equal(out.pipes.find(r=>r.name==="Disconnected").profile,undefined);
  assert.equal(out.routes.some(r=>r.kind==="installed"),true);
});
test("generated rice levees divide paddies, conserve applied rain, and release water through an open crest",()=>{
  const g=grid((x,y)=>100+.05*y), lev=irrigation.levees(g,{interval:2});
  const settings={mode:"Rain",rain:24,soak:0,hours:2,height:1,washout:false,spillDepth:.25};
  const hold=irrigation.floodPaddies(g,lev.routes,settings);
  assert.ok(hold.count>=5);
  assert.ok(hold.storage>0 && hold.outflow>0 && hold.wet>0);
  assert.ok(Math.abs(hold.storage+hold.outflow-hold.supplied)<1e-5);
  const open=irrigation.floodPaddies(g,lev.routes,{...settings,washout:true});
  assert.ok(open.washouts>0 && open.storage<hold.storage);
  assert.ok(Math.abs(open.storage+open.outflow-open.supplied)<1e-5);
  const pump=irrigation.floodPaddies(g,lev.routes,{...settings,mode:"Pump",pump:1000,hours:1});
  assert.ok(Math.abs(pump.supplied-60000/7.48052)<1e-5);
});
test("a custom spacing zone away from the original collector generates its own connected laterals",()=>{
  const g=grid((x,y)=>100+.03*y);
  const zone={points:[[180,60],[295,60],[295,270],[180,270]],spacing:30,bearing:90};
  const options={pattern:"Custom",spacing:50};
  const e={outlet:[80,6],zones:[zone]};
  const plan=irrigation.tile(g,boundary,options,e);
  const branch=plan.pipes.find(r=>r.name==="Zone collector 1");
  assert.ok(branch.profile?.length);
  const lines=plan.pipes.filter(r=>r.kind==="lateral");
  assert.ok(lines.length>=10);
  assert.ok(lines.every(r=>r.profile?.length && r.points.every(([x,y])=>x>=180&&x<=295&&y>=60&&y<=270)));
});
test("pump placement feeds the paddy at the well or supply pipe outlet",()=>{
  const g=grid((x,y)=>100+.05*y), ls=irrigation.levees(g,{interval:2}).routes;
  const pump={mode:"Pump",pump:1,hours:1,soak:0,rain:0,height:1,washout:false,spillDepth:.25};
  const well={kind:"well",points:[[20,6]],name:"Irrigation well"};
  const w=irrigation.floodPaddies(g,[...ls,well],pump);
  const supplied=irrigation.floodPaddies(g,[...ls,well,{kind:"pipe",points:[[20,6],[20,306]]}],pump);
  const wetY=f=>g.cells.filter(c=>f.depths[c.i]>0).map(c=>c.y);
  assert.ok(Math.max(...wetY(w))<42);
  assert.ok(Math.min(...wetY(supplied))>270);
  assert.ok(Math.abs(w.storage-supplied.storage)<1e-6);
});

test("paddy rainfall and soil loss accrue with simulated time and rewind to dry ground", () => {
  const g = grid((x, y) => 100 + .05 * y);
  const routes = irrigation.levees(g, {interval:2}).routes;
  const opts = {mode:"Rain", rain:24, soak:.5, hours:2, height:1, washout:true, spillDepth:.25};
  const frame = minutes => irrigation.floodPaddies(g, routes, opts, g.at, minutes);
  const dry = frame(0);
  const half = frame(60);
  const end = frame(120);
  assert.equal(dry.supplied, 0);
  assert.equal(dry.wet, 0);
  assert.ok(dry.elevation.every(Number.isNaN));
  assert.ok(Math.abs(half.supplied - (12 - .5) / 12 * 320 ** 2) < 1e-5);
  assert.ok(Math.abs(end.supplied - 2 * half.supplied) < 1e-5);
  assert.ok(end.washouts > 0);
  assert.ok(Math.abs(end.storage + end.outflow - end.supplied) < 1e-5);
  assert.deepEqual(frame(999).depths, end.depths);
  assert.deepEqual(frame(0), dry);
});

test("paddy pumping uses minutes and static Fill estimates full storage", () => {
  const g = grid((x, y) => 100 + .05 * y);
  const routes = irrigation.levees(g, {interval:2}).routes;
  const opts = {mode:"Pump", pump:150, rain:0, soak:0, hours:2, height:1, washout:false, spillDepth:.25};
  const early = irrigation.floodPaddies(g, routes, opts, g.at, 15);
  const late = irrigation.floodPaddies(g, routes, opts, g.at, 90);
  assert.ok(Math.abs(early.supplied - 2250 / 7.48052) < 1e-5);
  assert.ok(Math.abs(late.supplied - early.supplied * 6) < 1e-5);
  const fill = irrigation.floodPaddies(g, routes, {...opts, mode:"Fill"}, g.at, 0);
  assert.ok(fill.wet > 0 && fill.storage > late.storage);
});

test("tile recovery compares both field budgets from the same minutes and clamps at zero", () => {
  const storm = {storm:2, soak:.25, coefficient:1};
  const comparison = minutes => irrigation.tileRecovery(storm, .5, minutes);
  const start = comparison(0);
  assert.equal(start.drained, 2);
  assert.equal(start.withTile, 2);
  const oneDay = comparison(1440);
  assert.equal(oneDay.drained, 1.75);
  assert.equal(oneDay.withTile, 1.25);
  const late = comparison(7200);
  assert.equal(late.drained, .75);
  assert.equal(late.withTile, .375);
  assert.equal(comparison(11520).withTile, 0);
  assert.deepEqual(comparison(0), start);
  assert.equal(irrigation.formatMinutes(150), "2 h 30 min");
});

test("tile stops removing water when the connected fraction is dry", () => {
  const config = {storm:1, soak:0, coefficient:1};
  for (const days of [1, 2, 4]) {
    const remaining = fraction => irrigation.tileRecovery(config, fraction, days * 1440).withTile;
    assert.equal(remaining(.25), .75);
    assert.equal(remaining(0), 1);
    assert.equal(remaining(1), 0);
  }
});

test("a steep downstream branch is blocked all the way to its upstream pipes", () => {
  const g=grid((x,y)=>100+.015*y+(x>150&&x<230?20:0));
  const plan=irrigation.tile(g,boundary,{pattern:"Custom",depth:3,maxDepth:8},{
    outlets:[{id:"sump",point:[10,10],type:"Pump",depth:4}],
    drawn:[
      {id:"root",kind:"main",points:[[10,10],[10,130]],name:"Root"},
      {id:"crossing",kind:"main",points:[[10,55],[236,55]],name:"Crossing"},
      {id:"branch",kind:"lateral",points:[[236,55],[236,105]],name:"Upstream of crossing"},
      {id:"good",kind:"lateral",points:[[10,90],[130,90]],name:"Connected"}
    ]
  });
  assert(plan.pipes.find(p=>p.id==="root").profile);
  assert(plan.pipes.find(p=>p.id==="good").profile);
  assert.match(plan.pipes.find(p=>p.id==="crossing").issue,/burial/);
  assert.match(plan.pipes.find(p=>p.id==="branch").issue,/Downstream collector/);
  const exports=irrigation.exportDesign("tile",plan,true);
  assert.equal(exports.some(r=>["crossing","branch"].includes(r.id)),false);
  const run=exports.find(r=>r.id==="good");
  assert(run.properties.cover_ft>=.5);
  assert.equal(run.properties.length_m,run.properties.length_ft*.3048);
  assert.equal(run.properties.pipe_mm,run.properties.pipe_in*25.4);
});

test("independent gravity and pump outlets keep separate branches and quantities", () => {
  const g=grid((x,y)=>100+.016*y);
  const edits={outlets:[{id:"west",point:[40,10],type:"Gravity",depth:4},{id:"east",point:[260,10],type:"Pump",depth:5}],
    drawn:[
      {kind:"main",id:"main-w",points:[[40,10],[40,180]],name:"West collector"},
      {kind:"main",id:"main-e",points:[[260,10],[260,180]],name:"East collector"},
      {kind:"lateral",id:"lat-w",points:[[40,110],[120,120]],name:"West lateral"},
      {kind:"lateral",id:"lat-e",points:[[260,110],[180,120]],name:"East lateral"}
    ]};
  const plan=irrigation.tile(g,boundary,{pattern:"Custom",spacing:40},edits);
  assert.equal(plan.pipes.find(p=>p.id==="lat-w").outletId,"west");
  assert.equal(plan.pipes.find(p=>p.id==="lat-e").outletId,"east");
  assert(plan.byOutlet.every(o=>o.flow>0));
  assert(Math.abs(plan.byOutlet.reduce((sum,o)=>sum+o.flow,0)-plan.flow)<1e-9);
  assert.equal(plan.routes.find(r=>r.id==="west").outletInvert, g.at(40,10)-4);
  assert.equal(plan.routes.find(r=>r.id==="east").outletInvert, g.at(260,10)-5);
  assert(Math.abs(plan.pricing.reduce((sum,o)=>sum+o.cost,0)-plan.cost)<1e-9);
  const water=irrigation.tileRecoverySurface(g,plan,{soil:"Silt loam",storm:2,soak:0,coefficient:1},1440);
  const noTile=irrigation.tileRecoverySurface(g,plan,{soil:"Silt loam",storm:2,soak:0,coefficient:1,recoveryCase:"Without tile"},1440);
  assert(water.withTile < water.drained);
  assert(water.water.some((z,i)=>z < noTile.water[i]-.01));
  assert(water.water.some((z,i)=>z === noTile.water[i]));
});

test("levees keep geometric identities, and legacy ordinal edits cannot affect new geometry", () => {
  const g=grid((x,y)=>100+.05*y);
  const initial=irrigation.levees(g,{interval:1}).routes;
  const changed=irrigation.levees(g,{interval:5}).routes;
  assert.equal(initial[0].name,changed[0].name);
  assert.notEqual(initial[0].id,changed[0].id);
  const empty={added:[],removed:[],replaced:{},legacy:[]};
  const restored=irrigation.migrateLayout("levees",{version:2,features:{
    added:[{kind:"levee",name:"Drawn levee 4",points:[[30,40],[135,40]]}],
    removed:["Levee 1"],replaced:{"Drawn levee 4":[[30,41],[135,41]],"Levee 3":[[20,40],[80,40]]}
  }},empty);
  assert.equal(restored.removed.length,0);
  assert.equal(restored.legacy.length,2);
  assert.equal(restored.replaced[restored.added[0].id][0][1],41);
  const p=irrigation.migrateLayout("tile",{version:2,params:{outletType:"Pump",outletDepth:6},features:{outlet:[22,33]}},
    {drawn:[],exclusions:[],zones:[],installed:[],removed:[],outlets:[],replaced:{},legacy:[]});
  assert.equal(p.outlets[0].type,"Pump");
  assert.equal(p.outlets[0].depth,6);
});

test("a rainfall scenario starts from exactly the modeled full paddies when selected", () => {
  const g=grid((x,y)=>100+.05*y), routes=irrigation.levees(g,{interval:2}).routes;
  const settings={mode:"Rain",rainBaseline:"Filled paddies",rain:12,soak:.03,hours:2,height:1,washout:true,spillDepth:.25};
  const fill=irrigation.floodPaddies(g,routes,{...settings,mode:"Fill"},g.at,0);
  const start=irrigation.floodPaddies(g,routes,settings,g.at,0);
  const early=irrigation.floodPaddies(g,routes,settings,g.at,10);
  const end=irrigation.floodPaddies(g,routes,settings,g.at,120);
  assert.deepEqual(start.depths,fill.depths);
  assert.equal(start.storage,fill.storage);
  assert.equal(early.washouts,0);
  assert.ok(end.washouts>0);
  assert.ok(end.soilLoss>0);
  assert.ok(Math.abs(end.storage+end.outflow-end.supplied)<1e-5);
});

test("bundled field regression excludes the original uphill pump layout and exports viable depth runs", () => {
  const ctx=vm.createContext({window:{}, document:{baseURI:"file:///index.html"}, URL, atob});
  for(const name of ["assets/transou-terrain.js","terrain.js","field-core.js","irrigation-tools.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname,"..",name),"utf8"),ctx);
  }
  const {LandformTransou:dataset,LandformFieldCore:field,LandformIrrigation:model}=ctx.window;
  const g=field.grid({dataset,boundary:dataset.studyArea});
  const base=model.tile(g,dataset.studyArea);
  const byDraw=model.tile(g,dataset.studyArea,{pattern:"Targeted"});
  const fields=model.exportDesign("tile",base);
  assert(base.coverage>0&&base.coverage<.4);
  assert(byDraw.coverage>0&&byDraw.coverage<base.coverage);
  assert(base.pricing.length>=2);
  assert(fields.filter(r=>r.kind==="main"||r.kind==="lateral").every(r=>
    r.properties.depth_ft>=3.75-1e-7 && r.properties.maxdep_ft<=12+1e-7 && r.properties.cover_ft>=.5-1e-7));
  const uphill=model.tile(g,dataset.studyArea,{outletType:"Pump"},{outlet:[2110,1290]});
  assert(uphill.rejected>0);
  assert.equal(uphill.coverage,0);
  assert.equal(uphill.cost,0);
  assert.equal(uphill.flow,0);
  assert.equal(model.exportDesign("tile",uphill).some(r=>r.kind==="lateral"||r.kind==="main"),false);
});
