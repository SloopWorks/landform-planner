import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gaussianFixture } from "./fixtures/gaussian.mjs";
import { propertyFrame } from "../landscape/property-frame.ts";
import {
  extendVisits,
  indexVisits,
  maxVisitBytes,
  maxVisitScenes,
  openVisit,
  updateVisit,
} from "../landscape/visit-index.ts";

const v = {
  site: {
    dataset: {
      width: 100,
      height: 100,
      spacing: 1,
      localImport: true,
      extent: [100, 120, 130.48, 150.48],
      crs: "EPSG:26917",
      verticalDatum: "NAVD88",
    },
    boundary: [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
    ],
  },
};
const frame = propertyFrame(v.site.dataset);
const signal = new AbortController().signal;
const index = (...files) => indexVisits(files, v, signal);
const json = (ext, data) => new File([JSON.stringify(data)], "unrelated." + ext);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, a + " != " + b);

function scene(id) {
  const bytes = gaussianFixture();
  bytes.writeFloatLE(id, 176); // distinct video times, same scene file name
  if (id === 2) [0, 0, 1, 0, -1, 0].forEach((n, i) => bytes.writeFloatLE(n, 124 + 4 * i)); // vertical view
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const file = new File([bytes], "orchard.LFGAUSS");
  const landmarks = {
    format: "landform-landmarks-1",
    sha256,
    frame: frame.label,
    level: { kind: "up", direction: [0, 1, 0] },
    marks: [
      [-2, -2],
      [2, -2],
      [2, 2],
      [-2, 2],
      [0, 0],
      [1, -1],
    ].map(([x, z], i) => ({
      id: "p" + i,
      label: "Corner " + i,
      type: "corner",
      source: "Synthetic",
      date: null,
      display: [x, 0, z],
      es: [12 + x * 2, 13 + z * 2],
      role: i < 4 ? "fit" : "check",
    })),
  };
  const placement = {
    format: "landform-gaussian-placement-1",
    sha256,
    frame: frame.label,
    accuracy: 0.05,
    checks: 2,
    maximum: [0.1, 0.03],
    originEUSm: [10, 30.48, 12],
    displayToEUS: [0, 0, 1, 0, 1, 0, -1, 0, 0],
    metresPerUnit: 2,
    hullESm: [
      [5, 7],
      [15, 7],
      [15, 17],
      [5, 17],
    ],
  };
  const dates = {
    format: "landform-camera-dates-1",
    sha256,
    cameras: [1, 0],
    sources: [
      { acquired: null, sha256: null },
      { acquired: "2021-01-02T19:01:00-07:00", sha256: null },
    ],
  };
  return { file, sha256, landmarks, placement, dates };
}
const a = scene(1),
  b = scene(2),
  c = scene(3);

test("mixed local batch pairs exact bytes, preserving file order, station indices and horizontal-only fits", async () => {
  const progress = [];
  const modelDates = json("lfdates", b.dates);
  const survey = json("lfplace", b.placement);
  const visits = await indexVisits(
    [modelDates, a.file, survey, b.file, c.file, json("lflandmarks", a.landmarks)],
    v,
    signal,
    (...args) => progress.push(args),
  );
  assert.deepEqual(progress, [
    [1, 3],
    [2, 3],
    [3, 3],
  ]);
  const [first, second, third] = visits;
  assert.deepEqual(
    visits.map((x) => x.sha256),
    [a.sha256, b.sha256, c.sha256],
  );
  assert.equal(first.file, a.file);
  assert.equal(first.label, "orchard");
  assert.equal(first.count, 4);
  assert.equal(first.start, 0);
  assert.equal(first.cameras.length, 2);
  assert.equal(first.dates, undefined);
  assert.equal(first.placement, undefined);
  assert.equal(first.fit.check.count, 2);
  assert.equal(first.fit.vertical, false);
  assert.ok(first.warnings.some((w) => w.includes("horizontal")));
  assert.equal(first.coverage.kind, "estimate");
  near(first.cameras[0].xy[0], 12 / 0.3048);
  near(first.cameras[0].xy[1], 19.4 / 0.3048);
  near(first.cameras[0].gaze[1], -1);
  assert.deepEqual(second.dates, b.dates);
  assert.equal(second.sourceBytes, b.file.size + modelDates.size + survey.size);
  assert.equal(second.coverage.kind, "survey");
  assert.equal(second.fit, undefined);
  assert.equal(second.landmarks, undefined);
  near(second.cameras[0].xy[0], 16.4 / 0.3048);
  near(second.cameras[0].xy[1], 12 / 0.3048);
  near(second.cameras[0].gaze[0], -1);
  assert.equal(second.cameras[1].gaze, undefined);
  assert.deepEqual(third.cameras, [{}, {}]);
  assert.equal(third.coverage, undefined);
  for (const entry of visits) {
    for (const key of ["accepted", "approved", "verified", "bytes", "gaussian", "model", "stations"])
      assert.ok(!(key in entry), key);
  }
});

test("wrong hashes, duplicate scene bytes, sidecar collisions, invalid camera dates and wrong frames fail the batch", async () => {
  await assert.rejects(index(a.file, json("lfdates", b.dates)), /matching/);
  await assert.rejects(index(a.file, b.file, json("lfplace", c.placement)), /matching/);
  await assert.rejects(index(a.file, new File([a.file], "renamed.lfgauss")), /distinct/);
  const dates = json("lfdates", a.dates);
  await assert.rejects(index(a.file, dates, dates), /one date/);
  await assert.rejects(index(a.file, json("lfdates", { ...a.dates, cameras: [0] })), /different/);
  const survey = json("lfplace", a.placement);
  const marks = json("lflandmarks", a.landmarks);
  await assert.rejects(index(a.file, survey, marks), /only one/);
  await assert.rejects(index(a.file, marks, marks), /only one/);
  await assert.rejects(index(a.file, survey, survey), /only one/);
  await assert.rejects(index(a.file, json("lfplace", { ...a.placement, maximum: [10, 10] })), /fit/);
  await assert.rejects(
    index(a.file, json("lfplace", { ...a.placement, frame: frame.label.replace("NAVD88", "EGM96") })),
    /reference/,
  );
  await assert.rejects(index(a.file, json("lflandmarks", { ...a.landmarks, frame: "other" })), /reference/);
  await assert.rejects(index(a.file, json("lfdates", { ...a.dates, sha256: "wrong" })), /digest/);
  await assert.rejects(index(a.file, new File(["{"], "bad.lfdates")), /readable/);
  await assert.rejects(index(new File(["bad"], "bad.lfgauss")), /intact/);
});

test("draft fits stay editable without coordinates, invalid observations cannot be used", async () => {
  const draft = { ...a.landmarks, marks: [] };
  const [visit] = await index(a.file, json("lflandmarks", draft));
  assert.ok(visit.warnings.length);
  assert.equal(visit.fit, undefined);
  assert.deepEqual(visit.cameras, [{}, {}]);
  assert.equal(visit.coverage, undefined);
  const model = await openVisit(visit, signal);
  const placed = updateVisit(visit, model, v, a.landmarks);
  assert.equal(placed.coverage.kind, "estimate");
  assert.equal(visit.coverage, undefined);
  const cleared = updateVisit(placed, model, v, undefined);
  assert.deepEqual(cleared.cameras, [{}, {}]);
  assert.equal(cleared.coverage, undefined);
  const mark = a.landmarks.marks[0];
  for (const invalid of [
    { ...mark, es: [-1, 0] },
    {
      ...mark,
      display: undefined,
      pixels: [
        { station: 0, x: 800, y: 0 },
        { station: 1, x: 0, y: 0 },
      ],
    },
    {
      ...mark,
      display: undefined,
      pixels: [
        { station: 2, x: 0, y: 0 },
        { station: 1, x: 0, y: 0 },
      ],
    },
  ])
    await assert.rejects(
      index(a.file, json("lflandmarks", { ...draft, marks: [invalid] })),
      /inside|outside/,
    );
});

test("opening rehashes the original model and edits cannot override an independent survey or another scene", async () => {
  const [first, second] = await index(a.file, b.file, json("lfplace", a.placement), json("lfdates", a.dates));
  await assert.rejects(openVisit({ ...first, file: b.file }, signal), /changed/);
  const model = await openVisit(first, signal);
  assert.throws(() => updateVisit(second, model, v, b.landmarks), /Reopen/);
  assert.throws(() => updateVisit(first, model, v, b.landmarks), /different/);
  const edited = updateVisit(first, model, v, a.landmarks);
  assert.ok(edited.fit);
  assert.equal(edited.placement, first.placement);
  assert.equal(edited.dates, first.dates);
  assert.equal(edited.coverage.kind, "survey");
  assert.deepEqual(edited.cameras, first.cameras);
  assert.equal(first.landmarks, undefined);
});

test("extension retains previous metadata, reads one model once and rejects duplicate or stale appends", async () => {
  const reads = [];
  let active = 0;
  class Observed extends File {
    async arrayBuffer() {
      reads.push(this.name);
      assert.equal(++active, 1);
      try {
        return await super.arrayBuffer();
      } finally {
        active--;
      }
    }
  }
  const original = await index(new Observed([a.file], "first.lfgauss"), json("lflandmarks", a.landmarks));
  const visits = await extendVisits(
    original,
    [new Observed([b.file], "next.lfgauss"), new Observed([c.file], "last.lfgauss")],
    v,
    signal,
  );
  assert.deepEqual(reads, ["first.lfgauss", "next.lfgauss", "last.lfgauss"]);
  assert.equal(visits.length, 3);
  assert.equal(original.length, 1);
  assert.equal(visits[0], original[0]);
  await assert.rejects(extendVisits(visits, [b.file], v, signal), /distinct/);
  await assert.rejects(extendVisits(original, [b.file, json("lfdates", a.dates)], v, signal), /matching/);
  await assert.rejects(
    extendVisits(original, [b.file], { site: { ...v.site, dataset: undefined } }, signal),
    /reference/,
  );
});

test("limits apply before decoding, including previous bytes, and cancellation stops pending or later reads", async () => {
  await assert.rejects(index(), /1 to 16/);
  await assert.rejects(index(...Array(maxVisitScenes + 1).fill(a.file)), /1 to 16/);
  const big = { name: "unused.lfgauss", size: 18_000_000 };
  await assert.rejects(index(...Array(15).fill(big)), /256 MiB/);
  const prior = await index(a.file);
  const nearlyFull = { ...big, size: Math.floor(maxVisitBytes / 15) };
  await assert.rejects(extendVisits(prior, Array(15).fill(nearlyFull), v, signal), /256 MiB/);
  await assert.rejects(extendVisits(prior, Array(16).fill(b.file), v, signal), /1 to 16/);
  for (const name of ["large.lflandmarks", "large.lfplace", "large.lfdates", "other.txt"])
    await assert.rejects(index(a.file, { name, size: 66_000 }), /types and sizes/);
  const cancelled = AbortSignal.abort();
  await assert.rejects(indexVisits([a.file], v, cancelled), { name: "AbortError" });
  const controller = new AbortController();
  const stopped = openVisit(
    { ...prior[0], file: { ...big, arrayBuffer: () => new Promise(() => {}) } },
    controller.signal,
  );
  controller.abort();
  await assert.rejects(stopped, { name: "AbortError" });
  const stopAfterOne = new AbortController();
  let n = 0;
  await assert.rejects(
    indexVisits([a.file, b.file], v, stopAfterOne.signal, () => {
      n++;
      stopAfterOne.abort();
    }),
    { name: "AbortError" },
  );
  assert.equal(n, 1);
});

test("unreferenced batches keep dates without inferring a position from another scene", async () => {
  const files = Array.from({ length: maxVisitScenes }, (_, i) => scene(i + 1).file);
  const view = { site: { ...v.site, dataset: undefined } };
  const visits = await indexVisits([...files, json("lfdates", a.dates)], view, signal);
  assert.equal(visits.length, maxVisitScenes);
  assert.deepEqual(visits[0].dates, a.dates);
  assert.equal(visits[1].dates, undefined);
  assert.ok(visits.every((s) => !s.coverage && s.cameras.every((c) => !c.xy && !c.gaze)));
  await assert.rejects(indexVisits([a.file, json("lfplace", a.placement)], view, signal), /referenced study/);
});

test("a stalled local file reaches the time limit and cannot start another read", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish;
  const stalled = {
    name: a.file.name,
    size: a.file.size,
    arrayBuffer: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  };
  let reads = 0;
  const next = {
    name: b.file.name,
    size: b.file.size,
    arrayBuffer: () => {
      reads++;
      return b.file.arrayBuffer();
    },
  };
  const pending = indexVisits([stalled, next], v, signal);
  await Promise.resolve();
  t.mock.timers.tick(120_001);
  await assert.rejects(pending, { name: "TimeoutError" });
  finish(await a.file.arrayBuffer());
  await Promise.resolve();
  assert.equal(reads, 0);
});

test("photo anchors bind to scene bytes before map control and coexist with dates and one alignment", async () => {
  const base = gaussianFixture();
  const buffer = Buffer.concat([base.subarray(0, 180), base.subarray(100, 180), base.subarray(180)]);
  buffer.writeUInt32LE(3, 12);
  buffer.writeFloatLE(1.3, 180);
  const file = new File([buffer], "sample.lfgauss");
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const anchors = {
    format: "landform-photo-anchors-1",
    sha256,
    fingerprint: "a".repeat(64),
    marks: [
      {
        id: "F1",
        label: "Porch corner",
        role: "fit",
        display: [0.2, 0, 0],
        stations: [0, 1, 2],
        critical: [0, 1, 2],
        maxPx: 1,
      },
    ],
  };
  const points = json("lfanchors", anchors);
  const [single] = await indexVisits([file, points], { site: {} }, signal);
  assert.deepEqual(single.anchors, anchors);
  assert.equal(single.placement, undefined);
  assert.equal(single.coverage, undefined);
  assert.ok(single.cameras.every((c) => !c.xy));
  const dates = json("lfdates", { ...a.dates, sha256, cameras: [0, 1, 1] });
  const references = json("lflandmarks", { ...a.landmarks, sha256 });
  const [first, second] = await index(a.file, points, dates, file, references);
  assert.equal(first.anchors, undefined);
  assert.deepEqual(second.anchors, anchors);
  assert.equal(second.sourceBytes, file.size + points.size + dates.size + references.size);
  assert.ok(second.fit && second.dates && !second.placement);
  const conflict = {
    ...a.landmarks,
    sha256,
    marks: [
      {
        ...a.landmarks.marks[0],
        id: "photo-cc9a6c8d-2222-4222-8111-dd4442536789",
        display: [0.2, 0, 0],
        role: "check",
      },
    ],
  };
  await assert.rejects(index(file, points, json("lflandmarks", conflict)), /disagree/);
  await assert.rejects(index(file, points, points), /one photo anchor/);
  await assert.rejects(index(file, json("lfanchors", { ...anchors, confirmed: true })), /photo anchors/);
  await assert.rejects(index(a.file, points));
  await assert.rejects(index(file, { name: "bad.lfanchors", size: 65537 }), /file types/);
});
