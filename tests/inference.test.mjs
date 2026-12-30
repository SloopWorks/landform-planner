import assert from "node:assert/strict";
import test from "node:test";
import { infer, overview } from "../landscape/inference.ts";
import { samples } from "../landscape/inference-labels.ts";
import { emptyEdits, emptyEvidence, groundValue } from "../landscape/model.ts";
import { decodeStudy } from "../landscape/study.ts";
import { greenness } from "../landscape/spectral.ts";

const rect = (x, y, w, h) => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];
const signal = () => new AbortController().signal;
const photo = "data:image/png;base64,AA==";
const site = {
  boundary: rect(30, 20, 160, 120),
  dataset: { width: 240, height: 180, aerial: photo },
};
const turf = [45, 133, 66, 255],
  pond = [12, 70, 163, 255];
const colors = (x) => (x < 80 ? turf : pond);

function pixels(columns, rows, color) {
  const rgba = new Uint8ClampedArray(columns * rows * 4);
  for (let i = 0; i < columns * rows; i++) rgba.set(color(i % columns, Math.floor(i / columns)), i * 4);
  return rgba;
}

// Substitute only native decoding / canvas resampling. Exercise model fitting,
// application and the photo crop through the same public API as the UI.
function installPhoto(color = colors, naturalWidth = 240, naturalHeight = 180) {
  const seen = {};
  globalThis.Image = class {
    naturalWidth = naturalWidth;
    naturalHeight = naturalHeight;
    async decode() {
      seen.path = this.src;
    }
    removeAttribute() {}
  };
  globalThis.document = {
    createElement: (tag) => {
      assert.equal(tag, "canvas");
      return {
        getContext: () => ({
          drawImage(_image, ...args) {
            seen.crop = args;
            seen.smoothing = this.imageSmoothingEnabled;
          },
          getImageData(_x, _y, w, h) {
            return { data: pixels(w, h, color) };
          },
        }),
      };
    },
  };
  globalThis.location = { origin: "https://planner.test" };
  return seen;
}
function labels() {
  const edits = emptyEdits();
  edits.patches = [
    { kind: "grass", ring: rect(30, 20, 55, 120) },
    { kind: "water", ring: rect(135, 20, 55, 120) },
  ];
  return edits;
}

test("uses the aligned local crop and predicts unmarked pixels reproducibly without changing evidence", async () => {
  const seen = installPhoto();
  const data = emptyEvidence(),
    edits = labels();
  const saved = structuredClone({ data, edits });
  const out = await infer(site, data, edits, signal());
  assert.equal(seen.path, photo);
  assert.deepEqual(seen.crop, [30, 20, 160, 120, 0, 0, 160, 120]);
  assert.deepEqual({ data, edits }, saved);
  assert.deepEqual(out.trainedCodes, [30, 80]);
  assert.equal(groundValue(out.classes, 95, 60), 30);
  assert.equal(groundValue(out.classes, 119, 60), 80);
  assert.ok(out.trainingPixels <= 640);
  assert.ok(out.validation.samples >= 24);
  assert.equal(out.validation.matches, out.validation.samples);
  assert.equal(out.validation.abstained, 0);
  assert.match(out.summary, /held-out/);
  assert.ok(out.agreement.values.every((v) => v >= 0 && v <= 1));
  const live = { ...site, dataset: { ...site.dataset, aerial: "blob:https://planner.test/abc" } };
  assert.deepEqual(await infer(live, data, edits, signal()), out);
});

test("original NAIP gaps never train, predict or influence neighboring texture", async () => {
  const live = { ...site, dataset: { ...site.dataset, live: true, aerialType: "Aerial imagery" } };
  const edits = emptyEdits();
  edits.patches = [
    { kind: "grass", ring: rect(45, 55, 6, 6) },
    { kind: "water", ring: rect(142, 55, 6, 6) },
  ];
  const data = emptyEvidence();
  const fixture = (missing) => (x, y) =>
    y === 36 && (x === 16 || x === 17) ? missing[x - 16] : colors(x);
  const transparent = [0, 0, 0, 0];
  installPhoto(fixture([transparent, transparent]));
  const reference = await infer(live, data, edits, signal());
  assert.equal(reference.trainingPixels, 30);
  installPhoto(
    fixture([
      [0, 0, 0, 255],
      [244, 122, 211, 254],
    ]),
  );
  const result = await infer(live, data, edits, signal());
  assert.equal(result.trainingPixels, reference.trainingPixels);
  assert.deepEqual(result, reference);
  for (const x of [46, 47]) {
    assert.equal(groundValue(result.classes, x, 56), 0);
    assert.equal(groundValue(result.agreement, x, 56), null);
  }
});

test("resizing a NAIP overview takes color and coverage from the containing source cell", async () => {
  const live = { ...site, dataset: { ...site.dataset, live: true, aerialType: "Aerial imagery" } };
  // At half size, the output centers fall on source edges. The eastern
  // and southern samples own the edge, even when the browser rounds down.
  const seen = installPhoto((x, y) => (x === 17 ? [0, 0, 0, 255] : [x, y, 1, y === 19 ? 254 : 255]));
  const { frame, rgba } = await overview(live, signal(), undefined, 80);
  assert.equal(frame.columns, 80);
  assert.equal(frame.rows, 60);
  const at = (x, y) => [...rgba.subarray(4 * (y * 80 + x), 4 * (y * 80 + x + 1))];
  assert.deepEqual(at(8, 8), [0, 0, 0, 255]);
  assert.deepEqual(at(9, 9), [19, 19, 1, 254]);
  assert.deepEqual(at(79, 59), [159, 119, 1, 255]);
  assert.deepEqual(seen.crop, [30, 20, 160, 120, 0, 0, 160, 120]);
  assert.equal(seen.smoothing, false);
  const area = { left: 30.75, top: 20.25, width: 160, height: 120 };
  const shifted = await overview(live, signal(), area);
  assert.deepEqual(seen.crop, [30, 20, 161, 121, 0, 0, 161, 121]);
  assert.deepEqual([...shifted.rgba.subarray(0, 4)], [1, 0, 1, 255]);
  assert.deepEqual([...shifted.rgba.subarray(-4)], [160, 119, 1, 255]);
});

test("a native NAIP crop cannot allocate an oversized canvas", async () => {
  const live = { ...site, dataset: { ...site.dataset, live: true, aerialType: "Aerial imagery" } };
  const seen = installPhoto(colors, 2400, 1800);
  await assert.rejects(overview(live, signal()), /review limit/);
  assert.equal(seen.crop, undefined);
  live.dataset.aerialType = "Satellite imagery";
  await assert.rejects(overview(live, signal()), /review limit/);
  delete live.dataset.aerialType;
  await overview(live, signal());
  assert.deepEqual(seen.crop, [300, 200, 1600, 1200, 0, 0, 384, 288]);
});

test("a saved satellite image preserves exact alpha gaps, black pixels and its evidence limit", async () => {
  const saved = { ...site, dataset: { ...site.dataset, live: true, aerialType: "Satellite imagery" } };
  const seen = installPhoto((x) => x === 17 ? [14, 55, 93, 0] : x === 19 ? [0, 0, 0, 255] : colors(x));
  const crop = await overview(saved, signal(), { left: 30.25, top: 20.5, width: 160, height: 120 }, 80);
  assert.equal(seen.smoothing, false);
  assert.deepEqual(seen.crop, [30, 20, 161, 121, 0, 0, 161, 121]);
  assert.deepEqual([...crop.rgba.slice(32, 40)], [14, 55, 93, 0, 0, 0, 0, 255]);
  const out = await infer(saved, emptyEvidence(), labels(), signal());
  assert.equal(groundValue(out.classes, 47, 44), 0);
  assert.equal(groundValue(out.agreement, 47, 44), null);
  assert.match(out.summary, /Saved pixels only.*cloud mask is unavailable/);
});

test("missing image, concave mask, novel colors and ties never become a confident class", async () => {
  const area = {
    ...site,
    boundary: [
      [30, 20],
      [190, 20],
      [190, 140],
      [50, 140],
      [50, 90],
      [30, 90],
    ],
  };
  installPhoto((x, y) =>
    x === 10 ? [0, 0, 0, 0] : y === 30 && x > 56 && x < 100 ? [255, 0, 0, 255] : colors(x),
  );
  const out = await infer(area, emptyEvidence(), labels(), signal());
  for (const p of [
    [40, 40],
    [37, 103],
  ]) {
    assert.equal(groundValue(out.classes, ...p), 0);
    assert.equal(groundValue(out.agreement, ...p), null);
  }
  assert.equal(groundValue(out.classes, 96, 50), 0);
  installPhoto(() => turf);
  const flat = await infer(site, emptyEvidence(), labels(), signal());
  assert.ok(flat.classes.values.every((code) => code === 0));
});

test("WorldCover interiors, mapped polygons with holes, and user overrides give disjoint spatial samples", async () => {
  const data = emptyEvidence();
  const frame = { left: 30, top: 20, width: 160, height: 120, columns: 160, rows: 120 };
  data.cover.classes = {
    ...frame,
    columns: 32,
    rows: 24,
    values: Uint8Array.from({ length: 32 * 24 }, (_, i) => (i % 32 < 16 ? 10 : 40)),
  };
  data.cover.classes.values[11 * 32 + 11] = 80;
  data.cover.buildings = [{ rings: [rect(110, 25, 70, 95), rect(130, 42, 30, 30)] }];
  data.cover.water = [[rect(31, 40, 20, 35)]];
  data.cover.roads = [
    {
      points: [
        [30, 20],
        [190, 140],
      ],
    },
  ];
  const edits = emptyEdits();
  edits.patches.push({ kind: "grass", ring: rect(138, 80, 35, 35) });
  const { train, test: held } = await samples(
    frame,
    site.boundary,
    pixels(160, 120, colors),
    data,
    edits,
    signal(),
  );
  assert.deepEqual(
    train.map((g) => g.code),
    [10, 30, 40, 50, 80],
  );
  const training = train.flatMap((g) => g.pixels);
  assert.equal(new Set(training).size, training.length);
  for (const { code, pixels } of [...train, ...held])
    for (const i of pixels) {
      const x = 30.5 + (i % 160),
        y = 20.5 + Math.floor(i / 160);
      if (code === 80) assert.ok(x < 51 && y >= 40 && y < 75);
      if (code === 50) {
        assert.ok(x >= 110 && x < 180);
        assert.ok(!(x >= 130 && x < 160 && y >= 42 && y < 72));
        assert.ok(!(x >= 138 && x < 173 && y >= 80 && y < 115));
      }
      if (code === 30) assert.ok(x >= 138 && x < 173 && y >= 80 && y < 115);
      if (code === 10 || code === 40) assert.ok(Math.abs(x - 110) > 5);
    }
  assert.ok(held.length >= 2);
  for (const i of held.flatMap((g) => g.pixels))
    for (const j of training)
      assert.ok(
        Math.max(Math.abs((i % 160) - (j % 160)), Math.abs(Math.floor(i / 160) - Math.floor(j / 160))) > 6,
      );
});

test("Transou uses the embedded image and its actual local-foot frame, with bounded fitting", async () => {
  globalThis.window = globalThis;
  await import("../assets/transou-terrain.js");
  await import("../assets/transou-landscape.js");
  await import("../assets/aerial-textures.js");
  const data = decodeStudy(window.LandformStudyData);
  const dataset = window.LandformTransou;
  const seen = installPhoto(colors, 1500, 900);
  const out = await infer({ dataset, boundary: dataset.studyArea }, data, emptyEdits(), signal());
  assert.match(out.summary, /near infrared/);
  assert.equal(out.classes.columns, 384);
  assert.equal(out.classes.rows, 309);
  const index = greenness(data.photo);
  let withheld = 0;
  for (let i = 0; i < index.values.length; i++) {
    if (data.photo.rgbn[4 * i] !== 255) continue;
    const x = index.left + ((i % index.columns) + 0.5) * index.width / index.columns;
    const y = index.top + (Math.floor(i / index.columns) + 0.5) * index.height / index.rows;
    assert.equal(groundValue(index, x, y), null);
    assert.equal(out.classes.values[i], 0);
    assert.ok(Number.isNaN(out.agreement.values[i]));
    withheld++;
  }
  assert.equal(withheld, 84);
  assert.ok(out.validation.samples > 100);
  assert.ok(!seen.path);
  // Older RGB-only copies still use the registered image overview.
  await infer(
    { dataset, boundary: dataset.studyArea },
    { ...data, photo: undefined },
    emptyEdits(),
    signal(),
  );
  assert.equal(seen.path, window.LandformAerialTextures[dataset.aerial]);
  assert.deepEqual(
    seen.crop.map((v) => +v.toFixed(4)),
    [394.215, 180.3825, 753.75, 607.5, 0, 0, 384, 309],
  );
  assert.deepEqual(out.trainedCodes, [10, 30, 40, 50, 80]);
  assert.ok(out.trainingPixels <= 1600);
  assert.match(out.summary, /canopy height/);
});

test("rejects remote URLs, missing evidence and stale fits", async () => {
  const seen = installPhoto();
  for (const aerial of ["https://other.test/image.jpg", "blob:https://other.test/abc", undefined]) {
    await assert.rejects(
      infer({ ...site, dataset: { ...site.dataset, aerial } }, emptyEvidence(), labels(), signal()),
      /aerial image/,
    );
  }
  assert.equal(seen.path, undefined);
  await assert.rejects(infer(site, emptyEvidence(), emptyEdits(), signal()), /at least two/);
  const controller = new AbortController();
  const pending = infer(site, emptyEvidence(), labels(), controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await assert.rejects(infer(site, emptyEvidence(), labels(), controller.signal), { name: "AbortError" });
});

for (const stage of ["before decode", "during decode", "after decode"])
  test("a correction " + stage + " blocks inference even when the original URL is unchanged", async () => {
    const dataset = { ...site.dataset };
    const correct = () => Object.defineProperty(dataset, "aerialClipped", { value: true });
    const seen = installPhoto((x, y) => {
      if (!x && !y && stage === "after decode") correct();
      return colors(x);
    });
    if (stage === "before decode") correct();
    const pending = infer({ ...site, dataset }, emptyEvidence(), labels(), signal());
    if (stage === "during decode") correct();
    await assert.rejects(pending, /changed|registered/);
    if (stage === "before decode") assert.equal(seen.path, undefined);
    if (stage !== "after decode") assert.equal(seen.crop, undefined);
    assert.equal(dataset.aerial, photo);
  });

test("sparse labels skip comparisons and partial height coverage falls back to RGB and texture", async () => {
  installPhoto();
  const data = emptyEvidence();
  data.cover.canopy = {
    left: 30,
    top: 20,
    width: 160,
    height: 120,
    columns: 2,
    rows: 1,
    values: Float32Array.of(4, NaN),
  };
  const edits = emptyEdits();
  edits.patches = [
    { kind: "grass", ring: rect(45, 55, 6, 6) },
    { kind: "water", ring: rect(142, 55, 6, 6) },
    { kind: "avoid", ring: rect(63, 56, 15, 18) },
  ];
  const result = await infer(site, data, edits, signal());
  assert.deepEqual(result.trainedCodes, [30, 80]);
  assert.equal(result.trainingPixels, 32);
  assert.equal(result.validation, null);
  assert.doesNotMatch(result.summary, /canopy height/);
  assert.match(result.summary, /Too few separate areas/);
  assert.match(result.summary, /Few training pixels/);
});

test("the classifier can fit from WorldCover alone and flags contradictory comparison labels", async () => {
  // Deliberately swap the photo colors in the held-out blocks to simulate
  // disagreement between current imagery and historical land cover.
  installPhoto((x, y) => {
    const held = (Math.floor(x / 23) + 2 * Math.floor(y / 23)) % 5 === 0;
    return held ? colors(159 - x) : colors(x);
  });
  const data = emptyEvidence();
  data.cover.classes = {
    left: 30,
    top: 20,
    width: 160,
    height: 120,
    columns: 32,
    rows: 24,
    values: Uint8Array.from({ length: 32 * 24 }, (_, i) => (i % 32 < 16 ? 30 : 80)),
  };
  const result = await infer(site, data, emptyEdits(), signal());
  assert.deepEqual(result.trainedCodes, [30, 80]);
  const { samples, matches, abstained } = result.validation;
  assert.ok(matches < samples - abstained);
  assert.match(result.summary, /Low agreement/);
  assert.ok(result.summary.includes(matches + "/" + (samples - abstained) + " suggestions"));
  assert.ok(result.summary.includes(abstained + "/" + samples + " points"));
});
