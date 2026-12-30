import assert from "node:assert/strict";
import test from "node:test";
import { observationProbe } from "../landscape/imagery-inspect.ts";
import { beginImagery, imageryView } from "../landscape/imagery-session.ts";
import { mapLegend } from "../landscape/legend.ts";
import worker from "../worker/index.mjs";
import { imageryService, primaryFrame } from "./fixtures/imagery-service.mjs";
import { feature, frame, install, studyImages, tiff } from "./fixtures/sentinel-scenes.mjs";

const acquisition = "nc-2024:301";
const exact = { priority: "detail", acquisition };

async function openPhoto(t, onQuery) {
  const { provider } = imageryService({ frame: primaryFrame, onQuery });
  t.mock.method(globalThis, "fetch", (raw, init) => String(raw).startsWith("/api/")
    ? worker.fetch(new Request("http://127.0.0.1" + raw, init), { LOCAL_TERRAIN: "1" }, {})
    : provider(raw, init));
  const previous = { document: globalThis.document, ImageData: globalThis.ImageData };
  t.after(() => Object.assign(globalThis, previous));
  globalThis.ImageData = class {};
  globalThis.document = { createElement: () => ({
    getContext: () => ({ putImageData() {} }), toDataURL: () => "data:image/png,fixture",
  }) };
  const session = beginImagery(studyImages(primaryFrame).context, () => {});
  t.after(() => session.dispose());
  await session.ready();
  await session.search("nc-2024");
  session.select(exact);
  assert.equal(session.choice.covered, session.choice.total);
  assert.ok(session.view.request);
  return session;
}

function emptySelection(session, previous) {
  assert.equal(session.choice.covered, 0);
  assert.ok(session.choice.source.every(index => index === 255));
  const camera = imageryView(session.context.dataset);
  assert.equal(camera.url, null);
  assert.equal(camera.imagerySpacing, null);
  assert.equal(camera.request, undefined);
  // Even if the renderer still reports an earlier crop, it cannot supply
  // a date, source or credit to the active map or terrain legend.
  const imagery = session.displayLabels(previous);
  assert.equal(imagery.legend, undefined);
  assert.equal(imagery.credit, "");
  const base = { layers: {}, lines: {}, team: [], surface: "aerial", imagery };
  assert.equal(mapLegend({ ...base, flat: true }).at(-1).title, "No matching image");
  assert.equal(mapLegend({ ...base, flat: false, aerialStatus: "unavailable" }).at(-1).id, "relief");
  assert.match(session.probe(5, 5), /No eligible sample/);
}

for (const change of ["different year", "same days", "withdrawn then returned"]) {
  test("an exact NC photo stays withdrawn when its ID returns · " + change, async t => {
    let revised = false;
    const session = await openPhoto(t, (id, rows) => {
      if (!revised) return;
      if (id === "seams" && change === "different year")
        rows.forEach(({ attributes }, i) => { attributes.imagedate = Date.UTC(2025, 1, 28 + 2 * i); });
      if (id !== "nc-2024") return;
      const tile = rows[0].attributes;
      if (change === "withdrawn then returned") rows.length = 0;
      else if (change === "same days") tile.name = tile.name.replace("0020R0", "0020R1");
      else {
        tile.name = tile.name.replace("20260228", "20250228");
        tile.date = Date.UTC(2025, 0, 1);
      }
    });
    assert.match(session.probe(5, 5), /2026-02-28.*301/);
    const oldZoom = session.view.request;
    const previous = session.view.contributors;
    assert.match(session.displayLabels(previous).legend, /2026-02-28/);
    revised = true;
    await session.search("nc-2024");
    if (change === "withdrawn then returned") {
      assert.equal(session.items.length, 0);
      emptySelection(session, previous);
      revised = false;
      await session.search("nc-2024");
    }
    assert.deepEqual(session.items.map(item => item.id), [acquisition]);
    emptySelection(session, previous);
    await assert.rejects(oldZoom([0, 0, 100, 100], 192, session.context.signal), { name: "AbortError" });
    session.select({ ...session.preference, priority: "recent" });
    await session.search("nc-2024");
    emptySelection(session, previous);
    session.select(exact);
    assert.equal(session.choice.covered, session.choice.total);
    const date = change === "different year" ? "2025-02-28" : "2026-02-28";
    assert.ok(session.probe(5, 5).includes(date));
    session.select({ priority: "recent", date });
    assert.equal(session.choice.covered, session.choice.total / 2);
    session.select({ priority: "detail", collection: "nc-2024" });
    assert.equal(session.choice.covered, session.choice.total);
  });
}

test("the exact photograph survives recovering and correcting its flight map", async t => {
  let calls = 0;
  const session = await openPhoto(t, (id, rows) => {
    if (id !== "seams") return;
    if (++calls === 1) throw Error("Temporary flight service failure");
    if (calls === 3) rows.shift();
  });
  assert.match(session.probe(5, 5), /day unknown/);
  await session.search("nc-2024");
  assert.match(session.probe(5, 5), /2026-02-28.*301/);
  await session.search("nc-2024");
  assert.match(session.probe(5, 5), /2026 tile year · Exposure day unknown.*301/);
  assert.equal(session.preference.acquisition, acquisition);
  assert.equal(session.choice.covered, session.choice.total);
  const contributors = session.view.contributors;
  assert.equal(contributors.find(c => c.date === null)?.tileYear, "2026");
  assert.ok(contributors.some(c => c.date === "2026-03-02" && c.tileYear === undefined));
  for (const filter of [{ date: "2026-03-02" }, { season: ["2026-01", "2026-12"] }]) {
    session.select({ priority: "detail", ...filter });
    assert.equal(session.choice.covered, session.choice.total / 2);
    assert.match(session.probe(5, 5), /No eligible sample/);
  }
});

test("an unknown exposure cannot take a tile year from a multi-year edition", () => {
  const probe = observationProbe({
    id: acquisition, product: "aerial", date: null, start: "2024-01-01", end: "2027-12-31",
    days: { labels: ["2026-02-28"], index: new Uint8Array(1) }, rgba: new Uint8ClampedArray(4).fill(255),
  }, 0, false);
  assert.match(probe, /Exposure day unknown/);
  assert.doesNotMatch(probe, /tile year|2026-02-28/);
});

test("a changed Sentinel mask cannot supply pixels or classifications to the previous exact choice", async t => {
  const scene = feature(1), day = "2024-06-01";
  let classification = 4;
  install(t, [scene], (_, mask) => tiff(mask, mask ? classification : 120));
  const session = beginImagery(studyImages(frame).context, () => {});
  t.after(() => session.dispose());
  const refresh = () => session.search("sentinel-2", { start: day, end: day });
  await session.ready();
  await refresh();
  const selection = { priority: "detail", acquisition: scene.id };
  session.select(selection);
  await refresh();
  assert.match(session.probe(5, 5), /Vegetation/);
  const previous = session.view.contributors;
  assert.match(session.displayLabels(previous).legend, /2024-06-01/);
  classification = 6;
  await refresh();
  assert.deepEqual(session.items.map(item => item.id), [scene.id]);
  emptySelection(session, previous);
  session.select(selection);
  assert.match(session.probe(5, 5), /Water/);
  session.select({ priority: "recent", date: day });
  classification = 4;
  await refresh();
  assert.match(session.probe(5, 5), /Vegetation/);
});

test("changing the outline recomputes its winning flight days without clipping the map or its credit", async t => {
  const session = await openPhoto(t);
  const site = session.context.site;
  const { width, height } = site.dataset;
  const dates = ["2026-02-28", "2026-03-02"];
  const index = session.items.findIndex(item => item.id === acquisition);
  assert.deepEqual(session.previewFlightDays(index), dates);
  for (const side of [0,1]) {
    const left = side * width / 2;
    const right = left + width / 2;
    session.setSite({ ...site, boundary:[[left,0],[right,0],[right,height],[left,height]] });
    assert.equal(session.choice.covered, session.choice.total);
    assert.deepEqual(session.previewFlightDays(index), [dates[side]]);
    assert.match(session.displayLabels().legend, /2026-02-28.*2026-03-02/);
    assert.match(session.displayLabels().credit, /NC OneMap/);
  }
  session.setSite(site);
  assert.deepEqual(session.previewFlightDays(index), dates);
});
