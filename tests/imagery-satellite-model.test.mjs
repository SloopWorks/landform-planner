import assert from "node:assert/strict";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import { loadGlobalImagery } from "../global-terrain.mjs";
import { training } from "../landscape/fusion-labels.ts";
import { prepareFusion, refineFusion } from "../landscape/fusion.ts";
import { samples } from "../landscape/inference-labels.ts";
import { infer, overview } from "../landscape/inference.ts";
import { emptyEdits, emptyEvidence } from "../landscape/model.ts";
import { feature, install } from "./fixtures/sentinel-scenes.mjs";

// A 16.2 km × 570 m outline with the usual 8% padding and a 30 m terrain grid.
// The default 768-column Sentinel overview misses both 20 m cloud strips
// and both 10 m color holes. Each model re-centers its own crop across them.
const frame = {
  epsg: 32631, west: 490590, south: 5998410, east: 509400, north: 6001590,
  columns: 627, rows: 106, lat: 54, lon: 3,
  toGeographic: (x, y) => [3 + (x - 500000) / 1e5, 54 + (y - 6000000) / 1e5],
};
const cloudy = x => [492760, 495260].includes(20 * Math.floor(x / 20));
const missing = x => [493920, 496220].includes(10 * Math.floor(x / 10));
const grass = [45, 133, 66], water = [12, 70, 163];
const feet = m => m / 0.3048;
const rectangle = (x, w) => [[x, 1305], [x + w, 1305], [x + w, 1875], [x, 1875]].map(p => p.map(feet));

// The newer observation is cloudy in the east. The earlier one contributes
// water there. Both dates lack support at the four narrow strips.
function raster(mask, recent) {
  const step = mask ? 20 : 10, bands = mask ? 1 : 3;
  const width = 18820 / step, height = 3200 / step;
  const row = new Uint8Array(width * bands);
  for (let i = 0; i < width; i++) {
    const x = 490580 + i * step;
    if (mask) row[i] = cloudy(x) || (recent && x >= 500000) ? 9 : recent ? 4 : 6;
    else if (!missing(x)) row.set(recent ? grass : water, 3 * i);
  }
  const pixels = new Uint8Array(row.length * height);
  for (let i = 0; i < height; i++) pixels.set(row, i * row.length);
  return writeArrayBuffer(pixels, {
    width, height, BitsPerSample: Array(bands).fill(8), SamplesPerPixel: bands,
    SampleFormat: Array(bands).fill(1), PhotometricInterpretation: mask ? 1 : 2,
    GTModelTypeGeoKey: 1, GTRasterTypeGeoKey: 1, ProjectedCSTypeGeoKey: frame.epsg,
    ModelPixelScale: [step, step, 0], ModelTiepoint: [0, 0, 0, 490580, 6001600, 0],
  });
}

// Use the actual composited bytes for the decoded image. All rows are
// identical. Even ideal nearest-center sampling cannot recover skipped gaps.
function browser(t, inspection, pixels) {
  const saved = { Image: globalThis.Image, LandformDetail: globalThis.LandformDetail };
  t.after(() => Object.assign(globalThis, saved));
  globalThis.LandformDetail = { request: async () => null };
  globalThis.Image = class {
    naturalWidth = inspection.columns;
    naturalHeight = inspection.rows;
    async decode() {}
  };
  globalThis.document.createElement = () => ({
    getContext: () => ({
      drawImage(image, ...crop) { this.crop = crop; },
      getImageData(_x, _y, w, h) {
        const [left, , width] = this.crop;
        const data = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < w * h; i++) {
          const j = Math.floor(left + ((i % w) + 0.5) * width / w);
          data.set(pixels.subarray(4 * j, 4 * j + 4), 4 * i);
        }
        return { data };
      },
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(4 * w * h) }),
      putImageData() {}, fillText() {}, strokeRect() {}, fillRect() {},
      measureText: () => ({ width: 10 }),
    }),
    toDataURL: () => "data:image/jpeg;base64,/9j/AA==",
  });
}

const easting = (grid, i) =>
  frame.west + 0.3048 * (grid.left + ((i % grid.columns) + 0.5) * grid.width / grid.columns);
function unsupported(grid, i) {
  const x = easting(grid, i);
  return cloudy(x) || missing(x);
}

function checkSuggestions({ classes, agreement }) {
  assert.equal(classes.values[0], 30, "newer clear grass in the west");
  assert.equal(classes.values.at(-1), 80, "earlier clear water in the east");
  for (const gap of [cloudy, missing]) {
    const indices = Array.from({ length: classes.columns }, (_, i) => i).filter(i => gap(easting(classes, i)));
    assert.ok(indices.length > 0, "model centers must exercise " + gap.name + " samples");
    for (const x of indices) {
      for (let i = x; i < classes.values.length; i += classes.columns) {
        assert.equal(classes.values[i], 0, "suggestion inside " + gap.name + " strip");
        assert.ok(Number.isNaN(agreement.values[i]));
      }
    }
  }
}

test("Sentinel model crops keep native support between clear overview centers", async t => {
  const [older, recent] = [1, 2].map(day => feature(day, 0, "31/U/DT", frame.epsg));
  const tiles = new Map();
  const logs = install(t, [older, recent], (id, mask) => {
    const key = id + mask;
    if (!tiles.has(key)) tiles.set(key, raster(mask, id === recent.id));
    return tiles.get(key);
  });
  const image = await loadGlobalImagery({ frame });
  const { inspection } = image;
  assert.equal(image.coverage, 1);
  assert.deepEqual(image.contributions.map(c => c.date), ["2024-06-02", "2024-06-01"]);
  assert.ok(inspection.observations.every(o => o.support.classes && o.support.gaps));
  const reads = logs.requests.length;
  browser(t, inspection, logs.displays.at(-1));
  const dataset = {
    live: true, crs: "EPSG:32631", referenceFrame: [frame.west, frame.south, frame.east, frame.north],
    width: feet(frame.east - frame.west), height: feet(frame.north - frame.south), spacing: feet(30),
    aerial: "data:image/png;base64,AA==", aerialType: "Satellite imagery", aerialDate: image.date,
    aerialCredit: image.credit, aerialNativeSpacing: image.nativeSpacing, imageryCoverage: image.coverage,
    imageryContributions: image.contributions.map(({ date, pixels }) => ({ date, percent: 100 * pixels / image.totalPixels })),
    detailSource: { imagerySpacing: feet(10), overviewImagerySpacing: feet(image.sampleSpacing) },
  };
  Object.defineProperty(dataset, "satelliteOverview", { value: inspection, configurable: true });
  const site = { dataset, boundary: rectangle(1310, 16200) };
  const signal = new AbortController().signal, data = emptyEvidence(), edits = emptyEdits();
  edits.patches = [
    { kind: "grass", ring: rectangle(1970, 420) },
    { kind: "water", ring: rectangle(13910, 420) },
  ];

  await t.test("local labels and estimates exclude native cloud and color holes", async () => {
    const photo = await overview(site, signal);
    const { train, test: held } = await samples(photo.frame, site.boundary, photo.rgba, data, edits, signal);
    const result = await infer(site, data, edits, signal);
    assert.ok(result.summary.includes(image.credit));
    checkSuggestions(result);
    for (const group of [...train, ...held]) {
      assert.ok(group.pixels.every(i => !unsupported(photo.frame, i)));
    }
  });

  await t.test("review skips unsupported IDs and preserves both original dates", async () => {
    const fusion = await prepareFusion(site, data, edits, signal);
    assert.match(fusion.source, /Sentinel-2 · overview/);
    // Centers 2 (493925 m) and 3 (495275 m) fall on missing color and cloud.
    assert.deepEqual(fusion.request.cells.map(c => c.id), [1, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const labels = [{ id: 1, code: 30 }, { id: 10, code: 80 }];
    const { groups, accepted } = await training(fusion, labels, signal);
    assert.equal(accepted, 2);
    for (const group of groups) assert.ok(group.pixels.every(i => !unsupported(fusion.frame, i)));
    checkSuggestions(await refineFusion(fusion, labels, signal));
  });
  await t.test("an unsupported winning date stays blank even above a clear older scene", async () => {
    const [recent, prior] = inspection.observations;
    const support = recent.support;
    recent.support = null;
    try {
      const photo = await overview(site, signal);
      const west = 8;
      const east = photo.frame.columns - 9;
      assert.ok(easting(photo.frame, west) < 500000 && easting(photo.frame, east) > 500000);
      assert.equal(prior.rgba[3], 255, "the older observation was clear to the west");
      assert.equal(photo.rgba[4 * west + 3], 0, "no substitution of the older date");
      assert.deepEqual([...photo.rgba.slice(4 * east, 4 * east + 4)], [...water, 255]);
    } finally {
      recent.support = support;
    }
  });

  await t.test("retiring the inspection cancels a pending model and any prepared review", async () => {
    const fusion = await prepareFusion(site, data, edits, signal);
    const request = infer(site, data, edits, signal);
    delete dataset.satelliteOverview;
    await assert.rejects(request, { name: "AbortError" });
    await assert.rejects(refineFusion(fusion, [], signal), { name: "AbortError" });
  });

  assert.equal(logs.requests.length, reads, "model masks must not trigger a new lookup");
});
