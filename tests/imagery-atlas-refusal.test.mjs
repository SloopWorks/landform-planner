import assert from "node:assert/strict";
import test from "node:test";
import { providerError } from "../shared/evidence/transport.ts";
import { handleAtlasLife } from "../worker/atlas-life.ts";
import worker from "../worker/index.mjs";

const box = "box=-80,36,-79.99,36.01";
const routes = {
  landfire: "life/landfire?" + box + "&size=32,32",
  edit: "life/edit?" + box,
  eddmaps: "life/eddmaps?cell=-80,36",
  csb: "crops/csb",
};
function request(id) {
  const headers = id === "csb" ? { Range: "bytes=0-15" } : {};
  return new Request("http://localhost/api/atlas/" + routes[id], { headers });
}
const send = id => worker.fetch(request(id), { LOCAL_TERRAIN: "1" });

for (const id of Object.keys(routes)) {
  test("Atlas " + id + " preserves provider refusal without expiring the planner account", async t => {
    let reply;
    const upstream = t.mock.method(globalThis, "fetch", async () => reply);
    const arcgis = id === "landfire" || id === "eddmaps";
    for (const status of [401, 403, 410, 429, ...(arcgis ? [498, 499] : [])]) {
      const expected = status === 410 || status === 429 ? status : 403;
      for (const embedded of id === "csb" ? [false] : [false, true]) {
        const cancelled = t.mock.fn();
        reply = embedded
          ? Response.json({ error: { code: status, message: "supplier details" } })
          : new Response(new ReadableStream({ cancel: cancelled }), {
              status, headers: { "Retry-After": "12", "X-Provider": "supplier details" }
            });
        const before = upstream.mock.callCount();
        const response = await send(id);
        assert.equal(response.status, expected, (embedded ? "JSON " : "HTTP ") + status);
        assert.equal(upstream.mock.callCount(), before + 1);
        const [, options] = upstream.mock.calls.at(-1).arguments;
        assert.equal(options.cache, "no-store");
        assert.equal(options.redirect, "manual");
        assert.equal(response.headers.get("Cache-Control"), "private, no-store");
        assert.equal(response.headers.get("X-Provider"), null);
        assert.equal(providerError(response).sessionExpired, false);
        assert.doesNotMatch(await response.text(), /supplier details/);
        if (!embedded) {
          assert.equal(cancelled.mock.callCount(), 1);
          assert.equal(response.headers.get("Retry-After"), expected === 429 ? "12" : null);
        }
      }
    }
  });
}

test("the Atlas Life handler keeps precise bounds private and a cancelled body cannot hide a throttle", async t => {
  let reply = Response.json({});
  t.mock.method(globalThis, "fetch", async () => reply);
  const first = await handleAtlasLife(request("edit"));
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("Cache-Control"), "no-store");
  reply = new Response(new ReadableStream({ cancel() { throw Error("cancelled"); } }), { status: 429 });
  assert.equal((await send("landfire")).status, 429);
});

test("Atlas life preserves the fixed valid responses and rejects broken LANDFIRE rasters", async t => {
  let reply;
  const upstream = t.mock.method(globalThis, "fetch", async () => reply);
  for (const [id, data] of [["edit", {}], ["eddmaps", { features: [] }]]) {
    reply = Response.json(data);
    const result = await send(id);
    assert.equal(result.status, 200);
    assert.equal((await result.json()).empty, true);
  }
  const tiff = Uint8Array.of(73, 73, 42, 0, 8, 0, 0, 0, 0, 0);
  reply = new Response(tiff);
  const raster = await send("landfire");
  assert.equal(raster.headers.get("Content-Type"), "image/tiff");
  assert.deepEqual(await raster.bytes(), tiff);
  for (reply of [new Response("<html>private</html>"), new Response(new Uint8Array(512001))]) {
    const response = await send("landfire");
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /private/);
  }
  assert.equal(upstream.mock.callCount(), 5);
});
