import assert from "node:assert/strict";
import test from "node:test";
import { transform } from "../field-io.mjs";
import { emptyEdits, emptyEvidence } from "../landscape/model.ts";
import { defaults } from "../landscape/paint.ts";
import {
  base64,
  decodeStudy,
  encodeDrawingFiles,
  encodeStudy,
  prepareStudy,
  restoreProjection,
  validateImage,
} from "../landscape/offline-codec.ts";
import { MEDIA_MAX_FILE, MEDIA_MAX_TOTAL } from "../shared/mark-media.ts";
import { exceedsOfflineLimit } from "../landscape/offline-limits.ts";
import { gradeInfo } from "../landscape/grade.ts";
import { encodeGrid } from "../landscape/project-grid.ts";

test("offline application assets and aerial blobs have separate inclusive byte limits", () => {
  const mib = 1024 * 1024;
  for (const [path, limit] of [
    ["assets/vendor-field/landscape.js", 3 * mib],
    ["assets/vendor-field/field-io.js", 2 * mib],
    ["other/landscape.js", 2 * mib],
    ["blob:https://planner.test/image", 18 * mib],
  ]) {
    assert.equal(exceedsOfflineLimit(path, limit), false);
    assert.equal(exceedsOfflineLimit(path, limit + 1), true);
  }
});

const site = {
  name: "Watershed </script><script>alert('untrusted')</script>",
  boundary: [
    [0, 0],
    [160, 0],
    [160, 160],
    [0, 160],
  ],
};
const grid = { columns: 2, rows: 2, width: 160, height: 160, spacing: 80 };
const controls = {
  bearing: 109,
  spacing: 60,
  grade: -0.5,
  guideSpacing: 40,
  guideCount: 2,
  maxCandidates: 8,
};
function sample(dataset) {
  const data = emptyEvidence();
  data.cover.classes = {
    ...grid,
    left: 0,
    top: 0,
    values: Uint8Array.of(12, 10, 40, 80, 0, 99).subarray(1, 5),
  };
  data.lidar = { ...grid, left: 0, top: 0, values: Float32Array.of(NaN, 1 / 3, 0, -0) };
  data.points = Float32Array.of(10, 23.6, 0, 6);
  data.soils.notes.push("Checking <bare> & <covered> land");
  const edits = emptyEdits();
  edits.marks.push({ point: [10, 20], label: "</ScRipt><!--", date: "2026-12-19" });
  return {
    version: 1,
    site: dataset ? { ...site, dataset } : site,
    data,
    edits,
    maps: defaults(),
    probe: [0, 30],
    rain: 2,
    threshold: 0.25,
    settings: controls,
    baseLayers: { terrainSurface: "relief", aerial: false },
    bundled: !!dataset?.studyArea,
    metric: true,
    terrain: true,
    exaggeration: "2",
    interval: "10",
  };
}

test("the offline codec excludes project citations even without an active weather layer", () => {
  const state = sample();
  const gridmet = { route: "thredds-precipitation", period: "2025", retrieved: "2026-02-01", unit: "mm", total: 120, complete: 12 };
  state.site = { ...state.site, savedEvidence: { version: 1, gridmet } };
  const output = encodeStudy(state);
  assert.doesNotMatch(output, /savedEvidence|thredds-precipitation/);
  assert.equal(state.site.savedEvidence.gridmet, gridmet);
  const older = JSON.stringify({ ...JSON.parse(output), site: state.site });
  assert.equal(decodeStudy(older).site.savedEvidence, undefined);
});

test("interactive offline snapshot keeps typed DEM, class subarray, unknown cells, points, controls and HTML-like notes", () => {
  for (const dataset of [
    {
      ...grid,
      elevations: Int16Array.of(-32768, 0, 5, 10),
      studyArea: site.boundary,
      aerial: "data:image/jpeg;base64,/9j/2Q==",
    },
    { ...grid, elevations: Float32Array.of(1.75, -32768, 0, 107.2), localImport: true, crs: "EPSG:32631" },
    undefined,
  ]) {
    const state = sample(dataset);
    const encoded = encodeStudy(state);
    assert.ok(!encoded.includes("<"));
    assert.deepEqual(decodeStudy(encoded), state);
  }
});

test("offline studies preserve valid local grids outside the project and grade limits", async (t) => {
  globalThis.window = {};
  t.after(() => { delete globalThis.window; });
  await import("../dem-import.js");
  for (const [columns, rows, spacing] of [[2501, 80, 1], [600, 600, 0.04]]) {
    const d = window.LandformDEM.parse(
      `ncols ${columns} nrows ${rows} xllcorner 0 yllcorner 0 cellsize ${spacing}\n` +
        "-9999 " + "100 ".repeat(columns * rows - 1),
      { name: "Synthetic", horizontal: "ft", vertical: "ft", crs: "Local" },
    );
    const restored = decodeStudy(encodeStudy(sample(d))).site.dataset;
    assert.deepEqual(restored, d);
    assert.equal(gradeInfo(restored).available, false);
    assert.throws(() => encodeGrid(restored), /cannot be saved/);
  }
});

test("online zoom providers and projection functions are not serialized", () => {
  const state = sample({
    ...grid,
    live: true,
    elevations: new Float32Array(4),
    detailSource: { address: "https://example.invalid/" },
    toLocal: () => [0, 1],
  });
  const encoded = encodeStudy(state);
  assert.doesNotMatch(encoded, /example\.invalid|detailSource|toLocal/);
  assert.equal(decodeStudy(encoded).site.dataset.live, true);
});

test("multi-slice attachment encoding keeps bytes and padding intact", () => {
  for (const length of [24575, 24576, 24577]) {
    const bytes = Uint8Array.from({ length }, (_, i) => (i * 97) % 256);
    assert.equal(base64(bytes), Buffer.from(bytes).toString("base64"));
  }
});

test("offline drawings carry only their original opted-in image and video bytes", async () => {
  const state = sample();
  const image = Buffer.from("89504e470d0a1a0a0000000d4948445200", "hex");
  const video = Buffer.from("1a45dfa34282847765626d", "hex");
  const a = crypto.randomUUID(),
    b = crypto.randomUUID();
  const media = [
    { fileId: a, kind: "image", mime: "image/png", bytes: image.length },
    { fileId: b, kind: "video", mime: "video/webm", bytes: video.length },
    { kind: "link", url: "https://example.org" },
  ];
  const mark = { id: crypto.randomUUID(), label: "Check", points: [[10, 20, 5]], color: "#125633", media };
  state.drawings = { layers: [], annotations: [mark] };
  const files = {
    [a]: new File([image], "private-name.png", { type: "image/png" }),
    [b]: new Blob([video], { type: "video/webm" }),
  };
  state.drawingFiles = await encodeDrawingFiles(state.drawings, files);
  assert.deepEqual(state.drawingFiles, { [a]: image.toString("base64"), [b]: video.toString("base64") });
  const encoded = encodeStudy(state);
  assert.doesNotMatch(encoded, /private-name|</);
  assert.deepEqual(decodeStudy(encoded), state);
  assert.equal(await encodeDrawingFiles(), undefined);
  await assert.rejects(encodeDrawingFiles(undefined, files));
  await assert.rejects(encodeDrawingFiles(state.drawings, { ...files, [a]: files[b] }));
  await assert.rejects(
    encodeDrawingFiles(state.drawings, { ...files, [a]: new Blob([image], { type: "image/jpeg" }) }),
  );
  await assert.rejects(
    encodeDrawingFiles(state.drawings, { ...files, [a]: new Blob([image, image], { type: "image/png" }) }),
  );
  const parsed = JSON.parse(encoded);
  for (const bad of [
    undefined,
    {},
    { [a]: state.drawingFiles[a] },
    { ...state.drawingFiles, [crypto.randomUUID()]: state.drawingFiles[a] },
    { ...state.drawingFiles, [a]: Buffer.alloc(image.length).toString("base64") },
    { ...state.drawingFiles, [a]: state.drawingFiles[a].replace(/^./, "<") },
    { ...state.drawingFiles, [b]: state.drawingFiles[b].replace(/=$/, "A") },
  ]) {
    assert.throws(() => encodeStudy({ ...state, drawingFiles: bad }));
    assert.throws(() => decodeStudy(JSON.stringify({ ...parsed, drawingFiles: bad })), /offline study/);
  }
  assert.throws(() => decodeStudy(JSON.stringify({ ...parsed, drawings: undefined })), /offline study/);
  const oversized = {
    layers: [],
    annotations: [{ ...mark, media: [{ ...media[0], bytes: MEDIA_MAX_FILE + 1 }] }],
  };
  await assert.rejects(encodeDrawingFiles(oversized, { [a]: files[a] }), /Check the drawing attachments/);
  const total = {
    layers: [],
    annotations: Array.from({ length: Math.floor(MEDIA_MAX_TOTAL / MEDIA_MAX_FILE) + 1 }, () => ({
      ...mark,
      id: crypto.randomUUID(),
      media: [{ ...media[1], fileId: crypto.randomUUID(), bytes: MEDIA_MAX_FILE }],
    })),
  };
  const all = Object.fromEntries(total.annotations.map((m) => [m.media[0].fileId, files[b]]));
  await assert.rejects(encodeDrawingFiles(total, all), /Check the drawing attachments/);
});

test("restore geographic transforms for live UTM and polar sites without changing original projection identifiers", () => {
  for (const crs of ["EPSG:32617", "EPSG:32760", "EPSG:32661", "EPSG:32761"]) {
    const west = crs.endsWith("61") ? 2100000 : 500000;
    const north = crs.endsWith("61") ? 1900000 : 5000000;
    const span = grid.width * 0.3048;
    const state = sample({
      ...grid,
      live: true,
      crs,
      referenceFrame: [west, north - span, west + span, north],
      elevations: new Float32Array(4),
    });
    const restored = decodeStudy(encodeStudy(state)).site;
    restoreProjection(restored, transform);
    const mapper = transform(restored);
    const [lon, lat] = mapper.toGeo(22, 47);
    assert.ok(Math.abs(lon) <= 180 && Math.abs(lat) <= 90);
    assert.equal(lat > 0, crs.startsWith("EPSG:326"));
    const [x, y] = mapper.toLocal(lon, lat);
    assert.ok(Math.abs(x - 22) < 0.001 && Math.abs(y - 47) < 0.001);
    assert.equal(restored.dataset.crs, crs);
    assert.equal(restored.dataset.extent, undefined);
  }
});

test("reject unsafe image sources, unsupported schema versions, broken grid payloads and unknown projections", () => {
  for (const image of [
    "data:text/html;base64,AAAA",
    "data:image/svg+xml;base64,AAAA",
    'data:image/png;base64,A" onload=alert(1)',
    "https://untrusted.test/map.jpg",
    "blob:https://untrusted.test/image",
  ]) {
    assert.throws(() => validateImage(image));
    assert.throws(() => encodeStudy(sample({ ...grid, elevations: new Float32Array(4), aerial: image })));
  }
  const encoded = encodeStudy(sample({ ...grid, elevations: new Float32Array(4) }));
  for (const bad of [
    "",
    "{}",
    encoded.slice(0, -10),
    encoded.replace('"version":1', '"version":2'),
    encoded.replace('"columns":2', '"columns":5000'),
    encoded.replace('"$grid":"f32"', '"$grid":"__proto__"'),
  ]) {
    assert.throws(() => decodeStudy(bad), /offline study/);
  }
  assert.throws(() =>
    restoreProjection({ dataset: { live: true, crs: "EPSG:4326", referenceFrame: [1, 2, 3, 4] } }, transform),
  );
});

test("offline export freezes edits, view, numbers and grid before asynchronous media packaging", () => {
  const state = sample({ ...grid, elevations: Float32Array.of(1, 2, 3, 4), aerial: "blob:pending" });
  const finish = prepareStudy(state);
  state.site.dataset.elevations.fill(20);
  state.probe[0] = 25;
  state.edits.marks.length = 0;
  assert.throws(() => finish());
  assert.throws(() => finish("https://example.invalid"));
  const reopened = decodeStudy(finish("data:image/jpeg;base64,AAAA").join(""));
  assert.equal(reopened.edits.marks.length, 1);
  assert.equal(reopened.probe[0], 0);
  assert.equal(reopened.site.dataset.elevations[0], 1);
  assert.equal(reopened.site.dataset.aerial, "data:image/jpeg;base64,AAAA");
});
