import assert from "node:assert/strict";
import test from "node:test";
import { fitLandmarks } from "../landscape/landmark-fit.ts";
import { surveyLabel } from "../landscape/property-frame.ts";
import { composeVisits, visitCell, visitCoverage } from "../landscape/visit-coverage.ts";

const k = 0.3048;
const xy = (x, y) => [x / k, y / k];
const site = {
  name: "Synthetic",
  boundary: [xy(0, 0), xy(20, 0), xy(20, 10), xy(0, 10)],
  dataset: {
    localImport: true,
    width: 20 / k,
    height: 10 / k,
    spacing: 1,
    crs: "EPSG:32617",
    extent: [100, 200, 120, 210],
    verticalDatum: "NAVD88",
  },
};
const hull = [
  [1, 1],
  [19, 1],
  [19, 9],
  [1, 9],
];
const sha256 = "ab".repeat(32);
const frame = surveyLabel(site.dataset);
const estimate = {
  kind: "estimate",
  fit: fitLandmarks({
    format: "landform-landmarks-1",
    sha256,
    frame,
    level: { kind: "horizontal", confirmed: true },
    marks: hull.map(([east, south], i) => ({
      id: "a" + i,
      label: "Corner " + i,
      source: "Illustrative",
      type: "corner",
      date: null,
      role: "fit",
      es: [east, south],
      display: [east - 10.1, 0, south - 5.1],
    })),
  }),
};
const survey = {
  kind: "survey",
  placement: {
    format: "landform-gaussian-placement-1",
    sha256,
    frame,
    accuracy: 0.08,
    checks: 2,
    maximum: [0.1, 0.1],
    hullESm: hull,
    originEUSm: [10.1, 50, 5.1],
    metresPerUnit: 2,
    displayToEUS: [0, 0, 1, 0, 1, 0, -1, 0, 0],
  },
};
const red = [255, 0, 0],
  blue = [0, 0, 255],
  green = [0, 255, 0],
  black = [0, 0, 0];
function scene(...points) {
  const count = points.length;
  const bytes = new Uint8Array(count * 15 + 7).subarray(7);
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  for (const [i, [x, y, z, rgb]] of points.entries()) {
    [x, y, z].forEach((v, j) => view.setFloat32(i * 12 + j * 4, v, true));
    bytes.set(rgb, count * 12 + i * 3);
  }
  return { count, bytes };
}
const cell = (grid, x, y) => visitCell(site, grid, xy(x, y));
const color = (grid, i) => [...grid.rgba.slice(i * 4, i * 4 + 4)];
const support = (grid, i) => [...grid.support.slice(i * 4, i * 4 + 3)];
const clear = [0, 0, 0, 0];

test("map-only placement uses relative height for visibility without publishing a height", () => {
  const model = scene([1, 3, -1, green], [1, 1, -1, red], [1, 2, 1, black]);
  const before = structuredClone(model);
  const grid = visitCoverage(site, model, estimate);
  assert.equal(grid.kind, "estimate");
  assert.equal(estimate.fit.vertical, false);
  assert.equal(grid.present, 2);
  assert.equal(grid.inside, 512 * 256);
  const i = cell(grid, 11.1, 4.1),
    j = cell(grid, 11.1, 6.1);
  assert.ok(j > i && j % grid.width === i % grid.width);
  assert.deepEqual(color(grid, i), [...green, 255]);
  assert.deepEqual(color(grid, j), [...black, 255]);
  for (const adjacent of [i - 1, i + 1, i - grid.width, i + grid.width])
    assert.deepEqual(color(grid, adjacent), clear);
  for (const key of ["placement", "heightM", "originEUSm", "depth", "model", "bytes", "fit"])
    assert.ok(!(key in grid));
  assert.deepEqual(model, before);
});

test("survey rotation and scale use east, up, south and survey-foot normalization", () => {
  const model = scene([1, 0, -2, blue]);
  const grid = visitCoverage(site, model, survey);
  assert.equal(grid.kind, "survey");
  assert.deepEqual(color(grid, cell(grid, 6.1, 3.1)), [...blue, 255]);
  const foot = 1200 / 3937;
  const surveySite = {
    ...site,
    dataset: {
      ...site.dataset,
      localImport: false,
      crs: "EPSG:6543",
      units: "US survey foot",
      extent: [0, 0, 20 / foot, 10 / foot],
      width: 20 / foot,
      height: 10 / foot,
    },
  };
  // Two parts per million matter: an international foot would place this
  // sample just over the next grid edge.
  const east = (200.9999 * 20) / 512;
  const placement = {
    ...survey.placement,
    frame: surveyLabel(surveySite.dataset),
    originEUSm: [east + 4, 50, 5.1],
  };
  const layer = visitCoverage(surveySite, model, { kind: "survey", placement });
  const i = visitCell(surveySite, layer, [east / foot, 3.1 / foot]);
  assert.equal(i % layer.width, 200);
  assert.deepEqual(color(layer, i), [...blue, 255]);
  assert.equal(visitCell(site, layer, [10, 10]), -1);
});

test("a center in a narrow notch cannot leak into a cell with its midpoint inside the study", () => {
  const narrow = {
    ...site,
    boundary: [
      xy(0, 0),
      xy(10.099, 0),
      xy(10.099, 6),
      xy(10.101, 6),
      xy(10.101, 0),
      xy(20, 0),
      xy(20, 10),
      xy(0, 10),
    ],
  };
  const a = visitCoverage(narrow, scene([0, 10, 0, red], [0.004, 1, 0, green]), estimate);
  const i = visitCell(narrow, a, xy(10.104, 5.1));
  assert.ok(i >= 0);
  assert.deepEqual(color(a, i), [...green, 255]);
  assert.equal(visitCell(narrow, a, xy(10.1, 5.1)), -1);
});

test("clip at the control hull, concave outline and image edges without filling nearby gaps", () => {
  const notched = {
    ...site,
    boundary: [xy(0, 0), xy(9, 0), xy(9, 5.2), xy(11, 5.2), xy(11, 0), xy(20, 0), xy(20, 10), xy(0, 10)],
  };
  const grid = visitCoverage(
    notched,
    scene([0, 0, -1, red], [0, 0, 1, green], [-9.5, 0, 0, red], [10, 0, 0, blue]),
    estimate,
  );
  assert.equal(grid.present, 1);
  assert.equal(visitCell(notched, grid, xy(10.1, 4.1)), -1);
  assert.equal(visitCell(notched, grid, xy(20, 3)), -1);
  const off = visitCell(notched, grid, xy(0.6, 5.1));
  assert.deepEqual(color(grid, off), clear);
  const combined = composeVisits([grid]);
  const notch = Math.floor((4.1 / 10) * grid.height) * grid.width + Math.floor((10.1 / 20) * grid.width);
  assert.deepEqual([...combined.support.slice(4 * notch, 4 * notch + 4)], clear);
  assert.equal(combined.missing, grid.inside - 1);
  assert.ok(grid.inside < grid.width * grid.height);
  assert.throws(() => composeVisits([grid, visitCoverage(site, scene(), estimate)]), /outline/);
});

test("a selected estimate can win display color without inheriting another scene's survey", () => {
  const a = visitCoverage(site, scene([1, 0, -2, blue], [1, 0, 1, red]), survey);
  const b = visitCoverage(site, scene([-4, 0, -2, red], [-4, 1, -2, green], [1, 1, 1, black]), estimate);
  const grid = composeVisits([a, b], 1);
  const same = cell(grid, 6.1, 3.1),
    first = cell(grid, 12.1, 3.1),
    blank = cell(grid, 14, 4);
  assert.equal(grid.hasEstimates, true);
  assert.deepEqual([grid.single, grid.overlap, grid.missing], [2, 1, grid.inside - 3]);
  assert.deepEqual([grid.counts[same], grid.counts[first], grid.counts[blank]], [2, 1, 0]);
  assert.deepEqual([grid.owner[same], grid.owner[first], grid.owner[blank]], [1, 0, 255]);
  assert.deepEqual(color(grid, same), [...green, 255]);
  assert.deepEqual(color(grid, first), [...red, 255]);
  assert.deepEqual(color(grid, blank), clear);
  assert.deepEqual(support(grid, same), [245, 189, 98]);
  assert.deepEqual(support(grid, first), [72, 182, 163]);
  assert.deepEqual(support(grid, blank), [36, 60, 73]);
  assert.ok(grid.support[4 * blank + 3] > 0 && grid.support[4 * blank + 3] < grid.support[4 * first + 3]);
  assert.deepEqual(color(composeVisits([a, b], 0), same), [...blue, 255]);
  assert.deepEqual(color(a, same), [...blue, 255]);
});

test("unplaced scenes have no grid, no observed centers is a valid empty grid", () => {
  const model = scene([50, 0, 2, blue]);
  assert.equal(visitCoverage(site, model), undefined);
  assert.equal(visitCoverage(site, model, { kind: "survey", placement: estimate.fit }), undefined);
  for (const change of [{ checks: 0 }, { frame: "wrong" }, { metresPerUnit: -1 }])
    assert.equal(
      visitCoverage(site, model, { kind: "survey", placement: { ...survey.placement, ...change } }),
      undefined,
    );
  const bad = {
    ...estimate.fit,
    hullESm: [
      [1, 1],
      [1, 1],
      [1, 1],
    ],
  };
  assert.equal(visitCoverage(site, model, { kind: "estimate", fit: bad }), undefined);
  const empty = visitCoverage(site, model, estimate);
  assert.equal(empty.present, 0);
  assert.equal(composeVisits([empty]).missing, empty.inside);
});

test("the study alone determines resolution, and each scene retains at most five bytes per cell", () => {
  const a = visitCoverage(site, scene([1, 0, 0, red]), estimate);
  assert.equal(a.width, 512);
  assert.equal(a.height, 256);
  assert.equal(a.rgba.byteLength + a.mask.byteLength, a.width * a.height * 5);
  const all = Array(16).fill(a);
  const merged = composeVisits(all, 15);
  assert.equal(merged.overlap, 1);
  assert.equal(merged.counts[cell(merged, 11.1, 5.1)], 16);
  assert.throws(() => composeVisits([]), /aligned/);
  assert.throws(() => composeVisits([...all, a]), /aligned/);
  const wider = {
    ...site,
    dataset: { ...site.dataset, width: 40 / k, height: 20 / k, extent: [100, 190, 140, 210] },
  };
  const b = visitCoverage(wider, scene(), estimate);
  assert.equal(b.frame, a.frame);
  assert.equal(b.width, a.width);
  assert.throws(() => composeVisits([a, b]), /grid/);
});
