"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const sandbox = { window: {} };
vm.runInNewContext(
  readFileSync(require.resolve("../earthworks.js"), "utf8"),
  sandbox,
);
const { stormModel, pondFillCurve } = sandbox.window.LandformEarthworks;

function sampleStorm(options = {}, overrides = {}) {
  const g = {
    step: 10,
    cells: [
      { i: 0, x: 0, y: 0 },
      { i: 1, x: 10, y: 0 },
      { i: 2, x: 20, y: 0 },
      { i: 3, x: 30, y: 0 },
    ],
  };
  const water = {
    g,
    z: [2, 1, 0, 0],
    spill: [2, 1, 0, 0],
    parent: [1, 2, -1, -1],
    links: new Map(),
    drains: new Map(),
    unknownExits: new Set([3]),
    ...overrides,
  };
  return stormModel(water, {
    intensity: 1,
    infiltration: 0,
    duration: 17,
    center: null,
    radius: 100,
    hold: false,
    ...options,
  });
}
function snapshot(state) {
  return [state.minutes, ...state.depth, state.out, state.unknown];
}
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + " != " + b);

test("storm uses one-minute rainfall, exact stop and six-hour post-storm horizon", () => {
  const storm = sampleStorm();
  assert.equal(storm.horizon, 377);
  const total = (s) =>
    Array.from(s.depth).reduce((sum, d) => sum + d * 100, 0) +
    s.out +
    s.unknown;
  close(total(storm.seek(1)), 400 / 720);
  close(total(storm.seek(17)), (400 * 17) / 720);
  close(total(storm.seek(18)), (400 * 17) / 720);
  assert.equal(storm.seek(999).minutes, 377);
  assert.deepEqual(snapshot(storm.seek(-3)), [0, 0, 0, 0, 0, 0, 0]);
});

test("arbitrary seek, backwards replay and step order reproduce every depth and outlet", () => {
  const options = {
    center: [0, 0],
    radius: 15,
    duration: 61,
    infiltration: 0.23,
  };
  const direct = sampleStorm(options),
    replay = sampleStorm(options);
  const expected = snapshot(direct.seek(53));
  replay.seek(200);
  replay.seek(17);
  replay.seek(30);
  assert.deepEqual(snapshot(replay.seek(53)), expected);
  assert.deepEqual(snapshot(replay.seek(200)), snapshot(direct.seek(200)));
  assert.equal(replay.seek(53).unknown, 0);
});

test("held edges retain flow while a pipe and missing outlet keep separate budgets", () => {
  const options = { duration: 6, hold: true };
  const held = sampleStorm(options).seek(30);
  assert.equal(held.out, 0);
  assert.equal(held.unknown, 0);
  const opened = sampleStorm(options, {
    drains: new Map([[3, { size: 12, riser: 0 }]]),
  }).seek(30);
  assert.equal(opened.out, 0);
  assert.ok(opened.unknown > 0);
  close(
    Array.from(opened.depth).reduce((s, d) => s + 100 * d, 0) + opened.unknown,
    (6 * 400) / 720,
  );
  assert.throws(() => sampleStorm({ duration: Infinity }), /valid/);
});

test("pond fill time follows storage, including repeated bed elevations and nonuniform depth", () => {
  const g = { step: 10, byIndex: [{ z: 20 }, { z: 20 }, { z: 22 }, { z: 25 }] };
  const curve = pondFillCurve(g, { included: new Set([0, 1, 2]), water: 24 });
  close(curve.volume, 1000);
  close(curve.floor, 20);
  close(curve.levelAt(0), 20);
  close(curve.levelAt(400), 22);
  close(curve.levelAt(curve.volume / 2), 22 + 1 / 3);
  close(curve.storageAt(curve.levelAt(501)), 501);
  close(curve.levelAt(2000), 24);
  close(curve.storageAt(19), 0);
  close(pondFillCurve(g, { included: new Set(), water: 24 }).volume, 0);
});

test("tailwater reverses a submerged culvert and the water budget survives rewind", () => {
  const g = {step:10,cells:[{i:0,x:0,y:0},{i:1,x:10,y:0}]};
  const pipe = {from:0,to:1,diameter:8,inlet:99.75,outlet:99.75,crest:99.75};
  const water = {
    g,z:[100,100],spill:[100,100],parent:[-1,-1],
    links:new Map([[0,pipe]]),pipes:[pipe],drains:new Map(),unknownExits:new Set(),
  };
  const storm = stormModel(water,{intensity:20,infiltration:.4,duration:9,center:[10,0],radius:4,hold:true});
  const state = storm.seek(6);
  assert.ok(state.pipeFlow[0] < 0);
  assert.equal(state.pipeBackwater[0],1);
  assert.ok(state.depth[0] > 0 && state.depth[1] > 0);
  assert.ok(state.pipePeaks[0] >= Math.abs(state.pipeFlow[0]));
  close((state.depth[0]+state.depth[1])*100+state.out+state.unknown+state.infiltrated,state.rain);
  const expected = [...snapshot(state),...state.pipeFlow,...state.pipePeaks];
  storm.seek(100);
  storm.seek(0);
  const replay = storm.seek(6);
  assert.deepEqual([...snapshot(replay),...replay.pipeFlow,...replay.pipePeaks],expected);
});

test("known and unknown edge peak discharges remain distinct across seeks", () => {
  const storm = sampleStorm({intensity:4,duration:30});
  const frame = storm.seek(30);
  assert.ok(frame.out > 0 && frame.unknown > 0);
  assert.equal(storm.outlets.length,2);
  assert.equal(storm.outlets[0].unknown,false);
  assert.equal(storm.outlets[1].unknown,true);
  assert.ok(frame.outletPeaks.every((peak,i)=>peak > 0 && peak >= frame.outletFlow[i]));
  const end = [...frame.outletPeaks];
  storm.seek(31);
  assert.deepEqual([...storm.seek(30).outletPeaks],end);
});
