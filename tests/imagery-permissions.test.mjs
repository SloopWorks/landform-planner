import test from "node:test";
import { spawnSync } from "node:child_process";
import { registerHooks } from "node:module";
import assert from "node:assert/strict";
import { defaultsAtlas, provider } from "../landscape/atlas.ts";
import { atlasFor, permitted } from "../landscape/evidence.ts";
import { bindProviders } from "../landscape/atlas-providers.ts";
import activeWorker from "../worker/index.mjs";
import { registerProviders } from "../worker/providers/remote.ts";
import { defineSources, sourceFor } from "../shared/sources/atlas.ts";
import { controlledFetch, providerError, requestScope } from "../shared/evidence/transport.ts";
import { refusals, simultaneous } from "./fixtures/imagery-refusals.mjs";
import { hlsVisualFallback } from "../shared/evidence/hls-grid.ts";

const scene = "HLS.S30.T17SNV.2024060T154021.v2.0";
const paths = {
  hls: ["scenes/2024", "hls-native/" + scene, "hls/" + scene],
  opera: ["radar", "opera/2024-06-01"],
  nlcd: ["nlcd/2025", "nlcd/1985"],
};
const crop = (name) => "/api/atlas/crops/" + name + "?bbox=-80,36,-79.99,36.01";
for (const [id, names] of Object.entries(paths)) {
  test(id+" live data stays local to the open study, packaged samples retain their own destination rules", () => {
    const state=defaultsAtlas(false);
    state.id=id;
    state.pin=0;
    state.index=1;
    state.visible=[id];
    state.layers[id]={id, credit:"fixture", frames:[{date:"2024",summary:"no live payload"}]};
    state.origin[id]="live";
    for (const use of ["export","summary","offline","scene","ai"]) {
      assert.equal(permitted(state,id,use),false,use);
    }
    for (const use of ["offline","export"]) {
      const view=atlasFor(state,use);
      assert.deepEqual(view.visible,[]);
      assert.equal(view.pin,-1);
      assert.equal(view.index,0);
      assert.ok(!JSON.stringify(view).includes("no live payload"));
      assert.equal(state.layers[id].frames.length,1);
    }
    state.origin[id]="sample";
    assert.ok(permitted(state,id,"offline"));
    assert.ok(permitted(state,id,"export"));
    assert.ok(provider(id));
  });
  test(id+" routes cannot outlive a retired source", async () => {
    const descriptor=sourceFor(id);
    assert.ok(descriptor);
    let calls=0;
    const adapter={...descriptor,load:async()=>{calls++;return new Response("ok");}};
    const route = (name) => new Request("https://test.invalid" + crop(name));
    for(const registry of [
      defineSources([]),
      defineSources([{...descriptor,enabled:false}]),
      defineSources([{...descriptor,route:"replaced"}]),
    ]){
      assert.equal(bindProviders([adapter],new Map([[id,adapter.load]]),registry)(id),undefined);
      for (const adapters of [[adapter], []]) {
        const disabled = registerProviders(adapters, registry.lookup);
        for (const name of names) {
          const response = await disabled(route(name));
          assert.equal(response?.status, 410, name);
          assert.equal(response.headers.get("Cache-Control"), "private, no-store");
          assert.equal(providerError(response).reason, "retired");
        }
      }
    }
    assert.equal(calls,0);
    assert.equal((await registerProviders([])(route(names[0]))).status,410);
    const misplaced = new Request("https://test.invalid/api/atlas/climate/" + id);
    assert.equal((await registerProviders([adapter])(misplaced)).status,404);
    for(const name of names) assert.equal((await registerProviders([adapter])(route(name))).status,200);
    assert.equal(calls,names.length);
  });
  test(id + " retirement stops later reads through every route for this study", async (t) => {
    const retired = registerProviders([], defineSources([]).lookup);
    const requests = [];
    t.mock.method(globalThis, "fetch", async (path) => {
      requests.push(path);
      return retired(new Request("https://test.invalid" + path));
    });
    const study = new AbortController();
    const read = (name) => controlledFetch(crop(name), { signal: requestScope(study.signal).signal });
    const first = await read(names[0]);
    assert.equal(first.status, 410);
    for (const name of names) await assert.rejects(read(name), { reason: "retired" });
    assert.equal(requests.length, 1);
  });
}
// Simulate the registration change visible to a tab opened on an older release.
async function retiredWorker(state) {
  const remote = new URL("../worker/providers/remote.ts", import.meta.url);
  const registry = new URL("../shared/sources/atlas.ts", import.meta.url);
  const entry = new URL("../worker/index.mjs?" + state, import.meta.url);
  const fixture = `
    import { registerProviders as bind } from "${remote}";
    import { sourceFor } from "${registry}";
    export * from "${remote}";
    const crops = new Set(${JSON.stringify(Object.keys(paths))});
    export const registerProviders = adapters => bind(adapters, id => {
      if (!crops.has(id)) return sourceFor(id);
      return "${state}" === "removed" ? undefined : { ...sourceFor(id), enabled: false };
    });
  `;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL !== entry.href || specifier !== "./providers/remote.ts") return next(specifier, context);
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(fixture) };
    },
  });
  const { default: worker } = await import(entry).finally(() => hook.deregister());
  return worker;
}

for (const state of ["disabled", "removed"]) {
  test("A " + state + " crop delivery reports retirement after authorization even with exhausted quota", async (t) => {
    const worker = await retiredWorker(state);
    const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
    const limit = t.mock.fn(async () => ({ success: false }));
    const env = { LOCAL_TERRAIN: "1", RASTER_RATE: { limit } };
    for (const name of Object.values(paths).flat()) {
      const url = "http://localhost" + crop(name);
      assert.equal((await worker.fetch(new Request(url), { RASTER_RATE: { limit } })).status, 401);
      const crossSite = new Request(url, { headers: { Origin: "https://other.invalid" } });
      assert.equal((await worker.fetch(crossSite, env)).status, 403);
      assert.equal((await worker.fetch(new Request(url, { method: "POST" }), env)).status, 405);
      const response = await worker.fetch(new Request(url), env);
      assert.equal(response.status, 410, name);
      assert.equal(response.headers.get("Cache-Control"), "private, no-store");
      assert.equal(response.headers.has("Retry-After"), false);
      if (name.startsWith("hls-native/")) assert.equal(hlsVisualFallback(response), false);
    }
    assert.equal(limit.mock.callCount(), 0);
    const active = new Request("http://localhost" + crop("nlcd/2025"));
    assert.equal((await activeWorker.fetch(active, env)).status, 429);
    assert.equal(limit.mock.callCount(), 1);
    assert.equal(upstream.mock.callCount(), 0);
  });
}

test("an upstream NLCD 404 stays a provider error and leaves other years available", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async address => {
    const url = new URL(address);
    if (url.pathname.endsWith("/query")) {
      const year = Number(url.searchParams.get("where").match(/Year=(\d+)/)[1]);
      if (year === 2023) return new Response("private", { status: 404 });
      return Response.json({ features: [{ attributes: { OBJECTID: 82, Year: year } }] });
    }
    if (url.searchParams.get("mosaicRule").includes("Year=2024")) return new Response("private", { status: 404 });
    return new Response(Uint8Array.of(73, 73, 42, 0));
  });
  const read = year => activeWorker.fetch(new Request("http://localhost" + crop("nlcd/" + year)), { LOCAL_TERRAIN: "1" });
  for (const year of [2023, 2024]) {
    const result = await read(year);
    assert.equal(result.status, 502);
    assert.equal(providerError(result).reason, "unavailable");
    assert.equal(result.headers.get("Cache-Control"), "private, no-store");
    assert.doesNotMatch(await result.text(), /private/);
  }
  assert.equal((await read(2025)).status, 200);
  assert.equal(upstream.mock.callCount(), 5);
});

test("Refreshing a restricted published sample stops before any other crop request or write",()=>{
  for(const id of ["nlcd","hls","opera"]){
    const script = new URL("../scripts/atlas-crops-refresh.mjs",import.meta.url);
    // No network or writes, including on a regression in the guard.
    const run=spawnSync(process.execPath,[
      "--permission","--allow-fs-read=*","--input-type=module","--eval",
      "globalThis.fetch=()=>process.exit(91); await import("+JSON.stringify(script.href)+");",
      "test-refresh","cdl",id,
    ],{encoding:"utf8",timeout:15000});
    assert.equal(run.status,1,run.stderr);
    assert.match(run.stderr,new RegExp("Cannot replace the "+id+" sample","i"));
  }
});
for(const status of [403,410,401]){
  test("An upstream "+status+" stops in-flight and waiting reads before another study disclosure",async t=>{
    const parent=new AbortController();
    const requests=[];
    const gates=[];
    t.mock.method(globalThis,"fetch",async (path,{signal})=>{
      const gate=Promise.withResolvers();
      gates.push(gate);
      signal.addEventListener("abort",()=>gate.reject(signal.reason),{once:true});
      requests.push(path);
      return gate.promise;
    });
    const read=service=>controlledFetch("/api/atlas/crops/"+service+"/2024?bbox=1,2,3,4",
      {signal:requestScope(parent.signal).signal},1000);
    const first=read("scenes");
    const rest=Promise.allSettled([read("hls-native"),read("hls")]);
    assert.equal(requests.length,2);
    gates[0].resolve(new Response(null,{status}));
    const refused=providerError(await first);
    assert.equal(refused.sessionExpired,status===401);
    for(const r of await rest){
      assert.equal(r.status,"rejected");
      assert.equal(r.reason.reason,status===410?"retired":"denied");
    }
    await assert.rejects(read("scenes"),{reason:refused.reason});
    assert.equal(requests.length,2);
    if(status===401){
      await assert.rejects(read("opera"),{reason:"denied"});
      assert.equal(requests.length,2);
    }else{
      const other=read("radar");
      assert.equal(requests.length,3);
      gates[2].resolve(new Response(null,{status:200}));
      assert.equal((await other).status,200);
    }
  });
}

for (const { pair, expected } of refusals) {
  test("Atlas stops at the strongest completed headers before starting a queued read " + pair, async t => {
    const life = new AbortController();
    let cancelled = 0;
    const fetch = t.mock.method(globalThis, "fetch", simultaneous(pair, () => { cancelled++; }));
    const read = async service => {
      try {
        const reply = await controlledFetch("/api/atlas/crops/" + service + "/2024",
          {signal:requestScope(life.signal).signal});
        return providerError(reply);
      } catch (error) {
        return error;
      }
    };
    const work = Promise.all(["scenes", "hls-native", "hls"].map(read));
    const expired = expected === 401;
    const check = error => {
      assert.equal(error.reason, "denied");
      assert.equal(error.sessionExpired, expired);
    };
    (await work).forEach(check);
    check(await read("hls-native"));
    if (expired) check(await read("opera"));
    assert.equal(fetch.mock.callCount(), 2);
    assert.equal(cancelled, 2);
  });
}
