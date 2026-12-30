import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { loadVector, retryWatershed } from "../landscape/atlas-vectors.ts";
import { controlledFetch, providerError, requestScope } from "../shared/evidence/transport.ts";
import { handleAtlasVectors } from "../worker/atlas-vectors.ts";

const frame = {
  boundary: [[0, 0], [100, 0], [100, 100], [0, 100]],
  toGeo: (x, y) => [-80 + x / 100000, 35 + y / 100000],
};
const basin = "/api/atlas/vectors/hydrobasins?bbox=-80,35,-79.999,35.001";
const primary = () => Response.json({
  type: "FeatureCollection",
  features: [{ type: "Feature", properties: { FID: 1, HYBAS_ID: 123 } }],
});
const http = (status, headers) => new Response(null, { status, headers });
const arcgis = (code, status = 200) => Response.json({ error: { code, message: "private" } }, { status });
const fresh = () => new AbortController().signal;

// Run the real Worker adapter behind the study queue without contacting a provider.
function fixture(t, wbd, main = primary) {
  const calls = [];
  const replies = [];
  t.mock.method(globalThis, "fetch", async (path, init) => {
    const response = await handleAtlasVectors(new Request("https://planner.invalid" + path, init), async url => {
      const part = url.includes("/wbd/") ? "wbd" : url.includes("/Hydrobasins/") ? "primary" : "other";
      calls.push(part);
      if (part === "other") return Response.json({ type: "FeatureCollection", features: [] });
      return part === "wbd" ? wbd() : main();
    });
    replies.push(response.headers.get("X-WBD-Status"));
    return response;
  });
  return { calls, replies };
}

for (const [label, failure, status] of [
  ["HTTP 401", () => http(401), "403"],
  ["HTTP 403", () => http(403), "403"],
  ["HTTP 410", () => http(410), "410"],
  ["ArcGIS 498", () => arcgis(498), "403"],
  ["ArcGIS 499 in HTTP 500", () => arcgis(499, 500), "403"],
  ["ArcGIS 403", () => arcgis(403), "403"],
]) {
  test("WBD " + label + " keeps the primary and stops both entry points for this study", async t => {
    const { calls, replies } = fixture(t, failure);
    const owner = fresh();
    const child = requestScope(owner);
    const first = await loadVector("hydrobasins", frame, child.signal);
    assert.match(first.summary, /Basin 123/);
    assert.equal(first.basin.wbd.reason, "unavailable");
    assert.doesNotMatch(JSON.stringify(first), /private/);
    child.abort();
    await assert.rejects(retryWatershed(first, frame, owner));
    await assert.rejects(loadVector("hydrobasins", frame, owner));
    assert.deepEqual(replies, [status]);
    assert.equal((await loadVector("nwi", frame, owner)).id, "nwi");
    assert.deepEqual(calls, ["primary", "wbd", "other"]);
    assert.match((await loadVector("hydrobasins", frame, fresh())).summary, /Basin 123/);
  });
}

test("a WBD refusal during a focused retry still blocks refresh", async t => {
  let attempts = 0;
  const { calls, replies } = fixture(t, () => ++attempts === 1 ? http(503) : arcgis(498));
  const owner = fresh();
  const first = await loadVector("hydrobasins", frame, owner);
  const second = await retryWatershed(first, frame, owner);
  assert.deepEqual(second.basin.records, first.basin.records);
  await assert.rejects(retryWatershed(second, frame, owner));
  await assert.rejects(loadVector("hydrobasins", frame, owner));
  assert.deepEqual(calls, ["primary", "wbd", "wbd"]);
  assert.deepEqual(replies, [null, "403"]);
});

test("a primary outage cannot mask a WBD refusal", async t => {
  const { calls } = fixture(t, () => arcgis(499), () => http(503));
  const owner = fresh();
  await assert.rejects(loadVector("hydrobasins", frame, owner));
  await assert.rejects(loadVector("hydrobasins", frame, owner));
  assert.deepEqual(calls, ["primary", "wbd"]);
});

test("a late primary timeout cannot erase a completed WBD refusal", async t => {
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", ms => ms === 14000 ? deadline.signal : timeout(ms));
  const response = await handleAtlasVectors(new Request("https://planner.invalid" + basin), async url => {
    if (url.includes("/wbd/")) return http(410);
    await turn();
    deadline.abort(new DOMException("Timeout", "TimeoutError"));
    throw deadline.signal.reason;
  });
  assert.equal(response.status, 410);
});

test("a primary ArcGIS token error is a provider refusal", async t => {
  const { calls } = fixture(t, () => http(503), () => arcgis(498));
  const owner = fresh();
  for (let i = 0; i < 2; i++)
    await assert.rejects(loadVector("hydrobasins", frame, owner), { reason: "denied", sessionExpired: false });
  assert.deepEqual(calls, ["primary", "wbd"]);
});

test("WBD 503 honors a finite retry hint, then allows recovery", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { calls } = fixture(t, () => http(503, { "Retry-After": "60" }));
  const owner = fresh();
  const first = await loadVector("hydrobasins", frame, owner);
  assert.equal(first.basin.wbd.retryAt, now + 60000);
  await assert.rejects(retryWatershed(first, frame, owner));
  await assert.rejects(loadVector("hydrobasins", frame, owner), { reason: "throttled" });
  now += 61000;
  await retryWatershed(first, frame, owner);
  assert.deepEqual(calls, ["primary", "wbd", "wbd"]);
});

for (const [path, status, seconds] of [[basin, 429, 60], [basin + "&part=wbd", 503, 8]]) {
  test("WBD " + status + " cooldown survives cancellation between headers and body", async t => {
    let now = Date.UTC(2026, 0, 1) + 250;
    t.mock.method(Date, "now", () => now);
    const headers = status === 503 ? { "Retry-After": new Date(now + 8000).toUTCString() } : {};
    const reply = await handleAtlasVectors(new Request("https://planner.invalid" + path), async url =>
      url.includes("/wbd/") ? http(status, headers) : primary());
    assert.equal(reply.status, 200);
    let calls = 0;
    t.mock.method(globalThis, "fetch", async (_, { signal }) => {
      if (++calls > 1) return http(200);
      return new Response(new ReadableStream({
        start(controller) { signal.addEventListener("abort", () => controller.close(), { once: true }); },
      }), { headers: reply.headers });
    });
    const signal = fresh();
    const child = requestScope(signal);
    const first = controlledFetch(path, { signal: child.signal });
    await turn();
    child.abort();
    await assert.rejects(first, { name: "AbortError" });
    now += seconds * 1000 - 1;
    for (const target of [basin, basin + "&part=wbd"])
      await assert.rejects(controlledFetch(target, { signal }), { reason: "throttled", retryAt: now + 1 });
    assert.equal(calls, 1);
    assert.equal(reply.headers.get("Retry-After"), String(seconds));
    now++;
    assert.equal((await controlledFetch(path, { signal })).status, 200);
    assert.equal(calls, 2);
  });
}

test("WBD retry hints use positive seconds and exclude malformed or terminal advice", async () => {
  for (const [status, hint, expected] of [[429, "0", "1"], [503, "private", null],
    [503, "999999999999999", null], [403, "40", null], [410, "50", null]]) {
    const reply = await handleAtlasVectors(new Request("https://planner.invalid" + basin), async url =>
      url.includes("/wbd/") ? http(status, { "Retry-After": hint }) : primary());
    assert.equal(reply.headers.get("Retry-After"), expected);
    assert.equal((await reply.json()).records[0].fields.hybas_id, 123);
  }
});

test("simultaneous outages keep the longer cooldown, including the primary's", async t => {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  for (const [main, wbd] of [["75", "10"], ["10", "75"]]) {
    const reply = await handleAtlasVectors(new Request("https://planner.invalid" + basin), async url =>
      http(503, { "Retry-After": url.includes("/wbd/") ? wbd : main }));
    assert.equal(reply.status, 503);
    assert.equal(reply.headers.get("Retry-After"), "75");
    assert.equal(reply.headers.get("X-WBD-Status"), null);
  }
});

test("a session expiry takes precedence over a simultaneous WBD retirement", async t => {
  const signal = fresh();
  const available = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async path => {
    await available.promise;
    return path === basin ? http(200, { "X-WBD-Status": "410" }) : http(401);
  });
  const read = async path => {
    const response = await controlledFetch(path, { signal });
    if (!response.ok) throw providerError(response);
  };
  const first = read(basin);
  const second = read(basin + "&part=wbd");
  available.resolve();
  const expired = { reason: "denied", sessionExpired: true };
  await Promise.all([first, second].map(result => assert.rejects(result, expired)));
  await assert.rejects(controlledFetch("/api/atlas/vectors/nwi", { signal }), expired);
});

test("WBD refusal headers close the service before reading the primary body", async t => {
  let body, calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++calls > 1) return http(200);
    return new Response(new ReadableStream({ start(controller) { body = controller; } }),
      { headers: { "X-WBD-Status": "410" } });
  });
  const signal = fresh();
  const first = controlledFetch(basin, { signal });
  await turn();
  try {
    await assert.rejects(controlledFetch(basin + "&part=wbd", { signal }), { reason: "retired" });
    assert.equal(calls, 1);
  } finally {
    body.close();
    assert.equal((await first).status, 200);
  }
});
