import { test } from "node:test";
import assert from "node:assert/strict";
import proj4 from "proj4";
import { signals } from "../landscape/atlas-signals.ts";
import { registerMap } from "../landscape/atlas-comparison.ts";
import { layout } from "../landscape/atlas-crops-raster.ts";
import { previewArea, resetArea, useArea } from "../landscape/atlas-imagery-area.ts";
import { atlasCaption, atlasPanel } from "../landscape/atlas-view.ts";
import { defaultsAtlas, initialize, menus } from "../landscape/atlas.ts";
import { emptyEvidence } from "../landscape/model.ts";
import { study } from "../scripts/atlas-crops-frame.mjs";

const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const boundary = [
  [0, 0],
  [150, 0],
  [150, 200],
  [0, 200],
];
const format = (v, u, d) => Number(v.toFixed(d)) + " " + u;
const units = { format, factor: () => 1, symbol: (u) => u };
function view(lens, id, layers = {}) {
  return {
    atlas: { ...defaultsAtlas(false), lens, id, layers },
    site: { boundary },
    data: emptyEvidence(),
    probe: [50, 50],
    u: units,
  };
}
const grid = (value, label, unit) => ({
  left: 0,
  top: 0,
  width: 150,
  height: 200,
  columns: 1,
  rows: 1,
  values: [value],
  legend: [{ value, label, color: "#003300" }],
  unit,
});
const layer = (...frames) => ({ frames: frames.map(([date, ...rest]) => ({ date, grid: grid(...rest) })) });
test("pond comparisons preserve zero, gaps and the requested radar day without claiming an observation date", () => {
  const v = view("water", "opera", {
    nwi: { features: [{ kind: "polygon", paths: [boundary], label: "Freshwater Pond" }] },
    jrc: { date: "1984–2024", ...layer(["2024", 0]) },
    opera: layer(["2025-03-04", 0, "Land"], ["2025-07-17", 1, "Open water"]),
  });
  const first = signals(v)[0];
  assert.equal(first.source, "jrc");
  assert.match(first.body, /0%/);
  assert.match(first.body, /OPERA preview.*land.*requested catalog day 2025-03-04.*observation day unverified/i);
  assert.doesNotMatch(first.body, /classified|land on /i);
  assert.deepEqual(first.inputs.at(-1), { id: "opera", date: "2025-03-04" });
  v.atlas.index = 1;
  const next = signals(v)[0];
  assert.match(next.body, /OPERA preview.*open water.*requested catalog day 2025-07-17.*observation day unverified/i);
  assert.doesNotMatch(next.body, /classified|water on |2025-03-04/i);
  assert.deepEqual(next.inputs.at(-1), { id: "opera", date: "2025-07-17" });
  v.atlas.layers.jrc.frames[0].grid.values[0] = null;
  assert.doesNotMatch(signals(v)[0].body, /JRC|0%|Both/);
  v.atlas.layers.opera.frames[1].grid.values[0] = null;
  assert.deepEqual(signals(v), []);
});
test("channel distance excludes connectors and retains catchment limits, crossing points stay candidates", () => {
  const v = view("water", "usgs3dhp", {
    usgs3dhp: {
      features: [
        {
          kind: "line",
          label: "Waterbody Connector",
          paths: [
            [
              [50, 0],
              [50, 100],
            ],
          ],
        },
        {
          kind: "line",
          label: "Channel Line",
          paths: [
            [
              [100, 0],
              [100, 100],
            ],
          ],
        },
      ],
    },
    crossings: { features: [{ kind: "point", paths: [[[55, 50]]] }] },
  });
  v.data.terrain = { areaFt2: grid(87120), partial: grid(1) };
  const [crossing, channel] = signals(v);
  assert.match(crossing.body, /possible.*5 ft/);
  assert.match(channel.body, /2 acres.*partial catchment.*50 ft/);
  v.probe = [-3, 44];
  assert.deepEqual(signals(v), []);
});
test("soil moisture and modeled vegetation remain at the probe", () => {
  const v = view("plant", "plants", { landfire: layer(["2024", 7406, "Oak forest"]) });
  v.data.soils.units = [{ rings: [boundary], drainage: "Well drained" }];
  v.data.terrain = { wetness: grid(7.08), partial: grid(1) };
  const [community, soil] = signals(v);
  assert.match(community.body, /2024.*Oak forest.*well drained/);
  assert.match(soil.body, /7.1.*partial/);
  v.data.soils.units = [];
  assert.deepEqual(signals(v), []);
});
test("calendar preserves no-check months and separates wider Bee Lab years", () => {
  const v = view("wildlife", "gbif");
  initialize(v.atlas, study);
  v.atlas.month = 1;
  assert.match(signals(v)[0].body, /0 of [1-9].*open flowers/);
  v.atlas.month = 4;
  const [flowers, bees] = signals(v);
  assert.match(flowers.body, /No yes\/no flower checks/);
  assert.match(bees.body, /145 records.*2006, 2018/);
  assert.ok(!bees.body.includes("191"));
});
test("annual map and clear vegetation signals honor current year and masked cells", () => {
  const v = view("field", "cdl", {
    cdl: layer(["2023", 1, "Corn"], ["2024", 5, "Soybeans"], ["2025", 5, "Soybeans"]),
    hls: layer(
      ["2024-06-13", 0.2, "", "NDVI"],
      ["2025-06-11", 0.64, "", "NDVI"],
      ["2025-07-19", null, "", "NDVI"],
    ),
  });
  v.atlas.origin.hls = "sample";
  v.atlas.index = 1;
  assert.match(signals(v)[0].body, /2023.*Corn.*2024.*Soybeans.*30 m to 10 m/);
  assert.doesNotMatch(signals(v)[1].body, /2025/);
  v.atlas.id = "hls";
  assert.match(signals(v)[1].body, /0.20.*2024-06-13.*0.64.*2025-06-11/);
  v.atlas.index = 2;
  assert.match(signals(v)[1].body, /2025-07-19.*unavailable/);
  v.atlas.index = 0;
  v.atlas.id = "cdl";
  assert.deepEqual(signals(v), []);
});
test("the packaged HLS reference labels its saved study cell center reading", () => {
  const v = view("field", "hls");
  v.site = study;
  v.probe = [2056, 1291];
  initialize(v.atlas, study);
  v.atlas.visible = ["hls"];
  v.atlas.index = v.atlas.layers.hls.frames.length - 1;
  assert.match(atlasCaption(v), /Study cell center · 0\.461 NDVI/);
  assert.match(
    atlasPanel({ ...v, demo: true, maps: {}, edits: { marks: [] } }, []),
    /Study cell center<\/span> <b>0\.461 NDVI/,
  );
  assert.match(signals(v).find((s) => s.source === "hls").body, /study cell center/i);
  v.atlas.pin = v.atlas.layers.hls.frames.findIndex((f) => f.date === "2026-04-27");
  assert.match(atlasCaption(v), /2026-04-27.*2026-12-08.*Study cell center · 0\.35 NDVI \/ 0\.461 NDVI/);
  const panel = atlasPanel({ ...v, demo: true, maps: {}, edits: { marks: [] } }, []);
  assert.match(panel, /Visual comparison only\. Both dates need verified native S30 grids and bands\./);
  assert.doesNotMatch(panel, /Compare the same month|Mean change from left to right/);
  const signal = signals(v).find((s) => s.source === "hls");
  assert.match(signal.body, /Study cell center NDVI was 0\.46 on 2026-12-08/);
  assert.doesNotMatch(signal.body, /2025-12-15/);
});
test("pinned sample HLS dates never substitute a seasonal match or imply verified support", () => {
  const v = view("field", "hls", {
    hls: layer(
      ["2025-12-15", 0.24, "", "NDVI"],
      ["2026-04-10", 0.72, "", "NDVI"],
      ["2026-12-08", 0.44, "", "NDVI"],
    ),
  });
  v.atlas.origin.hls = "sample";
  v.atlas.index = 2;
  for (const pin of [1, 0]) {
    v.atlas.pin = pin;
    const [signal] = signals(v);
    assert.equal(signal.title, "Usable vegetation sample");
    assert.match(signal.body, /Study cell center NDVI was 0\.44 on 2026-12-08/);
    assert.doesNotMatch(signal.body, /2025-12-15|2026-04-10/);
  }
  v.atlas.layers.hls.frames[2].grid.values[0] = null;
  assert.match(signals(v)[0].body, /2026-12-08.*unavailable/);
});
test("resized live HLS references never supply a probe signal in Fields or satellite evidence", () => {
  const v = view("field", "hls", {
    hls: layer(["2025-01-01", 0, "", "NDVI"], ["2026-01-30", 0.5, "", "NDVI"]),
  });
  v.atlas.origin.hls = "live";
  v.atlas.index = 1;
  assert.deepEqual(signals(v), []);
  v.atlas.id = "cdl";
  assert.deepEqual(signals(v), []);
  v.atlas.lens = "model";
  v.atlas.id = "alphaearth";
  v.atlas.layers.alphaearth = { date: "2025 · 2026", ...layer(["2025", 0], ["2026", 0.2]) };
  assert.deepEqual(signals(v), []);
});
test("live HLS probe comparisons require the same native support, grid and season as the map", () => {
  const plan = layout(
    {
      ...grid(null),
      boundary,
      toGeo: (x, y) =>
        proj4("EPSG:32617", "EPSG:4326", [590130 + (x - 75) * 0.3048, 3985500 - (y - 100) * 0.3048]),
    },
    30,
  );
  function native(date, pixels = plan.indices, tile = "T17SNV") {
    const recent = date.startsWith("2026");
    const frame = {
      date,
      grid: { ...plan.grid, legend: [], unit: "NDVI", values: Array(4).fill(recent ? 0.5 : 0) },
    };
    const pixel = [1000, recent ? 3000 : 1000, 2000, 4000, 0, 255];
    return registerMap(frame, plan, "2x2", Uint16Array.from(pixels), {
      proof: {
        date,
        tile,
        scene: tile + date,
        epsg: 32617,
        originX: 499980,
        originY: 4000020,
        frame: {
          epsg: 32617,
          west: 590100,
          north: 3985530,
          east: 590160,
          south: 3985470,
          columns: 2,
          rows: 2,
        },
      },
      samples: Int16Array.from(Array(4).fill(pixel).flat()),
      epoch: null,
    });
  }
  const earlier = native("2025-01-01");
  const frames = [earlier, native("2026-01-15"), native("2026-04-27")];
  const v = view("field", "hls", { hls: { id: "hls", evidence: "observed", scope: "study", frames } });
  v.atlas.origin.hls = "live";
  v.atlas.index = 1;
  assert.match(signals(v)[0].body, /0\.00 on 2025-01-01 and 0\.50 on 2026-01-15/);
  v.atlas.pin = 2;
  assert.equal(signals(v)[0].title, "Usable vegetation sample");
  v.atlas.pin = 0;
  previewArea(v, 50);
  assert.equal(useArea(v, frames[1].grid), true);
  assert.doesNotMatch(signals(v)[0].body, /2025-01-01/);
  resetArea(v.atlas);
  assert.match(signals(v)[0].body, /2025-01-01/);
  v.atlas.visible = ["hls"];
  frames[0] = structuredClone(earlier);
  const panel = atlasPanel({ ...v, demo: true, maps: {}, edits: { marks: [] } }, []);
  assert.match(panel, /Left · Visual only.*Right · .*Fmask 0.*NDVI 0\.500/);
  assert.match(atlasCaption(v), /Probe · Visual only \/ 0\.5 NDVI/);
  v.atlas.pin = -1;
  for (frames[0] of [structuredClone(earlier), native("2025-01-01", undefined, "T17SPV")]) {
    assert.doesNotMatch(signals(v)[0].body, /2025-01-01/);
  }
  frames[0] = earlier;
  frames[1] = native("2026-01-16");
  assert.doesNotMatch(signals(v)[0].body, /2025-01-01/);
  frames[0] = native("2025-01-01", [0, 0, 0, 0]);
  frames[1] = native("2026-01-10", [0, 0, 0, 0]);
  assert.doesNotMatch(signals(v)[0].body, /2025-01-01/);
  frames[1].grid.left++;
  assert.deepEqual(signals(v), []);
});
test("annual vectors reference the correct period and distinguish similarity from change", () => {
  const v = view("model", "alphaearth", {
    alphaearth: {
      date: "2017 · 2020 · 2025",
      ...layer(["2020", 0.172, "", "distance"], ["2025", 0.523, "", "distance"]),
    },
    nlcd: layer(["2017", 1, "Pasture"], ["2020", 2, "Crop"], ["2025", 3, "Developed"]),
  });
  for (const map of ["nlcd", "cdl"]) {
    if (map === "cdl") {
      v.atlas.layers.cdl = v.atlas.layers.nlcd;
      delete v.atlas.layers.nlcd;
    }
    const note = signals(v)[0];
    assert.match(note.body, /0\.172 since 2017.*Crop in 2020 for visual context/i);
    assert.doesNotMatch(note.body, /Pasture|after/i);
    assert.deepEqual(
      note.inputs.filter((o) => o.id === map),
      [{ id: map, date: "2020" }],
    );
  }
  v.atlas.layers.alphaearth.frames[0].grid.unit = "similarity";
  assert.match(signals(v)[0].body, /Similarity.*2025 reference.*Crop/);
  v.atlas.index = 1;
  assert.match(signals(v)[0].body, /Developed/);
  v.atlas.layers.alphaearth.frames[1].grid.values[0] = null;
  assert.deepEqual(signals(v), []);
});
test("partial climate series identify comparable months without claiming an annual difference", () => {
  const series = (date, label, values) => ({ date, series: [{ label, values, dates: months, unit: "in" }] });
  const rain = Array(12).fill(1);
  rain[3] = 0;
  const v = view("climate", "prism", {
    prism: series("1991–2020", "Normal rainfall", Array(12).fill(1)),
    gridmet: series("2025", "Monthly rain", rain),
  });
  assert.match(signals(v)[0].body, /1 in below/);
  assert.deepEqual(signals(v)[0].inputs, [
    { id: "prism", date: "1991–2020" },
    { id: "gridmet", date: "2025" },
  ]);
  v.atlas.layers.gridmet.weather = { months: rain.map((_, i) => ({ sum: i === 3 ? null : 25.4 })) };
  assert.equal(signals(v).length, 1);
  assert.match(signals(v)[0].body, /11 months/);
  delete v.atlas.layers.gridmet.weather;
  rain[10] = null;
  const list = signals(v);
  assert.equal(list.length, 1);
  assert.match(list[0].title, /Apr/);
  assert.match(list[0].body, /0 in.*11 months/);
  rain.fill(null);
  assert.deepEqual(signals(v), []);
});
test("recommendations are bounded and link to valid lens destinations", () => {
  const v = view("water", "nwi");
  v.site = study;
  v.probe = [2056, 1291];
  initialize(v.atlas, study);
  for (const [lens, menu] of Object.entries(menus)) {
    v.atlas.lens = lens;
    for (const id of menu) {
      v.atlas.id = id;
      v.atlas.index = Math.max(0, (v.atlas.layers[id]?.frames?.length ?? 1) - 1);
      for (const s of signals(v)) {
        assert.ok(menu.includes(s.source), lens + " → " + s.source);
        assert.ok(s.body.length < 300);
        assert.doesNotMatch(s.body, /undefined|null|NaN/);
      }
    }
  }
});
