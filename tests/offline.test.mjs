import assert from "node:assert/strict";
import test from "node:test";
import { transform } from "../field-io.mjs";
import { emptyEdits, emptyEvidence } from "../landscape/model.ts";
import { defaults } from "../landscape/paint.ts";
import { decodeStudy, encodeStudy, restoreProjection, validateImage } from "../landscape/offline-codec.ts";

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
    restoreProjection(
      { dataset: { live: true, crs: "EPSG:4326", referenceFrame: [1, 2, 3, 4] } },
      transform,
    ),
  );
});
