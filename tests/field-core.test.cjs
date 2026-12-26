"use strict";
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  vm = require("node:vm"),
  test = require("node:test");
const context = vm.createContext({
  window: {},
  document: { baseURI: "file:///landform/" },
  URL,
});
for (const file of ["terrain.js", "field-core.js"])
  vm.runInContext(
    fs.readFileSync(require.resolve("../" + file), "utf8"),
    context,
  );
const core = context.window.LandformFieldCore;
function sample(fn) {
  const step = 5,
    cols = 21,
    rows = 21,
    width = cols * step;
  const dataset = {
    columns: cols,
    rows,
    spacing: step,
    width,
    height: width,
    elevations: Float32Array.from({ length: cols * rows }, (_, i) =>
      fn(((i % cols) + 0.5) * step, (Math.floor(i / cols) + 0.5) * step),
    ),
    elevationScale: 1,
    elevationOffset: 0,
    noData: -32768,
  };
  return core.grid({
    dataset,
    boundary: [
      [0, 0],
      [width, 0],
      [width, width],
      [0, width],
    ],
  });
}
test("fits a known plane and balances cut/fill volumes separately across a split", () => {
  const g = sample((x, y) => 200 + x * 0.03 - y * 0.04),
    fit = core.grade(g, null, 0, 1);
  assert.ok(Math.abs(fit.planes.get("").slope - 5) < 0.0002);
  assert.ok(fit.cut < 0.01 && fit.fill < 0.01);
  const split = core.grade(g, 0.6, 35, 1.3, [
    [
      [45, 0],
      [45, 105],
    ],
  ]);
  assert.equal(split.planes.size, 2);
  assert.ok(Math.abs(split.cut / split.fill - 1.3) < 1e-8);
});
test("routes flow without cycles and conserves contributing area at outlets", () => {
  const g = sample((x, y) => 120 + x * 0.1 + y * 0.04 + Math.cos(y / 10)),
    f = core.drainage(g);
  const outlets = g.cells.filter((c) => f.parent[c.i] < 0);
  assert.equal(
    outlets.reduce((s, c) => s + f.accum[c.i], 0),
    g.cells.length * g.step * g.step,
  );
  for (const c of g.cells) {
    let i = c.i,
      n = 0;
    while (f.parent[i] >= 0) {
      i = f.parent[i];
      assert.ok(++n <= g.cells.length);
    }
    assert.equal(f.outlet[c.i], i);
  }
});
test("marks a basin that drains into an unknown interior cell", () => {
  const g = sample((x, y) =>
    x >= 48 && x <= 57 && y >= 48 && y <= 57
      ? -32768
      : 100 + 0.15 * Math.hypot(x - 53, y - 53),
  );
  const f = core.drainage(g);
  assert.ok(f.unknownExits.size > 0);
  assert.ok(g.cells.some((c) => f.unknownExits.has(f.outlet[c.i])));
  const p = core.pond(g, [62, 53], [], {
    mode: "ring",
    depth: 2,
    freeboard: 1,
    topWidth: 4,
    side: 3,
  });
  assert.equal(p.missing, true);
});
test("ring dam follows field outline and stage produces a positive connected storage volume", () => {
  const g = sample((x, y) => 100 + 0.05 * Math.hypot(x - 52, y - 52));
  const p = core.pond(g, [52, 52], [], {
    mode: "ring",
    depth: 4,
    freeboard: 1,
    topWidth: 4,
    side: 3,
  });
  assert.equal(p.damRoutes.length, 4);
  assert.equal(p.length, 420);
  assert.ok(p.volume > 0 && p.earth > 0 && p.heights.some((v) => v > 104));
});
test("clips crossings when both ends lie outside and splits a concave boundary", () => {
  const poly = [
    [0, 0],
    [100, 0],
    [100, 100],
    [70, 100],
    [70, 40],
    [30, 40],
    [30, 100],
    [0, 100],
  ];
  const out = core.clipRoute(
    [
      [-10, 60],
      [110, 60],
    ],
    poly,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(out)), [
    [
      [0, 60],
      [30, 60],
    ],
    [
      [70, 60],
      [100, 60],
    ],
  ]);
});

test("ring dam length and export include only boundary reaches needed at the connected pool", () => {
  const g = sample((x,y) => 100 + .1*x + .2*Math.abs(y-52.5));
  const result = core.pond(g,null,[],{mode:"ring",depth:4,freeboard:1,topWidth:4,side:3});
  assert.ok(result.volume > 0);
  assert.ok(result.length > 20 && result.length < 60);
  assert.equal(result.damRoutes.length,1);
  assert.ok(result.damRoutes[0].points.every(p=>p[0]===0));
  assert.equal(result.damRoutes[0].properties.length_ft,result.length);
  assert.ok(result.damRoutes[0].properties.earth_yd3 > 0);
});

test("valley dam limits water at the known bypass saddle and keeps the depth reference through a flip", () => {
  const g = sample((x,y) => 100 + Math.max(0,Math.abs(y-52.5)-10)*.3);
  const line = [[52.5,30],[52.5,75]];
  const options = {mode:"valley",depth:9,freeboard:1,topWidth:4,side:3};
  const left = core.pond(g,[20,50],line,options);
  const right = core.pond(g,[20,50],line,{...options,upstream:-left.upstream});
  assert.equal(left.requested,109);
  assert.equal(left.requested,right.requested);
  assert.equal(left.water,left.spill.level);
  assert.equal(left.water,right.water);
  assert.equal(left.water,106);
  assert.ok(left.volume > 0 && right.volume > 0);
  assert.ok([...left.included].every(i=>g.byIndex[i].x < 52.5));
  assert.ok([...right.included].every(i=>g.byIndex[i].x > 52.5));
  assert.equal(left.spill.point[1] <= 30 || left.spill.point[1] >= 75,true);
  assert.equal(left.damRoutes[0].properties.water_ft,left.water);
  const failed = core.pond(g,[20,50],[[52.5,47],[52.5,58]],options);
  assert.match(failed.failure,/bypasses/);
  assert.equal(failed.spill.level,100);
});
