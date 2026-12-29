import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import { surveyProfiles } from "../worker/soil-profiles.ts";
import { handleSoils } from "../worker/soils.ts";
import { textureAtCenter } from "../landscape/soils.ts";
import { decodeStudy } from "../landscape/study.ts";

const header = [{ mukey: "101", cokey: "201" }];
const primary = {
  mukey: "101",
  cokey: "201",
  compname: "Codorus",
  comppct_r: "85",
  water_l: "0",
  water_r: "38",
  water_h: "61",
  hydgrp: "B/D",
  drainagecl: "Somewhat poorly drained",
};
const secondary = { mukey: "101", cokey: "202", compname: "Another", comppct_r: "5" };
const top = {
  cokey: "201",
  hzdept_r: "0",
  hzdepb_r: "20",
  hzdepb_l: "18",
  hzdepb_h: "22",
  hzname: "A",
  texdesc: "Loam",
  ksat_r: "9",
  ksat_l: "4",
  ksat_h: "14",
  ph1to1h2o_r: "5.5",
  sandtotal_r: "63",
  claytotal_r: "20",
  silttotal_r: "17",
  fragvol_r: "0",
  om_r: "0",
  dbthirdbar_r: "1.2",
  awc_r: "0.13",
  wthirdbar_r: "15.5",
  wfifteenbar_r: "5",
  wsatiated_r: "39",
};
test("every component retains independent water, restrictions, texture, hydraulic and chemical measurements", async () => {
  const p = await surveyProfiles(header, async (limit, sql) => {
    if (sql.includes("FROM component c")) {
      assert.equal(limit, 1200);
      assert.match(sql, /s.soimoiststat='Wet'/);
      return [
        primary,
        { ...secondary, reskind: "Paralithic bedrock", resdept_r: "70", resdept_l: "50", resdept_h: "100" },
        { ...secondary, reskind: "Lithic bedrock", resdept_r: "130" },
      ];
    }
    assert.equal(limit, 2400);
    assert.match(sql, /COUNT\(fragvol_r\)=COUNT\(\*\)/);
    assert.match(sql, /h.cokey IN \(201,202\)/);
    return [
      top,
      {
        cokey: "202",
        hzdept_r: "0",
        hzdepb_r: "70",
        hzname: "C",
        fragvol_r: "103",
        awc_r: "1.2",
        ksat_r: "0.4",
        ph1to1h2o_r: "-2",
        ksat_l: "0",
        ksat_h: null,
      },
    ];
  });
  assert.equal(p.detailsUnavailable, false);
  const [a, b] = p.byUnit.get("101");
  assert.equal(a.name, "Codorus");
  assert.equal(a.waterTableCm, 38);
  assert.deepEqual(a.waterRangeCm, [0, 61]);
  assert.equal(a.hsg, "B/D");
  assert.equal(a.drainage, "Somewhat poorly drained");
  assert.deepEqual(a.horizons, [
    {
      name: "A",
      topCm: 0,
      bottomCm: 20,
      texture: "Loam",
      ksat: 9,
      sandPct: 63,
      siltPct: 17,
      clayPct: 20,
      fragmentsPct: 0,
      ph: 5.5,
      omPct: 0,
      awc: 0.13,
      fieldCapacityPct: 15.5,
      wiltingPointPct: 5,
      saturationPct: 39,
      bulkDensity: 1.2,
      rangeKind: "survey-low-high",
      ranges: { bottomCm: [18, 22], ksat: [4, 14] },
    },
  ]);
  assert.equal(b.waterTableCm, null);
  assert.equal(b.share, 5);
  assert.deepEqual(b.restrictions, [
    { kind: "Paralithic bedrock", lowCm: 50, depthCm: 70, highCm: 100 },
    { kind: "Lithic bedrock", lowCm: null, depthCm: 130, highCm: null },
  ]);
  const layer = b.horizons[0];
  assert.equal(layer.fragmentsPct, null);
  assert.equal(layer.ph, null);
  assert.equal(layer.awc, null);
  assert.equal(layer.ksat, 0.4);
  assert.deepEqual(layer.ranges.ksat, [0, null]);
  assert.equal(layer.rangeKind, "survey-low-high");
  assert.equal(layer.texture, "Unknown");
});

test("incomplete or inconsistent catalogs only look up the primary key, never interpolate or expand IDs", async () => {
  for (const suspect of [
    [],
    [secondary],
    [{ ...primary, cokey: "201) OR 1=1" }],
    [{ ...primary, mukey: "999" }],
  ]) {
    const p = await surveyProfiles(header, async (_, sql) => {
      if (sql.includes("FROM component c")) return suspect;
      assert.match(sql, /h.cokey IN \(201\)/);
      return [top];
    });
    assert.ok(p.detailsUnavailable);
    assert.equal(p.byUnit.size, 0);
    assert.equal(p.grouped.get("201")[0].texture, "Loam");
  }
  await assert.rejects(
    surveyProfiles([{ mukey: "non-numeric" }], () => assert.fail("should not fetch")),
    /key/,
  );
});

test("an oversized horizon group retains primary data and secondary restrictions without invented layers", async () => {
  const p = await surveyProfiles(header, async (_, sql) => {
    if (sql.includes("FROM component c"))
      return [primary, { ...secondary, reskind: "Lithic bedrock", resdept_r: "120" }];
    if (sql.includes("201,202")) throw Error("too many horizons");
    return [top];
  });
  const [a, b] = p.byUnit.get("101");
  assert.equal(a.horizons.length, 1);
  assert.ok(p.detailsUnavailable);
  assert.equal(b.restrictions[0].depthCm, 120);
  assert.deepEqual(b.horizons, []);
});
test("Transou study preserves registered units and exposes all USDA component records offline", async () => {
  const source = await readFile(new URL("../assets/transou-landscape.js", import.meta.url), "utf8");
  const original = JSON.parse(source.split("window.LandformStudyData=")[1].trim().replace(/;$/, ""));
  const {
    soils: { units },
  } = decodeStudy(original);
  assert.equal(units.length, 21);
  const bySymbol = new Map(units.map((u) => [u.symbol, u]));
  const unique = [...bySymbol.values()];
  assert.equal(unique.length, 12);
  const components = unique.flatMap((u) => u.components);
  assert.equal(new Set(components.map((c) => c.key)).size, 28);
  assert.equal(components.flatMap((c) => c.horizons).length, 128);
  for (const [i, u] of units.entries()) {
    assert.equal(u.horizons, u.components[0].horizons);
    assert.equal(u.component, u.components[0].name);
    assert.deepEqual(u.rings, original.units[i].rings);
    assert.deepEqual(
      u.horizons.map(({ topCm, bottomCm, texture, ksat }) => ({ topCm, bottomCm, texture, ksat })),
      original.units[i].horizons,
    );
    for (const c of u.components) {
      for (const layer of c.horizons) {
        assert.ok(layer.topCm < layer.bottomCm);
        for (const pair of Object.values(layer.ranges ?? {})) assert.equal(pair.length, 2);
      }
    }
  }
  assert.equal(unique.filter((u) => u.components.some((c) => c.restrictions.length)).length, 5);
  assert.equal(unique.filter((u) => u.restrictionCm != null).length, 0);
  const [main, alternative] = bySymbol.get("ClB").components;
  assert.equal(main.share, 90);
  assert.equal(main.horizons[2].clayPct, 52.5);
  assert.deepEqual(main.horizons[2].ranges.clayPct, [35, 70]);
  assert.equal(main.horizons[0].awc, 0.13);
  assert.equal(alternative.share, 3);
  assert.equal(alternative.horizons.at(-1).ksat, 0.03);
  assert.deepEqual(alternative.restrictions, [
    { kind: "Paralithic bedrock", lowCm: 102, depthCm: 122, highCm: 152 },
  ]);
  assert.deepEqual(bySymbol.get("CoA").components[0].waterRangeCm, [15, 61]);
});

const frame = {
  boundary: [
    [0, 0],
    [1000, 0],
    [1000, 1000],
    [0, 1000],
  ],
  toGeo: (x, y) => [10 + x / 100000, 51 - y / 100000],
};
function cell(value) {
  const bytes = writeArrayBuffer(new Uint16Array(16).fill(value), {
    width: 4,
    height: 4,
    BitsPerSample: [16],
    SampleFormat: [1],
    SamplesPerPixel: 1,
    PhotometricInterpretation: 1,
    ModelPixelScale: [0.005, 0.005, 0],
    ModelTiepoint: [0, 0, 0, 10, 51, 0],
    GTRasterTypeGeoKey: 1,
    GTModelTypeGeoKey: 2,
    GeographicTypeGeoKey: 4326,
  });
  return new Response(bytes, { headers: { "Content-Type": "image/tiff" } });
}
test("SoilGrids center samples have six standard depth intervals, bounded concurrency and 90% prediction intervals", async (t) => {
  const urls = new Set();
  let running = 0,
    max = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    const u=new URL(url,"https://planner.example");
    assert.equal(u.pathname,"/api/remote/soilgrids");
    const id = ["property","depth","statistic"].map(k=>u.searchParams.get(k)).join("_");
    urls.add(id);
    running++;
    max = Math.max(max, running);
    await Promise.resolve();
    running--;
    if (id === "sand_5-15cm_mean") return cell(0);
    if (id === "clay_60-100cm_Q0.95") return new Response(null, { status: 503 });
    return cell(id.endsWith("Q0.05") ? 10 : id.endsWith("Q0.95") ? 680 : 245);
  });
  const { centerPoint, centerProfile } = await textureAtCenter(frame, new AbortController().signal);
  assert.equal(urls.size, 34);
  assert.ok(max <= 3);
  assert.deepEqual(centerPoint, [500, 500]);
  assert.deepEqual(
    centerProfile.map((r) => [r.topCm, r.bottomCm]),
    [
      [0, 5],
      [5, 15],
      [15, 30],
      [30, 60],
      [60, 100],
      [100, 200],
    ],
  );
  assert.equal(centerProfile[1].sandPct, null);
  assert.equal(centerProfile[4].ranges.clayPct, undefined);
  assert.deepEqual(centerProfile[5].ranges.clayPct, [1, 68]);
  assert.equal(centerProfile[5].rangeKind, "quantiles-05-95");
  assert.equal(centerProfile[5].clayPct, 24.5);
  assert.equal(centerProfile[5].ksat, null);
});
test("WCS throttling stops pending work and does not assign fabricated soil values", async (t) => {
  let count = 0;
  t.mock.method(globalThis, "fetch", async () => {
    count++;
    return new Response(null, { status: 429 });
  });
  assert.deepEqual(await textureAtCenter(frame, new AbortController().signal), {});
  assert.ok(count <= 3);
});

test(
  "live USDA and ISRIC center records return usable depth profiles",
  { skip: process.env.LANDFORM_LIVE_SOILS !== "1" },
  async () => {
    const response = await handleSoils(
      new Request("https://planner.example/api/soils/ssurgo?bbox=-80.361,36.1681,-80.3607,36.1684"),
    );
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.ok(!data.profilesUnavailable && !data.detailsUnavailable);
    assert.ok(data.units.some((u) => u.components.some((c) => c.horizons.some((h) => h.awc > 0))));
    const global = await textureAtCenter(frame, new AbortController().signal);
    assert.equal(global.centerProfile?.length, 6);
    assert.ok(
      global.centerProfile.every((h) => h.clayPct > 0 && h.sandPct > 0 && h.ranges?.clayPct?.length === 2),
    );
  },
);
