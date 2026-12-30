import assert from "node:assert/strict";
import test from "node:test";
import { stations, sampling } from "../landscape/terrain-section.ts";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const host = { URL, window: {}, document: { baseURI: "https://example.invalid/" } };
runInNewContext(readFileSync("terrain.js", "utf8"), host);
const { ground } = host.window.LandformTerrain;
const make = (n) => ({
  dataset: {
    columns: n,
    rows: 2,
    spacing: 1,
    width: n,
    height: 2,
    elevationScale: 1,
    elevationOffset: 0,
    elevations: new Float32Array(2 * n).fill(10),
  },
  boundary: [
    [0, 0],
    [n, 0],
    [n, 2],
    [0, 2],
  ],
});

test("one-column ditch, gap and subcell outline exit survive the section", () => {
  const site = make(1200);
  for (const i of [0, 1200]) {
    site.dataset.elevations[i + 712] = 0;
    site.dataset.elevations[i + 713] = -32768;
  }
  site.boundary.splice(3, 0, [801.2, 2], [801.2, 0.1], [800.8, 0.1], [800.8, 2]);
  const points = [...stations(site, [5.2, 1])];
  assert.equal(points.length, 1200);
  assert.equal(ground(points[712].east, 1, site.dataset), 0);
  assert.ok(Number.isNaN(ground(points[713].east, 1, site.dataset)));
  assert.deepEqual(
    points.filter((p) => p.start).map((p) => p.east),
    [0.5, 801.5],
  );
  assert.equal(sampling(site.dataset, 712.5, 1), "Interpolated");
  assert.equal(sampling(site.dataset, 712.5, 0.5), "Grid center");
  assert.equal(sampling(site.dataset, 0.2, 0.5), "Grid edge");
});
test("a narrow span keeps its actual probe or a supported midpoint", () => {
  const site = make(5);
  site.boundary = [
    [0.8, 0],
    [4, 0],
    [4, 2],
    [3.8, 2],
    [3.8, 0.5],
    [1.2, 0.5],
    [1.2, 2],
    [0.8, 2],
  ];
  assert.deepEqual(
    [...stations(site, [1.1, 1])],
    [
      { east: 1.1, start: true },
      { east: 3.9, start: true },
    ],
  );
  assert.equal(sampling(site.dataset, 1.1, 1), "Interpolated");
});
test("fractional spacing includes a center on the left cut and excludes it on the right", () => {
  const site = make(130);
  const spacing = site.dataset.spacing = 0.7;
  const edge = 78.75;
  assert.equal(112.5 * spacing, edge);
  for (const [left, right] of [[0, edge], [edge, 91]]) {
    site.boundary = [[left, 0], [right, 0], [right, 2], [left, 2]];
    const east = [...stations(site, [88, 1])].map(p => p.east);
    assert.equal(east.includes(edge), left === edge);
    assert.ok(east.every(x => x >= left && x < right));
  }
  site.boundary = [[0, 0], [91, 0], [91, 2], [81, 2], [81, 0.5], [edge, 0.5], [edge, 2], [0, 2]];
  const points = [...stations(site, [111.5 * spacing, 1])];
  assert.deepEqual(points[112], { east: 116.5 * spacing, start: true });
});

test("fractional grid edges classify the last row and column by their actual centers", () => {
  const spacing = 0.7;
  const d = { columns: 3, rows: 3, spacing, width: 3 * spacing, height: 3 * spacing };
  for (const point of [[2.5, 1.5], [0.5, 2.5], [2.5, 2.5]]) {
    assert.equal(sampling(d, point[0] * spacing, point[1] * spacing), "Grid center");
  }
  assert.equal(sampling(d, 2.51 * spacing, 1.5 * spacing), "Grid edge");
  assert.equal(sampling(d, 1.5 * spacing, 2.51 * spacing), "Grid edge");
});

test("a mismatched offline outline cannot add columns outside the grid", () => {
  const site = make(4);
  site.boundary = [[-20, 0], [50, 0], [50, 2], [-20, 2]];
  assert.deepEqual([...stations(site, [1.5, 1])].map(p => p.east), [0.5, 1.5, 2.5, 3.5]);
  site.boundary[0][0] = NaN;
  assert.deepEqual([...stations(site, [1.5, 1])], []);
});

test("long imports enumerate all stations without spreading values on the stack", () => {
  let count = 0;
  for (const _ of stations(make(150000), [0.5, 0.5])) count++;
  assert.equal(count, 150000);
});

test("a one-column feature affects adjacent shading and a missing center masks the derivative", () => {
  const images = [];
  const context = {
    createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(4 * width * height) }),
    putImageData: (image) => images.push(image),
  };
  host.document.createElement = () => ({ getContext: () => context, toDataURL: () => "local" });
  const { dataset } = make(1000);
  for (const start of [0, 1000]) {
    dataset.elevations[start + 501] = 8;
    dataset.elevations[start + 504] = -32768;
  }
  host.window.LandformTerrain.baseLayers(dataset);
  const [shade, slope, gaps] = images;
  const red = (col) => shade.data[4 * col];
  assert.ok(red(500) < red(499) && red(502) > red(499));
  assert.equal(gaps.data[4 * 504 + 3] > 0, true);
  assert.equal(slope.data[4 * 503 + 3], 0);
  assert.equal(shade.data[4 * 504 + 3], 0);
  const wide = make(5000).dataset;
  wide.elevations[201] = -32768;
  images.length = 0;
  host.window.LandformTerrain.baseLayers(wide);
  assert.equal(images[0].width, 4096);
  assert.ok(images[2].data[Math.floor((201 * 4096) / 5000) * 4 + 3]);
});

test("tile editions, hostile source text, surface models and proposals stay distinct", async () => {
  const { terrainReading } = await import("../landscape/terrain-reading.ts");
  const { sectionCanopy } = await import("../landscape/profile.ts");
  const site = make(6);
  const v = {
    site,
    probe: [1.5, 0.5],
    data: { cover: { canopy: {} } },
    maps: {},
    u: { format: (n) => n + " ft" },
    ground,
  };
  site.dataset.source = { class: "bare-earth", name: "swissALTI3D", date: "2018, 2024", nativeSpacing: 2 };
  assert.match(terrainReading(v, 0), /Tile editions.*2018, 2024/);
  assert.ok(sectionCanopy(v));
  site.dataset.proposedGrade = true;
  assert.equal(sectionCanopy(v), undefined);
  site.dataset.proposedGrade = false;
  site.dataset.source = { class: "surface", name: "<img onerror=alert()>", verticalDatum: "<svg>" };
  const text = terrainReading(v, NaN);
  assert.doesNotMatch(text, /<img|<svg/);
  assert.match(text, /Surface model · No elevation here/);
  assert.equal(sectionCanopy(v), undefined);
});

test("a clipped edge keeps the probe in scale and counts missing support", () => {
  const site = make(4);
  site.boundary = [
    [1.1, 0],
    [3.9, 0],
    [3.9, 2],
    [1.1, 2],
  ];
  site.dataset.elevations.set([100, 0, 0, 0, 100, 0, 0, 0]);
  const values = (x) => [...stations(site, [x, 1])].map((p) => ground(p.east, 1, site.dataset));
  assert.ok(Math.abs(values(1.2)[0] - 30) < 1e-8);
  site.dataset.elevations[0] = -32768;
  assert.ok(Number.isNaN(values(1.2)[0]));
  assert.equal(values(3.8).length, 4);
});

test("a contour cannot cross missing ground between decimated corners", () => {
  const { dataset: d } = make(702);
  d.rows = d.height = 3;
  d.elevations = Float32Array.from({ length: 3 * d.columns }, (_, i) => i % d.columns);
  const { contourData } = host.window.LandformTerrain;
  const crosses = (grid) => contourData(grid, 5).lines.some((c) => c.level === 5);
  assert.ok(crosses(d));
  const elevations = d.elevations.slice();
  elevations[d.columns + 5] = -32768;
  assert.equal(crosses({ ...d, elevations }), false);
});

test("mixed surface pitch and inferred terrain keep their own provenance", async () => {
  const { terrainReading } = await import("../landscape/terrain-reading.ts");
  const site = make(5);
  const v = { site, probe: [1.5, 0.5], ground, data: {}, u: { format: (n) => n + " ft" } };
  site.dataset.live = true;
  site.dataset.source = { name: "Copernicus DEM GLO-30 / GLO-90", class: "surface", nativeSpacing: 90 };
  assert.match(terrainReading(v, 100), /Mixed 30 \/ 90 m · local pitch unknown/);
  site.dataset.source = { name: "Google GEM-15 v1.1 experimental terrain model", class: "reconnaissance" };
  assert.match(terrainReading(v, 100), /Modeled ground/);
  assert.match(terrainReading(v, 100), /Metres at delivery/);
});

test("the Mill Creek hatch cannot reveal slope or shade through a simulated hole", () => {
  const layers = [];
  const context = {
    createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(4 * width * height) }),
    putImageData: (image) => layers.push(image),
  };
  host.document.createElement = () => ({ getContext: () => context, toDataURL: () => "local" });
  host.window.LandformTerrain.baseLayers();
  const [shade, slope] = layers;
  const alpha = (layer, x, y) => {
    const col = Math.round(((x + 400) / 2000) * (layer.width - 1));
    const row = Math.round(((y + 550) / 1825) * (layer.height - 1));
    return layer.data[4 * (row * layer.width + col) + 3];
  };
  assert.equal(alpha(shade, 908, 479), 0);
  assert.equal(alpha(slope, 908, 479), 0);
  assert.equal(alpha(slope, 836, 479), 0);
  assert.equal(alpha(shade, 800, 479), 255);
});
