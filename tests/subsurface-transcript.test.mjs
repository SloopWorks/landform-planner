import test from "node:test";
import assert from "node:assert/strict";
import { transcriptPanel, transcriptClick, transcriptImport } from "../landscape/subsurface-transcript.ts";
import { importLogs, exportLogs, mergeLogs, recordsPanel } from "../landscape/subsurface-records.ts";

const view = () => ({
  probe: [10.123456789, 11.987654321],
  site: {
    name: "Private-study-82",
    boundary: [
      [0, 0],
      [20, 0],
      [20, 20],
      [0, 20],
    ],
  },
  data: {},
  sub: { logs: [] },
});

const file = (value) => new File([JSON.stringify(value)], "draft.json");
const first = {
  from: 0,
  to: 1.5,
  material: "Clay",
  page: 4,
  evidence: "0–1.5 Clay",
  contact: null,
  water: null,
};
const second = {
  from: 1.5,
  to: 3,
  material: "Weathered rock",
  page: 4,
  evidence: "1.5 - 3 Weathered rock, water 2.5 ft",
  contact: "weathered",
  water: 2.5,
};
function job(v) {
  let task;
  transcriptClick("ss-ai-job", {}, v, (name, raw) => {
    assert.match(name, /^landform-log-[a-f0-9]{8}\.json$/);
    task = JSON.parse(raw);
  });
  return task;
}
function start(v) {
  return {
    version: 1,
    kind: "landform-field-draft",
    jobId: job(v).jobId,
    source: "Boring A",
    observed: "2020-03-12",
    unit: "ft",
    intervals: [first, second],
    omissions: null,
  };
}
const preview = (v) => transcriptPanel(v).match(/data-ss-preview="([a-f0-9]{32})"/)?.[1];
function accept(v, rows = [0, 1], confirmed = true, id = preview(v)) {
  const panel = {
    querySelector: (key) => ({
      checked: key === "[data-ss-confirm]" ? confirmed : rows.includes(Number(key.match(/\d+/)[0])),
    }),
  };
  const root = { querySelector: (key) => (key === '[data-ss-preview="' + id + '"]' ? panel : null) };
  return transcriptClick("ss-ai-accept", root, v);
}

test("the job exports instructions, a strict schema and a fresh ID without study details", () => {
  const v = view();
  v.sub.logs = [{ source: "Private-boring-57" }];
  assert.match(transcriptPanel(v), /Download transcription job/);
  const task = job(v);
  assert.match(task.jobId, /^[a-f0-9]{32}$/);
  assert.equal(task.responseSchema.additionalProperties, false);
  assert.equal(task.responseSchema.properties.intervals.maxItems, 40);
  assert.equal(task.responseSchema.properties.intervals.items.additionalProperties, false);
  assert.doesNotMatch(JSON.stringify(task), /Private-|10\.123456789|11\.987654321/);
  assert.match(transcriptPanel(v), /--oss --local-provider ollama/);
  assert.equal(job(v).jobId, task.jobId);
  transcriptClick("ss-ai-clear", {}, v);
  assert.notEqual(job(v).jobId, task.jobId);
  const outside = { ...view(), probe: [45, 65] };
  assert.throws(() => job(outside), /inside the study/);
});

test("only checked intervals become reviewed observations, with evidence retained on export and restore", async () => {
  const v = view();
  assert.throws(() => accept(v), /Start a job/);
  const draft = start(v);
  const original = JSON.stringify(v);
  assert.throws(() => accept(v), /Import and review/);
  await transcriptImport(file(draft), v);
  assert.equal(JSON.stringify(v), original);
  const html = transcriptPanel(v);
  assert.match(html, /AI draft · 2 intervals/);
  assert.match(html, /Water at 76.2 cm/);
  assert.match(html, /p\. 4 · 1\.5–3 ft/);
  assert.doesNotMatch(html, /<input[^>]* checked/);
  assert.throws(() => accept(v, [0], false), /Check the location/);
  assert.throws(() => accept(v, []), /Select the observed/);
  assert.throws(() => accept(v, [0], true, "stale"), /Check the location/);
  const accepted = accept(v, [1]);
  assert.equal(v.sub.logs.length, 0);
  assert.equal(accepted.length, 1);
  assert.deepEqual(accepted[0], {
    xy: v.probe,
    source: draft.source,
    date: draft.observed,
    topCm: 45.72,
    bottomCm: 91.44,
    material: second.material,
    waterCm: 76.2,
    contact: "weathered",
    review: { kind: "ai-reviewed", evidence: second.evidence, page: 4 },
  });
  assert.notEqual(accepted[0].xy, v.probe);
  assert.throws(() => accept(v), /Start a job/);
  const raw = exportLogs(accepted, null, "local");
  v.sub.logs = mergeLogs([], importLogs(raw, null, "local"), v.site.boundary);
  assert.deepEqual(v.sub.logs, accepted);
  assert.match(recordsPanel(v, true), /Reviewed AI draft · p\. 4/);
});

test("only sorted observed intervals are added, preserving real gaps and unit conversion", async () => {
  for (const [unit, scale] of Object.entries({ cm: 1, m: 100, ft: 30.48, in: 2.54 })) {
    const v = view();
    const last = { ...first, from: 4, to: 5, evidence: "4–5 Clay" };
    await transcriptImport(file({ ...start(v), unit, intervals: [first, last] }), v);
    const accepted = accept(v);
    assert.equal(accepted.length, 2);
    assert.equal(accepted[0].waterCm, null);
    assert.equal(accepted[0].contact, undefined);
    assert.equal(accepted[1].topCm, scale * 4);
    assert.equal(accepted[1].bottomCm, scale * 5);
  }
});

test("probe movement, study replacement or another job ID cannot redirect an import", async () => {
  const v = view();
  const draft = start(v);
  const xy = [...v.probe];
  const foreign = start(view());
  await assert.rejects(transcriptImport(file(foreign), v), /different job/);
  v.probe[0]++;
  assert.throws(() => job(v), /previous job/);
  await assert.rejects(transcriptImport(file(draft), v), /original probe/);
  v.probe = xy;
  await transcriptImport(file(draft), v);
  const id = preview(v);
  const moved = { ...v, probe: [6, 9] };
  const other = { ...v, site: { ...v.site } };
  for (const here of [moved, other]) {
    assert.doesNotMatch(transcriptPanel(here), /Boring A/);
    assert.throws(() => accept(here, [0], true, id), /original probe/);
  }
  transcriptClick("ss-ai-clear", {}, moved);
  assert.equal(preview(v), undefined);
  assert.equal(v.sub.logs.length, 0);
});

test("a replaced or discarded draft cannot be applied by a stale preview or pending file read", async () => {
  const v = view();
  const draft = start(v);
  await transcriptImport(file(draft), v);
  const id = preview(v);
  await assert.rejects(transcriptImport(file(draft), v), /current draft/);
  transcriptClick("ss-ai-replace", {}, v);
  assert.equal(preview(v), undefined);
  await transcriptImport(file(draft), v);
  assert.notEqual(preview(v), id);
  assert.throws(() => accept(v, [0], true, id), /Check the location/);
  transcriptClick("ss-ai-replace", {}, v);
  let complete;
  const pending = transcriptImport(
    {
      size: 2,
      text: () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    },
    v,
  );
  transcriptClick("ss-ai-clear", {}, v);
  complete(JSON.stringify(draft));
  await assert.rejects(pending, /changed/);
  assert.equal(preview(v), undefined);
  assert.equal(v.sub.logs.length, 0);
});

test("the approval checks the latest logs, rejecting duplicates and conflicting batches", async () => {
  const v = view();
  await transcriptImport(file(start(v)), v);
  const alreadySaved = accept(v, [1]);
  await transcriptImport(file(start(v)), v);
  v.sub.logs = alreadySaved;
  assert.throws(() => accept(v, [1]), /already been saved/);
  transcriptClick("ss-ai-replace", {}, v);
  const changed = { ...second, page: 5 };
  await transcriptImport(file({ ...start(v), intervals: [first, changed] }), v);
  assert.throws(() => accept(v), /Overlapping intervals/);
  assert.equal(v.sub.logs.length, 1);
  assert.equal(v.sub.logs[0].review.page, 4);
});

test("malformed, ambiguous, out-of-range and contradictory drafts are refused before preview", async () => {
  const v = view();
  const draft = start(v);
  for (const raw of ["", "not JSON", "x".repeat(65_537)]) {
    await assert.rejects(transcriptImport(new File([raw], "draft.json"), v));
  }
  for (const change of [
    { version: 2 },
    { xy: [5, 5] },
    { source: null },
    { source: " " },
    { source: "A\u202eB" },
    { observed: "2024-02-30" },
    { observed: "2999-06-12" },
    { observed: null },
    { unit: null },
    { unit: "mm" },
    { intervals: [] },
    { intervals: Array(41).fill(first) },
    { intervals: [second, first] },
    { intervals: [first, first] },
    { intervals: [first, { ...second, from: 1, evidence: "1–3 Weathered rock, water 2.5" }] },
    ...[
      { page: 0 },
      { page: 1.5 },
      { xy: [6, 7] },
      { from: -1 },
      { from: "0" },
      { to: 0 },
      { to: 350 },
      { evidence: "Only Clay" },
      { evidence: "1.5 to 0 Clay" },
      { evidence: "0–1.5 Clayey" },
      { evidence: "0–1.5 Clay" + "x".repeat(180) },
      { evidence: "0–1.5 Gravel" },
      { contact: "hard" },
      { contact: "inferred" },
      { material: "Hard rock fragments", contact: "hard", evidence: "0–1.5 Hard rock fragments" },
      { material: "Weathered rock", contact: "weathered", evidence: "0–1.5 Possible weathered rock" },
      { water: 1.5 },
      { water: 1.5, evidence: "0–1.5 Clay, no water" },
      { water: 1.5, evidence: "0–1.5 Clay, water 1.5 m" },
      { water: 1.5, evidence: "0–1.5 Clay, water 3 ft" },
      { water: 1.5, evidence: "0–1.5 Clay, water strike 1.5 ft" },
    ].map((diff) => ({ intervals: [{ ...first, ...diff }] })),
  ]) {
    await assert.rejects(transcriptImport(file({ ...draft, ...change }), v), JSON.stringify(change));
    assert.equal(preview(v), undefined);
  }
  assert.equal(v.sub.logs.length, 0);
});

test("source, material, excerpt and notes are treated as plain text", async () => {
  const v = view();
  const material = "Clay <i>gray</i> (A)";
  const draft = {
    ...start(v),
    source: "<img src=x>",
    omissions: "<script>test</script>",
    intervals: [{ ...first, material, evidence: "0–1.5 " + material }],
  };
  await transcriptImport(file(draft), v);
  const html = transcriptPanel(v);
  assert.doesNotMatch(html, /<(?:img|script|i)\b/);
  assert.match(html, /&lt;img/);
  assert.match(html, /&lt;script/);
  assert.match(html, /Clay &lt;i&gt;gray/);
  v.sub.logs = accept(v);
  assert.doesNotMatch(recordsPanel(v, true), /<(?:img|script|i)\b/);
});
