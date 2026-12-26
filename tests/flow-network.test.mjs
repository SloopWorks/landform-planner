import assert from "node:assert/strict";
import test from "node:test";
import { routeWater } from "../landscape/analysis.ts";
import { buildFlowNetwork } from "../landscape/flow-network.ts";

const link = (a, b, acres = 1, partial = false) => ({ a, b, acres, partial });
const distance = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + " vs " + b);

// Reconstruct the distance the shader and map will use, in flow direction.
// Every model segment must appear once with the same endpoints and edge flag.
function checkPaths(links, network) {
  const edges = new Map(links.map((l) => [l.a.join(), l]));
  const stations = new Map();
  const sources = new Set(edges.keys());
  let length = 0;
  for (const path of network.paths) {
    assert.ok(path.width >= 0 && path.width <= 1);
    assert.ok(path.start < 0 && path.points.length >= 2);
    let phase = path.start;
    for (const [i, p] of path.points.entries()) {
      const key = p.join();
      if (stations.has(key)) close(stations.get(key), phase);
      stations.set(key, phase);
      const q = path.points[i + 1];
      if (!q) break;
      const edge = edges.get(key);
      assert.ok(edge, "Unexpected or duplicate flow origin " + key);
      assert.deepEqual(q, edge.b);
      assert.equal(path.partial, edge.partial);
      edges.delete(key);
      const d = distance(p, q);
      assert.ok(d > 0);
      length += d;
      phase += d;
    }
  }
  for (const { b } of links) if (!sources.has(b.join())) close(stations.get(b.join()), 0);
  close(network.length, length);
  assert.equal(edges.size, 0);
}

test("unequal tributaries stay in phase through bends and a shared downstream channel", () => {
  const links = [
    link([3, 4], [3, 10], 18, true),
    link([3, 0], [3, 4], 5),
    link([12, 4], [3, 4], 12, true),
    link([0, 0], [3, 0], 2),
    link([3, 10], [6, 14], 20, true),
  ];
  const network = buildFlowNetwork(links);
  checkPaths(links, network);
  assert.equal(network.length, 27);
  assert.equal(network.maxAcres, 20);
  assert.equal(network.paths.length, 3);
  const [west, east, main] = network.paths;
  assert.equal(west.start, -18);
  assert.equal(east.start, -20);
  assert.equal(main.start, -11);
  close(west.width, Math.log1p(5) / Math.log1p(20));
  assert.equal(main.width, 1);
  assert.deepEqual(buildFlowNetwork(links.toReversed()), network);
});

test("duplicates coalesce conservatively and an edge warning splits a reach without breaking phase", () => {
  const first = link([3, 0], [2, 0]);
  const next = link([2, 0], [1, 0], 8);
  const partial = link([2, 0], [1, 0], 3, true);
  const links = [next, partial, first, first];
  const network = buildFlowNetwork(links);
  assert.equal(network.length, 2);
  assert.equal(network.maxAcres, 8);
  assert.deepEqual(
    network.paths.map((p) => [p.start, p.partial]),
    [
      [-2, false],
      [-1, true],
    ],
  );
  assert.deepEqual(buildFlowNetwork(links.toReversed()), network);
  assert.equal(next.partial, false);
  assert.equal(partial.acres, 3);
});

test("a subpixel notch and two crossing segments never create an inferred connection", () => {
  const links = [link([0, 1], [1, 1]), link([1.000000001, 1], [2, 1]), link([1.5, 0], [1.5, 2])];
  const network = buildFlowNetwork(links);
  assert.equal(network.paths.length, 3);
  checkPaths(links, network);
});

test("invalid geometry, conflicting receivers and cycles cannot animate or suppress independent routes", () => {
  const valid = link([4, 0], [5, 0], 2);
  const invalid = [
    link([0, 0], [1, 0], 9),
    link([1, 0], [0, 0], 9),
    link([2, 0], [3, 0]),
    link([2, 0], [3, 1]),
    link([2, 0], [3, 0]),
    link([4, 0], [4, 0]),
    link([4, 0], [NaN, 1]),
    link([4, 0], [4, Infinity]),
    link([4, 0], [6, 0], NaN),
  ];
  assert.deepEqual(buildFlowNetwork(invalid), { paths: [], length: 0, maxAcres: 0 });
  assert.deepEqual(buildFlowNetwork([...invalid, valid]), buildFlowNetwork([valid]));
});

test("long meandering channels retain every model point without recursive traversal", () => {
  const count = 32768;
  const links = Array.from({ length: count }, (_, i) => link([i % 2, i], [(i + 1) % 2, i + 1], i + 1));
  const network = buildFlowNetwork(links);
  assert.equal(network.paths.length, 1);
  const [path] = network.paths;
  assert.equal(path.points.length, count + 1);
  close(path.start, -network.length);
  assert.equal(network.maxAcres, count);
});

test("the routed Transou survey preserves every downstream link at multiple thresholds", async () => {
  globalThis.window = globalThis;
  globalThis.document = { baseURI: "file:///index.html" };
  for (const name of ["assets/transou-terrain", "terrain", "field-core"])
    await import("../" + name + ".js");
  const { LandformFieldCore: core, LandformTransou: dataset } = window;
  const site = { boundary: dataset.studyArea, dataset };
  for (const threshold of [0.25, 1, 25, 100]) {
    const { links } = routeWater(site, core, threshold);
    const network = buildFlowNetwork(links);
    if (threshold === 100) assert.deepEqual(network, { paths: [], length: 0, maxAcres: 0 });
    else assert.ok(network.paths.length && network.paths.length < links.length);
    checkPaths(links, network);
  }
});
