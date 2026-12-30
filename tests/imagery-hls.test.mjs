import assert from "node:assert/strict";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import proj4 from "proj4";
import { loadCrop } from "../landscape/atlas-crops.ts";
import * as comparison from "../landscape/atlas-comparison.ts";
import { signals } from "../landscape/atlas-signals.ts";
import { atlasCaption, atlasPanel } from "../landscape/atlas-view.ts";
import { atlasSections } from "../landscape/legend-study-atlas.ts";
import { classify, defaultsAtlas } from "../landscape/atlas.ts";
import { hlsProof, hlsHeaders } from "../shared/evidence/hls-grid.ts";
import { sceneDate } from "../shared/evidence/hls.ts";

const now = new Date().getUTCFullYear();
const signal = () => new AbortController().signal;
const scene = (year, day = "001", cloud = 0) => {
  const id = "HLS.S30.T17SNV." + year + day + "T000000.v2.0";
  return { id, date: sceneDate(id), cloud };
};
function study(widthM = 120, heightM = widthM, centerX = 590130, centerY = 3985500) {
  const width = widthM / 0.3048,
    height = heightM / 0.3048;
  return {
    left: 0,
    top: 0,
    width,
    height,
    boundary: [
      [0, 0],
      [width, 0],
      [width, height],
      [0, height],
    ],
    toGeo: (x, y) =>
      proj4("EPSG:32617", "EPSG:4326", [
        centerX + x * 0.3048 - widthM / 2,
        centerY - y * 0.3048 + heightM / 2,
      ]),
  };
}
const base = study();
const clear = [1000, 3000, 2000, 4000, 0, 255];
const earlier = [1000, 1000, 2000, 4000, 0, 255];

function native(id, bbox, { sample, change = {}, tags = {}, bands = 6 } = {}) {
  const proof = hlsProof(id, bbox, 32617, id.includes("T17SPV") ? 600000 : 499980, 4000020);
  assert.ok(proof);
  const { columns, rows, west, north, epsg } = proof.frame;
  // geotiff.js writes the 16-bit pattern from Uint16Array. The TIFF tags
  // explicitly declare signed samples, including negative fill values.
  const values = new Uint16Array(columns * rows * bands);
  for (let i = 0; i < columns * rows; ++i) {
    const x = west + 30 * (i % columns) + 15,
      y = north - 30 * Math.floor(i / columns) - 15;
    values.set((sample?.(x, y) ?? clear).slice(0, bands), i * bands);
  }
  const bytes = writeArrayBuffer(values, {
    width: columns,
    height: rows,
    SamplesPerPixel: bands,
    BitsPerSample: Array(bands).fill(16),
    SampleFormat: Array(bands).fill(2),
    PhotometricInterpretation: 1,
    ModelPixelScale: [30, 30, 0],
    ModelTiepoint: [0, 0, 0, west, north, 0],
    GTRasterTypeGeoKey: 1,
    GTModelTypeGeoKey: 1,
    ProjectedCSTypeGeoKey: epsg,
    ProjLinearUnitsGeoKey: 9001,
    ...tags,
  });
  return new Response(bytes, { headers: { "Content-Type": "image/tiff", ...hlsHeaders(proof), ...change } });
}
function fixture(t, options = {}) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path) => {
    const url = new URL(path, "https://planner.test");
    const [kind, key] = url.pathname.split("/").slice(-2);
    calls.push([kind, key]);
    if (kind === "scenes") return Response.json(options.catalog?.(+key) ?? [scene(+key)]);
    const bbox = url.searchParams.get("bbox");
    if (kind === "hls" && options.reference) return options.reference(bbox);
    if (kind !== "hls-native") throw Error("Unexpected fallback.");
    return (
      options.response?.(key, bbox) ??
      native(key, bbox, { sample: () => (key.includes("." + now) ? clear : earlier) })
    );
  });
  return calls;
}
const load = (frame = base) => loadCrop("hls", frame, signal());
const compare = (layer, box) => comparison.compareMaps("hls", ...layer.frames, box);
test("S30 measurement uses the intersection, calibrated bands and a clipped study area", async (t) => {
  fixture(t);
  const layer = await load();
  const [left, right] = layer.frames;
  assert.ok(right.summary.includes(scene(now).id));
  assert.ok(Object.isFrozen(right.grid.values));
  assert.match(compare(layer), /16 of 16.*16 distinct native pixels.*\+0\.500 NDVI/);
  assert.match(compare(layer), /alignment.*unknown/i);
  assert.match(
    compare(layer, [0, 0, base.width / 2, base.height / 2]),
    /4 of 4.*4 distinct native pixels.*\+0\.500 NDVI/,
  );
  assert.match(compare(layer, [0, 0, base.width / 2, base.height / 4]), /2 of 2.*too few/i);
  assert.match(comparison.compareMaps("hls", right, left), /-0\.500 NDVI/);
  assert.match(comparison.compareMaps("hls", left, structuredClone(right)), /visual comparison only/i);
  assert.deepEqual(layer.series.find((s) => s.unit === "NDMI").values, [-0.333, 0.2]);
  assert.deepEqual(layer.series.find((s) => s.unit === "MNDWI").values, [0.333, 0.333]);
  assert.match(comparison.hlsProbe(right, [12, 12]), /NDVI 0\.500.*NDMI 0\.200.*MNDWI 0\.333/);
  assert.equal(comparison.hlsProbe(structuredClone(right), [12, 12]), "");
  assert.match(comparison.hlsProbe(right, [-1, 1]), /no sample/i);
  right.grid.left += 1;
  assert.match(compare(layer), /registration/i);
});

test("Four 46 m square sample centers may share one native cell or occupy four", async (t) => {
  fixture(t);
  assert.match(
    compare(await load(study(46, 46, 590115, 3985515))),
    /4 of 4.*1 distinct native pixel.*too few distinct/i,
  );
  assert.match(compare(await load(study(46))), /4 of 4.*4 distinct native pixels.*\+0\.500 NDVI/);
});

function probeView(site, layer, probe) {
  return {
    atlas: {
      ...defaultsAtlas(false),
      lens: "field",
      id: "hls",
      layers: { hls: layer },
      origin: { hls: "live" },
      visible: ["hls"],
      index: 1,
      pin: 0,
    },
    site,
    probe,
    demo: true,
    maps: {},
    edits: { marks: [] },
    u: { factor: () => 1, symbol: (unit) => unit, format: String },
  };
}

test("A cloudy tap west of four clear study centers reads its native pixel on each date", async (t) => {
  const site = study(46, 46, 590115, 3985515);
  const calls = fixture(t, {
    response: (id, bbox) =>
      native(id, bbox, {
        sample: (x) =>
          id === scene(now - 1).id ? earlier : x < 590100 ? [1000, 3000, 2000, 4000, 2, 255] : clear,
      }),
  });
  const layer = await load(site);
  const [left, right] = layer.frames;
  const v = probeView(site, layer, [2 / 0.3048, site.height / 4]);
  assert.deepEqual(right.grid.values, [0.5, 0.5, 0.5, 0.5]);
  assert.match(comparison.hlsProbe(right, v.probe), /Fmask 2 · cloud.*unavailable/);
  assert.match(comparison.hlsProbe(left, v.probe), /NDVI 0\.000/);
  assert.match(atlasCaption(v), /Probe · 0 NDVI \/ No NDVI/);
  assert.match(atlasPanel(v, []), /Left · .*NDVI 0\.000.*Right · .*Fmask 2 · cloud/);
  assert.match(signals(v)[0].title, /No clear probe sample/);
  v.probe = [site.width / 4, site.height / 4];
  assert.match(atlasCaption(v), /Probe · 0 NDVI \/ 0\.5 NDVI/);
  assert.match(signals(v)[0].body, /Probe NDVI was 0\.50/);
  assert.doesNotMatch(signals(v)[0].body, /0\.00 on/);
  assert.match(compare(layer), /4 of 4.*1 distinct native pixel.*too few distinct/i);
  assert.deepEqual(layer.series.find((s) => s.unit === "NDVI").values, [0, 0.5]);
  assert.equal(calls.length, 4);
});

test("A supported pair reports the tapped values and withholds a masked prior observation", async (t) => {
  const site = study(76, 46, 590128);
  fixture(t, {
    response: (id, bbox) =>
      native(id, bbox, {
        sample: (x, y) => {
          if (id === scene(now).id) return x < 590100 ? [1000, 7000, 2000, 4000, 0, 255] : clear;
          return x < 590100 && y < 3985500 ? [-9999, 1000, 2000, 4000, 0, 255] : earlier;
        },
      }),
  });
  const layer = await load(site);
  const v = probeView(site, layer, [2 / 0.3048, site.height / 4]);
  assert.match(compare(layer), /6 of 6.*4 distinct native pixels.*\+0\.500 NDVI/);
  assert.match(signals(v)[0].body, /0\.00 on .* and 0\.75 on/);
  v.probe[1] = (3 * site.height) / 4;
  assert.match(atlasCaption(v), /Probe · No NDVI \/ 0\.75 NDVI/);
  assert.match(atlasPanel(v, []), /Left · .*B04 fill.*NDVI unknown.*Right · .*NDVI 0\.750/);
  assert.match(signals(v)[0].body, /Probe NDVI was 0\.75/);
  assert.doesNotMatch(signals(v)[0].body, /0\.00 on/);
});

test("A clear native tap can be read when every study cell center is masked", async (t) => {
  const site = study(46, 46, 590115, 3985515);
  fixture(t, {
    response: (id, bbox) =>
      native(id, bbox, {
        sample: (x) => (x < 590100 ? clear : [1000, 3000, 2000, 4000, 2, 255]),
      }),
  });
  const layer = await load(site);
  const v = probeView(site, layer, [2 / 0.3048, site.height / 4]);
  assert.equal(layer.empty, true);
  assert.match(layer.summary, /0 of 2 dates have clear vegetation samples at study cell centers/);
  assert.match(layer.frames[0].summary, /0 of 4 clear vegetation samples at study cell centers/);
  assert.deepEqual(
    layer.metrics.find(([key]) => key === "Dates with clear centers"),
    ["Dates with clear centers", "0"],
  );
  assert.match(atlasCaption(v), /Probe · 0\.5 NDVI \/ 0\.5 NDVI/);
  const panel = atlasPanel(v, []);
  assert.match(panel, /No usable center samples/);
  assert.match(panel, /30 m pixel.*charts.*study cell centers/);
  assert.match(panel, /Median greenness · no measurements/);
  assert.match(panel, /0 of 4.*too few common samples/i);
  assert.match(signals(v)[0].title, /Usable vegetation sample/);
  assert.match(signals(v)[0].body, /Probe NDVI was 0\.50/);
  assert.doesNotMatch(signals(v)[0].body, / and 0\.50 on/);
});

test("A probe outside the outline or without a valid projection never borrows a nearby cell", async (t) => {
  fixture(t);
  const site = study(46, 46, 590115, 3985515);
  const { width, height, toGeo } = site;
  site.boundary = [
    [0, 0],
    [width, 0],
    [width, height],
    [0, height],
    [0, height / 2],
    [10, height / 4],
  ];
  site.toGeo = (x, y) => {
    if (x === 50) throw Error("Outside projection.");
    if (x === 51) return [NaN, 0];
    return toGeo(x === 52 ? width * 3 : x, y);
  };
  const layer = await load(site);
  const v = probeView(site, layer, [0, 0]);
  for (v.probe of [
    [2, height / 4],
    [50, 10],
    [51, 10],
    [52, 10],
    [width, 10],
    [10, height],
    [NaN, 10],
  ]) {
    assert.match(comparison.hlsProbe(layer.frames[1], v.probe), /No sample here/);
    assert.match(atlasCaption(v), /Probe · No NDVI \/ No NDVI/);
    assert.doesNotMatch(atlasPanel(v, []), /Probe NDVI was/);
  }
});

test("Same-grid lighting gain preserves the ratio, overlapping tile identities cannot be compared", async (t) => {
  let adjacent = false;
  fixture(t, {
    catalog: (year) => {
      const result = scene(year);
      if (adjacent && year === now) result.id = result.id.replace("T17SNV", "T17SPV");
      return [result];
    },
    response: (id, bbox) =>
      native(id, bbox, {
        sample: () => (id.includes("." + now) ? clear : [500, 1500, 1000, 2000, 128, 255]),
      }),
  });
  const overlap = study(120, 120, 601500);
  assert.match(compare(await load(overlap)), /0\.000 NDVI/);
  adjacent = true;
  const layer = await load(overlap);
  assert.equal(layer.frames.length, 2);
  assert.match(compare(layer), /same tile/);
});

function monthlyScenes(year, months = 12) {
  return Array.from({ length: months }, (_, i) => {
    const day = 1 + (Date.UTC(year, i, 1) - Date.UTC(year, 0, 1)) / 86400000;
    return [scene(year, String(day).padStart(3, "0")), scene(year, String(day + 1).padStart(3, "0"), 1)];
  }).flat();
}

test("Two years of candidates never exceed 24 scene reads and report the stop", async (t) => {
  const clock = Date.UTC(now, 11, 31, 23);
  t.mock.method(Date, "now", () => clock);
  const calls = fixture(t, {
    catalog: monthlyScenes,
    response: (id, bbox) => native(id, bbox, { sample: () => [1000, 3000, 2000, 4000, 2, 255] }),
  });
  const layer = await load();
  assert.equal(calls.length, 26);
  assert.equal(layer.frames.length, 24);
  assert.match(layer.note, /scene limit/i);
});

test("Mean change gives repeated source cells exactly one vote", async (t) => {
  fixture(t, {
    response: (id, bbox) =>
      native(id, bbox, {
        sample: (x) => (id.includes("." + now) && x < 590130 ? clear : earlier),
      }),
  });
  assert.match(compare(await load(study(76, 46, 590128))), /6 of 6.*4 distinct native pixels.*\+0\.250 NDVI/);
});
test("No support from missing, invalid, saturated, aerosol or shadow pixels, or mismatched dates", async (t) => {
  let day = "001",
    sample;
  fixture(t, {
    catalog: (year) => [scene(year, year === now ? "001" : day)],
    response: (id, bbox) => native(id, bbox, { sample }),
  });
  for (day of ["016", "032"]) assert.match(compare(await load()), /same month/i);
  day = "015";
  assert.match(compare(await load()), /0\.000 NDVI/);
  for (const mask of [1, 2, 4, 8, 16, 32, 192, 255, 256, -1]) {
    sample = () => [1000, 3000, 2000, 4000, mask, 255];
    const layer = await load();
    assert.match(compare(layer), /0 of 16.*too few/i);
    assert.equal(layer.series.find((s) => s.unit === "NDMI").values[0], null);
    assert.equal(layer.series.find((s) => s.unit === "MNDWI").values[0], mask === 32 ? 0.333 : null);
  }
  sample = (x, y) => (x < 590130 && y < 3985500 ? clear : [1000, 3000, 2000, 4000, 2, 255]);
  const sparse = await load();
  assert.match(compare(sparse), /4 of 16.*too few/i);
  assert.match(compare(sparse, [0, base.height / 2, base.width / 2, base.height]), /4 of 4.*0\.000 NDVI/);
  assert.match(comparison.hlsProbe(sparse.frames[0], [12, 12]), /cloud/i);
  for (const alpha of [0, 1, 127, 254, -1]) {
    sample = () => [1000, 3000, 2000, 4000, 0, alpha];
    assert.match(compare(await load()), /0 of 16.*too few/i);
  }
  for (const value of [-9999, -1, 12000, 10001]) {
    sample = () => [value, 3000, 2000, 4000, 0, 255];
    const layer = await load();
    assert.match(compare(layer), /0 of 16.*too few/i);
    assert.equal(layer.series.find((s) => s.unit === "NDMI").values[0], 0.2);
    assert.equal(layer.series.find((s) => s.unit === "MNDWI").values[0], 0.333);
  }
  sample = () => [1000, 3000, -9999, 4000, 0, 255];
  const layer = await load();
  assert.match(compare(layer), /0\.000 NDVI/);
  assert.equal(layer.series.find((s) => s.unit === "NDMI").values[0], null);
  assert.equal(layer.series.find((s) => s.unit === "MNDWI").values[0], null);
});

test("No downgrade after a conflicting proof, shifted grid, different CRS, disguised RGB or wrong bands", async (t) => {
  let options = {};
  const calls = fixture(t, { response: (id, bbox) => native(id, bbox, options) });
  for (options of [
    { change: { "X-Landform-HLS-Grid": "v0" } },
    { change: { "X-Landform-HLS-Scene": "HLS.S30.T17SNV.2024001T000000.v2.1" } },
    { change: { "X-Landform-HLS-Date": "2019-01-01" } },
    { tags: { ModelTiepoint: [1, 0, 0, 590100, 3985530, 0] } },
    { tags: { ModelPixelScale: [30.1, 30, 0] } },
    { tags: { ProjectedCSTypeGeoKey: 32616 } },
    { tags: { ProjLinearUnitsGeoKey: 9002 } },
    { tags: { GTRasterTypeGeoKey: 2 } },
    { tags: { PhotometricInterpretation: 2 } },
    { tags: { SampleFormat: Array(6).fill(1) } },
    { tags: { GDAL_NODATA: "0\0" } },
    { bands: 5 },
  ])
    await assert.rejects(load());
  assert.equal(calls.filter(([kind]) => kind === "hls").length, 0);
});

test("A second low-cloud acquisition can remove gaps but never fills another date", async (t) => {
  const previous = now - 1;
  const first = scene(previous),
    alternate = scene(previous, "002", 7);
  let full = false;
  const calls = fixture(t, {
    catalog: (year) => (year === previous ? [alternate, first, first] : []),
    response: (id, bbox) =>
      native(id, bbox, {
        sample: (x, y) =>
          full || (id === first.id ? x < 590130 && y > 3985500 : x >= 590130 || y < 3985500)
            ? clear
            : [1000, 3000, 2000, 4000, 2, 255],
      }),
  });
  const result = await load();
  assert.deepEqual(
    calls.filter(([k]) => k === "hls-native").map(([, s]) => s),
    [first.id, alternate.id],
  );
  assert.deepEqual(
    result.frames.map((f) => f.date),
    [alternate.date],
  );
  assert.equal(result.frames[0].grid.values.filter((n) => n === null).length, 4);
  full = true;
  calls.length = 0;
  assert.equal((await load()).frames[0].date, first.date);
  assert.equal(calls.filter(([k]) => k === "hls-native").length, 1);
});

const cloudy = [1000, 3000, 2000, 4000, 2, 255];
const water = [1000, 3000, 2000, 4000, 32, 255];
const noSwir = [1000, 3000, -9999, 4000, 0, 255];
const january = [scene(now - 1), scene(now - 1, "002", 5)];
const januaryOnly = (year) => (year === now - 1 ? january.toReversed() : []);

test("HLS revisits missing and incomplete months in rounds until a clear third scene wins", async (t) => {
  // January lacks SWIR. February starts cloudy and March fails twice.
  // Once February matches January's NDVI count, January goes first on the tie.
  const scenes = ["001", "002", "003", "004", "032", "033", "034", "062", "063", "064"]
    .map((day) => scene(now - 1, day));
  const samples = [noSwir, cloudy, clear, earlier, cloudy, noSwir, clear, null, null, clear];
  let active = 0,
    peak = 0;
  const calls = fixture(t, {
    catalog: (year) => year === now ? [] : scenes.toReversed(),
    response: async (id, bbox) => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      const sample = samples[scenes.findIndex((s) => s.id === id)];
      return sample ? native(id, bbox, { sample: () => sample }) : new Response(null, { status: 502 });
    },
  });
  const layer = await load();
  assert.equal(peak, 2);
  assert.deepEqual(
    calls.slice(2),
    [0, 4, 7, 8, 5, 1, 9, 2, 6].map((i) => ["hls-native", scenes[i].id]),
  );
  assert.deepEqual(layer.frames.map((f) => f.date), [2, 6, 9].map((i) => scenes[i].date));
  assert.deepEqual(layer.series.find((s) => s.unit === "%").values, [100, 100, 100]);
  assert.match(Object.fromEntries(layer.metrics)["Scenes checked"], /9 of 24 allowed · 6 alternatives/);
  assert.match(layer.note, /1 returned scene untried/);
  assert.match(layer.note, /one scene shown per month/i);
  assert.match(layer.note, /2 source requests failed/);
  assert.doesNotMatch(layer.note, /scene limit reached/i);
});

test("A single month can use all 24 HLS attempts without trying the next clear date", async (t) => {
  const scenes = Array.from({ length: 25 }, (_, i) => scene(now - 1, String(i + 1).padStart(3, "0")));
  const calls = fixture(t, {
    catalog: (year) => year === now ? [] : scenes,
    response: (id, bbox) => native(id, bbox, { sample: () => id === scenes[24].id ? clear : cloudy }),
  });
  const layer = await load();
  assert.deepEqual(calls.slice(2), scenes.slice(0, 24).map((s) => ["hls-native", s.id]));
  assert.deepEqual(layer.frames.map((f) => f.date), [scenes[0].date]);
  assert.equal(layer.empty, true);
  assert.match(layer.note, /scene limit reached.*1 returned scene untried/i);
});

test("A full HLS page stops at 24 cloudy attempts and discloses untried scenes and possible omissions", async (t) => {
  const scenes = Array.from({ length: 250 }, (_, i) => scene(now - 1, String(i + 1).padStart(3, "0")));
  const calls = fixture(t, {
    catalog: (year) => year === now ? [] : scenes.toReversed(),
    response: (id, bbox) => native(id, bbox, { sample: () => cloudy }),
  });
  const layer = await load();
  assert.equal(calls.length, 26);
  assert.equal(new Set(calls.slice(2).map(([, id]) => id)).size, 24);
  assert.equal(layer.frames.length, 9);
  assert.equal(layer.empty, true);
  for (const series of layer.series)
    assert.ok(series.values.every((n) => n === (series.unit === "%" ? 0 : null)));
  assert.match(Object.fromEntries(layer.metrics)["Scenes checked"], /24 of 24 allowed · 15 alternatives/);
  assert.match(layer.note, /one catalog page per UTC year.*250 records.*may omit scenes/i);
  assert.match(layer.note, /scene limit reached.*226 returned scenes untried/i);
});

test("A later HLS denial or throttle stops before the next scene", async (t) => {
  const scenes = ["001", "002", "003", "004"].map((day) => scene(now - 1, day));
  let status;
  const calls = fixture(t, {
    catalog: (year) => year === now ? [] : scenes,
    response: (id, bbox) => id === scenes[2].id
      ? new Response(null, { status })
      : native(id, bbox, { sample: () => cloudy }),
  });
  for (status of [403, 429]) {
    calls.length = 0;
    await assert.rejects(load(), { reason: status === 403 ? "denied" : "throttled" });
    assert.deepEqual(calls.slice(2), scenes.slice(0, 3).map((s) => ["hls-native", s.id]));
  }
});

test("The last HLS attempt favors a cloudy month over a missing secondary band", async (t) => {
  t.mock.method(Date, "now", () => Date.UTC(now, 11, 31, 23));
  const february = scene(now - 1, "032");
  const calls = fixture(t, {
    catalog: (year) => monthlyScenes(year, year === now ? 11 : 12),
    response: (id, bbox) =>
      native(id, bbox, {
        sample: () => (id === january[0].id ? noSwir : id === february.id ? cloudy : clear),
      }),
  });
  const layer = await load();
  assert.equal(layer.frames.length, 23);
  assert.equal(calls.length, 26);
  assert.deepEqual(calls.at(-1), ["hls-native", scene(now - 1, "033").id]);
  assert.deepEqual(layer.frames.slice(0, 2).map((f) => f.date), [january[0].date, scene(now - 1, "033").date]);
});

for (const [label, first, alternate, winner, expected] of [
  ["clear water", cloudy, water, 1, [null, null, 0.333]],
  ["saturated red", cloudy, [12000, 3000, 2000, 4000, 0, 255], 1, [null, 0.2, 0.333]],
  ["NDMI alone", cloudy, [-9999, 3000, 2000, -9999, 0, 255], 1, [null, 0.2, null]],
  ["equal NDVI, missing SWIR", noSwir, clear, 1, [0.5, 0.2, 0.333]],
  ["NDVI takes precedence", noSwir, water, 0, [0.5, null, null]],
  ["matching measurements", water, water, 0, [null, null, 0.333]],
]) {
  test("HLS keeps a single supported monthly observation for " + label, async (t) => {
    const calls = fixture(t, {
      catalog: januaryOnly,
      response: (id, bbox) => native(id, bbox, { sample: () => (id === january[0].id ? first : alternate) }),
    });
    const layer = await load();
    assert.deepEqual(layer.frames.map((f) => f.date), [january[winner].date]);
    assert.equal(layer.empty, false);
    for (const [index, unit] of ["NDVI", "NDMI", "MNDWI"].entries()) {
      const series = layer.series.find((s) => s.unit === unit);
      assert.deepEqual(series.dates, [january[winner].date]);
      assert.deepEqual(series.values, [expected[index]]);
    }
    assert.deepEqual(
      calls.filter(([kind]) => kind === "hls-native").map(([, id]) => id),
      january.map((s) => s.id),
    );
  });
}

test("HLS breaks NDVI ties by distinct native support for the other indices", async (t) => {
  // The first two columns share a pixel in each row. The third is distinct.
  // Two repeated water readings lose to two distinct ones. Four repeats
  // over two pixels tie two distinct readings, keeping the lower-cloud date.
  let first = (x, y) => x < 590130 && y > 3985500;
  let second = (x) => x >= 590130;
  fixture(t, {
    catalog: januaryOnly,
    response: (id, bbox) =>
      native(id, bbox, {
        sample: (x, y) => ((id === january[0].id ? first : second)(x, y) ? water : cloudy),
      }),
  });
  const site = study(76, 46, 590128);
  assert.equal((await load(site)).frames[0].date, january[1].date);
  first = second;
  second = (x) => x < 590130;
  assert.equal((await load(site)).frames[0].date, january[0].date);
});

function resizedReference(bbox, mask = 0) {
  const [west, south, east, north] = bbox.split(",").map(Number);
  const bytes = writeArrayBuffer(new Uint16Array([1000, 3000, 2000, mask, 255]), {
    width: 1, height: 1, SamplesPerPixel: 5,
    BitsPerSample: Array(5).fill(16), SampleFormat: Array(5).fill(1),
    PhotometricInterpretation: 1, GTRasterTypeGeoKey: 1, GTModelTypeGeoKey: 2, GeographicTypeGeoKey: 4326,
    ModelPixelScale: [east - west, north - south, 0], ModelTiepoint: [0, 0, 0, west, north, 0],
  });
  return new Response(bytes, { headers: { "Content-Type": "image/tiff" } });
}

for (const first of ["native", "reference"]) {
  test(`HLS ranks measurements, visible references and masked grids with ${first} first`, async (t) => {
    const [observed, preview] = first === "native" ? january : january.toReversed();
    let corner = cloudy,
      mask = 0;
    fixture(t, {
      catalog: januaryOnly,
      response: (id, bbox) => id === preview.id
        ? new Response(null, { status: 404 })
        : native(id, bbox, { sample: (x, y) => x < 590100 && y > 3985530 ? corner : cloudy }),
      reference: (bbox) => resizedReference(bbox, mask),
    });
    const visual = await load();
    assert.deepEqual(visual.frames.map((f) => f.date), [preview.date]);
    assert.equal(visual.evidence, "reference");
    assert.equal(visual.empty, false);
    assert.ok(visual.frames[0].grid.values.every((n) => n === 0.5));
    assert.ok(visual.series.every((s) => s.values[0] === null));
    assert.match(visual.note, /resized reference.*no checked native scene.*coverage, medians or change/i);
    assert.equal(Object.fromEntries(visual.metrics)["Dates with clear centers"], "Unknown");

    mask = 2;
    const blank = await load();
    assert.deepEqual(blank.frames.map((f) => f.date), [observed.date]);
    assert.equal(blank.empty, true);
    assert.deepEqual(blank.series.find((s) => s.unit === "%").values, [0]);
    assert.match(comparison.hlsProbe(blank.frames[0], [12, 12]), /Fmask 2 · cloud/);

    mask = 0;
    corner = water;
    const partial = await load();
    assert.deepEqual(partial.frames.map((f) => f.date), [observed.date]);
    assert.equal(partial.empty, false);
    assert.deepEqual(partial.series.find((s) => s.unit === "NDVI").values, [null]);
    assert.deepEqual(partial.series.find((s) => s.unit === "MNDWI").values, [0.333]);
    assert.deepEqual(partial.series.find((s) => s.unit === "%").values, [0]);
  });
}

test("A complete legacy HLS reference leaves room for a native observation", async (t) => {
  let sample = water;
  const calls = fixture(t, {
    catalog: januaryOnly,
    response: (id, bbox) =>
      id === january[0].id ? new Response(null, { status: 404 }) : native(id, bbox, { sample: () => sample }),
    reference: resizedReference,
  });
  const layer = await load();
  assert.deepEqual(calls.map(([kind]) => kind), ["scenes", "scenes", "hls-native", "hls", "hls-native"]);
  assert.equal(layer.frames[0].date, january[1].date);
  assert.deepEqual(layer.series.find((s) => s.unit === "MNDWI").values, [0.333]);
  assert.deepEqual(layer.series.find((s) => s.unit === "%").values, [0]);
  const v = probeView(base, layer, [12, 12]);
  Object.assign(v.atlas, { index: 0, pin: -1 });
  assert.match(atlasPanel(v, []), /class="pa-time.*0 of 16 clear vegetation samples.*30 m native grid/s);
  sample = cloudy;
  const legacy = await load();
  assert.equal(legacy.frames[0].date, january[0].date);
  assert.ok(legacy.frames[0].grid.values.every((n) => n === 0.5));
  assert.match(legacy.frames[0].summary, /visual only/i);
  assert.deepEqual(legacy.series.find((s) => s.unit === "%").values, [null]);
  assert.ok(legacy.series.every((s) => s.values[0] === null));
  assert.doesNotMatch(legacy.frames[0].summary, /clear vegetation samples|%/);
  assert.equal(legacy.empty, false);
  assert.match(legacy.summary, /Visual only/);
  assert.match(legacy.note, /one catalog page per UTC year.*250 records.*may omit scenes/i);
  assert.match(legacy.note, /all returned scenes attempted/i);
  assert.equal(Object.fromEntries(legacy.metrics)["Dates with clear centers"], "Unknown");
  v.atlas.layers.hls = legacy;
  const panel = atlasPanel(v, []);
  assert.match(panel, /class="pa-time.*HLS\.S30.*Visual only\. Native grid unverified/s);
  assert.match(panel, /Valid greenness samples · no measurements/);
  assert.doesNotMatch(panel, /100 ?%|clear vegetation samples|30 m native grid|Probe NDVI/);
  assert.match(atlasCaption(v), /Probe · Visual only/);
});

for (const [side, counts, labels] of [
  [20, [null, 0, 1, 399, 400], ["Visual only", "0", "0.25", "99.75", "100"]],
  [160, [1, 25599], ["0.004", "99.996"]],
]) {
  test(`HLS preserves fractional coverage across ${side * side} study centers`, async (t) => {
    const site = study(side * 30);
    const dates = monthlyScenes(now - 1, counts.length).filter((_, i) => i % 2 === 0);
    fixture(t, {
      catalog: (year) => year === now ? [] : dates,
      response: (id, bbox) => {
        const count = counts[dates.findIndex((s) => s.id === id)];
        if (count === null) return new Response(null, { status: 404 });
        return native(id, bbox, {
          sample: (x, y) => {
            const col = (x - 590145) / 30 + side / 2;
            const row = (3985485 - y) / 30 + side / 2;
            return row * side + col < count ? clear : cloudy;
          },
        });
      },
      reference: resizedReference,
    });
    const layer = await load(site);
    const coverage = layer.series.find((s) => s.unit === "%");
    assert.deepEqual(coverage.values, counts.map((n) => n === null ? null : 100 * n / (side * side)));
    const panel = atlasPanel(probeView(site, layer, [12, 12]), []);
    const table = panel.split("<caption>Valid greenness samples · %</caption>")[1].split("</table>")[0];
    const chart = dates.map(({ date }, i) => {
      const label = labels[i];
      const summary = layer.frames[i].summary;
      assert.ok(summary.includes(counts[i] === null ? "Visual only" : `(${label}%)`));
      assert.ok(table.includes(`${date}</th><td>${label}</td>`));
      return date + " · " + label + (counts[i] === null ? "" : " %");
    });
    assert.ok(panel.includes(`aria-label="${chart.join(", ")}"`));
    assert.ok(panel.includes(`Valid greenness samples</strong><span>0 – ${labels.at(-1)} %</span>`));
  });
}

test("Mixed HLS histories distinguish a resized preview from verified clear and masked dates", async (t) => {
  const preview = scene(now - 1);
  const mask = scene(now - 1, "032");
  fixture(t, {
    catalog: (year) => year === now ? [scene(year)] : [preview, mask],
    response: (id, bbox) => id === preview.id
      ? new Response(null, { status: 404 })
      : native(id, bbox, { sample: () => id === mask.id ? cloudy : clear }),
    reference: resizedReference,
  });
  const layer = await load();
  const coverage = layer.series.find((s) => s.unit === "%");
  assert.deepEqual(coverage.dates, [preview.date, mask.date, scene(now).date]);
  assert.deepEqual(coverage.values, [null, 0, 100]);
  assert.ok(layer.series.every((s) => s.values[0] === null));
  assert.match(layer.summary, /1 of 2 verified dates.*One visual reference/i);
  assert.equal(Object.fromEntries(layer.metrics)["Dates with clear centers"], "1");
  const v = probeView(base, layer, [12, 12]);
  v.atlas.index = 2;
  const [left, right] = atlasSections(v.atlas);
  assert.match(left.note, /Visual only.*native grid unverified/i);
  assert.doesNotMatch(left.note, /Observed/);
  assert.match(right.note, /Observed/);
  assert.doesNotMatch(right.note, /Visual only/);
  const panel = atlasPanel(v, []);
  assert.match(panel, /Observed &amp; reference/);
  assert.ok(panel.includes(preview.date + " · Visual only"));
  assert.ok(panel.includes(preview.date + "</th><td>Visual only</td>"));
  assert.ok(panel.includes(mask.date + "</th><td>0</td>"));
  assert.ok(panel.includes(scene(now).date + "</th><td>100</td>"));
  assert.ok(panel.includes(`aria-label="${preview.date} · Visual only, ${mask.date} · 0 %, ${scene(now).date} · 100 %"`));
  assert.match(panel, /Left · Visual only.*Right · .*NDVI 0\.500/);
  assert.match(panel, /Visual comparison only/);
  assert.doesNotMatch(panel, /Mean change/);
  v.atlas.index = 0;
  v.atlas.pin = 2;
  const selected = atlasPanel(v, []).match(/<p class="pa-frame-summary">(.*?)<\/p>/)[1];
  assert.match(selected, /Visual only\. Native grid unverified/);
  assert.doesNotMatch(selected, /clear vegetation samples/);
  assert.match(atlasCaption(v), /0\.5 NDVI \/ Visual only/);
});

test("Refusals, throttling, retirement and cancellation stop HLS alternatives and legacy fallback", async (t) => {
  let status, headers, stop;
  const calls = fixture(t, {
    catalog: (year) => (year === now - 1 ? [scene(year), scene(year, "002", 4)] : []),
    response: () => {
      stop?.abort();
      return new Response(null, { status, headers });
    },
  });
  for ([status, headers] of [
    [401],
    [403],
    [410],
    [413],
    [422],
    [429],
    [404, { "Retry-After": "20" }],
    [503, { "Retry-After": "20" }],
  ]) {
    calls.length = 0;
    await assert.rejects(load(), (e) => {
      if (status === 403 || status === 401) assert.equal(e.sessionExpired, status === 401);
      return true;
    });
    assert.deepEqual(
      calls.map(([k]) => k),
      ["scenes", "scenes", "hls-native"],
    );
  }
  calls.length = 0;
  status = 404;
  headers = {};
  stop = new AbortController();
  await assert.rejects(loadCrop("hls", base, stop.signal), { name: "AbortError" });
  assert.deepEqual(
    calls.map(([k]) => k),
    ["scenes", "scenes", "hls-native"],
  );
});

test("An explicit visual response admits a legacy reference while a bare 422 does not", async (t) => {
  const calls = fixture(t, {
    catalog: (year) => (year === now - 1 ? [scene(year)] : []),
    response: () => new Response(null, { status: 422, headers: { "X-Landform-HLS-Reference": "visual" } }),
  });
  await assert.rejects(load()); // the synthetic legacy endpoint deliberately supplies no image
  assert.deepEqual(
    calls.map(([k]) => k),
    ["scenes", "scenes", "hls-native", "hls"],
  );
});

test("HLS legend and grid agree at the negative NDVI break, before rounding", async t => {
  fixture(t, {
    response: (id, bbox) => native(id, bbox, { sample: () => [2001, 1999, 2000, 4000, 0, 255] }),
  });
  const layer = await load();
  const {grid} = layer.frames[1];
  const [low, next] = atlasSections(probeView(base, layer, [12, 12]).atlas)[1].items;
  assert.equal(grid.values[0], -0.0005);
  const key = value => classify(grid, value);
  assert.equal(key(-0.001).color,low.color);
  assert.equal(key(grid.values[0]).color,next.color);
  assert.equal(key(0).color,next.color);
  assert.equal(key(-0.001).label + " NDVI",low.label);
  assert.equal(key(0).label + " NDVI",next.label);
});
