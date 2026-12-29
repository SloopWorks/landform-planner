import assert from "node:assert/strict";
import test from "node:test";
import { inRing } from "../landscape/model.ts";
import { coverageAdvice } from "../landscape/capture-coverage.ts";
import { comparisonFlow, crop, studyTable, surveyLabel, verifiedCenter } from "../landscape/study-table.ts";
import { registerRunoff } from "../landscape/ar-flow.ts";
import { readView, batchSize, buildCapture, captureOrigin } from "../landscape/capture-bridge.ts";
const site = {
  name: "Pine loop",
  dataset: {
    localImport: true,
    width: 100,
    height: 100,
    extent: [100, 120, 130.48, 150.48],
    crs: "EPSG:26917",
    verticalDatum: "NAVD88",
    spacing: 1,
  },
  boundary: [
    [0, 0],
    [90, 0],
    [90, 40],
    [60, 40],
    [60, 98],
    [0, 98],
  ],
};
const sample = (x, y) => (x > 45 && x < 49 ? undefined : [x, y, 100]);
const frame = "EPSG:26917 NW 100 150.48 m EUS metres absolute up NAVD88";
const xyz = Buffer.alloc(36);
[1, 1, 0, -1, -1, 1, 0, 0, -1].forEach((x, i) => xyz.writeFloatLE(x, 4 * i));
const view = {
  demo: false,
  count: 3,
  dense: 0,
  span: 2,
  views: 5,
  total: 6,
  checks: 2,
  maximum: [0.1, 0.12],
  stations: [{ eye: [0, 1, 1], forward: [0, 0, -1] }],
  geometry: Buffer.concat([xyz, Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255])]).toString("base64"),
};
const exported = {
  format: "landform-study-view-1",
  frame,
  accuracy: 0.09,
  centerEUSm: [15.24, 30.48, 15.24],
  view,
};
const read = (input) => readView(new File([JSON.stringify(input)], "synthetic.json"));

test("the location envelope is optional and requires an exact datum, NW origin, axes and check limits", async () => {
  assert.equal(surveyLabel(site.dataset), frame);
  for (const verticalDatum of [
    "none ",
    "",
    undefined,
    "Unknown",
    "Not known",
    "Undetermined",
    "Unspecified",
    "n/a",
  ])
    assert.equal(surveyLabel({ ...site.dataset, verticalDatum }), undefined);
  assert.equal(surveyLabel({ ...site.dataset, extent: [0, 0, 1, 1] }), undefined);
  const local = await read(exported);
  assert.deepEqual(verifiedCenter(site, sample, local), [50, 50]);
  for (const item of [
    view,
    { ...exported, frame: frame + " shifted" },
    { ...exported, view: { ...view, demo: true } },
    { ...exported, centerEUSm: [0, 42, -1] },
    { ...exported, centerEUSm: [14.5, 30, 15] },
    { ...exported, centerEUSm: [15, 40, 15] },
  ]) {
    const v = await read(item);
    assert.throws(() => verifiedCenter(site, sample, v));
  }
  for (const delta of [
    { accuracy: 0 },
    { accuracy: 0.11 },
    { format: "unknown" },
    { centerEUSm: [0, 1] },
    { image: "no" },
    { view: { ...view, checks: 1 } },
  ])
    await assert.rejects(read({ ...exported, ...delta }));
  assert.throws(() => batchSize([{ name: "private.html", size: 3 }]));
  assert.throws(() => batchSize([{ name: "clip.mov", size: 384 * 1024 ** 2 }]));
  assert.equal(
    batchSize([
      { name: "clip.mov", size: 2 },
      { name: "ref.json", size: 23 },
    ]),
    25,
  );
});

test("tabletop clips to concave ground and leaves no-data out of samples, tint and private comparison", async () => {
  const box = { ...crop(site), columns: 45, rows: 49 };
  const visible = studyTable(site, sample, box);
  let count = 0;
  for (let y = 1; y <= 97; y += 2)
    for (let x = 1; x <= 89; x += 2) if (inRing([x, y], site.boundary) && sample(x, y)) count++;
  assert.equal(visible.count, count);
  const local = await read(exported);
  const bytes = local.model.bytes.slice();
  const table = studyTable(site, sample, crop(site, local), undefined, local);
  assert.ok(table.count <= 240000);
  // Point 2 overlies the elevation gap and has no place in a comparison.
  assert.deepEqual([...new Float32Array(table.bytes.buffer, 0, 6)], [1, 1, 0, 0, 0, -1]);
  assert.deepEqual([...table.bytes.slice(table.count * 12, table.count * 12 + 6)], [255, 0, 0, 0, 0, 255]);
  assert.deepEqual(local.model.bytes, bytes);
  assert.throws(() => studyTable(site, () => undefined, box), /terrain/);
  assert.equal(coverageAdvice(local.model).bins[4], 1);
  assert.equal(coverageAdvice(local.model).issues.length, 3);
});

test("a confirmed comparison preserves the recovered cameras and drapes only the study's cropped, directed reaches", async () => {
  const local = await read({ ...exported, centerEUSm: [15.24, 30.98, 15.24] });
  const box = crop(site, local);
  const visible = studyTable(site, sample, box, undefined, local);
  const hidden = studyTable(site, sample, box, undefined, local, false);
  assert.equal(visible.count - hidden.count, 2);
  assert.deepEqual(visible.frame, hidden.frame);
  assert.deepEqual(visible.stations, hidden.stations);
  assert.deepEqual(visible.stations, [{ eye: [0, 1.5, 1], forward: [0, 0, -1] }]);
  assert.deepEqual(local.model.stations, view.stations);
  const points = [
    [40, 50],
    [60, 50],
  ];
  const fragments = [
    {
      points: [
        [40, 50, 100],
        [45, 50, 100],
      ],
    },
    {
      points: [
        [49, 50, 100],
        [60, 50, 100],
      ],
    },
  ];
  registerRunoff({ points, width: 0.8, start: -20, acres: 1, partial: true }, fragments, "1 acre");
  const strips = comparisonFlow(visible.frame, fragments, sample);
  assert.deepEqual(comparisonFlow(hidden.frame, fragments, sample), strips);
  assert.equal(strips.length, 2 * 6 * 11);
  const near = (n, expected) => assert.ok(Math.abs(n - expected) < 1e-5, n + " vs " + expected);
  // The first span enters at the west edge and the second ends at the east edge.
  // Neither the capture nor the gap becomes a new source of elevation or phase.
  near(strips[0], -2.2);
  near(strips[1], 0);
  near(strips[3], box.left - 60);
  near(strips[4], -5 * 0.3048);
  near(strips[7], -15);
  near(strips[10], -1.8);
  near(strips[66], -0.3048);
  near(strips[69], -11);
  near(strips[70], 2.2);
  near(strips[73], box.left + box.width - 60);
  assert.equal(comparisonFlow(hidden.frame, fragments, () => undefined).length, 0);
  const cross = [
    {
      points: [
        [50, 35, 100],
        [50, 65, 100],
      ],
    },
  ];
  registerRunoff(
    {
      points: [
        [50, 35],
        [50, 65],
      ],
      start: -30,
      acres: 1,
      partial: false,
      width: 1,
    },
    cross,
    "1 acre",
  );
  const both = comparisonFlow(visible.frame, cross, sample);
  assert.equal(both.length, 6 * 11);
  near(both[2], -2.2);
  near(both[6], 2.2);
});

test("a 500-vertex outline samples each covered cell once and excludes unsupported corners before lookup", () => {
  const boundary = Array.from({ length: 500 }, (_, i) => [
    50 + 48 * Math.sin((i * Math.PI) / 250),
    50 + 48 * Math.cos((i * Math.PI) / 250),
  ]);
  const s = { ...site, boundary };
  let calls = 0;
  const table = studyTable(
    s,
    (x, y) => {
      calls++;
      return [x, y, 0];
    },
    crop(s),
  );
  assert.equal(calls, table.count);
  assert.ok(calls > 155000 && calls < 160000);
  assert.equal(table.bytes.length, calls * 15);
});

test("the lab handoff transfers once to the chosen window and disconnects on reload or cancellation", async (t) => {
  const sent = [];
  const popup = {
    closed: false,
    postMessage: (message, origin) => sent.push({ message, origin }),
  };
  const events = new EventTarget();
  events.open = () => popup;
  globalThis.window = events;
  globalThis.location = { origin: "http://127.0.0.1:8789" };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.location;
  });
  const reply = (type, source = popup, origin = captureOrigin) =>
    events.dispatchEvent(Object.assign(new Event("message"), { source, origin, data: { type, view } }));
  const ready = "landform-capture-ready";
  const files = [new File(["synthetic"], "batch.mp4")];
  const controller = new AbortController();
  const connect = () => buildCapture(files, controller.signal, () => {});
  const first = connect();
  reply(ready, {});
  reply(ready, popup, "https://example.org");
  reply("landform-view");
  assert.deepEqual(sent, []);
  reply(ready);
  assert.deepEqual(sent, [{ message: { type: "landform-batch", files }, origin: captureOrigin }]);
  reply(ready);
  await assert.rejects(first, /reset/);
  assert.equal(sent.at(-1).message.type, "landform-detach");
  const next = connect();
  reply(ready);
  controller.abort();
  await assert.rejects(next, { name: "AbortError" });
  reply(ready);
  assert.equal(sent.length, 4);
  assert.equal(sent.at(-1).message.type, "landform-detach");
});
