"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const context = vm.createContext({ window: {}, document: { baseURI: "file:///index.html" }, URL, atob });
for (const source of ["assets/transou-terrain.js", "terrain.js", "planning.js"]) {
  const filename = path.join(__dirname, "..", source);
  vm.runInContext(fs.readFileSync(filename, "utf8"), context, { filename });
}
const { LandformPlanning: planning, LandformTransou: transou } = context.window;

function raster(length, zAt, spacing = 5) {
  const cells = length / spacing;
  return {
    width: length, height: length, spacing, columns: cells, rows: cells,
    elevationOffset: 0, elevationScale: 1,
    elevations: Float32Array.from({ length: cells * cells }, (_, index) =>
      zAt((index % cells + .5) * spacing, (Math.floor(index / cells) + .5) * spacing))
  };
}

const rectangle = [[0, 0], [500, 0], [500, 500], [0, 500]];
const coordinates = points => Array.from(points, point => [point.x, point.y]);

function almost(actual, expected, tolerance = .02) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be within ${tolerance} of ${expected}`);
}

test("normalizes bearing and cuts separate intervals through concave boundaries and holes", () => {
  const flat = raster(500, () => 100);
  const concave = [[25, 25], [475, 25], [475, 475], [350, 475], [350, 170], [150, 170], [150, 475], [25, 475]];
  const plan = planning.generate(concave, flat, { bearing: 270, spacing: 100 });
  assert.equal(plan.settings.bearing, 90);
  assert.equal(plan.summary.candidateCount, 0);
  const centerLine = plan.transects.find(line => line.intervalCount === 2);
  const endpoints = Array.from(centerLine.segments, points => coordinates([points[0], points.at(-1)]));
  assert.equal(endpoints.length, 2);
  [25, 150, 350, 475].forEach((x, index) => almost(endpoints.flat()[index][0], x));
  almost(centerLine.totalDistance, 250);
  almost(centerLine.distance, 125);

  const hole = [[200, 200], [300, 200], [300, 300], [200, 300]];
  const withHole = planning.generate([rectangle, hole], flat, { bearing: 90, spacing: 100 });
  const throughHole = withHole.transects.find(line => line.intervalCount === 2);
  almost(throughHole.totalDistance, 400);
  almost(withHole.summary.acres, 240000 / 43560);
});

test("omits elevation where the DEM has a missing stripe and on entirely unknown terrain", () => {
  const gap = raster(500, x => x >= 200 && x <= 230 ? -32768 : 120);
  const plan = planning.generate(rectangle, gap, { bearing: 90, spacing: 100 });
  assert.ok(plan.summary.coveragePercent > 85 && plan.summary.coveragePercent < 100);
  assert.equal(plan.summary.candidateCount, 0);
  for (const line of plan.transects) {
    assert.equal(line.segments.length, 2);
    assert.ok(line.segments[0].at(-1).x < 200);
    assert.ok(line.segments[1][0].x > 230);
    assert.ok(line.totalDistance < line.plannedDistance);
  }

  const empty = planning.generate(rectangle, raster(500, () => -32768));
  assert.equal(empty.summary.coveragePercent, 0);
  assert.equal(empty.summary.minElevation, null);
  assert.equal(empty.summary.maxElevation, null);
  assert.equal(empty.summary.candidateCount, 0);
});

test("computes multiple survey-derived candidate families and keeps grade alternatives separate", () => {
  const baseline = planning.generate(transou.studyArea, transou);
  const scenario = planning.generate(transou.studyArea, transou, { grade: -.4, guideSpacing: 60, guideCount: 1 });
  assert.ok(baseline.summary.candidateCount >= 2);
  assert.ok(baseline.summary.guideCount >= 8);
  assert.equal(scenario.summary.gradedCount, baseline.summary.candidateCount);
  assert.equal(scenario.summary.candidateCount, baseline.summary.candidateCount);
  assert.equal(scenario.transects, baseline.transects);
  assert.ok(scenario.guides.every(line => Math.abs(line.offset) === 60));
  assert.deepEqual(scenario.keylines, baseline.keylines);
  for (const line of scenario.graded) {
    const candidate = baseline.candidates.find(candidate => candidate.id === line.candidateId);
    assert.deepEqual([line.start.x, line.start.y, line.start.z], [candidate.x, candidate.y, candidate.z]);
    assert.ok(line.startIndex > 0 && line.startIndex < line.points.length - 1);
    assert.ok(line.legs.every(leg => leg.distance > 0 && leg.change < 0));
    almost(line.average, -.4);
    almost(line.minGrade, -.4);
    almost(line.maxGrade, -.4);
    for (const point of line.points) {
      almost(point.outwardDistance, Math.abs(point.distance - line.start.distance));
      almost(point.targetZ, candidate.z - .004 * point.outwardDistance);
      almost(point.z, point.targetZ, .004);
    }
  }
  for (const candidate of baseline.candidates) {
    assert.ok(candidate.uphillGrade > candidate.downhillGrade);
    assert.ok([...baseline.transects, ...baseline.supportTransects].some(line => line.id === candidate.transectId));
    const line = baseline.keylines.find(line => line.id === candidate.keylineId);
    assert.ok(Math.max(...line.points.map(point => Math.abs(point.z - candidate.z))) < .2);
  }

  const rotated = planning.generate(transou.studyArea, transou, { bearing: 45, spacing: 220 });
  assert.notEqual(rotated.summary.transectCount, baseline.summary.transectCount);
  assert.notDeepEqual(coordinates(rotated.transects[0].points), coordinates(baseline.transects[0].points));
  almost(rotated.summary.acres, baseline.summary.acres);
});
