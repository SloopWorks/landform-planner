import assert from "node:assert/strict";
import test from "node:test";
import { parseGaussian } from "../shared/gaussian.ts";
import { matchedPhotoIndex, photoStation } from "../landscape/landmark-editor.ts";
import { projectPixel } from "../landscape/landmark-fit.ts";
import { markFields, photoPoint } from "../landscape/landmark-panel.ts";
import { gaussianFixture } from "./fixtures/gaussian.mjs";
import { parsePhotoAnchors, maxPhotoAnchorBytes } from "../shared/photo-anchors.ts";
import { projectAnchor, tableCenter } from "../landscape/photo-review.ts";

const model = parseGaussian(Uint8Array.from(gaussianFixture()).buffer);
model.stations.push({ ...model.stations[0], eye: [0.8, 0, 3.2] }, model.stations[0]);
const point = {
  id: "C1",
  label: 'Beam "A" & joist',
  role: "check",
  display: [0, 0, 0.3],
  stations: [0, 1, 2],
  critical: [1],
  maxPx: 0.3,
};
const draft = { marks: [] };

test("photo matching starts on an observed, visible camera without modifying the draft", () => {
  assert.equal(photoStation(point, draft, model, 1), 1);
  assert.equal(photoStation(point, draft, model, 3), 0);
  assert.equal(photoStation({ ...point, display: [2.2, 0, 0.3] }, draft, model, 0), 1);
  assert.throws(() => photoStation({ ...point, display: [0, 0, 4] }, draft, model, 0), /outside/);
  assert.deepEqual(draft.marks, []);
});

test("matching a photo cannot count the same display point or triangulation twice", () => {
  const pixels = point.stations.map((station) => ({
    station,
    ...projectPixel(model, station, point.display),
  }));
  for (const duplicate of [{ display: [...point.display] }, { pixels }])
    assert.throws(() => photoStation(point, { marks: [duplicate] }, model, 1), /already matched/);
  assert.throws(() => photoStation(point, { marks: Array(32).fill({}) }, model, 1), /limit is 32/);
});

test("new photo associations keep the role, escape labels and leave position, date and source blank", () => {
  const form = markFields(undefined, 1, [], point);
  assert.match(form, /Beam &quot;A&quot; &amp; joist/);
  assert.match(form, /id="lm-role" disabled/);
  assert.match(form, /value="check" selected/);
  assert.match(form, /id="lm-source"[^>]*value=""/);
  assert.match(form, /id="lm-up" value=""/);
  assert.match(form, /id="lm-date"[^>]*value=""/);
  assert.doesNotMatch(form, /id="lm-(east|south)"[^>]*value=/);
  assert.match(markFields(undefined, 1, [], { ...point, label: "" }), /value="C1"/);
  assert.doesNotMatch(markFields(undefined, 1, [], { ...point, role: "fit" }), /value="check" selected/);
});

test("reopening a matched photo keeps the role lock and leaves older observations editable", () => {
  const mark = { id: "photo-" + crypto.randomUUID(), display: point.display, role: point.role };
  assert.ok(photoPoint(mark));
  assert.match(markFields(mark, 1), /id="lm-role" disabled/);
  for (const legacy of [
    { ...mark, id: "photo-1" },
    { ...mark, display: undefined },
  ]) {
    assert.equal(photoPoint(legacy), false);
    assert.doesNotMatch(markFields(legacy, 1), /id="lm-role" disabled/);
  }
});

test("only one exact saved position and role can recover photo guidance from the selected packet", () => {
  const saved = {
    id: "photo-" + crypto.randomUUID(),
    role: point.role,
    display: [...point.display],
    label: "Renamed by user",
    source: "Fictional map",
  };
  const other = { ...saved, id: "photo-" + crypto.randomUUID(), display: [1, 0, 0] };
  const marks = [other, saved];
  const before = structuredClone(marks);
  assert.equal(matchedPhotoIndex(point, marks, [point]), 1);
  assert.equal(matchedPhotoIndex(point, marks), -1);
  assert.equal(matchedPhotoIndex(point, marks, [structuredClone(point)]), -1);
  assert.equal(matchedPhotoIndex(point, marks, [point, { ...point, id: "C2" }]), -1);
  assert.equal(matchedPhotoIndex(point, [...marks, { ...saved, id: "old" }], [point]), -1);
  for (const change of [
    { id: point.id },
    { role: "fit" },
    { display: [0, 0, 0.3 + 1e-12] },
    { display: undefined },
  ]) {
    assert.equal(matchedPhotoIndex(point, [{ ...saved, ...change }], [point]), -1);
  }
  assert.deepEqual(marks, before);
});

const bundle = {
  format: "landform-photo-anchors-1",
  sha256: "b".repeat(64),
  fingerprint: "c".repeat(64),
  marks: [point],
};
const parse = (obj) => parsePhotoAnchors(JSON.stringify(obj), bundle.sha256, 4);
test("private anchors forbid hidden authority, invalid scene or camera identities and duplicate notes", () => {
  assert.deepEqual(parse(bundle), bundle);
  for (const bad of [
    { sha256: "e".repeat(64) },
    { fingerprint: "" },
    { placement: true },
    { frame: "EPSG:26917" },
    { marks: [] },
    { marks: [point, point] },
    { marks: Array.from({ length: 33 }, (_, i) => ({ ...point, id: "T" + i })) },
  ])
    assert.throws(() => parse({ ...bundle, ...bad }));
  for (const bad of [
    { stations: [0, 1] },
    { stations: [0, 1, 1] },
    { stations: [0, 2, 1] },
    { stations: [0, 1, 4] },
    { critical: [1, 1] },
    { critical: [3] },
    { maxPx: 3.0001 },
    { role: "ground" },
    { display: [0, 0, 1e9] },
    { label: "<img>" },
    { id: " " },
    { es: [0, 0] },
    { up: 1 },
    { confirmed: true },
    { source: "data:" },
  ])
    assert.throws(() => parse({ ...bundle, marks: [{ ...point, ...bad }] }));
  assert.throws(() =>
    parsePhotoAnchors(" ".repeat(maxPhotoAnchorBytes) + JSON.stringify(bundle), bundle.sha256, 4),
  );
});

test("the tabletop frame includes compact off-center points without moving any observation", () => {
  const marks = [
    [2, 3, -1],
    [6, 1, -3],
  ].map((display) => ({ ...point, display }));
  const original = structuredClone(marks);
  assert.deepEqual(tableCenter(marks), [4, 2, -2]);
  assert.deepEqual(marks, original);
  assert.deepEqual(tableCenter([point]), [0, 0, 0]);
  assert.deepEqual(tableCenter([...marks, { ...point, display: [150, 0, 0] }]), [0, 0, 0]);
  const clip = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  assert.deepEqual(projectAnchor(clip, [0.5, -0.25, 0]), { x: 0.75, y: 0.625 });
  for (const off of [
    [-2, 0, 0],
    [0, 1.1, 0],
    [0, 0, -2],
    [0, 0, 3],
  ])
    assert.equal(projectAnchor(clip, off), undefined);
  clip[15] = -1;
  assert.equal(projectAnchor(clip, [0, 0, 0]), undefined);
});
