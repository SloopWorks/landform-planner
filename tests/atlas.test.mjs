import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { study } from "../scripts/atlas-crops-frame.mjs";
import {
  defaultsAtlas,
  initialize,
  provider,
  menus,
  sources,
  stormChoice,
  readAt,
  cell,
} from "../landscape/atlas.ts";
import { importIds } from "../landscape/atlas-import.ts";
import { embeddingLayer } from "../landscape/atlas-embeddings.ts";
import { handleAtlasClimate } from "../worker/atlas-climate.ts";
const source = await readFile(new URL("../assets/atlas-embeddings.js", import.meta.url), "utf8");
const pack = JSON.parse(source.slice(source.indexOf("{"), source.lastIndexOf("}") + 1));
const init = (t, f = study) => {
  const original = globalThis.LandformEmbeddings;
  globalThis.LandformEmbeddings = pack;
  t.after(() => (globalThis.LandformEmbeddings = original));
  const a = defaultsAtlas(false);
  initialize(a, f);
  return a;
};
test("all 42 research entries are actionable and reachable. Saved data bind to the exact study", (t) => {
  const a = init(t);
  const ids = Object.keys(sources);
  assert.equal(ids.length, 42);
  assert.equal(Object.keys(a.layers).length, 33);
  assert.equal(ids.filter((id) => provider(id) && id !== "plants").length, 31);
  for (const id of ids) {
    assert.ok(
      Object.entries(menus).some(([key, items]) => key !== "sources" && items.includes(id)),
      id,
    );
    assert.ok(a.layers[id] || importIds.includes(id) || ["ipac", "ncnhp"].includes(id), id);
    assert.equal(new URL(sources[id].url).protocol, "https:");
    if (a.layers[id]) assert.ok(a.layers[id].date && a.layers[id].credit && a.layers[id].evidence);
  }
  const foreign = init(t, { ...study, toGeo: (x, y) => [x / 1000, y / 1000] });
  assert.deepEqual(foreign.layers, {});
  assert.equal(foreign.pack, undefined);
  const storm = stormChoice(a);
  assert.equal(storm.rain, 5.02);
  assert.equal(storm.rounded, 5);
  assert.equal(storm.hours, 24);
  assert.ok(storm.low < storm.rain && storm.high > storm.rain);
  a.period = 9;
  assert.equal(stormChoice(a).rounded, null);
});
test("satellite change and example search use registered, distinct, masked 64-channel epochs", () => {
  const a = embeddingLayer(pack, study);
  assert.deepEqual(
    a.frames.map((f) => f.date),
    ["2021", "2025"],
  );
  const p = [2056, 1291];
  const b = embeddingLayer(pack, study, p);
  assert.equal(cell(b.frames.at(-1).grid, p), 1);
  assert.ok(a.frames.at(-1).grid.values.some((v) => v > 0.2));
  assert.ok(b.frames[0].grid.values.some((v) => v < 0.7));
  assert.match(readAt(b.frames.at(-1), p), /similarity/);
  assert.throws(() => embeddingLayer({ ...pack, years: { 2025: pack.years[2025] } }, study));
  assert.throws(() => embeddingLayer({ ...pack, years: { 2021: "AA", 2025: pack.years[2025] } }, study));
  const bad = structuredClone(pack);
  bad.years[2021] = Buffer.alloc(64 * 52 * 64, 128).toString("base64");
  assert.throws(() => embeddingLayer(bad, study));
  assert.throws(() => embeddingLayer(pack, { ...study, toGeo: () => [10, 10] }));
  assert.throws(() => embeddingLayer(pack, study, [10000, 10000]));
});
const send = (id, f, query = "lat=36.1682&lon=-80.3608") =>
  handleAtlasClimate(new Request("https://landform.test/api/atlas/climate/" + id + "?" + query), f);
const climateRequest = (signal) =>
  new Request("https://landform.test/api/atlas/climate/mtbs?lat=36&lon=-80", { signal });
async function assertClimateFailure(response) {
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "No verified provider response for this center. Try later." });
}
test("an already cancelled climate request never contacts the provider", async (t) => {
  const provider = t.mock.fn(() => Response.json({ features: [] }));
  const response = await handleAtlasClimate(climateRequest(AbortSignal.abort()), provider);
  assert.equal(provider.mock.callCount(), 0);
  await assertClimateFailure(response);
});
for (const timedOut of [false, true]) {
  const cause = timedOut ? "the 18-second deadline" : "client cancellation";
  test(`climate stops an in-flight provider request on ${cause}`, async (t) => {
    const client = new AbortController();
    const deadline = new AbortController();
    const timeout = t.mock.method(AbortSignal, "timeout", () => deadline.signal);
    const provider = t.mock.fn((_url, { signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
    );
    const pending = handleAtlasClimate(climateRequest(client.signal), provider);
    assert.equal(provider.mock.callCount(), 1);
    const { signal } = provider.mock.calls[0].arguments[1];
    assert.equal(signal.aborted, false);
    (timedOut ? deadline : client).abort();
    assert.equal(signal.aborted, true);
    await assertClimateFailure(await pending);
    if (timedOut) assert.deepEqual(timeout.mock.calls[0].arguments, [18000]);
  });
}
test("climate routes allowlist providers, enforce bounds and reject malformed, oversized or redirected responses", async () => {
  let calls = 0;
  const fail = () => {
    calls++;
    throw Error();
  };
  for (const q of ["", "lat=&lon=-80", "lat=1&lon=-80", "lat=35&lon=-79&lat=35", "lat=36&lon=-75&url=x"]) {
    assert.equal((await send("atlas14", fail, q)).status, 400);
  }
  assert.equal((await send("invalid", fail)).status, 400);
  assert.equal(calls, 0);
  for (const r of [
    new Response("html"),
    new Response("x".repeat(1400010)),
    Response.redirect("https://example.org"),
  ]) {
    const res = await send("prism", (url, o) => {
      assert.equal(o.redirect, "manual");
      assert.equal(o.method, "POST");
      assert.equal(new URL(url).hostname, "prism.oregonstate.edu");
      return r;
    });
    assert.equal(res.status, 502);
  }
});
test("climate normals, gauge coordinates, missing model days and empty burn maps preserve scale and no-data", async () => {
  const months = Array(12).fill(1);
  months[1] = null;
  const normal = await (
    await send("prism", () =>
      Response.json({ result: { data: { ppt: months, tmean: months }, annual_normals: { ppt: null } } }),
    )
  ).json();
  assert.equal(normal.series[0].values[1], null);
  assert.equal(normal.scope, "regional");
  const grid = await (
    await send("gridmet", (url) => {
      assert.match(url, /pr_2025.nc/);
      return new Response(
        Array.from({ length: 365 }, (_, i) => `[${i}][0], ${i === 90 ? 32767 : 254}`).join("\n"),
      );
    })
  ).json();
  assert.deepEqual(grid.series[0].values.slice(0, 5), [31, 28, 31, null, 31]);
  const water = await (
    await send(
      "wqp",
      () =>
        new Response(
          'Location_Identifier,Location_Type,Location_Latitude,Location_Longitude\n"USGS-1","Stream, estuary",36.1682,-80.3608\nUSGS-2,Well,34,-79\n',
        ),
    )
  ).json();
  assert.equal(water.metrics.length, 1);
  assert.match(water.metrics[0][0], /Stream, estuary/);
  const burns = await send("mtbs", () => Response.json({ features: [] }));
  assert.equal(burns.status, 200);
  assert.doesNotMatch(burns.headers.get("cache-control") ?? "", /max-age/i);
  assert.equal((await burns.json()).empty, true);
  assert.equal(
    (await send("mtbs", () => Response.json({ features: [], exceededTransferLimit: true }))).status,
    502,
  );
});
test("Atlas 14 uses the 24 h PDS quantile at the chosen return interval and its bounds", async () => {
  const rows = (offset) =>
    JSON.stringify(
      Array.from({ length: 19 }, (_, i) => Array.from({ length: 10 }, (_, j) => String(offset + i + j))),
    ).replaceAll('"', "'");
  const res = await send("atlas14", (url) => {
    assert.equal(new URL(url).pathname, "/cgi-bin/new/cgi_readH5.py");
    return new Response(
      `unit = 'english'; datatype = 'depth'; ser = 'pds'; quantiles = ${rows(2)}; lower = ${rows(1)}; upper = ${rows(3)};`,
    );
  });
  const data = await res.json();
  assert.equal(data.series[6].values[3], 14);
  assert.equal(data.series[6].dates[3], "10 yr");
  assert.equal(data.series[7].values[3], 13);
  assert.equal(data.series[8].values[3], 15);
});
