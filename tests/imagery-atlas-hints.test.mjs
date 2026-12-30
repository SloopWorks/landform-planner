import assert from "node:assert/strict";
import test from "node:test";
import { controlledFetch, requestScope } from "../shared/evidence/transport.ts";
import worker from "../worker/index.mjs";

const box = "-80,36,-79.99,36.01";
const routes = {
  cdl: "crops/cdl/2024?bbox=" + box,
  nlcd: "crops/nlcd/2024?bbox=" + box,
  landfire: "life/landfire?box=" + box + "&size=32,32",
  edit: "life/edit?box=" + box,
  eddmaps: "life/eddmaps?cell=-80,36",
};
const path = id => "/api/atlas/" + routes[id];
const send = (url, init) => worker.fetch(new Request("http://localhost" + url, init), { LOCAL_TERRAIN: "1" });
const failure = (code, hint) => Response.json({ error: { code, message: "supplier details" } }, {
  headers: { "Retry-After": hint, "X-Private": "supplier details", "Content-Type": "image/tiff" },
});

for (const id of Object.keys(routes)) {
  test(id + " study queue honors 120 seconds on an embedded throttle across manual retries", async t => {
    let now = Date.UTC(2026, 0, 1);
    t.mock.method(Date, "now", () => now);
    const deadline = now + 120000;
    const upstream = t.mock.fn(url => {
      if (now < deadline) return failure(429, "120");
      if (id === "edit") return Response.json({});
      if (id === "eddmaps" || url.includes("/ImageServer/query?")) return Response.json({ features: [] });
      return new Response(Uint8Array.of(73, 73, 42, 0, 8, 0, 0, 0, 0, 0));
    });
    const requests = t.mock.fn(send);
    t.mock.method(globalThis, "fetch", async (url, init) =>
      url.startsWith("/api/atlas/") ? requests(url, init) : upstream(url));
    const study = new AbortController().signal;
    const first = requestScope(study);
    const response = await controlledFetch(path(id), { signal: first.signal });
    assert.equal(response.status, 429);
    first.abort();
    now += 61000;
    await assert.rejects(controlledFetch(path(id), { signal: study }), { reason: "throttled", retryAt: deadline });
    assert.equal(requests.mock.callCount(), 1);
    assert.equal(upstream.mock.callCount(), 1);
    assert.equal(response.headers.get("Retry-After"), "120");
    now = deadline;
    assert.equal((await controlledFetch(path(id), { signal: study })).status, 200);
    assert.equal(requests.mock.callCount(), 2);
    assert.equal(upstream.mock.callCount(), id === "nlcd" ? 3 : 2);
  });
}

test("Atlas crop and life errors expose only validated, nonterminal retry hints", async t => {
  let reply;
  t.mock.method(globalThis, "fetch", async url => url.includes("/ImageServer/query?") ? Response.json({ features: [] }) : reply);
  for (const id of Object.keys(routes)) {
    for (const [code, hint, expected, retry] of [
      [401, "120", 403, null], [403, "120", 403, null], [410, "120", 410, null],
      [429, "supplier details", 429, null], [503, "120", 503, "120"],
    ]) {
      reply = failure(code, hint);
      const response = await send(path(id));
      assert.equal(response.status, expected, id);
      assert.equal(response.headers.get("Retry-After"), retry, id);
      assert.equal(response.headers.get("Cache-Control"), "private, no-store");
      assert.equal(response.headers.get("X-Private"), null);
      assert.doesNotMatch(await response.text(), /supplier details/);
    }
    const date = "Wed, 01 Jan 2031 00:00:00 GMT";
    for (const [status, hint, expected] of [[504, "120", "120"], [429, date, date], [429, "bad hint", null]]) {
      reply = new Response(null, { status, headers: { "Retry-After": hint } });
      const response = await send(path(id));
      assert.equal(response.status, status === 429 ? 429 : 502, id);
      assert.equal(response.headers.get("Retry-After"), expected, id);
    }
  }
});
