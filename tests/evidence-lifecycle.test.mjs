import test from "node:test";
import assert from "node:assert/strict";
import { defaultsAtlas } from "../landscape/atlas.ts";
import { evidenceAtSave, evidenceStatus, atlasFor, permitted, provenance } from "../landscape/evidence.ts";
import { evidenceSchema } from "../shared/evidence/receipt.ts";
import { snapshotSchema } from "../shared/schema.ts";
import { emptyEdits } from "../landscape/model.ts";

function loaded() {
  const a = defaultsAtlas(false);
  for (const id of ["nlcd", "gridmet", "hydrobasins"]) {
    a.origin[id] = "live";
    a.layers[id] = {
      id,
      scope: "regional",
      date: "2025",
      summary: "Synthetic",
      credit: "Example",
      evidence: "mapped",
    };
  }
  a.layers.nlcd.frames = [
    {
      date: "2025",
      annual: {
        requestedYear: 2025,
        verifiedYear: 2025,
        retrieved: "2026-10-12",
        valid: 7,
        total: 8,
        asset: "1234",
      },
    },
  ];
  a.layers.hydrobasins.basin = {
    retrieved: "2026-10-11",
    records: [{ name: "Restricted raw data" }],
    wbd: { state: "failed", reason: "timeout" },
  };
  a.layers.gridmet.weather = {
    retrieved: "2026-10-10",
    period: "2025",
    cell: { row: 11, column: 20 },
    months: Array.from({ length: 12 }, () => ({ sum: 1, dailyMax: 1 })),
  };
  a.id = "nlcd";
  a.visible = ["nlcd", "gridmet"];
  return a;
}
test("pilot destinations filter the underlying layers without mutating display or leaking restricted observations", () => {
  const a = loaded();
  for (const dest of ["offline", "export"]) {
    const copy = atlasFor(a, dest);
    assert.deepEqual(Object.keys(copy.layers), ["gridmet"]);
    assert.deepEqual(copy.visible, ["gridmet"]);
    assert.ok(!JSON.stringify(copy).includes("Restricted raw data"));
    assert.ok(!JSON.stringify(copy).includes("1234"));
    assert.equal(copy.layers.gridmet.credit.includes("Abatzoglou"), true);
  }
  assert.equal(a.visible.length, 2);
  assert.equal(permitted(a, "hydrobasins", "scene"), false);
  assert.equal(permitted(a, "nlcd", "ai"), false);
  assert.match(provenance(a, "nlcd").join(" "), /7 of 8/);
  assert.match(provenance(a, "hydrobasins").join(" "), /timeout/);
  a.pending.push("nlcd");
  assert.throws(() => atlasFor(a, "offline"));
  assert.throws(() => evidenceAtSave(a));
});
test("project receipts are bounded citations and preserve omission and legacy semantics", () => {
  const a = loaded();
  const saved = evidenceAtSave(a);
  assert.ok(saved);
  assert.doesNotMatch(JSON.stringify(saved), /Restricted|1234|column|row|https|records/);
  assert.throws(() => evidenceSchema.parse({ ...saved, url: "https://invalid.example" }));
  const b = defaultsAtlas(false);
  assert.deepEqual(evidenceAtSave(b, saved), saved);
  assert.match(evidenceStatus(b, "gridmet", saved), /Saved/);
  assert.match(evidenceStatus(a, "gridmet", saved), /Saved/);
  a.layers.gridmet.weather.months[0].sum = 12;
  assert.match(evidenceStatus(a, "gridmet", saved), /changed/i);
  assert.equal(evidenceAtSave(b), undefined);
  assert.ok(!evidenceStatus(b, "gridmet", undefined));
});
test("imagery provenance and accuracy survive snapshot validation, arbitrary URLs stay out", () => {
  const grid = {
    columns: 2,
    rows: 2,
    spacing: 1,
    width: 2,
    height: 2,
    crs: "local",
    samples: Buffer.alloc(16).toString("base64"),
    source: { name: "Synthetic", accuracy: "Unverified", link: "https://invalid.example" },
    planningAllowed: false,
    minimumInterval: 10,
    localImport: true,
    dataPercent: 100,
    imageryCoverage: "75%",
    imageryContributions: [{ date: "2025-01-01", percent: 75 }],
  };
  const s = {
    schemaVersion: 1,
    kind: "grid",
    grid,
    site: {
      name: "Synthetic",
      location: "",
      boundary: [
        [0, 0],
        [2, 0],
        [2, 2],
      ],
    },
    edits: emptyEdits(),
    settings: { bearing: 0, spacing: 90, grade: 0, guideSpacing: 25, guideCount: 2, maxCandidates: 4 },
    layers: {},
    surface: "relief",
    interval: 10,
    terrain: true,
    exaggeration: 1,
    line: {
      mode: "plan",
      grade: 0,
      gradePreference: 0,
      bearing: 0,
      start: null,
      destination: null,
      lineType: "level",
      direction: "both",
    },
  };
  const result = snapshotSchema.parse(s);
  assert.equal(result.grid.source.link, undefined);
  assert.equal(result.grid.source.accuracy, grid.source.accuracy);
  assert.equal(result.grid.imageryCoverage, "75%");
  assert.deepEqual(result.grid.imageryContributions, grid.imageryContributions);
  assert.throws(() =>
    snapshotSchema.parse({
      ...s,
      grid: { ...grid, imageryContributions: [...grid.imageryContributions, ...grid.imageryContributions] },
    }),
  );
});

test("weather comparisons use the source precision, regardless of the order of addition", () => {
  const a = loaded();
  const months = a.layers.gridmet.weather.months;
  months.forEach((m, i) => (m.sum = [0.1, 0.2][i] ?? 0));
  const saved = evidenceAtSave(a);
  assert.equal(saved.gridmet.total, 0.3);
  months[0].sum = 0.3;
  months[1].sum = 0;
  assert.match(evidenceStatus(a, "gridmet", saved), /coverage match/);
  months[1].sum = 0.1;
  assert.match(evidenceStatus(a, "gridmet", saved), /changed/);
});
