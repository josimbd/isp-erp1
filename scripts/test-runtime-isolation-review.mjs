import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import {DatabaseSync} from "node:sqlite";
import {isRouteErrorResponse} from "react-router";
import * as appearance from "../app/lib/erp-appearance.ts";
import {createEventBus,failure} from "../src/core/eventBus.ts";

let count=0;const eq=(a,b)=>{assert.deepEqual(a,b);count++};const ok=a=>{assert.ok(a);count++};
function compile(file,imports,extra={}){
 const out=ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,module={exports:{}};
 vm.runInNewContext(out,{module,exports:module.exports,require:n=>{if(!Object.hasOwn(imports,n))throw Error("Unexpected import "+n);return imports[n]},Response,Request,URL,Date,TextEncoder,setTimeout,clearTimeout,console,crypto,...extra});
 return module.exports;
}
function fixture(tenant){
 const sql=new DatabaseSync(":memory:");
 sql.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);");
 let full=0,reads=0;
 const DB={prepare(text){
  if(text.startsWith("SELECT value FROM settings"))full++;if(text.startsWith("SELECT CASE WHEN"))reads++;
  const stmt=sql.prepare(text);return {bind(...args){return {async first(){return stmt.get(...args)??null},async run(){return{meta:{changes:Number(stmt.run(...args).changes)}}}}}};
 }};
 const save=value=>sql.prepare("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(appearance.appearanceKey,JSON.stringify(value));
 return {sql,env:{DB,tenant,PAYMENT_POLICY_MODE:"central_managed"},save,full:()=>full,reads:()=>reads};
}
const values=new Map(),puts=[],gets=[];
const cache={async get(key,type){gets.push([key,type]);return values.get(key)??null},async put(key,value,opt){puts.push([key,value,opt]);values.set(key,value)}};
let tenantAvailable=true,actor=true,moduleOn=true;
const tenant=async env=>{if(!tenantAvailable)throw Error("Unverified identity");return env.tenant};
const app=compile("app/lib/presentation-cache.server.ts",{"./erp-appearance":appearance,"./installation-identity.server":{installationTenant:tenant}});
const rev1="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",rev2="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const config=(revision,color)=>({revision,light:{page:{background:color}},dark:{page:{background:"#121212"}},hiddenHelp:[]});
const one=fixture("fixture_a"),two=fixture("fixture_b");
one.env.CACHE=cache;two.env.CACHE=cache;
one.save(config(rev1,"#123456"));two.save(config(rev1,"#abcdef"));
eq((await app.readShellAppearance(one.env)).light.page.background,"#123456");eq(one.full(),1);eq(one.reads(),1);
eq((await app.readShellAppearance(one.env)).light.page.background,"#123456");eq(one.full(),1);eq(one.reads(),2);
eq(puts[0][2].expirationTtl,60);
const snapshot=await app.readShellAppearanceSnapshot(one.env);eq(snapshot.canonical.light.page.background,"#123456");eq(snapshot.hydrated.light.page.background,"#123456");eq(one.full(),1);
eq((await app.readShellAppearance(two.env)).light.page.background,"#abcdef");ok(puts[0][0]!==puts[1][0]);
one.save(config(rev2,"#00ff00"));eq((await app.readShellAppearance(one.env)).light.page.background,"#00ff00");eq(one.full(),2);
const key=puts.at(-1)[0];values.set(key,JSON.stringify({...config(rev2,"#888888"),secret:"fixture-not-cacheable"}));
eq((await app.readShellAppearance(one.env)).light.page.background,"#00ff00");eq(one.full(),3);
one.save({...config("cccccccc-cccc-4ccc-8ccc-cccccccccccc","#ffffff"),light:{"field:fixture_private_key":{background:"#fff000"}}});
const writes=puts.length;ok((await app.readShellAppearance(one.env)).light["field:fixture_private_key"]);eq(puts.length,writes);
one.save({...config("dddddddd-dddd-4ddd-8ddd-dddddddddddd","#abcdef"),hiddenHelp:["fixture-private-help"]});
ok((await app.readShellAppearance(one.env)).hiddenHelp.length);eq(puts.length,writes);
one.save(config("not-a-uuid","#fff000"));eq((await app.readShellAppearance(one.env)).revision,"not-a-uuid");eq(puts.length,writes);
one.save(config(rev1,"#abcdef"));one.env.CACHE={get:async()=>{throw Error("KV down")},put:async()=>{throw Error("KV down")}};
eq((await app.readShellAppearance(one.env)).light.page.background,"#abcdef");
one.env.CACHE=cache;tenantAvailable=false;eq(await app.readShellAppearance(one.env),null);tenantAvailable=true;
const safe=config(rev2,"#123456");
for(const disallowed of [{...safe,session:"secret"},{...safe,hiddenHelp:["fixture"]},{...safe,light:{"item:id":{background:"#123456"}}},{...safe,light:{page:{background:"url(https://example.invalid)"}}}]){
 eq(app.globalAppearance(disallowed,rev2),false);
}
eq(app.globalAppearance(safe,rev2),true);
eq(app.globalAppearance(safe,rev1),false);
// A slow cache is optional and cannot prevent the authoritative read.
const timed=fixture("fixture_timeout");timed.save(config(rev1,"#aabbcc"));timed.env.CACHE={get:()=>new Promise(()=>{}),put:async()=>{throw Error("Timeout exceeded; should not write")}};
const start=performance.now();eq((await app.readShellAppearance(timed.env)).light.page.background,"#aabbcc");ok(performance.now()-start>=2800&&performance.now()-start<4500);
const records=[],logs=[];
const core=compile("src/core/routeFault.server.ts",{
 "react-router":{isRouteErrorResponse},
 "../../app/lib/auth.server":{getStaffSession:async()=>actor?{staffId:1}:null},
 "../../app/lib/installation-identity.server":{installationTenant:tenant},
 "../../app/lib/module-access.server":{moduleAccess:async()=>({pathAllowed:()=>moduleOn})},
 "./eventBus":{failure,report:x=>logs.push(x)},
 "./health.server":{recorder:(env,t)=>async entry=>{records.push({tenant:t,...entry})}}
});
const req=(path="/network/olt-switch",method="GET")=>new Request("https://fixture.invalid"+path,{method});
eq(core.optionalRouteModule("/network/olt-switch.data"),"OLT_SNMP");
for(const path of ["/api/pay","/api/payments/bkash-v2","/modules/mikrotik","/login","/network/olt-switch/extra","/network/olt-switch?token=secret"])eq(core.optionalRouteModule(path),null);
const now=Date.now();
eq(await core.recordReadFault(one.env,req(),"OLT_SNMP",now),true);
eq(await core.recordReadFault(one.env,req(),"OLT_SNMP",now+1),false);
eq(await core.recordReadFault(two.env,req(),"OLT_SNMP",now+1),true);
eq(await core.recordReadFault(one.env,req(),"OLT_SNMP",now+59999),false);
eq(await core.recordReadFault(one.env,req(),"OLT_SNMP",now+60000),true);
eq(await core.recordReadFault(one.env,req(),"SMS_SWITCH",now+120000),false);
eq(await core.recordReadFault(one.env,req("/network/olt-switch","POST"),"OLT_SNMP",now+120000),false);
actor=false;eq(await core.recordReadFault(one.env,req(),"OLT_SNMP",now+120000),false);actor=true;
moduleOn=false;eq(await core.recordReadFault(one.env,req(),"OLT_SNMP",now+120000),false);moduleOn=true;
tenantAvailable=false;eq(await core.recordReadFault(one.env,req(),"OLT_SNMP",now+120000),false);tenantAvailable=true;
for(const status of [400,401,403,404,429])eq(core.unexpectedRouteError(new Response("secret",{status})),false);
eq(core.unexpectedRouteError(new Error("sensitive")),true);
eq(core.unexpectedRouteError(new Response("secret",{status:503})),true);
const tasks=[];const same=req("/settings/cache-server");const ctx={cloudflare:{env:one.env,ctx:{waitUntil:p=>tasks.push(p)}}};
core.observeRouteError(new Response("PRIVATE",{status:403}),same,ctx);eq(tasks.length,0);
core.observeRouteError(new Error("DO NOT LOG fixture-private-data"),same,ctx);
core.observeRouteError(new Error("DUPLICATE RAW"),same,ctx);
eq(tasks.length,1);await Promise.all(tasks);
ok(records.every(r=>Object.keys(r).sort().join(",")==="module,tag,tenant,timestamp"));
ok(!JSON.stringify({records,logs}).includes("fixture-private-data"));
const old=one.sql.prepare("SELECT key,value FROM settings WHERE key LIKE 'erp.reliability.route_fault.%'").all();
eq(old.length,2);ok(old.every(r=>/^erp\.reliability\.route_fault\.v1:fixture_a:(OLT_SNMP|UI_PORTAL)$/.test(r.key)&&/^\d{13}$/.test(r.value)));
const bus=createEventBus("scope",()=>{});
bus.on("SETTINGS_SAVED","UI_PORTAL",()=>{throw Error("synthetic")});let sibling=false;
bus.on("SETTINGS_SAVED","AUTH",()=>{sibling=true});
eq((await bus.publish("scope","SETTINGS_SAVED",{})).map(r=>r.ok),[false,true]);eq(sibling,true);
one.sql.close();two.sql.close();timed.sql.close();
console.log("PASS "+count+" isolated appearance cache, server fault admission, dedupe, tenant and event isolation assertions.");
