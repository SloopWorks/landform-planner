import assert from "node:assert/strict";
import test from "node:test";
import { photonResults } from "../address-results.mjs";
import { searchLocation } from "../worker/geocode.mjs";

function query(value) {
  return new Request("https://test.workers.dev/api/search", {
    method: "POST",
    body: JSON.stringify({ query: value })
  });
}

test("the hosted geocoder admits browser requests only after validating and rate limiting the search", async () => {
  let allowed = true;
  let requests = 0;
  const env = {
    ADDRESS_SEARCH: "photon-browser",
    GEOCODER_RATE: { async limit() { requests++; return { success: allowed }; } }
  };
  let res = await searchLocation(query("x"), env, {});
  assert.equal(res.status, 400);
  assert.equal(requests, 0);
  res = await searchLocation(query("10 Downing Street"), env, {});
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { provider: "photon", transport: "browser" });
  assert.equal(requests, 1);
  allowed = false;
  res = await searchLocation(query("10 Downing Street"), env, {});
  assert.equal(res.status, 429);
  res = await searchLocation(query("10 Downing Street"), { ADDRESS_SEARCH: "off" }, {});
  assert.equal(res.status, 503);
});

test("Photon candidates preserve address names, coordinates and attribution", () => {
  const match = {
    geometry: { type: "Point", coordinates: [-0.1276965, 51.5034878] },
    properties: { name: "10 Downing Street", housenumber: "10", street: "Downing Street", city: "London" }
  };
  assert.deepEqual(photonResults({ features: [null, match, match] }), [{
    lon: -0.1276965, lat: 51.5034878, name: "10 Downing Street, London", detail: "Address", source: "Photon · OpenStreetMap"
  }]);
});

test("the optional Census lookup is rate limited, bounded and labeled as an estimate", async (t) => {
  const request = () => new Request("https://test.workers.dev/api/search", {
    method: "POST", body: JSON.stringify({ query: "12 Oak Street, NC", provider: "census" })
  });
  const env = { ADDRESS_SEARCH: "photon-browser", GEOCODER_RATE: { limit: async () => ({success:false}) } };
  const remote = t.mock.method(globalThis, "fetch", async url => {
    assert.equal(url.origin, "https://geocoding.geo.census.gov");
    assert.equal(url.searchParams.get("address"), "12 Oak Street, NC");
    return Response.json({result:{addressMatches:[
      {matchedAddress:"Out of bounds", coordinates:{x:10, y:180}}, null,
      {matchedAddress:"12 OAK ST",coordinates:{x:-80.3,y:36.1}}
    ]}});
  });
  assert.equal((await searchLocation(request(), env, {})).status,429);
  assert.equal(remote.mock.callCount(),0);
  const result = await searchLocation(request(), {ADDRESS_SEARCH:"photon-browser"}, {});
  assert.equal(result.headers.get("cache-control"),"no-store");
  assert.deepEqual((await result.json()).results,[{lat:36.1,lon:-80.3,name:"12 OAK ST",source:"US Census",detail:"Estimated street position"}]);
  remote.mock.mockImplementation(async () => Response.json({result:null}));
  assert.equal((await searchLocation(request(), {}, {})).status,503);
});
