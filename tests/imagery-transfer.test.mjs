import assert from "node:assert/strict";
import test from "node:test";
import { transferBenchmark } from "../scripts/imagery-benchmark/transfer.mjs";

const before = globalThis.fetch;
const { aerial, satellite } = await transferBenchmark();

test("the original USGS pin is reused and both fine tiles reach the zoom window", () => {
  assert.equal(globalThis.fetch, before);
  const { original, selection, zoom, localReads } = aerial.adjacent;
  assert.equal(original.id, "100");
  assert.equal(original.format, "image/png");
  assert.equal(original.nativeM, 1);
  assert.equal(original.calls, 2);
  assert.equal(original.reads, 1);
  assert.equal(selection.reads, 3);
  assert.equal(selection.calls, 5);
  assert.deepEqual(selection.images, [201, 202]);
  assert.deepEqual(selection.selected, [0, 204800, 204800]);
  assert.deepEqual(selection.deliveredM, [1, .8, .8]);
  assert.equal(selection.planeBytes, 3 * 640 * 640 * 4);
  assert.equal(zoom.reads, 2);
  assert.equal(zoom.calls, 4);
  assert.equal(zoom.deliveredM, .3);
  assert.equal(zoom.opaque, 640 * 640);
  assert.equal(zoom.replace, true);
  assert.equal(zoom.degraded, false);
  assert.deepEqual(zoom.halves, [[201], [202]]);
  assert.deepEqual(aerial.adjacent.recent, [409600, 0, 0]);
  assert.equal(localReads, 0);
});

test("outage and displacement preserve the overview, cancellation stops the sequence", () => {
  for (const row of [aerial.outage, aerial.shift]) {
    assert.deepEqual(row.selection.selected, [204800, 204800]);
    assert.equal(row.selection.fallback, 204800);
    assert.equal(row.zoom.opaque, 409600);
    assert.equal(row.zoom.replace, true);
    assert.equal(row.zoom.degraded, true);
    assert.deepEqual(row.zoom.halves, [[201], [100]]);
    assert.equal(row.zoom.reads, 1);
    assert.equal(row.localReads, 0);
  }
  assert.ok(aerial.shift.selection.bytes > aerial.outage.selection.bytes);
  assert.deepEqual(aerial.cancel.selection.selected, [409600]);
  assert.equal(aerial.cancel.selection.reads, 2);
  assert.deepEqual(aerial.cancel.selection.images, [201]);
  assert.ok(aerial.cancel.selection.providerBytes > aerial.cancel.selection.bytes);
  assert.equal(aerial.cancel.zoom, undefined);
});

test("the fifth observation recovers coverage without filling early gaps or rereading a date", () => {
  for (const row of [satellite.sixLater, satellite.twelveLater]) {
    assert.equal(row.firstClear, 16);
    assert.equal(row.firstReads, 3);
    assert.equal(row.clear, 64);
    assert.equal(row.dayOneClear, 16);
    assert.equal(row.localReads, 0);
    assert.equal(row.planeBytes, 5 * 64 * row.dates.length);
    assert.ok(row.dates.includes("2024-06-05"));
  }
  assert.equal(satellite.twelveComplete.dates.length, 12);
  assert.equal(satellite.twelveComplete.reads, 25);
  assert.deepEqual(satellite.twelveLater.contributions, [
    { date: "2024-06-12", pixels: 16 },
    { date: "2024-06-05", pixels: 48 },
  ]);
  assert.deepEqual(satellite.twelveOutage.dates, ["2024-06-01"]);
  assert.equal(satellite.twelveOutage.clear, 64);
  assert.match(satellite.twelveOutage.stop, /unavailable/);
});

test("classification, grid and memory gates bound the cost of searching twelve dates", () => {
  const { twelveLast, twelveSparse, twelveShift, full } = satellite;
  assert.equal(twelveLast.masks, 12);
  assert.equal(twelveLast.colors, 1);
  assert.equal(twelveLast.reads, 14);
  assert.deepEqual(twelveLast.dates, ["2024-06-12"]);
  assert.equal(twelveSparse.clear, 0);
  assert.equal(twelveSparse.colors, 0);
  assert.equal(twelveSparse.reads, 13);
  for (const [row, scenes] of [[satellite.sixShift, 6], [twelveShift, 12]]) {
    assert.equal(row.error, "raster-grid");
    assert.equal(row.clear, 0);
    assert.equal(row.reads, 1 + 2 * scenes);
    assert.equal(row.masks, scenes);
    assert.equal(row.colors, scenes);
  }
  assert.equal(full.planeBytes, 20 * 1024 ** 2);
  assert.match(full.stop, /memory/i);
  for (const row of Object.values(satellite)) {
    assert.ok(row.reads <= 32);
    assert.ok(row.bytes > 0 && row.bytes <= 40 * 1024 ** 2);
    assert.ok(row.planeBytes + row.supportBytes <= 24 * 1024 ** 2);
  }
});

test("cancelling a stalled second mask stops after the first preview and returns no final image", () => {
  const row = satellite.twelveStalled;
  assert.equal(row.firstClear, 16);
  assert.equal(row.firstReads, 3);
  assert.equal(row.reads, 4);
  assert.equal(row.masks, 2);
  assert.equal(row.colors, 1);
  assert.equal(row.bytes, row.firstBytes);
  assert.equal(row.error, "AbortError");
  assert.equal(row.clear, 0);
  assert.equal(row.planeBytes, 0);
});
