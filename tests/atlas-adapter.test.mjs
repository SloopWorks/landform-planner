import test from "node:test";
import assert from "node:assert/strict";
import { loadClimate, provider, sources } from "../landscape/atlas.ts";
import { loadVector, retryWatershed } from "../landscape/atlas-vectors.ts";
import { study } from "../scripts/atlas-crops-frame.mjs";
const signal = () => new AbortController().signal;
test("climate presenter rejects tag-only JSON and unexpected cell, maintains complete vs missing months", async (t) => {
  let mode = 0;
  t.mock.method(globalThis, "fetch", async (p) => {
    const url = new URL(p, "https://test.invalid");
    assert.equal(url.searchParams.get("format"), "series-v1");
    const row = Math.round((49.4 - Number(url.searchParams.get("lat"))) * 24);
    const column = Math.round((Number(url.searchParams.get("lon")) + 124.76666663333) * 24);
    if (!mode) return Response.json({ id: "gridmet", credit: "Incomplete" });
    return Response.json({
      id: "gridmet",
      version: 1,
      cell: { row: mode === 1 ? 0 : row, column },
      period: "2025",
      unit: "mm",
      quantity: "precipitationDepth",
      retrieved: "2026-12-28",
      months: Array.from({ length: 12 }, (_, i) =>
        i === 1
          ? { sum: null, dailyMax: null, validDays: 27 }
          : { sum: 25.4, dailyMax: 25.4, validDays: new Date(Date.UTC(2025, i + 1, 0)).getUTCDate() },
      ),
    });
  });
  await assert.rejects(loadClimate("gridmet", study, signal()));
  mode = 1;
  await assert.rejects(loadClimate("gridmet", study, signal()), /cell/);
  mode = 2;
  const l = await provider("gridmet")("gridmet", study, signal());
  assert.equal(l.weather.months[0].sum, 25.4);
  assert.equal(l.series[0].label, "Monthly precipitation");
  assert.deepEqual(l.series[0].values.slice(0, 2), [1, null]);
  assert.equal(l.scope, "regional");
});
test("basin retry fetches only the supplement and cannot follow an old selection to another study", async (t) => {
  const calls = [];
  const saved = {
    version: 1,
    retrieved: "2026-12-27",
    wbd: { state: "failed", retrieved: "2026-12-27", reason: "timeout" },
    records: [
      { fields: { fid: 1, hybas_id: 12, sub_area: null, up_area: null, next_down: 0, pfaf_id: null } },
    ],
  };
  t.mock.method(globalThis, "fetch", async (path) => {
    calls.push(path);
    if (calls.length === 1) return Response.json(saved);
    return Response.json({
      version: 1,
      part: "wbd",
      wbd: { state: "ready", retrieved: "2026-12-28" },
      subwatersheds: [
        { objectid: 1, huc12: "012345678901", name: "Synthetic basin", areasqkm: null, tohuc: null },
      ],
    });
  });
  const task = signal();
  const l = await loadVector("hydrobasins", study, task);
  assert.match(l.summary, /Basin 12/);
  assert.equal(l.basin.wbd.reason, "timeout");
  await assert.rejects(retryWatershed(l, { ...study, toGeo: () => [0, 0] }, task));
  assert.equal(calls.length, 1);
  const withPart = await retryWatershed(l, study, task);
  assert.equal(withPart.basin.retrieved, "2026-12-27");
  assert.equal(withPart.basin.wbd.retrieved, "2026-12-28");
  assert.match(withPart.summary, /Synthetic basin/);
  assert.equal(calls[1], calls[0] + "&part=wbd");
});

import { requestScope } from "../shared/evidence/transport.ts";
test("WBD throttle covers refresh and retry even after cancelling a sibling, and an empty basin retains WBD", async (t) => {
  const retrieved = "2026-12-28";
  let now = Date.now(),
    calls = 0;
  t.mock.method(Date, "now", () => now);
  const parent = signal(),
    child = requestScope(parent);
  const record = { objectid: 1, huc12: "012345678901", name: "Synthetic WBD", areasqkm: null, tohuc: null };
  t.mock.method(globalThis, "fetch", async (path) => {
    calls++;
    const header = path.includes("part=wbd") ? { part: "wbd" } : { records: [], retrieved };
    const detail =
      calls === 1
        ? { wbd: { state: "failed", reason: "throttled", retrieved, retryAt: now + 30000 } }
        : { wbd: { state: "ready", retrieved }, subwatersheds: [record] };
    return Response.json({ version: 1, ...header, ...detail });
  });
  const first = await loadVector("hydrobasins", study, child.signal);
  assert.equal(first.empty, true);
  child.abort();
  now += 1000;
  await assert.rejects(retryWatershed(first, study, parent), /temporarily/);
  await assert.rejects(loadVector("hydrobasins", study, parent), { reason: "throttled" });
  assert.equal(calls, 1);
  now += 30000;
  for (const layer of [
    await retryWatershed(first, study, parent),
    await loadVector("hydrobasins", study, parent),
  ]) {
    assert.equal(layer.empty, false);
    assert.match(layer.summary, /Synthetic WBD/);
    assert.match(layer.credit, /Watershed Boundary Dataset/);
    assert.deepEqual(layer.metrics, [["HUC12 012345678901", "Synthetic WBD"]]);
  }
  assert.equal(calls, 3);
});

test("Atlas explains who receives the study area before requesting satellite observations", () => {
  assert.match(sources.hls.access, /study bounds to Microsoft Planetary Computer/);
  assert.match(sources.hls.access, /privacy.*international/i);
  assert.match(sources.opera.access, /study bounds to NASA CMR and GIBS/);
  assert.match(sources.opera.caveat, /GIBS.*nearest available.*requested catalog day/i);
  assert.match(sources.opera.caveat, /observation day unverified/i);
});
