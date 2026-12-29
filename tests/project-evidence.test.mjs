import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { defaultsAtlas } from "../landscape/atlas.ts";
import { evidenceStatus } from "../landscape/evidence.ts";
import { emptyEdits, emptyEvidence } from "../landscape/model.ts";
import { gridCell, monthLengths, parseClimate } from "../shared/evidence/climate.ts";
import { sceneSchema } from "../shared/schema.ts";

// Intercept only the DOM mount to exercise the same bridge the project drawer receives.
// The snapshot codec, scene builder, climate decoder and restore path all run unchanged.
const workspace = new URL("../landscape/workspace.ts", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (url !== workspace) return next(url, context);
    return {
      format: "module",
      shortCircuit: true,
      source: "export const mountWorkspace = bridge => bridge;",
    };
  },
});
const { connectWorkspace } = await import("../landscape/project-bridge.ts").finally(() => hook.deregister());

function study() {
  const view = {
    site: {
      name: "Synthetic grid",
      location: "",
      boundary: [
        [0, 0],
        [200, 0],
        [200, 100],
        [0, 100],
      ],
      dataset: {
        columns: 20,
        rows: 10,
        spacing: 10,
        width: 200,
        height: 100,
        crs: "local",
        elevations: new Float32Array(200).fill(12),
        elevationOffset: 0,
        elevationScale: 1,
        source: {
          name: "Synthetic",
          accuracy: "Unverified",
          fallbackNote: "An elevation service was unavailable. Coverage from that source is unknown.",
          url: "https://private.invalid/",
        },
        planningAllowed: false,
        minimumInterval: 10,
        localImport: true,
        dataPercent: 100,
        imageryCoverage: "75%",
        imageryContributions: [
          { date: "2023-01-02", percent: 25 },
          { date: "2025-02-03", percent: 50 },
        ],
      },
    },
    data: emptyEvidence(),
    edits: emptyEdits(),
    atlas: defaultsAtlas(false),
    maps: {},
    ground: () => 12,
  };
  const bridge = connectWorkspace({
    site: () => view.site,
    capture: () => ({
      view: { ...view },
      extras: {},
      settings: { bearing: 0, spacing: 90, grade: 0, guideSpacing: 25, guideCount: 2, maxCandidates: 4 },
      layers: { boundary: true },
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
    }),
    apply(site) {
      view.site = site;
      view.atlas = defaultsAtlas(false);
    },
  });
  return { bridge, view };
}

function refresh(atlas, missing = false, gap = 1) {
  const center = { lat: 35, lon: -80 };
  const raw = {
    version: 1,
    id: "gridmet",
    period: "2025",
    retrieved: missing ? "2026-02-02" : "2026-02-01",
    cell: gridCell(center.lat, center.lon),
    quantity: "precipitationDepth",
    unit: "mm",
    months: monthLengths.map((validDays, i) =>
      missing && i === gap
        ? { sum: null, dailyMax: null, validDays: validDays - 1 }
        : { sum: 10, dailyMax: 5, validDays },
    ),
  };
  atlas.layers.gridmet = parseClimate("gridmet", raw, center);
  atlas.origin.gridmet = "live";
}

test("project bridge retains a bounded rainfall citation and imagery contributions through reopening and refresh", async () => {
  const { view, bridge } = study();
  refresh(view.atlas);
  const { imageryContributions } = view.site.dataset;
  // The scene extractor reads hidden study features too. A packaged control proves
  // the same geometry is extractable when the destination allows it.
  for (const [id, origin] of [
    ["nlcd", "live"],
    ["hydrobasins", "live"],
    ["nwi", "local"],
    ["usgs3dhp", "sample"],
  ]) {
    const label = origin === "sample" ? "Packaged stream" : "Excluded feature";
    view.atlas.layers[id] = {
      id,
      scope: "study",
      date: "2025",
      evidence: "mapped",
      credit: label,
      features: [
        {
          kind: "line",
          label,
          color: "#123456",
          paths: [
            [
              [20, 20],
              [40, 40],
            ],
          ],
        },
      ],
    };
    view.atlas.origin[id] = origin;
  }
  view.atlas.visible = ["nlcd"];
  const { snapshot, scene } = JSON.parse(JSON.stringify(await bridge.capture()));
  sceneSchema.parse(scene);
  assert.deepEqual(
    scene.layers.map((l) => l.id).filter((id) => id.startsWith("atlas-")),
    ["atlas-usgs3dhp"],
  );
  assert.doesNotMatch(JSON.stringify(scene), /Excluded feature|gridmet|thredds|imageryContributions/i);
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /private\.invalid|Excluded feature|months|dailyMax|cell|hydrobasins|nlcd/,
  );
  assert.deepEqual(snapshot.evidence, {
    version: 1,
    gridmet: {
      route: "thredds-precipitation",
      period: "2025",
      retrieved: "2026-02-01",
      unit: "mm",
      total: 120,
      complete: 12,
    },
  });
  await bridge.restore(snapshot);
  assert.equal(view.site.privateProject, true);
  assert.deepEqual(view.site.savedEvidence, snapshot.evidence);
  assert.deepEqual(view.site.dataset.imageryContributions, imageryContributions);
  assert.equal(view.site.dataset.imageryCoverage, "75%");
  assert.equal(view.site.dataset.source.accuracy, "Unverified");
  assert.match(view.site.dataset.source.fallbackNote, /Coverage from that source is unknown/);
  assert.equal(view.atlas.layers.gridmet, undefined);
  assert.deepEqual((await bridge.capture()).snapshot.evidence, snapshot.evidence);
  const status = () => evidenceStatus(view.atlas, "gridmet", view.site.savedEvidence);
  assert.match(status(), /load to compare/i);
  refresh(view.atlas);
  assert.match(status(), /match/i);
  refresh(view.atlas, true);
  assert.match(status(), /changed/i);
  const { snapshot: updated, onSaved } = await bridge.capture();
  // A rejected or abandoned write must leave the previous comparison intact.
  assert.match(status(), /changed/i);
  assert.deepEqual(updated.evidence.gridmet, {
    ...snapshot.evidence.gridmet,
    complete: 11,
    total: null,
    retrieved: "2026-02-02",
  });
  assert.equal(snapshot.evidence.gridmet.total, 120);
  onSaved();
  assert.deepEqual(view.site.savedEvidence, updated.evidence);
  assert.match(status(), /Both totals are unavailable/);
  view.atlas = defaultsAtlas(false);
  assert.deepEqual((await bridge.capture()).snapshot.evidence, updated.evidence);
  await bridge.restore(snapshot);
  onSaved();
  assert.deepEqual(view.site.savedEvidence, snapshot.evidence, "a late response cannot affect another study");
  await bridge.restore(updated);
  assert.deepEqual(view.site.savedEvidence, updated.evidence);
  refresh(view.atlas, true, 2);
  assert.match(status(), /Both totals are unavailable.*gaps may differ/);
  assert.doesNotMatch(status(), /match/);
  assert.deepEqual(view.site.dataset.imageryContributions, imageryContributions);
});

test("legacy projects stay uncited and unsupported evidence never replaces an open study", async () => {
  const { view, bridge } = study();
  const { snapshot } = await bridge.capture();
  delete snapshot.evidence;
  delete snapshot.grid.imageryContributions;
  delete snapshot.grid.imageryCoverage;
  await bridge.restore(snapshot);
  const legacy = view.site;
  assert.equal(legacy.savedEvidence, undefined);
  assert.equal(legacy.dataset.imageryContributions, undefined);
  assert.equal((await bridge.capture()).snapshot.evidence, undefined);
  refresh(view.atlas);
  const current = (await bridge.capture()).snapshot;
  for (const evidence of [
    { ...current.evidence, version: 2 },
    { ...current.evidence, raw: [1, 2] },
    { version: 1, gridmet: { ...current.evidence.gridmet, complete: 10 } },
  ]) {
    await assert.rejects(bridge.restore({ ...current, evidence }));
    assert.equal(view.site, legacy);
  }
});

test("project capture refuses pending requests and changes to the weather, aerial or active study during save", async () => {
  const { view, bridge } = study();
  view.atlas.pending.push("nlcd");
  await assert.rejects(bridge.capture(), /finish or cancel/i);
  view.atlas.pending.length = 0;
  refresh(view.atlas);
  for (const change of [
    () => refresh(view.atlas, true),
    () => {
      view.atlas.layers.nlcd = { id: "nlcd", scope: "study" };
    },
    () => {
      view.site.boundary[1][0] -= 1;
    },
    () => {
      view.site.dataset.aerial = "data:synthetic";
    },
    () => {
      view.site = { ...view.site };
    },
  ]) {
    const saving = bridge.capture();
    change();
    await assert.rejects(saving, /changed/i);
  }
});

test("a prepared project rechecks map evidence and the workspace after staging attachments", async () => {
  const { view, bridge } = study();
  let current = true;
  const checkWorkspace = () => {
    if (!current) throw new DOMException("Project changed.", "AbortError");
  };
  refresh(view.atlas);
  const { assertCurrent, snapshot } = await bridge.capture(false, checkWorkspace);
  assert.doesNotThrow(assertCurrent);
  view.atlas.pending.push("nlcd");
  assert.throws(assertCurrent, /evidence changed/i);
  view.atlas.pending.length = 0;
  view.atlas.origin.gridmet = "local";
  assert.throws(assertCurrent, /evidence changed/i);
  view.atlas.origin.gridmet = "live";
  assert.doesNotThrow(assertCurrent);
  current = false;
  assert.throws(assertCurrent, { name: "AbortError" });
  current = true;
  refresh(view.atlas, true);
  assert.throws(assertCurrent, /evidence changed/i);
  assert.equal(snapshot.evidence.gridmet.complete, 12);
  const next = await bridge.capture();
  assert.doesNotThrow(next.assertCurrent);
  assert.equal(next.snapshot.evidence.gridmet.complete, 11);
  view.atlas = defaultsAtlas(false);
  view.site.savedEvidence = snapshot.evidence;
  const prior = await bridge.capture();
  assert.doesNotThrow(prior.assertCurrent);
  view.site.savedEvidence = next.snapshot.evidence;
  assert.throws(prior.assertCurrent, /evidence changed/i);
});

test("a disputed overview leaves no unqualified coverage, shares or JPEG in a new project", async () => {
  const { view, bridge } = study();
  const d = view.site.dataset;
  Object.assign(d, { aerial: "blob:overview", aerialDate: "2023-01-02", aerialType: "Satellite imagery",
    aerialCredit: "Example", aerialNativeSpacing: 10, aerialPartial: true });
  Object.defineProperty(d, "aerialClipped", { value: true });
  const { snapshot, scene } = await bridge.capture();
  for (const key of ["aerial", "aerialType", "aerialCredit", "aerialDate", "aerialNativeSpacing",
    "aerialClipped", "aerialPartial", "imageryCoverage", "imageryContributions"])
    assert.equal(snapshot.grid[key], undefined, key);
  assert.equal(scene.image, undefined);
  assert.ok(snapshot.grid.samples);
  assert.equal(d.aerial, "blob:overview");
  assert.equal(d.imageryContributions.length, 2);
});
