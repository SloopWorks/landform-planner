import test from "node:test";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { defaultsAtlas, provider } from "../landscape/atlas.ts";
import { atlasFor, permitted } from "../landscape/evidence.ts";
import { bindProviders } from "../landscape/atlas-providers.ts";
import { registerProviders } from "../worker/providers/remote.ts";
import { defineSources, sourceFor } from "../shared/sources/atlas.ts";
import { controlledFetch, providerError, requestScope } from "../shared/evidence/transport.ts";

const paths = { hls: ["scenes","hls-native","hls"], opera: ["radar","opera"] };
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
  test(id+" catalog, legacy and native paths cannot outlive a retired source", async () => {
    const descriptor=sourceFor(id);
    assert.ok(descriptor);
    let calls=0;
    const adapter={...descriptor,load:async()=>{calls++;return new Response("ok");}};
    const route=(name)=>new Request("https://test.invalid/api/atlas/crops/"+name+"/2024?bbox=1,2,3,4");
    for(const registry of [defineSources([]),defineSources([{...descriptor,enabled:false}])]){
      assert.equal(bindProviders([adapter],new Map([[id,adapter.load]]),registry)(id),undefined);
      const disabled=registerProviders([adapter],registry.lookup);
      for(const name of names) assert.equal((await disabled(route(name)))?.status,404);
    }
    assert.equal(calls,0);
    for(const name of names) assert.equal((await registerProviders([adapter])(route(name))).status,200);
    assert.equal(calls,names.length);
  });
}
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
