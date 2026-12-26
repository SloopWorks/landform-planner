"use strict";
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const context = vm.createContext({window:{},document:{baseURI:"file:///landform/"},URL});
for (const file of ["terrain.js", "field-core.js", "earthworks.js"])
  vm.runInContext(readFileSync(require.resolve("../"+file), "utf8"), context);
const { drainageChannels, stormModel } = context.window.LandformEarthworks;

function slope(z = [4, 3, 2, 1, 0]) {
  const cells = z.map((v,i) => ({x:i*10, y:0, z:v, i}));
  const g = {
    cells, byIndex:cells, step:10, cols:z.length, rows:1, at:()=>1,
    boundary:[[-5,-5], [z.length*10,-5], [z.length*10,5], [-5,5]],
  };
  return {
    g, z, spill:z.slice(), accum:z.map((_,i)=>100*(i+1)),
    parent:z.map((_,i)=>i === z.length-1 ? -1 : i+1),
    outlet:z.map(()=>z.length-1),
    links:new Map(), pipes:[], drains:new Map(), unknownExits:new Set(),
  };
}
const weather = {
  intensity:4, duration:40, infiltration:0, center:null, radius:5, hold:true,
};
const pairs = links => Array.from(links, ({a,b}) => [a[0],b[0]]);

test("field channels follow contributing area and downstream direction at each detail", () => {
  const water = slope();
  water.unknownExits.add(4);
  const {links,routes} = drainageChannels(water,300);
  assert.deepEqual(pairs(links),[[20,30],[30,40]]);
  assert.equal(links[0].acres,300/43560);
  assert.ok(links.every(link => link.partial));
  assert.equal(routes.length,1);
  assert.equal(routes[0].points.length,3);
  assert.equal(drainageChannels(water,100).links.length,4);
  assert.equal(drainageChannels(water,500).links.length,0);
});

test("surface motion skips buried links, filled pools, coverage gaps and field notches without changing export routes", () => {
  const water = slope();
  water.pipes = [{from:2,to:1}];
  water.spill[3] = 2;
  let channels = drainageChannels(water,100);
  assert.deepEqual(pairs(channels.links),[[0,10]]);
  assert.equal(channels.routes[0].points.length,5);
  water.g.at = x => x === 5 ? NaN : 1;
  assert.equal(drainageChannels(water,100).links.length,0);

  const notch = slope([3,2,1,0]);
  notch.g.boundary = [[-5,-5],[35,-5],[35,5],[16,5],[16,-1],[14,-1],[14,5],[-5,5]];
  assert.deepEqual(pairs(drainageChannels(notch,100).links),[[0,10],[20,30]]);
  notch.parent[0] = 3;
  assert.deepEqual(pairs(drainageChannels(notch,100).links),[[20,30]]);

  // A fitted grade is continuous even where the native terrain has a gap
  // between sample centers, away from the midpoint of a coarse field cell.
  const grade = slope([3,2,1]);
  const sample = x => x === 2 ? NaN : 1;
  const graded = drainageChannels(grade,100,sample,2);
  assert.deepEqual(pairs(graded.links),[[10,20]]);
  assert.deepEqual(pairs(graded.stormLinks(stormModel(grade,weather).seek(1))),[[10,20]]);
});

test("storm links track actual sheet transfers and remain stable on dry, repeated or restored frames", () => {
  const water = slope();
  const {stormLinks} = drainageChannels(water,100);
  const dry = stormModel(water,{...weather,infiltration:weather.intensity});
  assert.equal(stormLinks(dry.seek(10)).length,0);
  const wet = stormModel(water,weather);
  assert.equal(stormLinks(wet.seek(0)).length,0);
  const first = stormLinks(wet.seek(1));
  assert.deepEqual(pairs(first),[[0,10],[10,20],[20,30],[30,40]]);
  assert.strictEqual(first,stormLinks(wet.seek(1)));
  assert.strictEqual(first,stormLinks(wet.seek(2)));
  const atThirty = pairs(stormLinks(wet.seek(30)));
  wet.seek(80);
  assert.deepEqual(pairs(stormLinks(wet.seek(30))),atThirty);
  assert.equal(stormLinks(wet.seek(0)).length,0);
  assert.deepEqual(pairs(stormLinks(wet.seek(1))),pairs(first));
});

test("storm backwater reverses direction and displays one dominant outgoing edge per cell", () => {
  const water = slope([0,0,0]);
  water.parent = [1,-1,1];
  water.accum = [100,300,100];
  water.outlet = [1,1,1];
  const {stormLinks} = drainageChannels(water,100);
  const storm = stormModel(water,{...weather,center:[10,0]});
  const state = storm.seek(1);
  assert.ok(state.depth[0] > 0 && state.depth[2] > 0, "both branches receive water");
  const links = stormLinks(state);
  assert.equal(links.length,1);
  assert.equal(links[0].a[0],10);
  assert.equal(links[0].b[0],state.sheetTo[1]*10);
});

test("storm uses its independent surface network instead of painting a culvert shortcut", () => {
  const water = slope();
  water.surfaceNetwork = slope();
  water.parent[0] = 3;
  water.pipes = [{from:0,to:3,diameter:4,crest:10}];
  const {stormLinks} = drainageChannels(water,100);
  const storm = stormModel(water,weather);
  assert.deepEqual(pairs(stormLinks(storm.seek(1))),[[0,10],[10,20],[20,30],[30,40]]);
});
