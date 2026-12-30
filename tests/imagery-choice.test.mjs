import assert from "node:assert/strict";
import test from "node:test";
import {
  chooseImagery,
  detailChoice,
  matchesWindow,
  maxObservations,
  observationDay,
} from "../landscape/imagery-choice.ts";
import { observationMatches } from "./fixtures/imagery-choice.mjs";
import { composePixels, imageryProbe } from "../landscape/imagery-inspect.ts";

const detail = { priority: "detail" };
const recent = { priority: "recent" };
const day = "2025-06-10";

function plane(id, mask = "1111", options = {}) {
  return {
    id,
    date: day,
    native: 1,
    delivered: 1,
    registration: "grid",
    product: "aerial",
    credit: "Synthetic",
    rgba: Uint8ClampedArray.from(
      [...mask].flatMap((value) => [0, 0, 0, Number(value) * 255]),
    ),
    ...options,
  };
}

function select(items, preference = detail, mask = "1111") {
  const result = chooseImagery(
    items,
    Uint8Array.from(mask, Number),
    preference,
  );
  const ids = Array.from(result.source, (i) => items[i]?.id ?? null);
  return { ...result, ids };
}

test("the outline decides coverage and fallback, context still has pixels", () => {
  const base = plane("base", "111111", { overview: true });
  const fine = { native: 0.3, delivered: 0.3 };
  const west = plane("west", "111000", fine);
  const east = plane("east", "000111", fine);
  const edge = plane("padding", "100001", { native: 0.1, delivered: 0.1 });
  const partial = select([base, west, edge], detail, "011110");
  assert.deepEqual(partial.ids, [
    "padding",
    "west",
    "west",
    "base",
    "base",
    "padding",
  ]);
  assert.deepEqual([...partial.fallback], [0, 0, 0, 1, 1, 0]);
  assert.equal(partial.total, 4);
  assert.equal(partial.covered, 4);
  assert.equal(partial.clear, 0);
  assert.deepEqual(partial.valid, [4, 2, 0]);
  assert.deepEqual(partial.selected, [2, 2, 0]);
  assert.match(partial.reasons[2], /inside/i);
  assert.match(partial.reason, /clarity unknown/i);
  const together = select([base, west, east, edge], detail, "011110");
  assert.deepEqual(together.selected, [0, 2, 2, 0]);
  assert.deepEqual([...together.fallback], [0, 0, 0, 0, 0, 0]);
  const outside = select([west], detail, "000000");
  assert.equal(outside.total, 0);
  assert.deepEqual(outside.selected, [0]);
  assert.deepEqual([...outside.source], [0, 0, 0, 255, 255, 255]);
  assert.match(outside.reason, /no .*centers/i);
});

test("opaque samples must also pass the classification mask", () => {
  const classes = Uint8Array.from([
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 255, 4,
  ]);
  const satellite = plane("pass", "11111111111110", {
    product: "satellite",
    classes,
  });
  const aerial = plane("photo", "11111111111111", { date: "2026-02-01" });
  const result = select(
    [aerial, satellite],
    recent,
    "1".repeat(classes.length),
  );
  assert.deepEqual(result.valid, [14, 3]);
  assert.deepEqual(result.selected, [11, 3]);
  assert.equal(result.clear, 3);
  assert.equal(result.covered, 14);
  assert.deepEqual(
    [...result.fallback],
    [1, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1],
  );
  for (const [i, id] of result.ids.entries())
    assert.equal(observationMatches(satellite, i, recent), id === "pass");
  assert.match(result.reason, /clear/i);
  assert.match(result.reason, /clarity unknown/i);
  const missing = select([plane("maskless", "1111", { product: "satellite" })]);
  assert.equal(missing.covered, 0);
  assert.match(missing.reasons[0], /classification/i);
});

test("a masked matching day remains distinct from an absent acquisition", () => {
  const cloud = plane("pass", "1111", {
    product: "satellite",
    classes: Uint8Array.of(9, 9, 9, 9),
  });
  const other = plane("photo", "1111", { date: "2025-06-11" });
  const preference = { ...detail, date: day };
  const overcast = select([cloud, other], preference);
  assert.equal(overcast.covered, 0);
  assert.match(overcast.reason, /no usable|no clear/i);
  assert.match(select([], preference).reason, /no loaded image matches/i);
  assert.equal(
    select([plane("aerial", "1111", { classes: Uint8Array.of(4, 4, 4, 4) })])
      .clear,
    0,
  );
});

test("gap evidence follows the newest eligible mask then scene ID at each point", () => {
  const masked = (id, date, codes) => plane(id, "0000", {
    date, product: "satellite", classes: Uint8Array.from(codes),
  });
  const a = masked("a", day, [9, 255, 255, 255]);
  const b = masked("b", day, [2, 2, 255, 255]);
  const old = masked("old", "2024-06-01", [3, 3, 3, 255]);
  const failed = masked("shifted", "2026-06-11", [8, 8, 8, 8]);
  const invalid = [
    { ...failed, checkpoints: 4, residualM: 1 },
    { ...failed, id: "aerial", product: "aerial" },
    { ...failed, id: "truncated", classes: Uint8Array.of(9) },
    { ...failed, id: "withdrawn", blocked: "Retired" },
  ];
  for (const items of [[...invalid, old, b, a], [a, b, old, ...invalid]]) {
    const gap = (index, preference) => {
      const choice = select(items, preference);
      assert.equal(choice.covered, 0);
      return imageryProbe(items, choice, index, preference);
    };
    for (const preference of [detail, recent]) {
      assert.equal(gap(0, preference), "No clear sample · 2025-06-10 UTC · Cloud · a");
      assert.match(gap(1, preference), /2025-06-10 UTC · Dark area or terrain shadow · b$/);
      assert.match(gap(2, preference), /2024-06-01 UTC · Cloud shadow · old$/);
      assert.equal(gap(3, preference), "No eligible sample here.");
    }
    assert.match(gap(0, { ...detail, acquisition: "b" }), / · b$/);
    assert.match(gap(0, { ...detail, season: ["2024-06", "2024-07"] }), / · old$/);
    assert.equal(gap(2, { ...detail, date: day }), "No eligible sample here.");
    assert.equal(gap(0, { priority: "analysis" }), "No eligible sample here.");
  }
});

test("registration, mask shape, blocked readings and RGB analysis fail closed", () => {
  const items = [
    plane("disabled", "1111", { blocked: "Source retired" }),
    plane("shift", "1111", {
      registration: "failed",
      residualM: 2,
      checkpoints: 4,
    }),
    plane("short", "111"),
    plane("mismatched classes", "1111", { classes: new Uint8Array(1) }),
    plane("mismatched days", "1111", {
      days: { labels: [day], index: new Uint8Array(5) },
    }),
    plane("unknown", "1111", { native: null }),
    plane("bad", "1111", { delivered: NaN }),
    plane("negative", "1111", { native: -1 }),
    plane("no support", "1111", { delivered: 0 }),
  ];
  const rejected = select(items);
  assert.deepEqual([...rejected.source], [255, 255, 255, 255]);
  assert.equal(rejected.covered, 0);
  assert.match(rejected.reasons[0], /retired/i);
  assert.match(rejected.reasons[1], /registration|alignment/i);
  assert.ok(rejected.reasons.every(Boolean));
  const checked = plane("checked", "1111", {
    registration: "checked",
    checkpoints: 4,
    residualM: 0,
  });
  const analysis = select([checked], { priority: "analysis" });
  assert.equal(analysis.covered, 0);
  assert.match(analysis.reason, /RGB/i);
  assert.match(analysis.reason, /Atlas/i);
  assert.equal(observationMatches(checked, 0, { priority: "analysis" }), false);
});

test("an overview without native support is a last resort even for recency", () => {
  const overview = plane("overview", "1111", {
    native: null,
    delivered: 0.1,
    overview: true,
  });
  const known = plane("photo", "1100", { date: null });
  for (const preference of [detail, recent]) {
    const result = select([overview, known], preference);
    assert.deepEqual(result.ids, ["photo", "photo", "overview", "overview"]);
    assert.match(result.reasons[0], /native.*unknown/i);
    assert.match(result.reasons[1], /date unknown/i);
    assert.deepEqual([...result.fallback], [0, 0, 1, 1]);
  }
});

test("one-based flight codes override the tile date and determine recency per pixel", () => {
  const days = {
    labels: ["2024-12-31", "2025-01-01", day],
    index: Uint8Array.of(1, 2, 3, 0),
  };
  const local = plane("county", "1111", { days, collection: "edition" });
  const other = plane("national", "1111", { date: "2025-04-01" });
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => observationDay(local, i)),
    [...days.labels, null],
  );
  assert.equal(observationDay(other, 0), "2025-04-01");
  assert.equal(observationDay(other, 4), null);
  assert.deepEqual(select([local, other], recent).ids, [
    "national",
    "national",
    "county",
    "national",
  ]);
  const cases = [
    [{ date: day }, [null, null, "county", null]],
    [{ season: ["2024-12", "2025-01"] }, ["county", "county", null, null]],
    [
      { acquisition: "county", season: ["2025-04", "2025-06"] },
      [null, null, "county", null],
    ],
    [{ collection: "edition", date: "2025-04-01" }, [null, null, null, null]],
    [{ acquisition: "missing" }, [null, null, null, null]],
    [{ season: ["2025-13", "2026-01"] }, [null, null, null, null]],
  ];
  for (const [filter, ids] of cases) {
    for (const preference of [detail, recent]) {
      const choice = { ...preference, ...filter };
      const result = select([local, other], choice);
      assert.deepEqual(result.ids, ids);
      for (const [i, id] of ids.entries())
        assert.equal(observationMatches(local, i, choice), id === "county");
      if (!result.covered)
        assert.match(result.reason, /no loaded image matches/i);
    }
  }
});

test("date precision survives interval, missing code and invalid calendar inputs", () => {
  const season = ["2024-03", "2024-04"];
  const range = plane("spring", "1111", {
    date: null,
    start: "2024-03-27",
    end: "2024-04-13",
  });
  assert.equal(observationDay(range, 0), null);
  assert.equal(select([range], { ...detail, season }).covered, 4);
  assert.equal(
    select([range], { ...detail, season: ["2024-04", "2024-04"] }).covered,
    0,
  );
  assert.equal(select([range], { ...detail, date: range.start }).covered, 0);
  const coded = {
    ...range,
    days: {
      labels: ["2024-03-31", "2024-02-30"],
      index: Uint8Array.of(0, 1, 2, 3),
    },
  };
  assert.deepEqual(select([coded], { ...detail, season }).ids, [
    null,
    "spring",
    null,
    null,
  ]);
  assert.equal(observationDay(coded, 2), null);
  assert.equal(observationDay(coded, 3), null);
  assert.equal(
    select([{ ...range, date: day }], { ...detail, date: day }).covered,
    0,
  );
});

test("use real sampling, flags, alignment, uncertainty, coverage then stable identity", () => {
  const checked = { registration: "checked", residualM: 0.1, checkpoints: 5 };
  for (const [better, worse, deciding] of [
    [{}, { native: 2, delivered: 0.1 }, /sampling|support/i],
    [{}, { native: 0.1, delivered: 2 }, /sampling|support/i],
    [{}, { native: 0.1, delivered: 0.1, resolvedM: 3 }, /sampling|support/i],
    [{ native: 0.2 }, { native: 0.5 }, /native/i],
    [{}, { native: 0.1, delivered: 0.1, issues: ["blur", "haze"] }, /flag/i],
    [checked, {}, /alignment|registration/i],
    [checked, { ...checked, residualM: 0.3 }, /residual/i],
    [{ uncertaintyM: 0.1 }, { uncertaintyM: 0.9 }, /uncertainty/i],
    [{}, { date: "2024-01-01" }, /date/i],
  ]) {
    const winner = plane("z", "1111", better);
    const loser = plane("a", "1111", worse);
    for (const items of [
      [loser, winner],
      [winner, loser],
    ]) {
      const result = select(items);
      assert.deepEqual(result.ids, Array(4).fill("z"));
      assert.match(result.reason, deciding);
      assert.match(result.reasons[items.indexOf(loser)], deciding);
    }
  }
  const full = plane("z", "0110");
  const padded = plane("a", "1101");
  const result = select([full, padded], detail, "0110");
  assert.equal(result.selected[0], 2);
  assert.match(result.reason, /coverage/i);
  const a = plane("a", "1111", { elapsedMs: 5000, bytes: 512 });
  const z = plane("z", "1111", { elapsedMs: 10, bytes: 64 });
  for (const items of [
    [a, z],
    [z, a],
  ]) {
    const tie = select(items);
    assert.deepEqual(tie.ids, Array(4).fill("a"));
    assert.match(tie.reason, /ID/i);
  }
});

test("a selected exposure, an overview fallback and a gap reach the probe unchanged", () => {
  const local = plane("county", "1100", {
    native: 0.3,
    delivered: 0.3,
    date: null,
    days: { labels: [day], index: Uint8Array.of(1, 0, 0, 0) },
  });
  const other = plane("national", "1110", {
    overview: true,
    date: "2024-04-03",
  });
  other.rgba[8] = 72;
  const items = [local, other];
  const all = select(items);
  assert.match(imageryProbe(items, all, 0), /2025-06-10/);
  assert.match(imageryProbe(items, all, 1), /exposure day unknown/i);
  assert.match(imageryProbe(items, all, 2), /2024-04-03.*fallback/i);
  assert.deepEqual(
    [...composePixels(items, all).slice(8)],
    [72, 0, 0, 255, 0, 0, 0, 0],
  );
  const dated = select(items, { ...detail, date: day });
  assert.deepEqual(
    [...composePixels(items, dated)],
    [0, 0, 0, 255, ...Array(12).fill(0)],
  );
  assert.doesNotMatch(
    imageryProbe(items, dated, 2, { date: day }),
    /2024-04-03/,
  );
});

test("overview and streamed detail admit the same 32 observations", () => {
  assert.equal(maxObservations, 32);
  const items = Array.from({ length: maxObservations }, (_, i) => plane(String(i)));
  const streamed = detailChoice(Uint8Array.of(1, 1, 1, 1), detail);
  for (const item of items) streamed.add(item, () => {});
  assert.equal(select(items).covered, 4);
  assert.throws(() => streamed.add(plane("extra"), () => {}), /unexpected/i);
  assert.throws(() => select([...items, plane("extra")]), /budget/i);
});

test("the selector rejects ambiguous identities and over-budget grids", () => {
  assert.throws(() => select([plane("one"), plane("one")]), /duplicate/i);
  assert.throws(
    () => chooseImagery([], new Uint8Array(1024 ** 2 + 1), detail),
    /budget/i,
  );
});

test("a million sample centers retain only compact indices in the choice", (t) => {
  const size = 1024 ** 2;
  const inside = new Uint8Array(size).fill(1);
  const items = Array.from({ length: 4 }, (_, i) =>
    plane("pass-" + i, "", {
      product: "satellite",
      date: "2025-06-0" + (i + 1),
      rgba: new Uint8ClampedArray(4 * size).fill(255),
      classes: new Uint8Array(size).fill(4).fill(9, 0, (i * size) / 4),
    }),
  );
  const times = [];
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    const result = chooseImagery(items, inside, recent);
    times.push((performance.now() - start).toFixed(1));
    assert.deepEqual(result.selected, Array(4).fill(size / 4));
    assert.equal(
      result.source.byteLength + result.fallback.byteLength,
      size * 2,
    );
    assert.equal(result.clear, size);
  }
  t.diagnostic("4 observations at 1024 × 1024 in " + times.join(", ") + " ms");
});

test("a checked label without the supporting controls never beats a verified grid",()=>{
  const a=plane("grid");
  for(const evidence of [
    {}, {checkpoints:0,residualM:null}, {checkpoints:3,residualM:0},
    {checkpoints:4.5,residualM:0}, {checkpoints:5,residualM:-1},
    {checkpoints:5,residualM:NaN}, {checkpoints:5,residualM:2},
  ]){
    const wrong=plane("unsupported","1111",{registration:"checked",...evidence});
    const result=select([a,wrong]);
    assert.deepEqual(result.ids,Array(4).fill("grid"));
    assert.match(result.reasons[1],/control|check|residual/i);
    assert.equal(observationMatches(wrong,0,detail),false);
  }
  assert.deepEqual(select([a,plane("aligned","1111",{registration:"checked",checkpoints:4,residualM:0})]).ids,Array(4).fill("aligned"));
});

test("window selection matches full planes for every input order, exposure and mask", () => {
  const items = [
    plane("a", "1011", { native: 0.1, delivered: 0.2, date: null,
      days: { labels: ["2025-06-01", day], index: Uint8Array.of(1,1,2,0) } }),
    plane("b", "1101", { native: 0.1, delivered: 0.2 }),
    plane("c", "1111"),
    plane("s", "1111", { product: "satellite", classes: Uint8Array.of(9,4,5,255) }),
    plane("x", "1111", { registration: "failed", native: 0.05, delivered: 0.05 }),
  ];
  for (const inside of [Uint8Array.of(1,1,1,1),Uint8Array.of(0,0,1,1)]) {
    for (const p of [detail, recent, {...detail,date:day}, {...recent,season:["2025-05","2025-07"]}]) {
      const expected = chooseImagery(items,inside,p);
      for (const order of [[0,1,2,3,4],[4,3,2,1,0],[3,4,1,2,0]]) {
        const source = new Uint8Array(inside.length).fill(255);
        const result = detailChoice(inside,p);
        for(const i of order) result.add(items[i], j => {source[j] = i;});
        assert.deepEqual(source,expected.source);
        assert.deepEqual(result.finish(),expected.fallback);
      }
    }
  }
});

test("a grid label cannot override failed independent checks in the preview, probe or detail", () => {
  const base = plane("national");
  const date = "2025-06-28";
  for (const evidence of [
    { checkpoints: 4, residualM: 2 },
    { checkpoints: 1, residualM: 0.041, delivered: 1 },
    { checkpoints: 5, residualM: 0.04, maximumM: 0.081 },
    { checkpoints: 1, residualM: 0.02, maximumM: 0.01 },
    { checkpoints: 4, residualM: 0.02, maximumM: 0.05 },
    { checkpoints: 4, residualM: 0, maximumM: 0.001 },
    { checkpoints: 5, residualM: 0.03, maximumM: NaN, registration: "checked" },
    { checkpoints: 2, residualM: Infinity },
    { checkpoints: 1, residualM: -0.001 },
    { checkpoints: 0, residualM: 0 },
    { checkpoints: 1, residualM: null },
    { checkpoints: -1 },
    { checkpoints: 1.5, residualM: 0 },
    { checkpoints: 4097, residualM: 0 },
  ]) {
    const wrong = plane("offset", "1111", { date, native: 0.08, delivered: 0.08, ...evidence });
    for (const p of [detail, recent, { ...detail, date }]) {
      const choice = select([base, wrong], p);
      assert.deepEqual(choice.ids, Array(4).fill(p.date ? null : base.id));
      assert.match(choice.reasons[1], /checkpoint|residual/i);
      const probe = imageryProbe([base, wrong], choice, 0, p);
      if (p.date) assert.equal(probe, "No eligible sample here.");
      else assert.match(probe, /national · Clarity unknown/);
      detailChoice(Uint8Array.of(1, 1, 1, 1), p).add(wrong, () => assert.fail("an offset crop won"));
    }
  }
  for (const evidence of [
    {}, { checkpoints: 0, residualM: null, maximumM: null },
    { checkpoints: 1, residualM: 0.04 },
    { checkpoints: 1, residualM: 0.04, maximumM: 0.04 },
    { checkpoints: 4, residualM: 0.04, maximumM: 0.08 },
    { checkpoints: 4, residualM: 0.030000000000000002, maximumM: 0.03 },
  ]) {
    const fine = plane("fine", "1111", { native: 0.08, delivered: 0.08, ...evidence });
    assert.deepEqual(select([base, fine]).ids, Array(4).fill(fine.id));
  }
});

test("without a maximum, RMS and count must rule out errors above one pixel", () => {
  // Four exact matches and one 1.05 m error give a passing RMS on a 1 m grid.
  const ambiguous = { checkpoints: 5, residualM: 1.05 / Math.sqrt(5) };
  for (const registration of ["grid", "checked"]) {
    for (const [native, delivered] of [[1, 2], [2, 1]]) {
      for (const [evidence, accepted] of [
        [ambiguous, false],
        [{ ...ambiguous, maximumM: null }, false],
        [{ ...ambiguous, maximumM: 1 }, true],
        [{ ...ambiguous, maximumM: 1 + Number.EPSILON }, false],
        [{ checkpoints: 5, residualM: 1 / Math.sqrt(5) }, true],
        [{ checkpoints: 5, residualM: (1 + Number.EPSILON) / Math.sqrt(5) }, false],
        [{ checkpoints: 4, residualM: 0.5, maximumM: null }, true],
        [{ checkpoints: 4, residualM: 0.5 + Number.EPSILON, maximumM: 1 }, false],
      ]) {
        const summary = { registration, native, delivered, ...evidence };
        const item = plane("crop", "1", summary);
        const preview = select([item], detail, "1");
        let streamed = false;
        detailChoice(Uint8Array.of(1), detail).add(item, () => { streamed = true; });
        const probe = imageryProbe([item], preview, 0, detail);
        if (accepted) assert.match(probe, /crop · Clarity unknown/);
        else assert.equal(probe, "No eligible sample here.");
        assert.deepEqual({
          preview: preview.covered === 1,
          window: matchesWindow(item, detail),
          streamed,
        }, { preview: accepted, window: accepted, streamed: accepted }, JSON.stringify(summary));
      }
    }
  }
});

for (const preference of [detail, recent])
  test(preference.priority + " only skips uniformly weaker reads after every zoom center is covered", () => {
    const crop = detailChoice(Uint8Array.of(1, 1, 1, 0), preference);
    const fine = { native: .3, delivered: .31 };
    const old = plane("old", "1111", { native: .3, delivered: .8, date: "2021-04-01" });
    assert.ok(crop.canImprove(old, .31));
    crop.add(plane("first", "1101", fine), () => {});
    assert.ok(crop.canImprove(old, .31), "a hole is still eligible for fallback");
    crop.add(plane("second", "0010", fine), () => {});
    assert.equal(crop.canImprove(old, .31), false);
    assert.ok(crop.canImprove({ ...old, date:day }, .31), "coverage can decide an equal-date tie");
    assert.ok(crop.canImprove({ ...old, date:null, days:{ labels:[], index:new Uint8Array(4) } }, .31),
      "an unrepresented flight day can still enter the crop");
    assert.equal(crop.canImprove(old, .3), preference === detail, "apply the selected priority at the actual pitch");
  });
