import assert from "node:assert/strict";
import test from "node:test";
import { mapReferences } from "../landscape/landmark-editor.ts";
import { markFields } from "../landscape/landmark-panel.ts";
import { surveyLabel } from "../landscape/property-frame.ts";

const site = {
  name: "Synthetic",
  dataset: {
    localImport: true,
    width: 100,
    height: 100,
    spacing: 1,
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
};
const current = {
  format: "landform-landmarks-1",
  sha256: "1".repeat(64),
  frame: surveyLabel(site.dataset),
  level: { kind: "horizontal", confirmed: false },
  marks: [],
};
const source = {
  ...current,
  sha256: "2".repeat(64),
  level: { kind: "up", direction: [0, 1, 0] },
  marks: [
    {
      id: "one",
      label: 'Corner "C" & gate',
      source: "Old survey",
      type: "corner",
      date: "2024-05-06",
      es: [3, 4],
      up: 0,
      role: "check",
      display: [1, 2, 3],
    },
    {
      id: "two",
      label: "Post",
      source: "Map",
      type: "post",
      date: null,
      es: [10, 11],
      role: "fit",
      pixels: [
        { station: 4, x: 20, y: 54 },
        { station: 8, x: 39, y: 40 },
      ],
    },
  ],
};

test("reuse carries map evidence only and preserves a check role, zero height and unknown dates", () => {
  const before = structuredClone(source);
  const picks = mapReferences(site, current, [source]);
  assert.deepEqual(picks, [
    {
      label: 'Corner "C" & gate',
      source: "Old survey",
      type: "corner",
      date: "2024-05-06",
      es: [3, 4],
      up: 0,
      role: "check",
    },
    { label: "Post", source: "Map", type: "post", date: null, es: [10, 11], role: "fit" },
  ]);
  picks[0].es[0] = 500;
  assert.deepEqual(source, before);
  assert.equal(current.level.confirmed, false);
  assert.equal(current.marks.length, 0);
});

test("exclude the same camera file, mismatched references, out-of-study positions and invalid inputs", () => {
  const other = { ...source, marks: [{ ...source.marks[0], es: [31, 10] }] };
  const broken = { ...source, marks: [{ ...source.marks[0], date: "2025-02-29" }] };
  assert.deepEqual(
    mapReferences(site, current, [
      { ...source, sha256: current.sha256 },
      { ...source, frame: "Another study" },
      other,
      broken,
    ]),
    [],
  );
  assert.deepEqual(mapReferences({ ...site, dataset: undefined }, current, [source]), []);
  assert.deepEqual(mapReferences(site, { ...current, frame: "Other" }, [source]), []);
});

test("used positions are hidden unless heights differ, exact repeats favor a held-out check", () => {
  const repeat = {
    ...source,
    sha256: "3".repeat(64),
    marks: [{ ...source.marks[0], id: "other", role: "fit" }],
  };
  for (const visits of [
    [repeat, source],
    [source, repeat],
  ]) {
    const picks = mapReferences(site, current, visits);
    assert.equal(picks.length, 2);
    assert.equal(picks[0].role, "check");
  }
  const editing = { ...current, marks: [{ ...source.marks[0], es: [3.0001, 4] }, source.marks[1]] };
  assert.deepEqual(mapReferences(site, editing, [source]), []);
  const elevated = { ...source, marks: [{ ...source.marks[0], up: 3 }] };
  assert.equal(mapReferences(site, editing, [elevated])[0].up, 3);
});

test("only empty new landmark forms get a picker with escaped names and numeric option keys", () => {
  const picks = mapReferences(site, current, [source]);
  const html = markFields(undefined, 1, picks);
  assert.match(html, /id="lm-reference"/);
  assert.match(html, /value="0">Corner &quot;C&quot; &amp; gate · Check only/);
  assert.match(html, /Old survey · 2024-05-06/);
  assert.match(html, /Map · Date unknown/);
  assert.doesNotMatch(html, /station|sha256|displayXYZ/);
  assert.doesNotMatch(markFields(source.marks[0], 1, picks), /lm-reference/);
  assert.doesNotMatch(markFields(undefined, 1, []), /lm-reference/);
});

test("renaming or omitting height cannot turn a reserved location into a suggested fit point", () => {
  const mark = source.marks[0];
  const alternate = {
    ...source,
    sha256: "4".repeat(64),
    marks: [
      { ...mark, id: "name", role: "fit", label: "Other facade", es: [3.0002, 4], source: "Other" },
      { ...mark, id: "no-z", role: "fit", up: undefined, date: null },
      { ...mark, id: "above", role: "fit", label: "Upper edge", up: 2 },
    ],
  };
  for (const visits of [
    [source, alternate],
    [alternate, source],
  ]) {
    const available = mapReferences(site, current, visits);
    assert.equal(available.length, 3);
    assert.equal(available.filter((p) => p.role === "check").length, 1);
    assert.deepEqual(
      available
        .filter((p) => p.role === "fit")
        .map((p) => p.label)
        .sort(),
      ["Post", "Upper edge"],
    );
  }
  const reused = { ...source.marks[1], id: "copy-check-" + crypto.randomUUID(), role: "check" };
  assert.match(markFields(reused, 1), /id="lm-role" disabled/);
  assert.doesNotMatch(markFields(mark, 1), /id="lm-role" disabled/);
});
