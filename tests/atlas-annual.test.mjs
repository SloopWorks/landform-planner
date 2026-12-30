import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { readFile } from "node:fs/promises";
import { writeArrayBuffer } from "geotiff";
import { atlasControls } from "../landscape/atlas-controller.ts";
import { defaultsAtlas, initialize } from "../landscape/atlas.ts";
import { loadCrop } from "../landscape/atlas-crops.ts";
import { landCover } from "../landscape/atlas-annual.ts";
import { layout } from "../landscape/atlas-crops-raster.ts";
import { inRing } from "../landscape/model.ts";
import { providerError } from "../shared/evidence/transport.ts";
import { study } from "../scripts/atlas-crops-frame.mjs";

globalThis.cancelAnimationFrame = () => {};
const frame = {
  left: 0,
  top: 0,
  width: 394,
  height: 394,
  boundary: [
    [0, 0],
    [394, 0],
    [394, 394],
    [0, 394],
  ],
  toGeo: (x, y) => [-80 + x / 98500, 36 - y / 98500],
};
const tiff = (code = 41, missing) =>
  writeArrayBuffer(new Uint8Array(16).fill(code), {
    ...(missing == null ? {} : { GDAL_NODATA: String(missing) + "\0" }),
    width: 4,
    height: 4,
    BitsPerSample: [8],
    SampleFormat: [1],
    SamplesPerPixel: 1,
    PhotometricInterpretation: 1,
    ModelPixelScale: [0.001, 0.001, 0],
    ModelTiepoint: [0, 0, 0, -80, 36, 0],
    GTRasterTypeGeoKey: 1,
    GTModelTypeGeoKey: 2,
    GeographicTypeGeoKey: 4326,
  });
const bytes = tiff();
function image(year, data = bytes, content = "image/tiff") {
  return new Response(data, {
    headers: {
      "Content-Type": content,
      ...(year && {
        "X-Landform-Annual-Year": String(year),
        "X-Landform-Annual-Item": String(year - 1980),
      }),
    },
  });
}
const limited = () => new Response(null, { status: 429, headers: { "Retry-After": "60" } });
const readYear = (path) => Number(/nlcd\/(\d{4})\?bbox=/.exec(path)[1]);
const task = () => new AbortController().signal;
const annual = (options, signal = task()) => loadCrop("nlcd", frame, signal, options);

test("one selected NLCD year, proof bound to response, unknown years remain previews", async (t) => {
  const seen = [];
  let respond = image;
  t.mock.method(globalThis, "fetch", async (path) => {
    const year = readYear(path);
    seen.push(year);
    return respond(year);
  });
  const layer = await annual({ year: 2023 });
  assert.deepEqual(seen, [2023]);
  const [f] = layer.frames;
  assert.equal(f.date, "2023");
  assert.equal(f.annual.verifiedYear, 2023);
  assert.equal(f.annual.valid, 16);
  assert.equal(f.annual.total, 16);
  assert.equal(f.annual.asset, "43");
  assert.deepEqual(layer.series[0].values, [100]);
  await assert.rejects(annual({ year: 1984 }));
  assert.equal(seen.length, 1);
  respond = () => image();
  const preview = await annual({});
  assert.deepEqual(seen, [2023, 2025]);
  assert.equal(preview.frames[0].annual.verifiedYear, null);
  assert.equal(preview.frames[0].annual.requestedYear, 2025);
  assert.match(preview.frames[0].date, /unverified/i);
  assert.ok(!preview.series?.length);
  await assert.rejects(annual({ year: 2023, previous: layer }), /verif/i);
  respond = () => image(2024);
  await assert.rejects(annual({ year: 2023 }));
  respond = (year) => image(year, bytes, "text/html");
  await assert.rejects(annual({ year: 2023 }));
  respond = (year) => image(year, tiff(248));
  await assert.rejects(annual({ year: 2023 }));
  respond = (year) => image(year, tiff(41, 41));
  assert.equal((await annual({ year: 2023 })).empty, true);
  respond = (year) => image(year, tiff(41, 0));
  assert.equal((await annual({ year: 2023 })).frames[0].annual.valid, 16);
  respond = (year) => image(year, tiff(0));
  const empty = await annual({ year: 2023 });
  assert.equal(empty.empty, true);
  assert.ok(!empty.series?.length);
});

test("throttle prevents new starts and carries the cooldown across attempts", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return limited();
  });
  const signal = task();
  await assert.rejects(annual({}, signal), (e) => e.reason === "throttled" && e.retryAt > Date.now());
  assert.equal(calls, 1);
  await assert.rejects(annual({ year: 2020 }, signal), (e) => e.reason === "throttled");
  assert.equal(calls, 1);
  await assert.rejects(annual({ history: true }), (e) => e.reason === "throttled");
  assert.ok(calls <= 3);
});

test("annual layers cannot be joined across transforms, outline changes or copies", async (t) => {
  const signal = task(),
    f = { ...frame, boundary: structuredClone(frame.boundary) };
  const spy = t.mock.method(globalThis, "fetch", async (path) => image(readYear(path)));
  const first = await loadCrop("nlcd", f, signal, { year: 2023 });
  const next = { year: 2022, previous: first };
  await assert.rejects(loadCrop("nlcd", { ...f, toGeo: (...p) => f.toGeo(...p) }, signal, next), /study/i);
  await assert.rejects(loadCrop("nlcd", f, signal, { ...next, previous: structuredClone(first) }), /study/i);
  f.boundary[0][1] = 90;
  await assert.rejects(loadCrop("nlcd", f, signal, next), /study/i);
  assert.equal(spy.mock.callCount(), 1);
});

test("history stops a repeated outage and discards late successes on access loss", async (t) => {
  const denied = Promise.withResolvers();
  let mode = 502,
    count = 0;
  t.mock.method(globalThis, "fetch", async (path) => {
    count++;
    if (mode === 403 && readYear(path) === 2024) {
      await denied.promise;
      return image(2024);
    }
    return new Response(null, { status: mode });
  });
  await assert.rejects(annual({ history: true }));
  assert.ok(count <= 4);
  mode = 403;
  const published = [];
  // A refusal can now settle the whole request before the pending fetch
  // finishes. Subscribe before handing control back to the queue.
  const result = assert.rejects(
    annual({ history: true, publish: (l) => published.push(l) }),
    (e) => e.reason === "denied" && !e.sessionExpired,
  );
  await turn();
  denied.resolve();
  await result;
  assert.deepEqual(published, []);
});

test("retirement rejects NLCD history after an earlier success even without a progress callback", async (t) => {
  const scope = task();
  t.mock.method(globalThis, "fetch", async (path) => {
    const year = readYear(path);
    return year < 2024 ? new Response(null, { status: 410 }) : image(year);
  });
  await assert.rejects(annual({ history: true }, scope), { reason: "retired" });
});

test("an NLCD map still decoding at retirement cannot publish", async () => {
  const published = [];
  const read = async (year) => {
    if (year === 2025) throw providerError(new Response(null, { status: 410 }));
    await turn();
    return { annual: { verifiedYear: year }, grid: { legend: [{ value: 41 }] } };
  };
  const options = { history: true, publish: (layer) => published.push(layer) };
  await assert.rejects(
    landCover(options, task(), read, (frames) => ({ frames })),
    { reason: "retired" },
  );
  assert.deepEqual(published, []);
});

test(
  "history publishes valid years before a slow supplement and retries only gaps",
  { timeout: 5000 },
  async (t) => {
    const calls = [];
    const gate = Promise.withResolvers(),
      first = Promise.withResolvers();
    let drop = true;
    t.mock.method(globalThis, "fetch", async (path) => {
      const y = readYear(path);
      calls.push(y);
      if (y === 2024) await gate.promise;
      if (drop && y === 1999) return image();
      return image(y);
    });
    const recent = await annual({ year: 2025 });
    const job = annual({ history: true, previous: recent, publish: (layer) => first.resolve(layer) });
    const partial = await first.promise;
    assert.equal(partial.frames.length, 2);
    assert.equal(partial.frames.at(-1), recent.frames[0]);
    gate.resolve();
    const sparse = await job;
    assert.equal(calls.length, 41);
    assert.equal(sparse.frames.length, 40);
    assert.ok(sparse.frames.every((f) => f.annual.verifiedYear));
    assert.match(sparse.note, /1999/);
    drop = false;
    const complete = await annual({ history: true, previous: sparse });
    assert.deepEqual(calls.slice(41), [1999]);
    assert.equal(complete.frames.length, 41);
    assert.deepEqual(
      complete.series[0].dates,
      Array.from({ length: 41 }, (_, i) => String(1985 + i)),
    );
  },
);

test("scanline layout matches point-in-ring for edge ties, concavity, winding, and shifted frames", () => {
  const tied = [
    [50, 50],
    [15950, 50],
    [15950, 15950],
    [8050, 7950],
    [50, 15950],
    [50, 50],
  ];
  for (const f of [
    frame,
    study,
    ...[tied, [...tied].reverse()].map((boundary) => ({ ...frame, width: 16000, height: 16000, boundary })),
    {
      ...frame,
      left: -200,
      top: 100,
      width: 500,
      height: 150,
      boundary: [
        [-200, 100],
        [300, 250],
        [-100, 250],
      ],
    },
  ]) {
    const { positions, indices, grid: g } = layout(f, 30);
    const expected = [];
    for (let i = 0; i < g.rows * g.columns; i++) {
      const x = g.left + (((i % g.columns) + 0.5) * g.width) / g.columns;
      const y = g.top + ((Math.floor(i / g.columns) + 0.5) * g.height) / g.rows;
      const inside = inRing([x, y], f.boundary);
      if (inside) expected.push(i);
      assert.deepEqual([positions[i * 2], positions[i * 2 + 1]], inside ? f.toGeo(x, y) : [NaN, NaN]);
    }
    assert.deepEqual(indices, expected);
  }
});

function controlsFor(sample = frame) {
  const atlas = defaultsAtlas(false);
  atlas.id = "nlcd";
  const v = { atlas, site: { boundary: sample.boundary }, transform: sample, demo: false };
  const controls = atlasControls({ state: () => v, render() {}, active: () => true });
  const click = (action) => controls.click({ target: { closest: () => ({ dataset: { atlas: action } }) } });
  const change = (key, value) => controls.change({ dataset: { atlas: key }, value: String(value) });
  return { atlas, v, controls, click, change };
}
async function settled(a) {
  for (let n = 0; n < 1000 && a.pending.length; n++) await turn();
  assert.deepEqual(a.pending, []);
}

test("retiring the live radar source leaves the packaged comparison available", async (t) => {
  const { atlas: a, click, change } = controlsFor(study);
  initialize(a, study);
  change("id", "opera");
  click("compare");
  const sample = a.layers.opera;
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 410 }));
  click("load:opera");
  await settled(a);
  assert.match(a.errors.opera, /no longer available/);
  assert.equal(a.origin.opera, "sample");
  assert.equal(a.layers.opera, sample);
  assert.ok(a.visible.includes("opera") && a.pin >= 0);
});

test("retirement after a throttle clears the previous live annual comparison", async (t) => {
  const { atlas: a, click, change } = controlsFor();
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path) => {
    const year = readYear(path);
    calls.push(year);
    if (year === 2024) return limited();
    if (year === 2022) {
      await turn();
      return new Response(null, { status: 410 });
    }
    return image(year);
  });
  for (const year of [2023, 2025]) {
    change("nlcdYear", year);
    click("load:nlcd");
    await settled(a);
  }
  click("compare");
  assert.equal(a.origin.nlcd, "live");
  assert.equal(a.pin, 0);
  click("history");
  await settled(a);
  assert.match(a.errors.nlcd, /no longer available/);
  assert.equal(a.layers.nlcd, undefined);
  assert.equal(a.origin.nlcd, undefined);
  assert.equal(a.pin, -1);
  assert.ok(!a.visible.includes("nlcd"));
  assert.deepEqual(calls, [2023, 2025, 2024, 2022]);
});

test("history preserves both dates when earlier years arrive, even after cancellation", async (t) => {
  const { atlas: a, click, change } = controlsFor();
  const gate = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async (path) => {
    const y = readYear(path);
    if (y === 2024 || y < 2022) await gate.promise;
    return image(y);
  });
  for (const y of [2023, 2025]) {
    change("nlcdYear", y);
    click("load:nlcd");
    await settled(a);
  }
  click("compare");
  const dates = () => [a.index, a.pin].map((i) => a.layers.nlcd.frames[i]?.date);
  assert.deepEqual(dates(), ["2025", "2023"]);
  click("history");
  for (let n = 0; n < 1000 && a.layers.nlcd.frames.length < 3; n++) await turn();
  assert.equal(a.layers.nlcd.frames.length, 3);
  assert.equal(a.layers.nlcd.frames[0].date, "2022");
  assert.deepEqual(dates(), ["2025", "2023"]);
  click("cancel");
  gate.resolve();
  await turn();
  await turn();
  assert.deepEqual(a.pending, []);
  assert.equal(a.layers.nlcd.frames.length, 3);
  assert.deepEqual(dates(), ["2025", "2023"]);
});

test("delayed AlphaEarth reads never update a cancelled or superseded study", async (t) => {
  const js = await readFile(new URL("../assets/atlas-embeddings.js", import.meta.url), "utf8");
  const json = js.slice(js.indexOf("{"), js.lastIndexOf("}") + 1);
  globalThis.LandformEmbeddings = JSON.parse(json);
  t.after(() => delete globalThis.LandformEmbeddings);
  for (const mode of ["cancel", "switch", "revoke"]) {
    const { atlas: a, v, controls, click } = controlsFor(study);
    initialize(a, study);
    a.id = "alphaearth";
    const pack = a.pack,
      layer = a.layers.alphaearth,
      anchor = (a.anchor = [99, 88]);
    const gate = Promise.withResolvers();
    controls.change({ dataset: { atlas: "file" }, files: [{ size: json.length, text: () => gate.promise }] });
    assert.deepEqual(a.pending, ["alphaearth"]);
    if (mode === "cancel") click("cancel");
    if (mode === "switch") v.site = { boundary: study.boundary };
    if (mode === "revoke") v.demo = true;
    gate.resolve(json);
    await turn();
    assert.equal(pack, a.pack);
    assert.equal(layer, a.layers.alphaearth);
    assert.equal(anchor, a.anchor);
    assert.deepEqual(a.pending, []);
  }
});

for (const header of ["403","410"]) {
  test("a stopped watershed supplement leaves the basin visible without offering retry, " + header, async t => {
    const { atlasPanel } = await import("../landscape/atlas-view.ts");
    const { atlas, v, click } = controlsFor();
    atlas.id = "hydrobasins";
    atlas.lens = "water";
    const location = globalThis.location;
    globalThis.location = { protocol:"https:" };
    t.after(() => {
      if (location) globalThis.location = location;
      else delete globalThis.location;
    });
    let calls = 0;
    const retrieved = "2026-12-27";
    t.mock.method(globalThis, "fetch", async path => {
      assert.match(path, /^\/api\/atlas\/vectors\/hydrobasins\?/);
      calls++;
      const fields = { fid:1, hybas_id:12, sub_area:null, up_area:null, next_down:0, pfaf_id:null };
      return Response.json({
        version:1, retrieved, records:[{fields}],
        wbd:{state:"failed", reason:"unavailable", retrieved},
      }, {headers:{"X-WBD-Status":header}});
    });
    const panel = () => atlasPanel({ ...v, probe:[0,0], data:{}, maps:{}, edits:{marks:[]} }, []);
    click("load:hydrobasins");
    await settled(atlas);
    const basin = atlas.layers.hydrobasins;
    assert.match(basin.summary, /Basin 12/);
    const html = panel();
    assert.doesNotMatch(html, /data-atlas="(watershed|load:hydrobasins)"/);
    assert.match(html, header==="403" ? /declined/ : /no longer available/);
    click("watershed");
    await settled(atlas);
    click("load:hydrobasins");
    await settled(atlas);
    assert.equal(calls, 1);
    assert.equal(atlas.layers.hydrobasins, basin);
    assert.match(panel(), /Basin 12/);
  });
}
