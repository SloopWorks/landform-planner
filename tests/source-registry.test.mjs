import test from "node:test";
import assert from "node:assert/strict";
import { defineSources, sourceFor, annualYears, atlasSources, permissions } from "../shared/sources/atlas.ts";
test("typed regional registration can be removed without changing the consumer or revealing an upstream", () => {
  const base = sourceFor("gridmet");
  const descriptor = {
    ...base,
    id: "regional",
    route: "regional-fixture",
    region: [-120, 30, -110, 40],
    product: "synthetic-weather",
  };
  const registry = defineSources([base, descriptor]);
  const selection = (catalog, id, point) => catalog.choose(id, point)?.route;
  assert.equal(selection(registry, "regional", [-115, 35]), "regional-fixture");
  assert.equal(selection(registry, "regional", [-115, 10]), undefined);
  assert.equal(selection(registry, "regional", [NaN, 35]), undefined);
  assert.equal(selection(defineSources([base]), "regional", [-115, 35]), undefined);
  const retired = defineSources([{ ...descriptor, enabled: false }]);
  assert.equal(selection(retired, "regional", [-115, 35]), undefined);
  assert.equal(retired.lookup("regional").product, descriptor.product);
  assert.throws(() => defineSources([descriptor, descriptor]));
  for (const partial of [
    { id: "../x" },
    { region: [1, 2, 0, 4] },
    { region: [1, 2, 3, Infinity] },
    { notice: "" },
    { route: "https://example.test" },
    { destinations: ["raw"] },
    { host: "private" },
  ])
    assert.throws(() => defineSources([{ ...descriptor, ...partial }]));
  assert.equal(annualYears.last, 2025);
  assert.ok(atlasSources.choose("nlcd", [-80, 35]));
  assert.equal(atlasSources.choose("nlcd", [9, 51]), undefined);
});
test("live delivery permissions stay distinct from packaged content and from product identity", () => {
  assert.equal(permissions("nlcd", "live", "offline"), false);
  assert.equal(permissions("hydrobasins", "live", "export"), false);
  assert.equal(permissions("gridmet", "live", "offline"), true);
  assert.equal(permissions("gridmet", "live", "summary"), true);
  assert.equal(permissions("nlcd", "live", "summary"), false);
  assert.equal(permissions("fake", "live", "export"), false);
  assert.equal(sourceFor("nlcd").product, "usgs-annual-nlcd");
});

import { bindProviders } from "../landscape/atlas-providers.ts";
test("two deliveries can overlap without an automatic fallback, even after adapter retirement", async () => {
  const west = { ...sourceFor("gridmet"), id: "west", route: "west-service", region: [-110, 20, -90, 40] };
  const east = { ...west, id: "east", route: "east-service", region: [-100, 20, -80, 40] };
  const list = defineSources([east, west]);
  let calls = [];
  const adapters = [west, east].map((d) => ({
    ...d,
    load: async (id) => {
      calls.push(id);
      return { id, summary: d.route };
    },
  }));
  const legacy = new Map([["gridmet", adapters[0].load]]);
  const read = bindProviders(adapters, legacy, list);
  const frame = (lon) => ({ left: 0, top: 0, width: 1, height: 1, toGeo: () => [lon, 30] });
  const signal = new AbortController().signal;
  assert.equal((await read("east")("east", frame(-95), signal)).summary, "east-service");
  assert.equal((await read("west")("west", frame(-95), signal)).summary, "west-service");
  await assert.rejects(read("east")("east", frame(-105), signal));
  await assert.rejects(read("east")("west", frame(-95), signal));
  assert.equal(bindProviders([adapters[0]], legacy, list)("east"), undefined);
  assert.equal(bindProviders(adapters, legacy, defineSources([west]))("east"), undefined);
  assert.equal(bindProviders(adapters, legacy, defineSources([west]))("gridmet"), undefined);
  assert.deepEqual(calls, ["east", "west"]);
});
