import assert from "node:assert/strict";
import test from "node:test";
import { landmarks, maxLandmarkBytes } from "../shared/landmarks.ts";
import { reviewPanel } from "../landscape/landmark-panel.ts";
import {
  validateLandmarks,
  fitLandmarks,
  projectPixel,
  triangulate,
  landmarkSurvey,
  landmarkDisplay,
} from "../landscape/landmark-fit.ts";

// A known, proper rotation tilts every display axis. World is east, up, south.
const rotation = [0.36, -0.8, -0.48, 0.48, 0.6, -0.64, 0.8, 0, 0.6];
const origin = [60, 120, 40],
  k = 2.5;
function displayAt([e, u, s]) {
  e -= origin[0];
  u -= origin[1];
  s -= origin[2];
  return [
    (0.36 * e + 0.48 * u + 0.8 * s) / k,
    (-0.8 * e + 0.6 * u) / k,
    (-0.48 * e - 0.64 * u + 0.6 * s) / k,
  ];
}
const points = [
  [50, 117, 36],
  [64, 121, 49],
  [53, 121, 46],
  [67, 115, 33],
  [52, 119, 44],
  [59, 124, 32],
  [55, 118, 35],
  [61, 121, 44],
];
const pair = ([east, up, south], i) => ({
  id: "p" + i,
  label: "Corner " + i,
  role: i < 6 ? "fit" : "check",
  type: "corner",
  source: "Fictional study",
  date: ["2022", "2023-05", "2024-02-29", null][i % 4],
  display: displayAt([east, up, south]),
  es: [east, south],
  up,
});
function scene() {
  return {
    format: "landform-landmarks-1",
    sha256: "cd".repeat(32),
    frame: "Synthetic local reference",
    level: { kind: "heights" },
    marks: points.map(pair),
  };
}
const near = (actual, expected, tol = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= tol, actual + " vs " + expected);
const close = (actual, expected, tol = 1e-9) => {
  assert.equal(actual.length, expected.length);
  expected.forEach((n, i) => near(actual[i], n, tol));
};

test("private drafts bind to exact bytes and study frame while preserving source date precision", () => {
  const d = scene(),
    read = (raw) => validateLandmarks(raw, d.sha256, d.frame);
  assert.deepEqual(read(JSON.stringify(d)), d);
  assert.equal(read({ ...d, marks: [] }).marks.length, 0);
  assert.throws(() => read(" ".repeat(maxLandmarkBytes + 1)), /64 KiB/);
  assert.throws(() => read("{"), /readable/);
  assert.throws(() => read({ ...d, sha256: "bc".repeat(32) }), /different Gaussian/);
  assert.throws(() => read({ ...d, frame: d.frame + " " }), /different study/);
  for (const delta of [
    { format: "landform-landmarks-2" },
    { sha256: d.sha256.toUpperCase() },
    { sha256: d.sha256.slice(1) },
    { level: { kind: "horizontal", confirmed: "yes" } },
    { level: { kind: "up", direction: [0, 0, 0] } },
    { marks: [...d.marks, d.marks[0]] },
    { marks: Array.from({ length: 33 }, (_, i) => pair(points[0], i)) },
    { distance: { a: "p0", b: "p0", metres: 1 } },
    { distance: { a: "p0", b: "p6", metres: 1 } },
    { distance: { a: "p0", b: "missing", metres: 1 } },
    { distance: { a: "p0", b: "p1", metres: -1 } },
    { accepted: true },
    { surveyPlacement: {} },
  ])
    assert.throws(() => read({ ...d, ...delta }), /format/);
  for (const change of [
    { id: "bad key" },
    { role: "view" },
    { type: "line" },
    { privateUrl: "bad" },
    { label: "bad\u0000key" },
    { date: "2022-02-29" },
    { date: "2023-13" },
    { date: "2023-5" },
    { date: undefined },
    { source: " " },
    { es: [0, Infinity] },
    { up: NaN },
    { display: [1, 2] },
    { display: undefined },
    { display: [1e20, 0, 2] },
    {
      pixels: [
        { station: 0, x: 10, y: 5 },
        { station: 1, x: 10, y: 5 },
      ],
    },
    {
      display: undefined,
      pixels: [
        { station: 0, x: 10, y: 5 },
        { station: 0, x: 15, y: 5 },
      ],
    },
  ])
    assert.ok(!landmarks.safeParse({ ...d, marks: [{ ...d.marks[0], ...change }] }).success);
});

test("unconfirmed horizontal drafts can be saved and reopened without enabling a fit", () => {
  const d = scene();
  d.level = { kind: "horizontal", confirmed: false };
  const draft = validateLandmarks(JSON.stringify(d), d.sha256, d.frame);
  assert.deepEqual(draft, d);
  assert.throws(() => fitLandmarks(draft), /Confirm.*horizontal/);
});

test("absolute height correspondences recover a tilted, translated and scaled scene", () => {
  const data = scene();
  const initial = structuredClone(data);
  const fit = fitLandmarks(data);
  assert.deepEqual(data, initial);
  assert.equal(fit.vertical, true);
  assert.equal(fit.fit.count, 6);
  assert.equal(fit.check.count, 2);
  close(fit.originEUSm, origin);
  close(fit.displayToEUS, rotation);
  near(fit.metresPerUnit, k);
  near(fit.check.maxM, 0);
  near(fit.check.verticalMaxM, 0);
  for (const p of [...points, [54.17, 110.9, 42.01]]) {
    close(landmarkSurvey(fit, displayAt(p)), p);
    close(landmarkDisplay(fit, p), displayAt(p));
  }
  assert.deepEqual(fitLandmarks({ ...data, marks: data.marks.toReversed() }).displayToEUS, fit.displayToEUS);
});

test("holdout errors cannot change the solution or be hidden by outlier filtering", () => {
  const d = scene();
  const original = fitLandmarks(d);
  d.marks[6].es[0] += 100;
  d.marks[7].up -= 20;
  const measured = fitLandmarks(d);
  for (const key of ["originEUSm", "metresPerUnit", "displayToEUS", "hullESm", "fit"])
    assert.deepEqual(measured[key], original[key]);
  near(measured.check.maxM, 100);
  near(measured.check.verticalMaxM, 20);
  near(measured.check.rmsM, 100 / Math.sqrt(2));
  assert.equal(measured.rows.filter((row) => row.outlier).length, 0);
  assert.match(measured.warnings.join(" "), /check error/);
  d.marks[6].display = d.marks[0].display;
  assert.throws(() => fitLandmarks(d), /independent/);
});

test("robust fit isolates a bad point, preserves its residual and refuses its distance constraint", () => {
  const d = scene();
  d.marks[3].es = [1000, 500];
  const fit = fitLandmarks(d);
  assert.equal(fit.fit.count, 5);
  assert.equal(fit.rows[3].outlier, true);
  assert.ok(fit.rows[3].horizontalM > 900);
  assert.ok(fit.hullESm.every(([x]) => x < 100));
  assert.match(reviewPanel(d, fit, "", false), /5 of 6 fit used · 2 held out/);
  close(fit.displayToEUS, rotation);
  near(fit.check.maxM, 0);
  d.distance = { a: "p3", b: "p0", metres: 9 };
  assert.throws(() => fitLandmarks(d), /endpoints/);
});

function square() {
  const data = scene();
  data.level = { kind: "up", direction: [0, 1, 0] };
  data.marks = [
    [-10, -10],
    [-10, 10],
    [10, -10],
    [10, 10],
    [-4, 0],
    [4, 0],
  ].map(([x, z], i) => ({
    ...pair([20 + x, 0, 20 + z], i),
    role: i < 4 ? "fit" : "check",
    display: [x, 0, z],
  }));
  return data;
}

test("conflicting fit heights do not mask check errors or alter horizontal positions", () => {
  const data = square();
  data.marks.forEach((p, i) => (p.up = (i % 2) * 20));
  const result = fitLandmarks(data);
  close(result.originEUSm, [20, 10, 20]);
  for (const role of ["fit", "check"]) {
    near(result[role].rmsM, 0);
    near(result[role].verticalRmsM, 10);
    assert.ok(result.warnings.some((w) => w.includes(`Height ${role} error exceeds 0.30 m`)));
  }
  assert.match(reviewPanel(data, result, "", false), /Height disagreement/);
  for (const p of data.marks.filter((p) => p.role === "check")) delete p.up;
  const partial = fitLandmarks(data);
  assert.equal(partial.originEUSm[1], null);
  assert.equal(partial.check.verticalRmsM, undefined);
  assert.doesNotMatch(partial.warnings.join(" "), /Height check error/);
  const panel = reviewPanel(data, partial, "", false);
  assert.match(panel, /Height unverified/);
  assert.match(panel, /Fit Z RMS<b>10.000 m/);
  assert.match(panel, /Check Z RMS<b>—/);
});

test("an older XY-only draft reports both horizontal errors after a measured scale change", () => {
  const data = square();
  for (const p of data.marks) {
    delete p.up;
    if (p.role === "check") p.es[0] = 20 + (p.display[0] *= 2.25);
  }
  data.distance = { a: "p0", b: "p1", metres: 20.8 };
  const raw = JSON.stringify(data);
  const result = fitLandmarks(validateLandmarks(raw, data.sha256, data.frame));
  near(result.metresPerUnit, 1.04);
  near(result.fit.rmsM, Math.SQRT2 * 0.4);
  near(result.check.rmsM, 0.36);
  for (const role of ["fit", "check"]) {
    assert.ok(result.warnings.some((w) => w.includes(`Horizontal ${role} error exceeds 0.30 m`)));
    assert.equal(result[role].verticalCount, 0);
  }
  assert.equal(result.originEUSm[1], null);
  assert.doesNotMatch(reviewPanel(data, result, "", false), /Height disagreement|Z RMS/);
});

test("a single over-limit check warns even when the RMS is lower, with no warning at the limit", () => {
  const data = square();
  const baseline = fitLandmarks(data);
  for (const error of [0.3, 0.301]) {
    data.marks[4].es[0] = 16 + error;
    data.marks[5].up = error;
    const result = fitLandmarks(data);
    assert.deepEqual(result.originEUSm, baseline.originEUSm);
    assert.deepEqual(result.displayToEUS, baseline.displayToEUS);
    assert.deepEqual(result.fit, baseline.fit);
    assert.equal(result.warnings.filter((w) => w.includes("check error")).length, error > 0.3 ? 2 : 0);
    assert.ok(result.check.rmsM < 0.3 && result.check.verticalRmsM < 0.3);
  }
});

test("a mirrored slope with millimetre residuals still warns about ambiguous height", () => {
  const data = square();
  data.level = { kind: "heights" };
  data.marks.forEach((p, i) => {
    p.display[1] = 0.2 * p.display[0] + 0.15 * p.display[2] + (i === 0 ? 0.01 : 0);
    p.up = 30 - p.display[1];
  });
  const result = fitLandmarks(data);
  assert.ok(result.check.verticalMaxM < 0.007);
  assert.match(result.warnings.join(" "), /nearly on one plane.*flipped height axis/);
  assert.match(reviewPanel(data, result, "", false), /Height estimate only/);
});

test("a depth check must leave both fit planes at the same physical target", () => {
  const data = square();
  data.level = { kind: "heights" };
  for (const p of data.marks) {
    const [x, , z] = p.display;
    p.up = p.display[1] = (x * z) / 100;
  }
  data.marks[4].display[1] = 0.2;
  data.marks[5].up = 0.2;
  const before = fitLandmarks(data);
  assert.match(before.warnings.join(" "), /check away from the fit plane/);
  data.marks[4].up = 0.2;
  const after = fitLandmarks(data);
  assert.doesNotMatch(after.warnings.join(" "), /plane/);
  assert.deepEqual(after.displayToEUS, before.displayToEUS);
  assert.deepEqual(after.fit, before.fit);
});

test("checks millimetres from a fit corner cannot quietly imply broad coverage", () => {
  const data = square();
  for (const i of [4, 5]) {
    const x = -10 + (i - 3) * 0.002;
    data.marks[i].display = [x, 0, -10];
    data.marks[i].es = [20 + x, 10];
  }
  const result = fitLandmarks(data);
  near(result.check.maxM, 0);
  assert.match(result.warnings.join(" "), /within 0.30 m/);
  assert.match(result.warnings.join(" "), /less than 30%/);
});

test("a known display up direction permits nonlevel landmarks without inventing absolute height", () => {
  const d = scene();
  d.level = { kind: "up", direction: rotation.slice(3, 6).map((x) => 3 * x) };
  d.marks.forEach((m) => delete m.up);
  const fit = fitLandmarks(d);
  close(fit.displayToEUS, rotation);
  near(fit.metresPerUnit, k);
  assert.equal(fit.vertical, false);
  assert.equal(fit.originEUSm[1], null);
  assert.equal(fit.check.verticalCount, 0);
  const [east, up, south] = landmarkSurvey(fit, displayAt(points[2]));
  near(east, points[2][0]);
  near(south, points[2][2]);
  assert.equal(up, null);
  assert.throws(() => landmarkDisplay(fit, points[2]), /height/);
  d.marks[0].up = points[0][1];
  assert.equal(fitLandmarks(d).vertical, false);
  d.marks[6].up = points[6][1];
  close(fitLandmarks(d).originEUSm, origin);
});

test("a confirmed horizontal surface supplies a tilted normal and a measured span adjusts the scale", () => {
  const d = scene();
  d.level = { kind: "horizontal", confirmed: true };
  d.marks = points.map(([e, , s], i) => pair([e, 111, s], i));
  for (const m of d.marks) delete m.up;
  const fit = fitLandmarks(d);
  close(fit.displayToEUS, rotation);
  near(fit.metresPerUnit, k);
  assert.ok(!fit.vertical);
  const metres = 1.1 * Math.hypot(50 - 64, 36 - 49);
  d.distance = { a: "p0", b: "p1", metres };
  const corrected = fitLandmarks(d);
  near(corrected.metresPerUnit, k * 1.1);
  const [p, q] = d.marks.slice(0, 2).map((m) => landmarkSurvey(corrected, m.display));
  near(Math.hypot(p[0] - q[0], p[2] - q[2]), metres);
  assert.match(corrected.warnings.join(" "), /scale/);
  assert.ok(corrected.check.maxM > fit.check.maxM);
  d.distance.metres *= 100;
  assert.throws(() => fitLandmarks(d), /measured span disagrees/);
});

test("an outside check stays in the report and cannot enlarge the fit area", () => {
  const d = scene();
  const before = fitLandmarks(d);
  d.marks[6] = pair([100, 118, 35], 6);
  // Midpoint of an exposed edge.
  d.marks[7] = pair([(59 + 67) / 2, 120, (32 + 33) / 2], 7);
  const after = fitLandmarks(d);
  assert.deepEqual(after.hullESm, before.hullESm);
  assert.deepEqual(after.originEUSm, before.originEUSm);
  assert.equal(after.check.count, 2);
  assert.equal(after.rows[6].outsideFit, true);
  assert.equal(after.rows[6].marginM, undefined);
  assert.equal(after.rows[7].outsideFit, false);
  near(after.rows[7].marginM, 0);
  assert.match(after.warnings.join(" "), /1 of 2 check locations inside/);
});

test("a check's distance to a sloped fit edge uses its reference only", () => {
  const d = scene();
  const original = fitLandmarks(d);
  for (const margin of [0.05, 0.10, 0.12]) {
    // Inward normal to the edge from (59,32) to (67,33).
    const t = margin / Math.hypot(1, 8);
    d.marks[7].es = [63 - t, 32.5 + 8 * t];
    const result = fitLandmarks(d);
    near(result.rows[7].marginM, margin);
    assert.ok(result.rows[7].horizontalM > 10);
    assert.equal(result.rows[0].marginM, undefined);
    assert.deepEqual(result.hullESm, original.hullESm);
    assert.deepEqual(result.displayToEUS, original.displayToEUS);
    assert.equal(result.warnings.some((s) => s.includes("of the fit boundary")), margin <= 0.10);
    assert.ok(reviewPanel(d, result, "", false).includes(margin.toFixed(3) + " m to fit edge"));
  }
});

test("facade pairs may share an ES footprint when heights differ, but cannot define a horizontal span", () => {
  const d = scene();
  d.marks[1] = pair([points[0][0], points[0][1] + 3, points[0][2]], 1);
  const fit = fitLandmarks(d);
  close(fit.displayToEUS, rotation);
  d.distance = { a: "p0", b: "p1", metres: 3 };
  assert.throws(() => fitLandmarks(d), /horizontal/);
});

test("a draft, narrow controls, a reflected frame and missing height evidence fail closed", () => {
  const d = scene();
  d.marks = d.marks.slice(0, 2);
  assert.throws(() => fitLandmarks(d), /three/);
  d.marks = points.map((_, i) => pair([50 + i, 120, 40 + 0.0001 * i * i], i));
  assert.throws(() => fitLandmarks(d), /non-collinear/);
  d.marks = scene().marks;
  d.marks.filter((m, i) => i >= 2).forEach((m) => delete m.up);
  assert.throws(() => fitLandmarks(d), /heights/);
  d.level = { kind: "up", direction: rotation.slice(3, 6).map((n) => -n) };
  assert.throws(() => fitLandmarks(d), /orientation/);
});

function cameras() {
  return {
    stations: [
      [-1, 0, 0],
      [1, 0, 0],
      [0, 1, Math.PI / 2],
      [0, -1, -0.12],
    ].map(([x, y, angle]) => ({
      eye: [x, y, 5],
      right: [Math.cos(angle), Math.sin(angle), 0],
      forward: [0, 0, -1],
      lens: [450, 500, 340, 189, 720, 440],
    })),
  };
}
const cameraPoint = [0.25, 0.1, -1];
const observations = (model, p) =>
  model.stations.map((_, station) => ({ station, ...projectPixel(model, station, p) }));

test("calibrated pixels triangulate with camera roll, principal point, noise and mixed display inputs", () => {
  const model = cameras();
  const pixels = observations(model, cameraPoint);
  near(pixels[0].x, 340 + (450 * 1.25) / 6);
  near(pixels[0].y, 189 - (500 * 0.1) / 6);
  near(pixels[2].x, 340 - (450 * 0.9) / 6);
  near(pixels[2].y, 189 + (500 * 0.25) / 6);
  const triple = triangulate(model, pixels);
  close(triple.display, cameraPoint);
  near(triple.pixelError, 0);
  assert.ok(triple.angleDeg > 10);
  const noisy = structuredClone(pixels);
  noisy[1].y += 1.2;
  const refined = triangulate(model, noisy);
  close(refined.display, cameraPoint, 0.02);
  assert.ok(refined.pixelError > 0.5 && refined.pixelError < 1.2);
  const d = scene();
  const map = origin.map(
    (t, i) => t + k * rotation.slice(i * 3, i * 3 + 3).reduce((s, v, j) => s + v * cameraPoint[j], 0),
  );
  const mark = pair(map, 3);
  delete mark.display;
  mark.pixels = pixels;
  d.marks[3] = mark;
  const fit = fitLandmarks(d, model);
  near(fit.rows[3].pixelError, 0);
  close(fit.rows[3].display, cameraPoint);
  close(fit.displayToEUS, rotation);
  mark.pixels = pixels.slice(0, 2);
  assert.match(fitLandmarks(d, model).warnings.join(" "), /preliminary/);
  assert.throws(() => fitLandmarks(d), /matching/);
});
test("reject implausible rays, failed observations, repeated stations, missing cameras and weak baselines", () => {
  const model = cameras(),
    pixels = observations(model, cameraPoint);
  assert.equal(projectPixel(model, 0, [1, 0, 6]), undefined);
  assert.equal(projectPixel(model, 0, [10, 1, 0]), undefined);
  assert.equal(projectPixel(model, 55, cameraPoint), undefined);
  assert.throws(() => triangulate(model, [pixels[0], pixels[0]]), /distinct/);
  assert.throws(() => triangulate(model, [pixels[0], { ...pixels[1], station: 7 }]), /available/);
  assert.throws(() => triangulate(model, [pixels[0], { ...pixels[1], x: 720 }]), /inside/);
  assert.throws(() => triangulate(model, [...pixels.slice(0, 3), { ...pixels[3], x: 490 }]), /disagree/);
  assert.throws(
    () =>
      triangulate(model, [
        { station: 0, x: 300, y: 189 },
        { station: 1, x: 380, y: 189 },
      ]),
    /behind/,
  );
  model.stations[1].eye = [-0.99999, 0, 5];
  assert.throws(() => triangulate(model, observations(model, cameraPoint).slice(0, 2)), /parallax/);
  model.stations[1].eye = model.stations[0].eye;
  assert.throws(() => triangulate(model, observations(model, cameraPoint).slice(0, 2)), /positions/);
});
