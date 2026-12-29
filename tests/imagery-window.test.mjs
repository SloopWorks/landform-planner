import test from "node:test";
import assert from "node:assert/strict";
import {
  cropFrame,
  fieldMask,
  imageGrid,
  mapPlane,
  retainedBytes,
  sampling,
} from "../landscape/imagery-window.ts";

const frame = {
  epsg: 32617,
  west: 500000,
  north: 4000000,
  south: 3999695.2,
  east: 500609.6,
  columns: 304,
  rows: 152,
};
const site = {
  dataset: { width: 2000, height: 1000 },
  boundary: [
    [0, 0],
    [1500, 0],
    [1500, 500],
    [500, 500],
    [500, 1000],
    [0, 1000],
  ],
};

test("the working mask counts actual sample centers, excluding padding and a concavity", () => {
  const grid = imageGrid(frame, 4, 0.15);
  assert.equal(grid.columns, 4);
  assert.equal(grid.rows, 2);
  assert.deepEqual([...fieldMask(site, grid)], [1, 1, 1, 0, 1, 0, 0, 0]);
  assert.deepEqual(
    [...fieldMask(site, grid, [500, 0, 2000, 1000])],
    [0, 1, 1, 0, 0, 0, 0, 0],
  );
});

test("overviews and live windows share outer pixel edges and respect the photographic floor", () => {
  const grid = cropFrame(frame, [250, 200, 1250, 800], 1024, 0.3);
  assert.equal(grid.west, frame.west + 76.2);
  assert.equal(grid.east, frame.west + 381);
  assert.equal(grid.north, frame.north - 60.96);
  assert.equal(grid.south, frame.north - 243.84);
  assert.ok(
    sampling(grid) >= 0.3 - 1e-9 && grid.columns <= 1024 && grid.rows <= 1024,
  );
  for (const bounds of [
    [-1, 0, 2, 8],
    [450, 10, 150, 50],
    [0, 0, 2100, 100],
    [1, 1, 1.01, 5],
    [NaN, 3, 4, 5],
  ])
    assert.equal(cropFrame(frame, bounds, 1024, 0.3), undefined);
});

test("reprojected proxies take actual centers with their source masks and never claim finer detail", () => {
  const observation = {
    id: "x",
    date: null,
    native: 1,
    delivered: 2,
    rgba: Uint8ClampedArray.from([1, 2, 3, 255, 4, 5, 6, 0]),
    classes: Uint8Array.from([4, 9]),
    days: { labels: ["2025-02-10"], index: Uint8Array.from([1, 0]) },
  };
  const output = mapPlane(observation, 2, 1, imageGrid(frame, 4, 1));
  assert.deepEqual([...output.classes], [4, 4, 9, 9, 4, 4, 9, 9]);
  assert.deepEqual([...output.days.index], [1, 1, 0, 0, 1, 1, 0, 0]);
  assert.deepEqual(
    [...output.rgba.filter((_, i) => i % 4 === 3)],
    [255, 255, 0, 0, 255, 255, 0, 0],
  );
  assert.ok(output.delivered >= 2);
  assert.equal(retainedBytes([output]), 48);
  assert.equal(retainedBytes([output, output]), 48);
  assert.throws(() => mapPlane(observation, 9, 9, frame));
});

test("inside centers and cached masks follow the absolute extent of a cropped window", () => {
  const grid = cropFrame(frame, [0, 500, 1000, 1000], 4, 1);
  const parent = imageGrid(frame, 4, 1);
  const rgba = new Uint8ClampedArray(32);
  const item = {rgba, native: 1, delivered: 2, classes: Uint8Array.from([1,2,3,4,5,6,7,8])};
  const mapped = mapPlane(item,4,2,grid,parent);
  assert.deepEqual([...mapped.classes],[5,5,6,6,5,5,6,6]);
  assert.notEqual(mapped.rgba,rgba);
  assert.deepEqual([...fieldMask(site,grid,undefined,[0,500,1000,1000])],[1,1,0,0,1,1,0,0]);
  for (const x of [{epsg:32618},{west:frame.west-1},{north:frame.north+1},{east:frame.east+1},{south:frame.south-1}]) {
    assert.throws(()=>mapPlane(item,4,2,{...grid,...x},parent));
  }
});

test("cached image crops require an actual delivered grid recoverable from the preview",()=>{
  const parent=imageGrid(frame,4,1);
  const item={rgba:new Uint8ClampedArray(32),native:1,delivered:2};
  const source={...parent,columns:3,rows:1};
  assert.equal(mapPlane(item,4,2,parent,parent,{source}).rgba.length,32);
  for(const change of [{columns:3.5},{rows:NaN},{columns:5},{rows:0},{west:parent.west-1},{epsg:32618}])
    assert.throws(()=>mapPlane(item,4,2,parent,parent,{source:{...source,...change}}));
});
