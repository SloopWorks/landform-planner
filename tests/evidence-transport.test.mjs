import test from "node:test";
import assert from "node:assert/strict";
import { retryAfter, providerError, controlledFetch, requestScope } from "../shared/evidence/transport.ts";
const path = "/api/atlas/crops/nlcd/2025?bbox=1,2,3,4";
test("retry times are absolute and accept a valid zero, seconds or HTTP date", () => {
  assert.equal(retryAfter("0", 100), 100);
  assert.equal(retryAfter("17", 100), 17100);
  assert.equal(retryAfter("Wed, 21 Oct 2015 07:28:00 GMT", 0), 1445412480000);
  for (const v of ["1.5", "-2", "now", "", null, "10000000000000000"])
    assert.equal(retryAfter(v, 0), undefined);
  assert.equal(providerError(new Response(null, { status: 429 })).reason, "throttled");
});
test("one study deduplicates GETs, limits concurrency and opens the circuit on throttle", async (t) => {
  const scope = new AbortController();
  let issued = 0,
    peak = 0,
    active = 0;
  t.mock.method(globalThis, "fetch", async () => {
    issued++;
    peak = Math.max(peak, ++active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return new Response("limited", { status: 429, headers: { "Retry-After": "60" } });
  });
  const req = (url) => controlledFetch(url, { signal: scope.signal });
  const results = await Promise.allSettled([req(path), req(path), req(path + "a"), req(path + "b")]);
  assert.equal(issued, 2);
  assert.equal(peak, 2);
  assert.equal(await results[0].value.text(), "limited");
  assert.equal(await results[1].value.text(), "limited");
  assert.equal(results[3].reason.reason, "throttled");
  await assert.rejects(req(path), { reason: "throttled" });
  assert.equal(issued, 2);
  await controlledFetch(path, { signal: new AbortController().signal });
  assert.equal(issued, 3);
});
test("a detached subscriber cannot abort another reader or reuse a different study", async (t) => {
  const life = new AbortController();
  const child = requestScope(life.signal);
  const delayed = Promise.withResolvers();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return delayed.promise;
  });
  const first = controlledFetch(path, { signal: child.signal });
  const second = controlledFetch(path, { signal: life.signal });
  child.abort();
  await assert.rejects(first, { name: "AbortError" });
  delayed.resolve(new Response("ok"));
  assert.equal(await (await second).text(), "ok");
  assert.equal(calls, 1);
  life.abort();
  await assert.rejects(controlledFetch(path, { signal: life.signal }), { name: "AbortError" });
  assert.equal(calls, 1);
});
test("timeouts and invalid routes fail without more requests", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    calls++;
    return new Promise((_, rej) =>
      opts.signal.addEventListener("abort", () => rej(opts.signal.reason), { once: true }),
    );
  });
  const c = new AbortController();
  await assert.rejects(controlledFetch("https://unknown.invalid/", { signal: c.signal }));
  const timer = setTimeout(() => c.abort(), 500);
  try {
    await assert.rejects(controlledFetch(path, { signal: c.signal }, 10), { name: "TimeoutError" });
  } finally {
    clearTimeout(timer);
  }
  assert.equal(calls, 1);
});

import { readCell } from "../shared/evidence/transport.ts";
test("a single cell can recover once within budget, without retries on denial, cooldown or an unbacked 304", async (t) => {
  const url = "/api/atlas/climate/gridmet?lat=35&lon=-82&format=series-v1";
  let calls = 0,
    status = 502;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response(null, {
      status: calls === 2 ? 200 : status,
      headers: status === 503 ? { "Retry-After": "12" } : {},
    });
  });
  const signal = () => new AbortController().signal;
  assert.equal((await readCell(url, signal())).status, 200);
  assert.equal(calls, 2);
  for (status of [503, 403, 410, 429]) {
    const before = calls;
    assert.equal((await readCell(url, signal())).status, status);
    assert.equal(calls, before + 1);
  }
  status = 304;
  await assert.rejects(readCell(url, signal()), { reason: "invalid" });
  assert.equal(calls, 7);
  status = 502;
  const c = new AbortController();
  const work = readCell(url, c.signal);
  setTimeout(() => c.abort(), 20);
  await assert.rejects(work, { name: "AbortError" });
  assert.equal(calls, 8);
});

test("the catalog and both HLS deliveries respect a single supplier cooldown within a study", async t => {
  let starts=0;
  t.mock.method(globalThis,"fetch",async ()=>{
    starts++;
    return new Response(null,{status:429,headers:{"Retry-After":"60"}});
  });
  const life=new AbortController();
  const read=service=>controlledFetch("/api/atlas/crops/"+service+"/2024?bbox=1,2,3,4",{signal:requestScope(life.signal).signal});
  assert.equal((await read("hls-native")).status,429);
  await assert.rejects(read("scenes"),{reason:"throttled"});
  await assert.rejects(read("hls"),{reason:"throttled"});
  assert.equal(starts,1);
  assert.equal((await read("nlcd")).status,429,"independent service remains usable");
});

test("raster and Atlas requests narrow the current cookie to this page's expected profile", async t => {
  const { bindProviderProfile, providerHeaders } = await import("../shared/evidence/transport.ts");
  const { rasterRequest } = await import("../global-terrain.mjs");
  const seen = [];
  t.mock.method(globalThis, "fetch", async (path, init) => {
    const headers = new Headers(init.headers);
    seen.push([headers.get("X-Landform-Profile"), headers.get("Range")]);
    return new Response("xx", { status: headers.has("Range") ? 206 : 200 });
  });
  const profile = "synthetic-test-profile";
  assert.equal(providerHeaders("/api/us/elevation"), undefined);
  bindProviderProfile(profile);
  const signal = new AbortController().signal;
  await (await controlledFetch("/api/atlas/crops/hls/test", {signal})).text();
  await (await rasterRequest("/api/global/object", signal, undefined, 4, {Range:"bytes=0-1"})).text();
  assert.deepEqual(seen, [[profile, null], [profile,"bytes=0-1"]]);
  assert.equal(providerHeaders("https://example.invalid/api/imagery/x"), undefined);
  assert.equal(providerHeaders("//other.invalid/api/imagery/x"), undefined);
  assert.equal(providerHeaders("/feedback/issues"), undefined);
  bindProviderProfile("new-profile-from-another-tab");
  assert.equal(new Headers(providerHeaders("/api/imagery/x")).get("X-Landform-Profile"), profile);
});
