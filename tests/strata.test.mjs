import test from "node:test";
import assert from "node:assert/strict";
import { strata } from "../landscape/strata.ts";
const box = (a = 0, b = 256) => [
  [a, 0],
  [b, 0],
  [b, 100],
  [a, 100],
];
const soil = {
  symbol: "CaB",
  hsg: "C",
  rings: [box()],
  horizons: [
    { topCm: 0, bottomCm: 20, texture: "Clay", ksat: 0 },
    { topCm: 35, bottomCm: 260, texture: "Sand", ksat: 11 },
  ],
};
const rock = { name: "Gneiss", rings: [box()], color: "#123456" };
function state(soils = [soil], rocks = [rock]) {
  return {
    site: { boundary: box() },
    probe: [97, 50],
    data: { soils: { units: soils }, geology: { units: rocks } },
  };
}
test("west–east probe, ground-relative depths, gaps, clipped base and zero Ksat", () => {
  const html = strata(state());
  assert.match(html, /role="img" aria-label="West to east/);
  assert.match(html, /grid-template-columns:44px minmax\(0,1fr\) 6px/);
  assert.match(html, /circle cx="97"/);
  assert.match(html, /fill="#123456" d="M0 4H256V17H0Z"/);
  assert.match(html, /M0 44H256V52H0Z/);
  assert.match(html, /M0 58H256V124H0Z/);
  assert.match(html, /Top Ksat 0 µm\/s/);
  assert.match(html, /HSG C/);
  assert.match(html, /Gneiss/);
  assert.match(html, /location only/);
});
test("holes and concave outlines limit the profile even when mapped polygons extend outside", () => {
  const v = state([{ ...soil, rings: [box(), box(80, 110)] }]);
  v.site.boundary = [
    [0, 0],
    [256, 0],
    [256, 100],
    [170, 100],
    [170, 25],
    [140, 25],
    [140, 100],
    [0, 100],
  ];
  let html = strata(v);
  assert.match(html, /fill="#123456" d="M0 4H80V17H0ZM80 4H110V17H80ZM110 4H140V17H110ZM170 4H256V17H170Z"/);
  assert.match(html, /Unmapped soil · Top Ksat unknown/);
  assert.doesNotMatch(html, /M80 44H110V52/);
  v.probe = [230, 80];
  html = strata(v);
  assert.match(html, /circle cx="230"/);
  assert.match(html, /Top Ksat 0 µm\/s/);
});
test("point-only geology never supplies mapped evidence and missing top layers stay unknown", () => {
  const v = state([{ ...soil, horizons: soil.horizons.slice(1) }], []);
  v.data.geology.point = { xy: v.probe, records: [rock] };
  const html = strata(v);
  assert.match(html, /Unmapped geology/);
  assert.match(html, /Top Ksat unknown/);
  assert.doesNotMatch(html, /Gneiss|11 µm/);
  const bare = strata(state([{ ...soil, horizons: [] }]));
  assert.match(bare, /No mapped horizons/);
  assert.doesNotMatch(bare, /200<\/text>/);
  assert.match(strata(state([], [])), /No soil or geologic polygons/);
});
test("upstream labels cannot add markup or arbitrary SVG paints", () => {
  const html = strata(
    state(
      [{ ...soil, symbol: "<script>", hsg: "__proto__" }],
      [{ ...rock, name: '<a href="bad">', color: "url(unsafe)" }],
    ),
  );
  assert.doesNotMatch(html, /<script>|<a |unsafe|\[object Object\]/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&lt;a href=&quot;bad&quot;&gt;/);
});
test("dense polygons collapse into a bounded number of SVG elements and honor map paint order", () => {
  const many = Array.from({ length: 500 }, (_, i) => ({
    ...rock,
    name: "Layer " + i,
    rings: [box(i % 256, (i % 256) + 1)],
  }));
  const html = strata(state([soil], many));
  assert.match(html, /Layer 353/);
  assert.ok(html.match(/<path /g).length < 20);
  assert.ok(html.length < 45000);
});
