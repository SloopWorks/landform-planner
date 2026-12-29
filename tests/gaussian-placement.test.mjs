import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { gaussianFixture } from "./fixtures/gaussian.mjs";
import { maxGaussianBytes } from "../shared/gaussian.ts";
import {
  gaussianPlacement,
  maxPlacementBytes,
} from "../shared/gaussian-placement.ts";
import {
  insidePlacement,
  readPlacement,
  toDisplay,
  toSurvey,
  verifyPlacement,
} from "../landscape/gaussian-placement.ts";
import { surveyLabel } from "../landscape/property-frame.ts";
import { readGaussian } from "../landscape/gaussian.ts";
import { compareGaussianFields } from "../landscape/property-fields.ts";
import { gaussianFlow } from "../landscape/study-table.ts";
import { registerRunoff } from "../landscape/ar-flow.ts";
import { indexVisits } from "../landscape/visit-index.ts";

const bytes = gaussianFixture();
const model = new File([bytes], "orchard.lfgauss");
const site = {
  name: "Orchard",
  dataset: {
    width: 100,
    height: 100,
    spacing: 1,
    localImport: true,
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
const sample = (x, y) => [x, y, 100];
const placement = {
  format: "landform-gaussian-placement-1",
  sha256: createHash("sha256").update(bytes).digest("hex"),
  frame: "EPSG:26917 NW 100 150.48 m EUS metres absolute up NAVD88",
  accuracy: 0.1,
  checks: 2,
  maximum: [0, 0.3],
  originEUSm: [5, 30.48, 6],
  displayToEUS: [0, 0, 1, 0, 1, 0, -1, 0, 0],
  metresPerUnit: 2,
  hullESm: [
    [3, 3],
    [12, 3],
    [12, 8],
    [3, 8],
  ],
};
const file = (p) => new File([JSON.stringify(p)], "orchard.lfplace");

test("terrain joins and directed water stay inside the same triangular fit after rotation and scaling", async () => {
  const paired = await readPlacement(
    file({
      ...placement,
      originEUSm: [5, 32.48, 6],
      hullESm: [
        [3, 3],
        [12, 3],
        [3, 8],
      ],
    }),
    model,
  );
  const view = await readGaussian(model);
  const { delta } = compareGaussianFields(site, sample, view, paired);
  assert.deepEqual(Array.from(delta.values, Number.isFinite), [
    true,
    true,
    false,
    true,
  ]);
  assert.ok(Math.abs(delta.values[0] - 2) < 1e-5);
  assert.equal(delta.evidence, "appearance");
  const south = 6 / 0.3048;
  const points = [
    [0, south],
    [60, south],
  ];
  const paths = [{ points: points.map(([x, y]) => sample(x, y)) }];
  registerRunoff(
    { points, width: 0.8, start: -60, acres: 1, partial: true },
    paths,
    "1 acre",
  );
  const strips = gaussianFlow(site, paired, paths, sample);
  assert.equal(strips.length, 6 * 11);
  // The east-going line enters at 3 m and exits at the oblique edge at 6.6 m.
  // Its stations retain the original path distance in planner feet.
  const first = [
    0,
    -1,
    -1,
    -60 + 3 / 0.3048,
    0,
    -1,
    0.8,
    -60 + 6.6 / 0.3048,
    0,
    -1,
    -1.8,
  ];
  first.forEach((n, i) =>
    assert.ok(Math.abs(strips[i] - n) < 1e-5, "vertex value " + i),
  );
  assert.deepEqual(view.gaussian, new Uint8Array(bytes.subarray(180)));
});

test("comparison requires a supported projected unit and a height datum", () => {
  const accepts = (code, unit, datum) =>
    gaussianPlacement.safeParse({
      ...placement,
      frame: `EPSG:${code} NW 100 200 ${unit} EUS metres absolute up ${datum}`,
    }).success;
  assert.ok(accepts(26917, "m", "EPSG:5703"));
  assert.ok(accepts(6597, "us-ft", "NAVD88"));
  assert.ok(accepts(2253, "ft", "NAVD88"));
  for (const [code, unit] of [
    [26917, "us-ft"],
    [6597, "m"],
    [6543, "ft"],
    [2253, "us-ft"],
    [4979, "m"],
    [999999, "m"],
  ])
    assert.equal(accepts(code, unit, "NAVD88"), false);
  for (const datum of [
    "EPSG:4326",
    "EPSG:6357",
    "EPSG:5702",
    "EPSG:99999",
    "unknown",
  ])
    assert.equal(accepts(26917, "m", datum), false);
});

test("bounded private placement verifies the exact Gaussian bytes before use", async () => {
  const paired = await readPlacement(file(placement), model);
  assert.deepEqual(paired, placement);
  const changed = new Uint8Array(bytes);
  changed[changed.length - 1] ^= 1;
  await assert.rejects(
    readPlacement(file(placement), new File([changed], model.name)),
    /different/,
  );
  await assert.rejects(
    readPlacement({ size: maxPlacementBytes + 1 }, model),
    /KiB/,
  );
  await assert.rejects(
    readPlacement(file(placement), { size: maxGaussianBytes + 1 }),
    /lfgauss/,
  );
  await assert.rejects(
    readPlacement(new File(["{"], "broken.lfplace"), model),
    /readable/,
  );
  await assert.rejects(
    readPlacement(file({ ...placement, extra: "private" }), model),
    /format/,
  );
});

test("placement rejects unsupported fields, weak controls, non-rigid transforms and unsafe numbers", () => {
  assert.ok(gaussianPlacement.safeParse({ ...placement, checks: 27 }).success);
  for (const change of [
    { format: "landform-gaussian-placement-2" },
    { extra: true },
    { sha256: placement.sha256.toUpperCase() },
    { sha256: "0".repeat(63) },
    { frame: "unknown" },
    { frame: placement.frame.replace("NAVD88", "unknown") },
    { frame: placement.frame.replace("26917", "4326") },
    { frame: placement.frame.replace("100 ", "NaN ") },
    { accuracy: 0 },
    { accuracy: 0.101 },
    { checks: 1 },
    { checks: 2.5 },
    { checks: 28 },
    { maximum: [0, 0.31] },
    { maximum: [-0.1, 0] },
    { maximum: [0, 0, 0] },
    { metresPerUnit: 0 },
    { metresPerUnit: 1e-5 },
    { metresPerUnit: 10001 },
    { originEUSm: [1, Infinity, 0] },
    { originEUSm: [0, 1, 1e7] },
    { originEUSm: [1, 1] },
    { displayToEUS: [1, 0, 0, 0, 1, 0, 0, 0] },
    { displayToEUS: [1, 0, 0, 0, 1, 0, 0, 0, -1] },
    { displayToEUS: [1, 0.01, 0, 0, 1, 0, 0, 0, 1] },
    { displayToEUS: [1, 0, 0, 0, 1, 0, 0, 0, 0.8] },
  ])
    assert.equal(
      gaussianPlacement.safeParse({ ...placement, ...change }).success,
      false,
      JSON.stringify(change),
    );
});

test("only a supported, strictly convex CCW fit hull bounds property joins", () => {
  assert.equal(insidePlacement(placement, 3, 5), true);
  assert.equal(insidePlacement(placement, 3, 3), true);
  assert.equal(insidePlacement(placement, 6, 4), true);
  assert.equal(insidePlacement(placement, 12.001, 7), false);
  assert.equal(insidePlacement(placement, NaN, 7), false);
  for (const hullESm of [
    [
      [0, 0],
      [4, 0],
    ],
    [
      [0, 0],
      [4, 0],
      [4, 0.1],
    ],
    [
      [0, 0],
      [2, 0],
      [0, 2],
    ],
    [
      [0, 0],
      [4, 0],
      [4, 4],
      [3, 1],
      [0, 4],
    ],
    [
      [0, 0],
      [4, 4],
      [0, 4],
      [4, 0],
    ],
    [
      [0, 2],
      [5, 2],
      [1, 5],
      [3, 0],
      [5, 5],
    ],
    placement.hullESm.toReversed(),
    [...placement.hullESm, placement.hullESm[0]],
    [
      [0, 0],
      [0, 1],
      [1e7, 0],
    ],
    [
      [1, 0],
      [2, 0],
      [4, 0],
    ],
  ])
    assert.equal(
      gaussianPlacement.safeParse({ ...placement, hullESm }).success,
      false,
    );
});

test("placement import and visit indexing reject control strips despite sufficient area", async () => {
  const strip = {
    ...placement,
    hullESm: [
      [5, 20],
      [65, 20],
      [65, 20.05],
      [5, 20.05],
    ],
  };
  await assert.rejects(readPlacement(file(strip), model), /survey fit/);
  assert.throws(
    () => verifyPlacement(site, sample, strip),
    /Invalid Gaussian placement/,
  );
  await assert.rejects(
    indexVisits([model, file(strip)], { site }, new AbortController().signal),
    /survey reference, fit/,
  );
});

test("the fit hull needs at least 10% of the squared point-to-point span", () => {
  const accepts = (hullESm) =>
    gaussianPlacement.safeParse({ ...placement, hullESm }).success;
  const triangle = (height) => [
    [0, 0],
    [10, 0],
    [5, height],
  ];
  assert.ok(accepts(triangle(2)));
  assert.ok(accepts(triangle(2.00001)));
  assert.ok(!accepts(triangle(1.99999)));
  // The diameter of this rectangle is the diagonal, not its longest edge.
  assert.ok(
    !accepts([
      [0, 0],
      [10, 0],
      [10, 1],
      [0, 1],
    ]),
  );
  assert.ok(
    accepts([
      [0, 0],
      [10, 0],
      [10, 1.1],
      [0, 1.1],
    ]),
  );
  assert.ok(
    !accepts([
      [0, 0],
      [2.999, 0],
      [1.5, 2],
    ]),
  );
  assert.ok(
    accepts([
      [0, 0],
      [3, 0],
      [1.5, 2],
    ]),
  );
  // A large easting cannot explain a shortfall in the north-south span.
  assert.ok(
    !accepts([
      [100000, 0],
      [100001, 1.5],
      [100000, 2.994],
    ]),
  );
  const short = [
    [62.24, 4],
    [65.24, 4],
    [63.74, 5],
  ].map((p) => p.map(Math.fround));
  assert.ok(short[1][0] - short[0][0] < 3);
  assert.ok(accepts(short));
});

test("a valid lab hull may round to a slightly longer span in float32", () => {
  const measured = [
    [64.000001, 10],
    [73.999997, 10],
    [69, 11.9999992],
  ];
  const hullESm = measured.map((p) => p.map(Math.fround));
  const area =
    ((hullESm[1][0] - hullESm[0][0]) * (hullESm[2][1] - hullESm[0][1])) / 2;
  assert.ok(area >= 0.1 * (measured[1][0] - measured[0][0]) ** 2);
  assert.ok(area < 0.1 * (hullESm[1][0] - hullESm[0][0]) ** 2);
  assert.ok(gaussianPlacement.safeParse({ ...placement, hullESm }).success);
  hullESm[2][1] = Math.fround(11.99999);
  assert.ok(!gaussianPlacement.safeParse({ ...placement, hullESm }).success);
});

test("row-major rotation, scale and offset round trip in double precision", () => {
  assert.deepEqual(toSurvey(placement, [0, 0, 0]), placement.originEUSm);
  assert.deepEqual(toSurvey(placement, [1, 2, 3]), [11, 30.48 + 4, 4]);
  const rounded = gaussianPlacement.parse({
    ...placement,
    originEUSm: [932804.15, -500.2, 702939.3],
    displayToEUS: [0.6, 0.800001, 0, -0.8, 0.6, 0, 0, 0, 1],
  });
  for (const p of [placement, rounded]) {
    const input = [901.1, 0.175, -43.25];
    const result = toDisplay(p, toSurvey(p, input));
    assert.ok(input.every((v, i) => Math.abs(result[i] - v) < 1e-9));
  }
});

test("registration needs the exact frame, plausible height and covered terrain throughout the hull", () => {
  assert.equal(surveyLabel(site.dataset), placement.frame);
  verifyPlacement(site, sample, placement);
  // The initial camera's view target may be outside the fit area.
  verifyPlacement(site, sample, { ...placement, originEUSm: [2, 31, 7] });
  for (const change of [
    { verticalDatum: "EGM96" },
    { verticalDatum: null },
    { crs: "EPSG:26918" },
    { extent: [101, 120, 131.48, 150.48] },
  ]) {
    assert.throws(
      () =>
        verifyPlacement(
          { ...site, dataset: { ...site.dataset, ...change } },
          sample,
          placement,
        ),
      /references/,
    );
  }
  assert.throws(
    () =>
      verifyPlacement(site, sample, { ...placement, originEUSm: [6, 70, 7] }),
    /heights/,
  );
  const notch = [
    [0, 0],
    [20, 0],
    [20, 13],
    [20.05, 13],
    [20.05, 0],
    [100, 0],
    [100, 100],
    [0, 100],
  ];
  assert.throws(
    () => verifyPlacement({ ...site, boundary: notch }, sample, placement),
    /terrain/,
  );
  assert.throws(
    () =>
      verifyPlacement(
        site,
        (x, y) => (x === 18.5 && y === 19.5 ? undefined : sample(x, y)),
        placement,
      ),
    /terrain/,
  );
  assert.throws(
    () =>
      verifyPlacement(
        site,
        (x, y) => (x > 14.5 && x < 15.5 ? undefined : sample(x, y)),
        placement,
      ),
    /terrain/,
  );
  assert.throws(
    () => verifyPlacement(site, (x, y) => [x, y, NaN], placement),
    /terrain/,
  );
  assert.throws(
    () =>
      verifyPlacement(
        { ...site, dataset: { ...site.dataset, spacing: 1e-14 } },
        sample,
        placement,
      ),
    /terrain/,
  );
});
