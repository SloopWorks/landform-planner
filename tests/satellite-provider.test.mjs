import test from "node:test";
import assert from "node:assert/strict";
import { handleAtlasCrops } from "../worker/atlas-crops.ts";

const request = path => new Request("https://planner.test/api/atlas/crops/" + path + "?bbox=-80,36,-79.99,36.01");
const id = "HLS.S30.T17SNR.2024060T154021.v2.0";

test("HLS catalog rejects acquisition mismatches, impossible days and unexpected releases", async () => {
  const properties = { datetime: "2024-02-29T15:40:21.000Z", "eo:cloud_cover": 12 };
  const features = [
    { id, properties },
    { id, properties: { ...properties, datetime: "2024-03-01T15:40:21Z" } },
    { id: id.replace("2024", "2023"), properties },
    { id: id.replace("v2.0", "v2.1"), properties },
    { id: id.replace("060T", "367T"), properties },
    { id: [id], properties },
  ];
  const response = await handleAtlasCrops(request("scenes/2024"), async () => Response.json({ features }));
  assert.deepEqual(await response.json(), [{ id, date: "2024-02-29", cloud: 12 }]);
});

test("the HLS crop binds a valid scene ID to its UTC day, blocking malformed requests before fetch", async () => {
  let calls = 0;
  const fetcher = async url => {
    calls++;
    assert.equal(new URL(url).searchParams.get("item"), id);
    return new Response(Uint8Array.of(73, 73, 42, 0));
  };
  for (const token of ["2023366", "2024000", "2015365", "2099365"]) {
    const bad = await handleAtlasCrops(request("hls/" + id.replace("2024060", token)), fetcher);
    assert.equal(bad.status, 404);
  }
  assert.equal(calls, 0);
  const response = await handleAtlasCrops(request("hls/" + id), fetcher);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-Landform-HLS-Scene"), id);
  assert.equal(response.headers.get("X-Landform-HLS-Date"), "2024-02-29");
  assert.equal(calls, 1);
});

test("Sentinel pixels for a selected crop bypass shared caching in both directions", async () => {
  const { handleGlobalMedia } = await import("../worker/global-media.mjs");
  const url = "https://planner.test/api/global/sentinel/56/H/KH/2024/6/S2A_56HKH_20240627_0_L2A/SCL.tif";
  let upstream;
  const response = await handleGlobalMedia(new Request(url, { headers: { Range: "bytes=5-6" } }), async (_, init) => {
    upstream = init.cache;
    return new Response(Uint8Array.of(1, 2), { status: 206, headers: { "Content-Range": "bytes 5-6/8" } });
  });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(upstream, "no-store");
  for (const status of [401, 403, 410]) {
    const refused = await handleGlobalMedia(new Request(url, { headers: { Range: "bytes=5-6" } }),
      async () => new Response("private provider details", { status }));
    assert.equal(refused.status, status === 401 ? 403 : status);
    assert.doesNotMatch(await refused.text(), /private provider details/);
  }
});
