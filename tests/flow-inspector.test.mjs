import test from "node:test";
import assert from "node:assert/strict";
import { traceEvidence } from "../landscape/flow-inspector.ts";
import { traceFlow } from "../landscape/flow-trace.ts";

function survey() {
  const boundary = [
    [0, 0],
    [20, 0],
    [20, 10],
    [0, 10],
  ];
  const grid = { left: 0, top: 0, width: 20, height: 10, columns: 2, rows: 1, values: Float32Array.of(9, 0) };
  return {
    site: { boundary, dataset: { source: { date: "2020-07" } } },
    data: {
      terrain: { slopePct: grid },
      soils: {
        sources: [
          { label: "Example soils", date: "2023" },
          { label: "Flood map", date: "2025" },
        ],
        units: [
          {
            symbol: "West",
            rings: [
              [
                [0, 0],
                [10, 0],
                [10, 10],
                [0, 10],
              ],
            ],
          },
          {
            symbol: "East",
            rings: [
              [
                [10, 0],
                [20, 0],
                [20, 10],
                [10, 10],
              ],
              [
                [16, 1],
                [18, 1],
                [18, 9],
                [16, 9],
              ],
            ],
          },
        ],
      },
    },
    probe: [1, 2],
    water: { links: [{ a: [1, 4], b: [17, 4], acres: 0.7, partial: true }] },
  };
}

test("trace evidence follows the exact snapped point and separate source dates without moving the probe", () => {
  const v = survey();
  const trace = traceFlow(v.water, [11.75, 2], (x, y) => 20 - x + y);
  const first = traceEvidence(v, trace, 0);
  assert.deepEqual(first, {
    point: [11.75, 4],
    elevation: 12.25,
    slope: 0,
    soil: "East",
    groundDate: "2020-07",
    soilDate: "2023",
  });
  const end = traceEvidence(v, trace, 1);
  assert.equal(end.soil, undefined);
  assert.equal(end.soilDate, undefined);
  assert.deepEqual(v.probe, [1, 2]);
  assert.equal(traceEvidence(v, trace, 2), undefined);
});
test("gaps, missing maps, undated terrain and unsupported points remain unknown", () => {
  const v = survey();
  v.site.dataset.source.date = null;
  v.data.soils.sources = [];
  const trace = traceFlow(v.water, [11.75, 4], () => NaN);
  const reading = traceEvidence(v, trace, 0);
  assert.equal(reading.elevation, null);
  assert.equal(reading.slope, null);
  assert.equal(reading.groundDate, null);
  assert.equal(reading.soilDate, undefined);
  trace.points[0] = [20, 4];
  assert.deepEqual(traceEvidence(v, trace, 0).point, [20, 4]);
  trace.points[0] = [20.001, 4];
  assert.equal(traceEvidence(v, trace, 0), undefined);
  trace.points[0] = [-1, 2];
  assert.equal(traceEvidence(v, trace, 0), undefined);
  trace.points[0] = [NaN, 2];
  assert.equal(traceEvidence(v, trace, 0), undefined);
});
