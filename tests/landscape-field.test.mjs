import assert from "node:assert/strict";
import test from "node:test";
import { coverage, crossings, evaluate, routeWater } from "../landscape/analysis.ts";
import { emptyEdits, emptyEvidence, inRing, workRings } from "../landscape/model.ts";
import { decodeStudy } from "../landscape/study.ts";

// Exercise the real browser scripts and bundled survey in the isolated Node test process.
globalThis.window = globalThis;
globalThis.document = { baseURI: "file:///index.html" };
for (const name of [
  "assets/transou-terrain",
  "assets/transou-landscape",
  "terrain",
  "field-core",
  "planning",
])
  await import("../" + name + ".js");
const {
  LandformFieldCore: core,
  LandformPlanning: planning,
  LandformTransou: dataset,
  LandformStudyData,
} = window;
const site = { boundary: dataset.studyArea, dataset };
const evidence = decodeStudy(LandformStudyData);
const water = routeWater(site, core, 1);
const rectangle = (left, top, right, bottom) => [
  [left, top],
  [right, top],
  [right, bottom],
  [left, bottom],
];
const field = { boundary: rectangle(0, 0, 100, 100) };
const close = (actual, expected, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) < tolerance, actual + " vs " + expected);
const noFlow = { step: 10, links: [], threshold: 1 };
function guide(...points) {
  const path = points.map(([x, y, z = 0]) => ({ x, y, z }));
  return { id: "G01", kind: "guide", segments: [path], points: path };
}
function check(line, e = emptyEvidence(), edits = emptyEdits()) {
  return evaluate({ keylines: [], guides: [line], graded: [] }, field, e, edits, noFlow, e.lidar)
    .results[0];
}

test("Transou spacings regenerate the entire guide set while K02 keeps its edge-limited catchment", () => {
  const cover = coverage(evidence.cover.classes, site.boundary);
  close(cover.find((c) => c.code === 10).pct, 40.55, 0.01);
  for (const [guideSpacing, total, pond] of [
    [20, 8388, 0],
    [40, 8282, 47],
    [60, 8182, 93],
  ]) {
    const plan = planning.generate(site.boundary, dataset, {
      guideSpacing,
      grade: -0.4,
    });
    const result = evaluate(plan, site, evidence, emptyEdits(), water, evidence.lidar);
    close(result.water, pond, 0.5);
    close(result.length, total, 0.5);
    assert.ok(result.blocked >= result.water && result.blocked + result.review <= result.length + 1e-6);
    const k02 = result.results.find((r) => r.id === "K02");
    close(k02.canopy / k02.length, 1);
    close(k02.hits[0].acres, 23.1, 0.05);
    assert.equal(k02.hits[0].partial, true);
    assert.ok(result.checks.some((h) => h.acres > k02.hits[0].acres));
  }
});

test("two legs graded away from their common anchor have no unintended reversal", () => {
  const plan = planning.generate(site.boundary, dataset, { grade: -0.4 });
  const result = evaluate(plan, site, evidence, emptyEdits(), water, evidence.lidar);
  assert.ok(plan.graded.length > 0);
  for (const leg of plan.graded) {
    const alt = result.results.find((r) => r.id === leg.id);
    assert.equal(alt.reversals, 0);
    // Report the actual local peak, including deviations from the target.
    const peak = Math.max(
      ...leg.points
        .slice(1)
        .map((p, i) => (100 * Math.abs(p.z - leg.points[i].z)) / (p.distance - leg.points[i].distance)),
    );
    close(alt.maxGrade, peak);
  }
  const real = check(guide([1, 50, 3], [3, 50, 2], [5, 50, 2], [7, 50, 3]));
  assert.equal(real.reversals, 1);
});

test("a mapped pond excludes islands, merges overlapping masks and preserves precise split points", () => {
  const e = emptyEvidence();
  e.cover.water = [[rectangle(20, 20, 60, 70), rectangle(35, 30, 45, 60)], [rectangle(50, 30, 55, 60)]];
  e.cover.buildings = [{ rings: [rectangle(55, 35, 60.25, 65)], heightFt: null }];
  const r = check(guide([1, 50], [99, 50]), e);
  close(r.water, 30);
  close(r.blocked, 30.25);
  assert.deepEqual(
    r.issues.map((p) => [p[0][0], p.at(-1)[0]]),
    [
      [20, 35],
      [45, 60.25],
    ],
  );
  assert.deepEqual(
    r.clear.map((p) => [p[0][0], p.at(-1)[0]]),
    [
      [1, 20],
      [35, 45],
      [60.25, 99],
    ],
  );
});

test("fixed exclusions always cut the plan, optional obstacles split only when requested", () => {
  const edits = emptyEdits();
  edits.field = rectangle(10, 10, 90, 90);
  edits.patches = ["avoid", "water", "crop"].map((kind, i) => ({
    kind,
    name: kind,
    ring: rectangle(20 + i * 20, 20, 30 + i * 20, 80),
  }));
  for (const exclude of [false, true]) {
    edits.controls.exclude = exclude;
    const rings = workRings(field.boundary, edits);
    const plan = planning.generate(rings, undefined, {
      bearing: 90,
      spacing: 25,
    });
    close(plan.summary.acres * 43560, exclude ? 5200 : 5800);
    const result = evaluate(
      { keylines: [], guides: plan.transects, graded: [] },
      field,
      emptyEvidence(),
      edits,
      noFlow,
    );
    assert.equal(result.water > 0, !exclude);
    assert.ok(result.results.every((r) => !r.reasons.includes("Exclusion")));
  }
});

function slopeWithGap() {
  // East-facing slope. Column 5 is unknown. Water starting one cell east of
  // the gap must carry the edge warning to every downstream crossing.
  const dataset = {
    width: 100,
    height: 100,
    columns: 10,
    rows: 10,
    spacing: 10,
    elevationOffset: 0,
    elevationScale: 1,
    elevations: Int16Array.from({ length: 100 }, (_, i) => (i % 10 === 5 ? -32768 : 100 - (i % 10))),
  };
  return { ...field, dataset };
}
test("missing terrain never becomes a flow path or a complete upstream estimate", () => {
  const s = slopeWithGap();
  const w = routeWater(s, core, 0);
  assert.ok(w.links.length > 0);
  assert.ok(w.links.every((l) => (l.a[0] < 50 && l.b[0] < 50) || (l.a[0] > 60 && l.b[0] > 60)));
  const hits = crossings(
    [
      [87, 51],
      [87, 59],
    ],
    w,
    "Lane",
  );
  assert.equal(hits.length, 1);
  assert.equal(hits[0].partial, true);
  close(hits[0].acres, 300 / 43560);
  s.dataset.elevations.fill(-32768);
  assert.deepEqual(routeWater(s, core, 0).links, []);
});

test("flow stops precisely at a narrow inward notch, including links with both ends inside", () => {
  const s = slopeWithGap();
  s.boundary = [
    [0, 0],
    [100, 0],
    [100, 100],
    [82, 100],
    [82, 30],
    [78, 30],
    [78, 100],
    [0, 100],
  ];
  const w = routeWater(s, core, 0);
  const along = w.links.filter((l) => l.a[1] === 55);
  assert.ok(along.some((l) => l.b[0] === 78));
  assert.ok(along.some((l) => l.a[0] === 82));
  assert.deepEqual(
    crossings(
      [
        [80, 51],
        [80, 59],
      ],
      w,
      "Road beyond outline",
    ),
    [],
  );
  for (const { a, b } of w.links) assert.ok(inRing([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], s.boundary));
});

test("a vertex at a confluence uses the largest catchment once, independent of link order", () => {
  const links = [
    { a: [1, 0], b: [1, 1], partial: true, acres: 2 },
    { a: [1, 1], b: [1, 2], partial: false, acres: 7 },
  ];
  for (const order of [links, links.toReversed()]) {
    const hits = crossings(
      [
        [0, 1],
        [1, 1],
        [2, 1],
      ],
      { ...noFlow, links: order },
      "Farm road",
    );
    assert.deepEqual(hits, [{ point: [1, 1], partial: true, acres: 7, name: "Farm road" }]);
  }
});

test("coarse cover signals review without converting a raster class to traced pond or building footage", () => {
  const e = emptyEvidence();
  e.cover.classes = {
    left: 0,
    top: 0,
    width: 100,
    height: 100,
    rows: 1,
    columns: 5,
    values: Uint8Array.of(0, 80, 90, 50, 30),
  };
  assert.equal(coverage(e.cover.classes, field.boundary).find((c) => c.code === 0).pct, 20);
  const r = check(guide([0, 50], [20, 50], [40, 50], [60, 50], [80, 50], [100, 50]), e);
  close(r.water, 0);
  close(r.blocked, 0);
  close(r.review, 60);
  close(r.observed, 0);
});
