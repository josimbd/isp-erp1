import assert from "node:assert/strict";
import {test} from "node:test";
import {buildSync} from "esbuild";
const bundle=buildSync({entryPoints:["app/lib/ui-loading.ts"],bundle:true,platform:"node",format:"cjs",write:false}).outputFiles[0].text;
const mod={exports:{}};new Function("module",bundle)(mod);
const {createUiLoadingStore,routeSkeleton,matchesSubmission,isMutation}=mod.exports;

test("independent Event Bus scopes, concurrent operations and exactly-once release",()=>{
  const a=createUiLoadingStore(),b=createUiLoadingStore(),seen=[];
  const unsubscribe=a.subscribe(()=>seen.push(a.getSnapshot()));
  const nav=a.begin("navigation"),form=a.begin("submission"),other=b.begin("action");
  assert.deepEqual(seen,[1,2]);assert.equal(b.getSnapshot(),1);
  form();form();assert.equal(a.getSnapshot(),1);
  other();assert.equal(a.getSnapshot(),1);assert.equal(b.getSnapshot(),0);
  nav();nav();assert.deepEqual(seen,[1,2,1,0]);
  unsubscribe();a.begin("action")();assert.deepEqual(seen,[1,2,1,0]);
});

test("abort, synchronous and asynchronous rejection, success, no stale operation",async()=>{
  const store=createUiLoadingStore(),aborted=new AbortController();aborted.abort();
  assert.equal(store.begin("action",aborted.signal)(),undefined);assert.equal(store.getSnapshot(),0);
  const inFlight=new AbortController(),end=store.begin("navigation",inFlight.signal);
  inFlight.abort();assert.equal(store.getSnapshot(),0);end();
  await assert.rejects(store.run("action",()=>{throw Error("sync");}),/sync/);
  await assert.rejects(store.run("action",async()=>{throw Error("async");}),/async/);
  assert.equal(store.getSnapshot(),0);
  const result=await store.run("submission",async()=>{assert.equal(store.getSnapshot(),1);return 12;});
  assert.equal(result,12);assert.equal(store.getSnapshot(),0);
});

test("only cross-route foreground reads use data-free skeleton; mutation and same-route polling do not",()=>{
  for(const path of ["/customers","/billing/list","/customers/left","/customers/inactive-pending","/network/online-clients","/network/olt-switch","/modules/mikrotik"])
    assert.equal(routeSkeleton("/settings/master",path),"list");
  assert.equal(routeSkeleton("/customers","/"),"dashboard");
  assert.equal(routeSkeleton("/customers","/dashboard"),"dashboard");
  assert.equal(routeSkeleton("/customers","/customers/"),null);
  assert.equal(routeSkeleton("/customers","/billing/list","POST"),null);
  assert.equal(routeSkeleton("/customers","/billing/list","GET"),"list");
  assert.equal(routeSkeleton("/customers",undefined),null);
  assert.equal(routeSkeleton("/customers","/settings/master"),null);
  assert.equal(isMutation("GET"),false);assert.equal(isMutation("post"),true);
});

test("submitter action and discriminator must match; no unrelated form is locked",()=>{
  const formData=new FormData();formData.set("intent","export-policy");
  const state={state:"submitting",formMethod:"POST",formAction:"/settings/master?index",formData};
  assert.equal(matchesSubmission(state,"/settings/master",["intent","export-policy"]),true);
  assert.equal(matchesSubmission(state,"/settings/master",["intent","other"]),false);
  assert.equal(matchesSubmission(state,"/customers/new"),false);
  assert.equal(matchesSubmission({...state,state:"loading"},"/settings/master",["intent","export-policy"]),true);
  assert.equal(matchesSubmission({...state,state:"idle"},"/settings/master"),false);
  assert.equal(matchesSubmission({...state,formMethod:"GET"},"/settings/master"),false);
});
