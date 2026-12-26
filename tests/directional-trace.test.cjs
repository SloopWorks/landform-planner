const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const context = vm.createContext({ window: {}, document: { baseURI: "file:///landform/index.html" }, URL });
vm.runInContext(fs.readFileSync(path.join(__dirname, "../terrain.js"), "utf8"), context);
const terrain = context.window.LandformTerrain;

const bounds = [[10, 10], [190, 10], [190, 190], [10, 190]];
function surface(model) {
  const width = 200;
  const height = 200;
  const spacing = 2;
  const columns = width / spacing;
  const rows = height / spacing;
  const elevations = Float32Array.from({ length: columns * rows }, (_, cell) =>
    model((cell % columns + .5) * spacing, (Math.floor(cell / columns) + .5) * spacing));
  return { width, height, spacing, columns, rows, elevations, elevationOffset: 0, elevationScale: 1, noData: -32768 };
}
const plane = surface((_, y) => 150 + y * .06);

test("extends a level trace in both directions and keeps its selected point fixed", () => {
  const trace = terrain.trace({ x: 100, y: 100 }, 0, { mode: "both" }, bounds, plane);
  assert.equal(trace.legs.length, 2);
  assert.ok(trace.legs.every(leg => leg.stop === "boundary"));
  assert.ok(trace.distance > 178 && trace.distance < 181);
  assert.equal(trace.start.x, 100);
  assert.equal(trace.start.y, 100);
  assert.equal(trace.points[trace.startIndex], trace.start);
  assert.ok(trace.points[0].x < 11 && trace.points.at(-1).x > 189);
  assert.ok(trace.points.every(point => Math.abs(point.z - trace.start.z) <= .004));
});

test("continues around a closed contour that reverses east-west direction", () => {
  const bowl = surface((x, y) => 100 + ((x - 100) ** 2 + (y - 100) ** 2) / 100);
  const trace = terrain.trace({ x: 160, y: 100 }, 0, { mode: "both" }, bounds, bowl);
  assert.equal(trace.stop, "closed");
  assert.equal(trace.legs.length, 1);
  assert.ok(trace.distance > 370 && trace.distance < 390);
  assert.ok(Math.min(...trace.points.map(point => point.x)) < 41);
  assert.equal(trace.points.at(-1).x, trace.start.x);
  assert.ok(trace.points.every(point => Math.abs(point.z - trace.start.z) <= .004));
});

test("interprets a bilateral fall independently along each leg", () => {
  const trace = terrain.trace({ x: 100, y: 100 }, -.5, { mode: "both" }, bounds, plane);
  assert.equal(trace.legs.length, 2);
  assert.ok(trace.legs.every(leg => leg.change < -.4 && leg.distance > 89));
  assert.ok(Math.abs(trace.average - -.5) < .01);
  assert.ok(trace.points.every(point => Math.abs(point.z - (trace.start.z - point.outwardDistance / 200)) < .004));
});

test("honors north and south headings and stops on the requested side of missing data", () => {
  const eastSlope = surface((x, y) => y >= 132 && y <= 138 ? -32768 : 150 + x * .1);
  const start = { x: 100, y: 100 };
  const north = terrain.trace(start, 0, { mode: "bearing", bearing: 0 }, bounds, eastSlope);
  assert.equal(north.stop, "boundary");
  assert.ok(north.points.at(-1).y < 11);
  const south = terrain.trace(start, 0, { mode: "bearing", bearing: 180 }, bounds, eastSlope);
  assert.equal(south.stop, "gap");
  assert.ok(south.points.at(-1).y > 129 && south.points.at(-1).y < 132);
  assert.equal(south.events[0].reason, "gap");
});

test("reaches an aligned destination and reports a miss for an incompatible destination", () => {
  const start = { x: 100, y: 100 };
  const destination = { x: 155, y: 100 };
  const aligned = terrain.trace(start, 0, { mode: "destination", destination }, bounds, plane);
  assert.equal(aligned.stop, "destination");
  assert.ok(aligned.targetDistance < .4);
  const missed = terrain.trace(start, 0, { mode: "destination", destination: { x: 155, y: 121 } }, bounds, plane);
  assert.equal(missed.stop, "closest");
  assert.ok(Math.abs(missed.targetDistance - 21) < .4);
  assert.ok(missed.points.at(-1).y < 101);
  assert.equal(terrain.trace(start, 0, { mode: "destination" }, bounds, plane).stop, "waiting");
});

test("selects an estimated ridge or valley from cross-section relief and rejects absent features", () => {
  const start = { x: 100, y: 100 };
  for (const [mode, sign] of [["ridge", 1], ["valley", -1]]) {
    const landform = surface((x, y) => 150 + .095 * y + sign * 3 * Math.exp(-(((x - 148) / 15) ** 2)));
    const trace = terrain.trace(start, 0, { mode }, bounds, landform);
    assert.equal(trace.stop, "feature");
    assert.equal(trace.target.kind, mode);
    assert.ok(Math.abs(trace.target.x - 148) < 15);
  }
  for (const mode of ["ridge", "valley"]) {
    assert.equal(terrain.trace(start, 0, { mode }, bounds, plane).stop, "no-feature");
  }
});


test("does not cross a narrow indentation in the study boundary", () => {
  const indentation = [[10, 10], [130.5, 10], [130.5, 110], [130.6, 110], [130.6, 10], [190, 10], [190, 190], [10, 190]];
  const trace = terrain.trace({ x: 100, y: 100 }, 0, { mode: "bearing", bearing: 90 }, indentation, plane);
  assert.equal(trace.stop, "boundary");
  assert.ok(trace.points.at(-1).x <= 130.5);
});
