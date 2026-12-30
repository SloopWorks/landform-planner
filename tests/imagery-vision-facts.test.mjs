import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { defaultsAtlas } from "../landscape/atlas.ts";
import { atlasControls } from "../landscape/atlas-controller.ts";
import { permitted } from "../landscape/evidence.ts";
import { emptyEdits, emptyEvidence } from "../landscape/model.ts";
import { VisionSession } from "../landscape/vision.ts";
import { desktopOrigin, fingerprint, visionJob } from "../landscape/vision-contract.ts";

function review(t, id = "cdl", values = [176, 1]) {
  const site = {
    boundary: [[0, 0], [16, 0], [16, 16], [0, 16]],
    dataset: {
      width: 16, height: 16, live: true, aerialType: "Aerial imagery",
      aerial: "blob:https://planner.invalid/original",
      detailSource: { imagerySpacing: 1, overviewImagerySpacing: 2 },
    },
  };
  globalThis.location = new URL("https://planner.invalid");
  globalThis.LandformDetail = {
    request: async () => ({ bounds: [0, 0, 16, 16], image: { width: 16, height: 16 } }),
  };
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({
        drawImage() {}, putImageData() {}, strokeRect() {}, fillRect() {}, fillText() {},
        measureText: () => ({ width: 10 }),
        getImageData: () => ({ data: new Uint8ClampedArray(16 * 16 * 4).fill(255) }),
        createImageData: () => ({ data: new Uint8ClampedArray(16 * 16 * 4) }),
      }),
      toDataURL: () => "data:image/jpeg;base64,/9j/2Q==",
    }),
  };
  globalThis.cancelAnimationFrame = () => {};
  const session = new VisionSession();
  t.after(() => {
    session.reset();
    for (const key of ["location", "LandformDetail", "document", "window", "cancelAnimationFrame"])
      delete globalThis[key];
  });
  const atlas = defaultsAtlas(false);
  atlas.layers[id] = { id, scope: "study", evidence: "mapped", frames: [{ date: "2024", grid: { values } }] };
  atlas.origin[id] = "live";
  const update = t.mock.fn();
  const layers = () => Object.values(atlas.layers).filter(l => permitted(atlas, l.id, "ai"));
  const act = (key, file) => session.handle(key, site, emptyEvidence(), emptyEdits(), [8, 8], update, file, layers);
  const refresh = async status => {
    const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status }));
    const transform = { toGeo: (x, y) => [-89.5 + x / 300000, 39.5 - y / 300000] };
    const controls = atlasControls({
      state: () => ({ atlas, site, transform }), render() {}, active: () => false,
      invalidateOutputs: () => session.discardStale(),
    });
    controls.click({ target: { closest: () => ({ dataset: { atlas: "load:" + id } }) } });
    for (let i = 0; i < 100 && atlas.pending.length; i++) await turn();
    assert.deepEqual(atlas.pending, []);
    assert.ok(fetch.mock.callCount());
  };
  return { session, act, atlas, update, refresh };
}

for (const [id, status] of [["cdl", 403], ["jrc", 410], ["jrc", 503]]) {
  test(id + " refresh HTTP " + status + " only withdraws a refused review", async t => {
    const { session, act, atlas, refresh } = review(t, id, id === "cdl" ? [176] : [23]);
    await act("prepare");
    assert.equal(session.prepared?.optionalFacts.length, 1, session.error);
    if (id === "jrc") await act("atlas");
    const before = session.prepared;
    await refresh(status);
    if (status === 503) {
      assert.equal(session.prepared, before);
      assert.equal(visionJob.parse(session.prepared.job).atlas[0].peakOccurrencePct, 23);
    } else {
      assert.equal(atlas.layers[id], undefined);
      assert.ok(!session.prepared, "Withdraw both included and optional summaries");
      await act("prepare");
      assert.deepEqual(session.prepared.optionalFacts, []);
      assert.equal(session.prepared.job.version, 1);
    }
  });
}

test("withdrawal cancels pending preparation and a late image cannot restore it", async t => {
  const { act, session, refresh } = review(t);
  const detail = Promise.withResolvers();
  const finish = LandformDetail.request;
  LandformDetail.request = () => detail.promise;
  const preparing = act("focus");
  const { signal } = session.controller;
  await refresh(403);
  detail.resolve(await finish());
  await preparing;
  assert.equal(signal.aborted, true);
  assert.ok(!session.prepared);
});

for (const include of [false, true]) {
  test("withdrawal of a noncontributor preserves a review " + (include ? "with other facts" : "without facts"), async t => {
    const { act, session, atlas, refresh } = review(t, "jrc", [null]);
    if (include) {
      atlas.layers.cdl = { id: "cdl", scope: "study", evidence: "mapped", frames: [{ date: "2025", grid: { values: [176] } }] };
      atlas.origin.cdl = "live";
    }
    await act("prepare");
    assert.equal(session.prepared.optionalFacts.length, include ? 1 : 0);
    if (include) await act("atlas");
    const before = session.prepared;
    await refresh(410);
    assert.equal(atlas.layers.jrc, undefined);
    assert.equal(session.prepared, before);
    if (include) assert.equal(visionJob.parse(session.prepared.job).atlas[0].source, "USDA CDL");
  });
}

test("a replacement layer with identical statistics cannot supply an older opt-in", async t => {
  const { session, act, atlas } = review(t);
  await act("prepare");
  assert.equal(session.prepared.optionalFacts.length, 1);
  atlas.layers.cdl = structuredClone(atlas.layers.cdl);
  await act("atlas");
  assert.ok(!session.prepared);
});

test("download checks current AI permission even when layer identity is unchanged", async t => {
  const { session, act, atlas } = review(t);
  await act("prepare");
  await act("atlas");
  assert.equal(visionJob.parse(session.prepared.job).atlas[0].grassOrPasturePct, 50);
  atlas.origin.cdl = "local";
  const create = t.mock.method(URL, "createObjectURL", () => assert.fail("Downloaded withdrawn facts"));
  session.download();
  assert.equal(create.mock.callCount(), 0);
  assert.ok(!session.prepared);
});

function companion() {
  const sent = [];
  const popup = { postMessage: message => sent.push(message.type) };
  globalThis.window = Object.assign(new EventTarget(), { open: () => popup });
  const reply = data => window.dispatchEvent(Object.assign(new Event("message"), {
    source: popup, origin: desktopOrigin, data,
  }));
  return { sent, reply };
}

test("the companion readiness handshake rechecks the contributing layer", async t => {
  const { session, act, atlas } = review(t);
  await act("prepare");
  await act("atlas");
  const { sent, reply } = companion();
  const connected = act("connect");
  try {
    delete atlas.layers.cdl;
    reply({ type: "landform-ready" });
    assert.deepEqual(sent, ["landform-cancel"]);
    await connected;
    assert.ok(!session.prepared);
  } finally {
    session.cancel();
    await connected;
  }
});

async function matchingReport(job) {
  return {
    version: 1, digest: await fingerprint(job), engine: "Codex", model: "fixture",
    created: "2026-01-03T00:00:00Z", prediction: { labels: [], checks: [], summary: "Fixture", limits: "Fixture" },
  };
}

test("a matching file cannot apply a result after an AI permission change during the read", async t => {
  const { session, act, atlas, update } = review(t);
  await act("prepare");
  await act("atlas");
  const report = await matchingReport(session.prepared.job);
  const file = Promise.withResolvers();
  const imported = act("import", { size: 300, text: () => file.promise });
  atlas.origin.cdl = "local";
  file.resolve(JSON.stringify(report));
  await imported;
  assert.ok(!session.prepared);
  assert.ok(update.mock.calls.every(call => !call.arguments[0]));
});

test("a late valid reply cannot apply a withdrawn review or replace a clean preview", async t => {
  const { session, act, update, refresh } = review(t, "jrc", [93]);
  await act("prepare");
  await act("atlas");
  const report = await matchingReport(session.prepared.job);
  const { sent, reply } = companion();
  const connected = act("connect");
  try {
    reply({ type: "landform-ready" });
    assert.deepEqual(sent, ["landform-grid"]);
    await refresh(410);
    assert.deepEqual(sent, ["landform-grid", "landform-cancel"]);
    await act("prepare");
    const clean = session.prepared;
    assert.deepEqual(clean.optionalFacts, []);
    reply({ type: "landform-result", report });
    await connected;
    assert.equal(session.prepared, clean);
    assert.ok(update.mock.calls.every(call => !call.arguments[0]));
  } finally {
    session.cancel();
    await connected;
  }
});
