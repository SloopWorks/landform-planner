import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { propertyFrame, transferPoint } from "../landscape/property-frame.ts";
import {
  combineColumns,
  compareGaussianFields,
  comparePointFields,
  opacityColumn,
  sampleColumn,
  statistics,
} from "../landscape/property-fields.ts";
import { gaussianFixture } from "./fixtures/gaussian.mjs";
import { readGaussian } from "../landscape/gaussian.ts";
import { transform } from "../field-io.mjs";

const usFt = 1200 / 3937;
const synthetic = {
  localImport: true,
  width: 100,
  height: 50,
  spacing: 1,
  verticalDatum: "NAVD88",
  crs: "EPSG:6597",
  extent: [1450000, 210000, 1450000 + (100 * 0.3048) / usFt, 210000 + (50 * 0.3048) / usFt],
};
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, a + " != " + b);

test("projected source units are independent of planner coordinates and physical height", () => {
  const f = propertyFrame(synthetic);
  assert.equal(f.projectedMetres, usFt);
  assert.equal(f.localMetres, 0.3048);
  const p = [12.5, 30, 120];
  const world = f.toProjected(p);
  near(world[0], 1450000 + (12.5 * 0.3048) / usFt);
  near(world[1], 210000 + (20 * 0.3048) / usFt);
  near(world[2], 120 * 0.3048);
  f.fromProjected(world).forEach((n, i) => near(n, p[i]));
  f.fromEUS(f.toEUS(p)).forEach((n, i) => near(n, p[i]));
  assert.equal(propertyFrame({ ...synthetic, verticalDatum: "unknown" }), undefined);
  assert.equal(propertyFrame({ ...synthetic, crs: "EPSG:4326" }), undefined);
  assert.equal(propertyFrame({ ...synthetic, crs: "EPSG:4979" }), undefined);
  assert.equal(propertyFrame({ ...synthetic, verticalDatum: "EPSG:4326" }), undefined);
  assert.equal(propertyFrame({ ...synthetic, verticalDatum: "EPSG:6357" }), undefined);
  assert.equal(propertyFrame({ ...synthetic, verticalDatum: "EPSG:5703" }).projectedMetres, usFt);
  assert.equal(propertyFrame({ ...synthetic, crs: "EPSG:32610" }), undefined);
  assert.equal(propertyFrame({ ...synthetic, extent: [100, 200, 130.48, 215.24] }), undefined);
  assert.equal(
    propertyFrame({ ...synthetic, extent: synthetic.extent.map((v, i) => (i === 3 ? v + 0.5 : v)) }),
    undefined,
  );
  const shift = propertyFrame({
    ...synthetic,
    extent: synthetic.extent.map((v, i) => v + (i % 2 === 0 ? (0.5 * 0.3048) / usFt : 0)),
  });
  near(transferPoint(p, f, shift)[0], 12);
  assert.throws(() => transferPoint(p, f, propertyFrame({ ...synthetic, verticalDatum: "EGM96" })));
});

test("an explicit projection pair can convert a point and reject inconsistent round trips", () => {
  const utm = { ...synthetic, crs: "EPSG:32610", extent: [500000, 5250000, 500030.48, 5250015.24] };
  const a = propertyFrame(synthetic),
    b = propertyFrame(utm);
  const source = transform({ dataset: synthetic }),
    target = transform({ dataset: utm });
  assert.ok(source && target);
  const p = [0, 0, 12.5];
  assert.throws(() => transferPoint(p, a, b));
  const q = transferPoint(p, a, b, { source, target });
  const r = transferPoint(q, b, a, { source: target, target: source });
  assert.ok(Math.hypot(...p.map((v, i) => v - r[i])) < 0.01);
  near(q[2], p[2]);
  assert.throws(() => transferPoint(p, a, b, { source, target: { ...target, toGeo: () => [0, 0] } }));
});

test("property computations preserve missing samples, distinguish zeros and reject cross-revision joins", () => {
  const source = { kind: "ground", count: 4, revision: "synthetic-1" };
  const field = {
    unit: "m",
    quantity: "elevation",
    datum: "NAVD88",
    name: "Elevation",
    source: "test grid",
    evidence: "mapped",
  };
  const observed = sampleColumn(source, field, (i) => [0, 1, null, 3][i]);
  const planned = sampleColumn(source, { ...field, evidence: "proposed" }, (i) => [1, 1, 9, Infinity][i]);
  const change = combineColumns(planned, observed, "Change", "elevationDifference");
  assert.equal(change.evidence, "proposed");
  assert.deepEqual(statistics(change), { valid: 2, missing: 2, mean: 0.5, min: 0, max: 1 });
  assert.throws(() => sampleColumn({ ...source, count: 1_300_001 }, field, () => 1));
  for (const delta of [{ count: 5 }, { revision: "sorted" }, { kind: "point" }])
    assert.throws(() =>
      combineColumns(planned, { ...observed, domain: { ...source, ...delta } }, "d", "elevationDifference"),
    );
});

test("Gaussian appearance properties stay with one decoded ordering", async () => {
  const file = new File([gaussianFixture()], "synthetic.lfgauss");
  const a = opacityColumn(await readGaussian(file)),
    b = opacityColumn(await readGaussian(file));
  assert.equal(a.evidence, "appearance");
  assert.ok(statistics(a).mean > 0.99);
  assert.throws(() => combineColumns(a, b, "product", "opacityProduct"));
  assert.equal(combineColumns(a, a, "product", "opacityProduct").evidence, "appearance");
});

test("point to terrain join samples in metres at the verified location, excluding gaps", () => {
  const sample = (x, y) => (x > 51 ? undefined : [x, y, 100]);
  const site = {
    dataset: synthetic,
    boundary: [
      [0, 0],
      [100, 0],
      [100, 50],
      [0, 50],
    ],
  };
  const origin = { frame: propertyFrame(synthetic).label, accuracy: 0.05, centerEUSm: [15.24, 30.48, 7.62] };
  const xyz = new Float32Array([0, 0.5, 0, 1, 0.4, 0, 0, 0, 30]);
  const model = { count: 3, bytes: new Uint8Array(xyz.buffer), span: 31, demo: false };
  const slope = {
    left: 0,
    top: 0,
    columns: 1,
    rows: 1,
    width: 100,
    height: 50,
    values: new Float32Array([2]),
  };
  const { delta, grade } = comparePointFields(site, sample, { model, origin }, slope);
  assert.equal(statistics(delta).valid, 1);
  assert.equal(statistics(delta).mean, 0.5);
  assert.equal(statistics(grade).mean, 2);
  assert.equal(delta.evidence, "appearance");
  assert.throws(() => comparePointFields(site, sample, { model }));
  assert.throws(() => comparePointFields(site, sample, { model, origin: { ...origin, frame: "other" } }));
});

const boundary = [
  [0, 0],
  [100, 0],
  [100, 50],
  [0, 50],
];
const grid = (rows, values) => ({
  left: 0,
  top: 0,
  width: 100,
  height: 50,
  columns: values.length / rows,
  rows,
  values,
});

test("point comparisons preserve world classes, known zero canopy and independent raster gaps", () => {
  const site = { dataset: synthetic, boundary };
  const origin = { frame: propertyFrame(synthetic).label, accuracy: 0.03, centerEUSm: [15.24, 30.48, 7.62] };
  const xyz = Float32Array.from([10, 30, 50, 70, 90, 110].flatMap((x) => [(x - 50) * 0.3048, 1, 0]));
  const model = { count: 6, bytes: new Uint8Array(xyz.buffer), span: 31, demo: false };
  const local = { origin, model };
  let samples = 0;
  const sample = (x, y) => {
    samples++;
    return x > 80 && x < 100 ? undefined : [x, y, 100];
  };
  const slope = grid(1, Float32Array.of(0));
  const plain = comparePointFields(site, sample, local, slope);
  assert.equal(plain.landCover, undefined);
  assert.equal(plain.canopy, undefined);
  const plainCount = samples;
  samples = 0;
  const fields = comparePointFields(site, sample, local, slope, {
    classes: grid(1, Uint8Array.of(95, 0, 42, 100, 10)),
    canopy: grid(1, Float32Array.of(0, 10, NaN, -1, 20)),
  });
  assert.equal(samples, plainCount, "additional fields must reuse terrain samples");
  assert.deepEqual(fields.delta, plain.delta);
  assert.deepEqual(fields.grade, plain.grade);
  assert.deepEqual(fields.landCover.domain, plain.delta.domain);
  assert.deepEqual(fields.canopy.domain, plain.delta.domain);
  assert.equal(fields.landCover.unit, "code");
  assert.equal(fields.landCover.evidence, "mapped");
  assert.deepEqual(fields.landCover.values, Float32Array.of(95, NaN, NaN, 100, NaN, NaN));
  assert.equal(fields.canopy.unit, "m");
  assert.deepEqual(fields.canopy.values, Float32Array.of(0, 3.048, NaN, NaN, NaN, NaN));
});

test("Gaussian ground attributes honor the verified hull, original center order and distinct survey units", async () => {
  const dataset = {
    ...synthetic,
    localImport: false,
    units: "US survey foot",
    extent: [1450000, 210000, 1450100, 210050],
  };
  const site = { dataset, boundary };
  const sample = (x, y) => [x, y, 100];
  const bytes = gaussianFixture();
  const model = await readGaussian(new File([bytes], "synthetic.lfgauss"));
  const frame = propertyFrame(dataset);
  const [e, u, s] = frame.toEUS([50, 25, 100]);
  const placement = {
    format: "landform-gaussian-placement-1",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    frame: frame.label,
    checks: 2,
    accuracy: 0.05,
    maximum: [0.02, 0.04],
    originEUSm: [e, u, s],
    metresPerUnit: 2,
    displayToEUS: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    hullESm: [
      [e - 3, s - 3],
      [e + 0.5, s - 3],
      [e + 0.5, s + 3],
      [e - 3, s + 3],
    ],
  };
  const cover = {
    classes: grid(2, Uint8Array.of(10, 40, 0, 60)),
    canopy: grid(2, Float32Array.of(10, 22, 0, 33)),
  };
  const { delta, grade, landCover, canopy } = compareGaussianFields(
    site,
    sample,
    model,
    placement,
    undefined,
    cover,
  );
  assert.equal(grade, undefined);
  assert.deepEqual(delta.domain, opacityColumn(model).domain);
  assert.deepEqual(landCover.domain, delta.domain);
  assert.deepEqual(canopy.domain, delta.domain);
  assert.deepEqual(landCover.values, Float32Array.of(10, NaN, NaN, NaN));
  assert.deepEqual(canopy.values, Float32Array.of(3.048, NaN, 0, NaN));
  assert.equal(statistics(delta).valid, 2);
  assert.throws(() =>
    compareGaussianFields(site, sample, model, { ...placement, frame: "other" }, undefined, cover),
  );
});

test("plan preview separates missing terrain, zero heights and exterior samples", async () => {
  const { groundCoverage } = await import("../landscape/property-coverage.ts");
  const g = groundCoverage(
    {
      boundary: [
        [0, 0],
        [200, 0],
        [0, 100],
      ],
    },
    (x, y) => (x > 100 ? undefined : [x, y, 0]),
  );
  assert.equal(g.columns, 192);
  assert.equal(g.rows, 96);
  assert.ok(g.known > 0 && g.unknown > 0 && g.known + g.unknown < g.pixels.length);
  assert.equal(g.pixels[0], 1);
  assert.equal(g.pixels[120], 2);
  assert.equal(g.pixels.at(-1), 0);
});

import { evidenceDetails, overviewCoverage, propertyCatalog } from "../landscape/property-catalog.ts";
test("overview coverage preserves partial pixels and missing observations", () => {
  assert.equal(overviewCoverage(0), "0.0%");
  assert.equal(overviewCoverage(0.75), "75.0%");
  assert.equal(overviewCoverage(1), "100.0%");
  assert.equal(overviewCoverage(0.1, 100), "0.1%");
  assert.equal(overviewCoverage(99.9, 100), "99.9%");
  assert.equal(overviewCoverage(100, 100), "100.0%");
  assert.equal(overviewCoverage(0.99999), ">99.9%");
  assert.equal(overviewCoverage(0.00001), "<0.1%");
  assert.equal(overviewCoverage("75%"), "75%");
  assert.equal(overviewCoverage(null), "Unknown");
});

test("overview pixel shares retain a one-pixel contribution and a one-pixel shortfall", () => {
  const dataset = {
    ...synthetic,
    imageryCoverage: 1,
    imageryContributions: [
      { date: "2025-03-01", percent: 0.01 },
      { date: "2025-03-02", percent: 99.99 },
    ],
  };
  const view = { site: { dataset }, probe: [0, 0], ground: () => NaN };
  const catalog = propertyCatalog(view, true, [], []);
  assert.deepEqual(catalog.entries.get("aerial").credits, [
    "Overview coverage · 100.0%",
    "2025-03-01 · <0.1% of overview pixels",
    "2025-03-02 · >99.9% of overview pixels",
  ]);
  const details = evidenceDetails(view, catalog, "aerial", "", false);
  assert.match(details, /&lt;0\.1% of overview pixels/);
  assert.match(details, /&gt;99\.9% of overview pixels/);
});
