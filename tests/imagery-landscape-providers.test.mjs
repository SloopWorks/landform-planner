import assert from "node:assert/strict";
import test from "node:test";
import { handleGeology } from "../worker/geology.ts";
import { handleGroundAquifers } from "../worker/groundwater-aquifers.ts";
import { handleGroundWells } from "../worker/groundwater-wells.ts";
import { handleSoils } from "../worker/soils.ts";
import { providerError } from "../shared/evidence/transport.ts";

const request = (path) => new Request("https://planner.invalid/api/" + path);
const box = "?bbox=-100.00,40.00,-99.99,40.01";
const survey = "soils/ssurgo" + box;
const flood = "soils/fema" + box;
const wells = "groundwater/wells" + box;
const failure = (status, hint) =>
  new Response("private upstream message", { status, headers: hint ? { "Retry-After": hint } : {} });

async function expectFailure(response, status, reason, hint = null) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("Retry-After"), hint);
  assert.equal(providerError(response).sessionExpired, false);
  assert.deepEqual(await response.json(), { reason });
}

for (const [handle, path] of [
  [handleSoils, survey],
  [handleSoils, flood],
  [handleGeology, "geology/point?lng=0&lat=0"],
  [handleGeology, "geology/tile/10/1/2"],
  [handleGroundWells, wells],
  [handleGroundAquifers, "groundwater/aquifers?x=10&y=20"],
]) {
  const call = (status, hint) => handle(request(path), async () => failure(status, hint));
  const name = path.split("?")[0];
  test(name + " distinguishes a supplier refusal or retirement from session expiry", async () => {
    for (const status of [401, 403]) await expectFailure(await call(status, "30"), 403, "denied");
    await expectFailure(await call(410, "30"), 410, "retired");
  });
  test(name + " forwards only validated retry hints", async () => {
    await expectFailure(await call(429, "25"), 429, "throttled", "25");
    await expectFailure(await call(429, "private"), 429, "throttled");
    await expectFailure(await call(503, "40"), 503, "unavailable", "40");
  });
}

test("FEMA recognizes ArcGIS token errors inside a success or a generic outage", async () => {
  for (const status of [200, 400, 503]) {
    for (const code of [498, 499]) {
      const result = await handleSoils(request(flood), async () =>
        Response.json({ error: { code, message: "private" } }, { status }),
      );
      await expectFailure(result, 403, "denied");
    }
  }
});

test("SDA stops before horizon lookup or primary-only fallback on a provider stop", async () => {
  for (const [step, status, reason] of [
    ["geometry", 403, "denied"],
    ["components", 410, "retired"],
    ["horizons", 429, "throttled"],
  ]) {
    let horizons = 0;
    const result = await handleSoils(request(survey), async (_url, init) => {
      const { query } = JSON.parse(init.body);
      if (query.includes("FROM mapunit"))
        return Response.json({
          Table: [
            ["mukey", "cokey"],
            ["1", "2"],
          ],
        });
      if (query.includes("FROM mupolygon")) return step === "geometry" ? failure(403) : Response.json({});
      if (query.includes("FROM component c"))
        return step === "components"
          ? failure(410)
          : Response.json({
              Table: [
                ["mukey", "cokey"],
                ["1", "2"],
                ["1", "3"],
              ],
            });
      horizons++;
      return failure(429, "15");
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(horizons, step === "horizons" ? 1 : 0);
    await expectFailure(result, status, reason, status === 429 ? "15" : null);
  }
});

const dense = () => Response.json({ type: "FeatureCollection", features: [], numberMatched: 201 });
test("a refused well collection prevents both focused queries even if its sibling finishes first", async () => {
  for (const denied of ["monitoring-locations", "field-measurements"]) {
    let calls = 0;
    const result = await handleGroundWells(request(wells), async (url) => {
      calls++;
      if (!url.includes(denied)) return dense();
      await new Promise((resolve) => setImmediate(resolve));
      return failure(401);
    });
    assert.equal(calls, 2);
    await expectFailure(result, 403, "denied");
  }
});

test("focused USGS retirement cannot fall back to a broad page", async () => {
  let calls = 0;
  const result = await handleGroundWells(request(wells), async () => (++calls <= 2 ? dense() : failure(410)));
  await expectFailure(result, 410, "retired");
});

test("a refused collection cancels an outstanding USGS request", async () => {
  let sibling;
  const result = await handleGroundWells(request(wells), async (url, { signal }) => {
    if (url.includes("field-measurements")) return failure(403);
    sibling = signal;
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    );
  });
  await expectFailure(result, 403, "denied");
  assert.equal(sibling.aborted, true);
});

test("well levels retain compatible partial site data and a finite retry limit without a focused query", async () => {
  for (const [status, hint, expected] of [
    [429, undefined, "60"],
    [503, "120", "120"],
  ]) {
    let calls = 0;
    const result = await handleGroundWells(request(wells), async (url) => {
      calls++;
      return url.includes("field-measurements") ? failure(status, hint) : dense();
    });
    assert.equal(calls, 2);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("Retry-After"), expected);
    const partial = await result.json();
    assert.equal(partial.sources[0].status, "partial");
    assert.deepEqual(partial.wells, []);
  }
});
