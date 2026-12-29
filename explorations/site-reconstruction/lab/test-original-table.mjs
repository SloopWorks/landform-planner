import assert from "node:assert/strict";
import test from "node:test";
import { surveyAxes } from "../../../shared/survey-axes.cjs";
import "./original-table.js";

// Provide the print buttons while loading the real projected-coordinate adapter.
globalThis.surveyAxes = surveyAxes;
globalThis.document = { getElementById: () => ({}) };
await import("./original-guide.js");
delete globalThis.document;
const { projected } = globalThis.OriginalGuide;
const { blank, read } = globalThis.OriginalTable;
const exportCSV = (s) => blank(s, projected(s.frame));
const preview = (s, csv) => read(new File([csv], "field.csv"), s, projected(s.frame));
const measure = (csv, xyz) => csv.replace(",,,,EPSG", "," + xyz + ",EPSG");

function sheet() {
  const frames = [0, 1, 2].map((station) => ({
    name: station + ".jpg",
    station,
    size: [640, 480],
    sha256: String(station).repeat(64),
  }));
  return {
    format: "landform-original-survey-1",
    frame: "EPSG:6597 NW 100 200 us-ft EUS metres absolute up NAVD88",
    sha256: "a".repeat(64),
    fingerprint: "b".repeat(64),
    index: 0,
    frames,
    accuracy: null,
    synthetic: null,
    confirmed: false,
    survey: { reference: "", date: null, independent: false },
    marks: ["F1", "F2", "F3", "F4", "F5", "C1", "C2"].map((id, i) => ({
      id,
      role: i < 5 ? "fit" : "check",
      label: "Test marker " + id,
      eus: [null, null, null],
      observations: Object.fromEntries(frames.map((f) => [f.name, [100 + i, 200 + f.station]])),
    })),
  };
}

test("returned rows follow IDs after sorting and adding new points, without modifying the draft", async () => {
  const s = sheet();
  const [header, ...rows] = (await exportCSV(s)).trim().split("\r\n");
  rows[0] = measure(rows[0], '110,180,"0"');
  rows[6] = measure(rows[6], "100,200,-.25");
  s.marks.push({ ...s.marks[1], id: "F6", observations: {} });
  const before = structuredClone(s);
  const result = await preview(s, [header, ...rows.reverse()].join("\n"));
  assert.equal(result.blanks, 5);
  assert.equal(result.additional, 1);
  assert.equal(result.additions.length, 2);
  const fit = result.additions.find((a) => a.m === s.marks[0]);
  const check = result.additions.find((a) => a.m === s.marks[6]);
  assert.deepEqual(fit.eus, [10 * (1200 / 3937), 0, 20 * (1200 / 3937)]);
  assert.deepEqual(check.eus, [0, -0.25, 0]);
  assert.deepEqual(s, before);
});

test("a blank table never sends earlier measurements and conflicts fail atomically", async () => {
  const s = sheet();
  s.frame = "EPSG:27700 NW 100 200 m EUS metres absolute up ODN";
  const empty = await exportCSV(s);
  s.marks[1].eus = [0, null, 12.5];
  s.marks[2].eus = [2, 34.75, 5];
  assert.equal(await exportCSV(s), empty);
  const csv = measure(measure(measure(empty, "101,199,3"), "100,187.5,4"), "102,195,34.75");
  const before = structuredClone(s);
  const result = await preview(s, csv);
  assert.equal(result.existing, 1);
  assert.deepEqual(
    result.additions.map((a) => a.eus),
    [
      [1, 3, 1],
      [0, 4, 12.5],
    ],
  );
  await assert.rejects(preview(s, csv.replace("34.75", "34.76")), /conflict/);
  await assert.rejects(preview(s, csv.replace("100,187", "101,187")), /conflict/);
  assert.deepEqual(s, before);
});

test("matching point names cannot transfer a table across scenes, roles, photos or frames", async () => {
  const csv = await exportCSV(sheet());
  for (const edit of [
    (s) => (s.sha256 = s.sha256.slice(0, 63) + "c"),
    (s) => (s.fingerprint = "c".repeat(64)),
    (s) => s.index++,
    (s) => (s.frames[1].sha256 = "d".repeat(64)),
    (s) => (s.frame = s.frame.replace("NW 100", "NW 101")),
    (s) => (s.marks[0].observations["2.jpg"][0] += 0.1),
    (s) => (s.marks[0].label += " moved"),
  ]) {
    const s = sheet();
    edit(s);
    await assert.rejects(preview(s, csv));
  }
  const [header, first, ...rest] = csv.trimEnd().split("\r\n");
  for (const changed of [
    [header, ...rest].join("\n"),
    [header, first, first, ...rest.slice(1)].join("\n"),
    csv.replace("Point F1", "Point X1"),
    csv.replace(",check,", ",fit,"),
    csv.replace("us-ft", "ft"),
    csv.replace("NAVD88", "EGM96"),
    csv.replace("EPSG:6597", "EPSG:6599"),
  ])
    await assert.rejects(preview(sheet(), changed));

  // Rewriting a custom point's role in both places cannot preserve the original link.
  const s = sheet();
  s.marks[0].id = "Post";
  const dispatched = await exportCSV(s);
  s.marks[0].role = "check";
  await assert.rejects(preview(s, dispatched.replace(",fit,", ",check,")));
});

test("spreadsheet formulas stay inert and UTF-8 features round-trip with punctuation", async () => {
  const s = sheet();
  s.marks[0].id = "=1+1";
  s.marks[0].label = '@Étage, "Ouest"';
  const csv = await exportCSV(s);
  assert.ok(csv.includes('Point =1+1,fit,"Feature · @Étage, ""Ouest"""'));
  assert.equal((await preview(s, measure(csv, "0,0,0"))).additions[0].m, s.marks[0]);
  await assert.rejects(preview(s, csv.replace('""Ouest', '"Ouest')), /quotes/);
  await assert.rejects(preview(s, Uint8Array.of(0xff, 0x80)), /UTF-8/);
  for (const size of [0, 65537]) await assert.rejects(preview(s, new Uint8Array(size)), /64 KiB/);
});

test("measurements require three bounded decimal values or three empty cells", async () => {
  const s = sheet();
  const csv = await exportCSV(s);
  for (const xyz of [
    "0,,0",
    "1,2, ",
    "1e3,2,3",
    "+2,3,4",
    "=2,3,4",
    "1,0x12,0",
    '"1,234",2,3',
    "1,234,2,3",
    "0,0,NaN",
    "0,0,1000001",
    "10000000,2,3",
    "0,0," + "0".repeat(33),
  ])
    await assert.rejects(preview(s, measure(csv, xyz)));
});
