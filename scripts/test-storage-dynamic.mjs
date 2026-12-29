import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
const {outputFiles}=await build({stdin:{resolveDir:process.cwd(),contents:`export * from './app/lib/storage-dynamic.server.ts'; export { hashPassword } from './app/lib/auth.server.ts'; export { storageProviderCatalog } from './app/lib/storage-provider-catalog.ts';`},platform:"node",format:"esm",bundle:true,write:false});
const m=await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].text).toString("base64"));
const {validDynamicQuota,canRouteDynamicQuota,dynamicStorageAction,enqueueDynamicStorage,enqueueDynamicBinary,drainDynamicStorage,loadDynamicStorage,deliverDynamic,hashPassword}=m;
const catalog=m.storageProviderCatalog.flatMap(g=>g.items);
assert.equal(m.storageProviderCatalog.length,6);
assert.ok(catalog.length>=31);
assert.equal(new Set(catalog.map(p=>p.id)).size,catalog.length);
assert.ok(catalog.every(p=>!p.kind||m.dynamicKinds.includes(p.kind)));
assert.ok(catalog.every(p=>!p.guide||new URL(p.guide).protocol==="https:"));
assert.ok(catalog.every(p=>!p.name.toLowerCase().includes("google drive")));
assert.ok(catalog.filter(p=>!p.kind).every(p=>p.detail.includes("not an active storage adapter")));
const now=Date.now();
const meter={usedBytes:40,limitBytes:100,checkedAtMs:now,zeroOverage:true,metrics:[]};
const evaluated=validDynamicQuota(meter,now);
assert.ok(evaluated);
assert.equal(canRouteDynamicQuota(evaluated,39),true);
assert.equal(canRouteDynamicQuota(evaluated,40),false);
assert.equal(canRouteDynamicQuota({...evaluated,usedBytes:80},0),false);
assert.equal(canRouteDynamicQuota({...evaluated,metrics:[{used:79,limit:100}]},0),false);
for(const patch of [{checkedAtMs:now-120001},{checkedAtMs:now+1},{zeroOverage:false},{limitBytes:0},{metrics:[{used:-1,limit:1}]}])assert.equal(validDynamicQuota({...meter,...patch},now),null);
const prof=(id,enabled=true)=>({id,kind:"cloudflare_r2",enabled});
const rule={enabled:true,family:"backup",providerIds:["first","fallback"]};
const record={wire:"test",digest:"exact"};
const good={quota:evaluated,adapter:{async test(){return{state:"verified_read"}},async put(){return{state:"verified",digest:"exact",key:"tenant/test"}}}};
const quotaSkip={...good,quota:{...evaluated,usedBytes:90}};
for(const testCase of ["capacity","down","disabled","ambiguous"]){
 const attempts=[];
 const outcome=await deliverDynamic(rule,[prof("first",testCase!=="disabled"),prof("fallback")],record,{
  async open(p){
   if(p.id==="first"&&testCase==="capacity")return quotaSkip;
   if(p.id==="first"&&testCase==="down")throw Error();
   return good;
  },
  async beforePut(p){attempts.push(p.id);if(testCase==="ambiguous"&&p.id==="first")
   good.adapter.put=async()=>{throw Error("lost acknowledgement")};
   return true;
  }
 });
 assert.deepEqual(attempts,[testCase==="ambiguous"?"first":"fallback"]);
 assert.equal(outcome.state,testCase==="ambiguous"?"review_required":"verified");
}
const authPassword="synthetic-storage-password";
const cred=await hashPassword(authPassword);
const actor={staffId:1,email:"synthetic@example.invalid",name:"Synthetic",role:"admin",permissions:["backup.manage"]};
function d1(db,bytes=3000000){
 function statement(sql,args=[]){return {bind(...a){return statement(sql,a)},async first(k){const row=db.prepare(sql).get(...args);return k?row?.[k]??null:row??null},async all(){return {success:true,results:db.prepare(sql).all(...args),meta:{size_after:bytes}}},async run(){const r=db.prepare(sql).run(...args);return {success:true,meta:{changes:r.changes}}}}}
 return{prepare:statement,async batch(xs){db.exec("BEGIN");try{const out=[];for(const x of xs)out.push(await x.run());db.exec("COMMIT");return out;}catch(e){db.exec("ROLLBACK");throw e;}}};
}
function fixture(tenant){
 const db=new DatabaseSync(":memory:"),box=new DatabaseSync(":memory:");
 db.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
 CREATE TABLE staff(id INTEGER PRIMARY KEY,is_active INTEGER,role TEXT); INSERT INTO staff VALUES(1,1,'admin');
 CREATE TABLE staff_auth(staff_id INT,password_hash TEXT,password_salt TEXT,password_iterations INT);
 CREATE TABLE staff_branch_scopes(staff_id INT); CREATE TABLE enterprise_staff_scopes(staff_id INT);
 CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
 CREATE TABLE system_logs(level,category,message,staff_id,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE tenant_installation_state(tenant_id TEXT);`);
 db.prepare("INSERT INTO tenant_installation_state VALUES (?)").run(tenant);
 db.prepare("INSERT INTO staff_auth VALUES(1,?,?,?)").run(cred.passwordHash,cred.passwordSalt,cred.iterations);
 box.exec(readFileSync("migrations/2026-12-18-dynamic-storage-outbox.sql","utf8"));
 box.prepare("INSERT INTO storage_dynamic_installation_v1 VALUES (?)").run(tenant);
 const env={DB:d1(db),PAYMENT_POLICY_DB:{},PAYMENT_POLICY_TENANT_ID:tenant,PAYMENT_POLICY_MODE:"central_managed",STORAGE_VAULT_ROOT_KEY:"09".repeat(32),STORAGE_DYNAMIC_ROUTING_ENABLED:"1",STORAGE_DYNAMIC_OUTBOX:d1(box)};
 return {env,db,box};
}
const a=fixture("tenant-a"),b=fixture("tenant-b");
const acc="a".repeat(32),other="b".repeat(32),quotaDom="https://quota.example.com/";
const provisioning=(tenant)=>[
 {tenant,kind:"cloudflare_r2",accountRef:acc,resourceRef:"first-bucket",usageEndpoint:quotaDom+"first"},
 {tenant,kind:"cloudflare_r2",accountRef:other,resourceRef:"backup-bucket",usageEndpoint:quotaDom+"other"},
];
a.env.STORAGE_DYNAMIC_ADMISSIONS_JSON=JSON.stringify(provisioning("tenant-a"));
b.env.STORAGE_DYNAMIC_ADMISSIONS_JSON=JSON.stringify(provisioning("tenant-b"));
const stored=new Map(),puts=[];
let constrained=false,ambiguous=false,providerCalls=0;
async function provider(url,opts={}){
 providerCalls++;
 const u=new URL(url);
 assert.equal(opts.redirect,"error");
 if(u.hostname==="quota.example.com"){
  const tenant=new Headers(opts.headers).get("X-Storage-Tenant"),profileId=new Headers(opts.headers).get("X-Storage-Profile");
  assert.ok(tenant&&profileId);
  return Response.json({tenant,profileId,zeroOverage:true,checkedAtMs:Date.now(),usedBytes:constrained&&u.pathname==="/first"?800000:0,limitBytes:1000000,metrics:[]});
 }
 assert.equal(u.hostname,"api.cloudflare.com");
 const bucket=u.pathname.split("/")[7];
 assert.ok(["first-bucket","backup-bucket"].includes(bucket),u.pathname);
 if(!u.pathname.includes("/objects/"))return Response.json({success:true,result:{name:bucket}});
 if(opts.method==="PUT"){puts.push(u.pathname);if(ambiguous)throw Error("lost remote write");stored.set(u.pathname,opts.body);return Response.json({success:true,result:{}});}
 const str=stored.get(u.pathname);
 return str===undefined?new Response(null,{status:404}):new Response(str);
}
const call=(env,data)=>dynamicStorageAction(env,new Request("https://erp.example.invalid/storage-governance?dynamicStorage=1",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)}),actor,provider);
const a1=await call(a.env,{op:"save_provider",id:null,revision:null,kind:"cloudflare_r2",label:"Fixture primary",profile:{accountRef:acc,resourceRef:"first-bucket"},credentials:{token:"synthetic-provider-token-1"},usageProfile:{endpoint:quotaDom+"first",token:"synthetic-meter-token-1"}});
const a2=await call(a.env,{op:"save_provider",id:null,revision:null,kind:"cloudflare_r2",label:"Fixture fallback",profile:{accountRef:other,resourceRef:"backup-bucket"},credentials:{token:"synthetic-provider-token-2"},usageProfile:{endpoint:quotaDom+"other",token:"synthetic-meter-token-2"}});
assert.equal(a1.state.providers[0].enabled,false);
const raw=a.db.prepare("SELECT value FROM settings").get().value;
for(const s of ["first-bucket","backup-bucket",acc,quotaDom,"synthetic-provider-token","synthetic-meter-token"])assert.ok(!raw.includes(s));
assert.ok(raw.includes("hkdf-v1"));
assert.equal((await loadDynamicStorage(b.env)).providers.length,0);
await assert.rejects(()=>call(b.env,{op:"set_enabled",id:a1.state.providers[0].id,revision:a1.state.providers[0].revision,enabled:true}),e=>e.status===409);
const providerIds=a2.state.providers.map(p=>p.id);
for(const p of a2.state.providers){
 const before=providerCalls;
 const probeLogBefore=a.db.prepare("SELECT count(*) n FROM system_logs WHERE category='storage-dynamic-probe'").get().n;
 await assert.rejects(()=>call(a.env,{op:"probe",id:p.id,revision:p.revision}),e=>e.status===409);
 assert.equal(providerCalls,before,"OFF probe must perform zero outbound requests");
 assert.equal(a.db.prepare("SELECT count(*) n FROM system_logs WHERE category='storage-dynamic-probe'").get().n,probeLogBefore);
 const activated=await call(a.env,{op:"set_enabled",id:p.id,revision:p.revision,enabled:true});
 const active=activated.state.providers.find(v=>v.id===p.id);
 const probe=await call(a.env,{op:"probe",id:active.id,revision:active.revision});assert.equal(probe.ok,true);
 assert.equal(probe.status,"working");assert.ok(Number.isSafeInteger(probe.latencyMs)&&probe.latencyMs>=0);
 assert.equal(probe.revision,active.revision);assert.equal(probe.resolvedIp,null);assert.equal(probe.endpointOrigin,null);
 assert.ok(!JSON.stringify(probe).includes(quotaDom));
 const out=providerCalls;
 await assert.rejects(()=>call(a.env,{op:"probe",id:p.id,revision:p.revision}),e=>e.status===409);
 assert.equal(providerCalls,out,"stale probe must perform zero outbound requests");
}
a.db.exec("INSERT INTO staff_branch_scopes VALUES(1)");
await assert.rejects(()=>call(a.env,{op:"save_rule",family:"backup",providerIds,enabled:true,revision:null}),e=>e.status===409);
a.db.exec("DELETE FROM staff_branch_scopes");
await call(a.env,{op:"save_rule",family:"backup",providerIds,enabled:true,revision:null});
assert.equal(await enqueueDynamicStorage(a.env,"backup","event1","first fixture payload"),"queued");
assert.equal(await enqueueDynamicStorage(a.env,"backup","event1","first fixture payload"),"duplicate");
await assert.rejects(()=>enqueueDynamicStorage(a.env,"backup","event1","different payload"));
assert.equal(await enqueueDynamicStorage(b.env,"backup","event1","other tenant"),"disabled");
assert.ok(!a.box.prepare("SELECT record_json FROM storage_dynamic_outbox_v1").get().record_json.includes("first fixture payload"));
await assert.rejects(()=>enqueueDynamicStorage({...a.env,STORAGE_DYNAMIC_OUTBOX:b.env.STORAGE_DYNAMIC_OUTBOX},"backup","event2","wrong store"),/assigned/);
constrained=true;
await drainDynamicStorage(a.env,provider);
assert.equal(puts.length,1);
assert.match(puts[0],/backup-bucket.*tenant-a/);
assert.equal(a.box.prepare("SELECT state FROM storage_dynamic_outbox_v1").get().state,"verified");
assert.equal(a.box.prepare("SELECT record_json FROM storage_dynamic_outbox_v1").get().record_json,null);
await enqueueDynamicStorage(a.env,"backup","event2","uncertain delivery");
ambiguous=true;
await new Promise(r=>setTimeout(r,5));
await drainDynamicStorage(a.env,provider);
assert.equal(a.box.prepare("SELECT state FROM storage_dynamic_outbox_v1 WHERE object_id='event2'").get().state,"review_required");
assert.equal(puts.length,2);
await drainDynamicStorage(a.env,provider);
assert.equal(puts.length,2);
const by=new Uint8Array(32_000).fill(6);
await enqueueDynamicBinary(a.env,"backup","testgroup",by,"application/octet-stream");
await enqueueDynamicBinary(a.env,"backup","testgroup",by,"application/octet-stream");
assert.equal(a.box.prepare("SELECT count(*) AS n FROM storage_dynamic_outbox_v1 WHERE object_id LIKE 'testgroup-p%'").get().n,2);
assert.equal(a.box.prepare("SELECT count(*) AS n FROM storage_dynamic_outbox_v1 WHERE tenant_id='tenant-b'").get().n,0);
{
const {verifiedDynamicBinaryReceipt}=m;
// Existing enabled non-expiring backup rule is used for required log archives.
const hash=Buffer.from(await crypto.subtle.digest("SHA-256",by)).toString("hex");
await enqueueDynamicBinary(a.env,"backup","portable-fixture",by,"portable-raw-syslog-jsonl-gzip");
assert.equal(await verifiedDynamicBinaryReceipt(a.env,"backup","portable-fixture",hash,by.length),false);
ambiguous=false;constrained=false;
for(let i=0;i<6;i++){await new Promise(r=>setTimeout(r,10));await drainDynamicStorage(a.env,provider);}
assert.equal(await verifiedDynamicBinaryReceipt(a.env,"backup","portable-fixture",hash,by.length),true);
assert.equal(await verifiedDynamicBinaryReceipt(a.env,"backup","portable-fixture",hash,by.length,true,provider),true);
const missing=[...stored.keys()].find(k=>k.includes("portable-fixture-p0")),saved=stored.get(missing);stored.delete(missing);
await assert.rejects(()=>verifiedDynamicBinaryReceipt(a.env,"backup","portable-fixture",hash,by.length,true,provider));stored.set(missing,saved);

assert.equal(await verifiedDynamicBinaryReceipt(a.env,"backup","portable-fixture","0".repeat(64),by.length),false);
assert.equal(await verifiedDynamicBinaryReceipt(a.env,"backup","portable-fixture",hash,100),false);
assert.equal(await verifiedDynamicBinaryReceipt(b.env,"backup","portable-fixture",hash,by.length),false);
const beforeReset=await loadDynamicStorage(a.env);
const originalRule=beforeReset.rules.find(rule=>rule.family==="backup");
const resetRule={op:"save_rule",family:"backup",enabled:false,providerIds:[],revision:originalRule.revision};
const cleared=await call(a.env,resetRule);
assert.deepEqual(cleared.state.providers,beforeReset.providers);
assert.deepEqual(cleared.state.rules.filter(r=>r.family!=="backup"),beforeReset.rules.filter(r=>r.family!=="backup"));
assert.equal(cleared.state.rules.find(r=>r.family==="backup").enabled,false);
await assert.rejects(()=>call(a.env,resetRule),e=>e.status===409);
assert.equal(await verifiedDynamicBinaryReceipt(a.env,"backup","portable-fixture",hash,by.length),false);
await call(a.env,{...resetRule,revision:cleared.state.rules.find(r=>r.family==="backup").revision,enabled:true,providerIds});
for(const p of (await loadDynamicStorage(a.env)).providers)await call(a.env,{op:"set_enabled",id:p.id,revision:p.revision,enabled:false,password:authPassword});
assert.equal(await verifiedDynamicBinaryReceipt(a.env,"backup","portable-fixture",hash,by.length),false);
console.log("PASS exact portable archive group receipt only after all fragments read back, scope, digest, byte count and currently enabled provider rule");
}
const live=(await loadDynamicStorage(a.env)).providers;
for(const p of live){
 const before=providerCalls;
 await call(a.env,{op:"set_enabled",id:p.id,revision:p.revision,enabled:false,password:authPassword});
 assert.equal(providerCalls,before);
}
const off=await loadDynamicStorage(a.env);
assert.equal(off.rules.find(r=>r.family==="backup").enabled,false);
assert.deepEqual(off.rules.find(r=>r.family==="backup").providerIds,[]);
const beforeOff=providerCalls;
const rowsBefore=a.box.prepare("SELECT count(*) n FROM storage_dynamic_outbox_v1").get().n;
assert.equal(await enqueueDynamicStorage(a.env,"backup","empty-target","no active route"),"disabled");
await enqueueDynamicBinary(a.env,"backup","empty-target-bin",new Uint8Array(2),"application/octet-stream");
await drainDynamicStorage(a.env,provider);
assert.equal(providerCalls,beforeOff);
assert.equal(a.box.prepare("SELECT count(*) n FROM storage_dynamic_outbox_v1").get().n,rowsBefore);
const saveUnused=await call(a.env,{op:"save_provider",id:null,revision:null,kind:"cloudflare_r2",label:"Fixture unused",profile:{accountRef:acc,resourceRef:"unused-bucket"},credentials:{token:"synthetic-provider-token-3"},usageProfile:{endpoint:quotaDom+"unused",token:"synthetic-meter-token-3"},freeTierConfirmed:true,password:authPassword});
const unused=saveUnused.state.providers.find(p=>p.label==="Fixture unused");
const remove=await call(a.env,{op:"delete_provider",id:unused.id,revision:unused.revision,password:authPassword});
assert.equal(remove.state.providers.some(p=>p.id===unused.id),false);
assert.equal(providerCalls,beforeOff);
assert.equal(a.box.prepare("SELECT count(*) n FROM storage_dynamic_outbox_v1").get().n,rowsBefore);
const ruleAfter=remove.state.rules.find(r=>r.family==="backup");
const formerlyUsed=remove.state.providers.find(p=>p.label==="Fixture fallback");
await assert.rejects(()=>call(a.env,{op:"delete_provider",id:formerlyUsed.id,revision:formerlyUsed.revision,password:authPassword}),e=>e.status===409);
await call(a.env,{op:"save_rule",family:"backup",providerIds:[],enabled:false,revision:ruleAfter.revision});
await assert.rejects(()=>call(a.env,{op:"delete_provider",id:formerlyUsed.id,revision:formerlyUsed.revision,password:authPassword}),e=>e.status===409);
assert.equal(a.box.prepare("SELECT count(*) n FROM storage_dynamic_outbox_v1").get().n,rowsBefore);
assert.equal((await loadDynamicStorage(a.env)).providers.some(p=>p.id===formerlyUsed.id),true);

const mirrorFixture=fixture("tenant-mirror");
mirrorFixture.env.STORAGE_DYNAMIC_ADMISSIONS_JSON=JSON.stringify(provisioning("tenant-mirror"));
const configureMirror=async(account,resource,path)=>{
 const created=await call(mirrorFixture.env,{op:"save_provider",id:null,revision:null,kind:"cloudflare_r2",label:resource,profile:{accountRef:account,resourceRef:resource},credentials:{token:"synthetic-provider-token"},usageProfile:{endpoint:quotaDom+path,token:"synthetic-meter-token"},freeTierConfirmed:true,password:authPassword});
 const p=created.state.providers.find(p=>p.label===resource);
 return (await call(mirrorFixture.env,{op:"set_enabled",id:p.id,revision:p.revision,enabled:true,password:authPassword})).state.providers.find(v=>v.id===p.id);
};
constrained=false;ambiguous=false;
const mirrorA=await configureMirror(acc,"first-bucket","first");
const mirrorB=await configureMirror(other,"backup-bucket","other");
const mirrorIds=[mirrorA.id,mirrorB.id];
await assert.rejects(()=>call(mirrorFixture.env,{op:"save_rule",family:"backup",mode:"mirror",enabled:true,providerIds:mirrorIds,revision:null}),e=>e.status===409);
// Synthetic in-memory fixture only. Dedicated archive-outbox provisioning is a separate approval.
mirrorFixture.box.exec(`-- Additive; apply only to the dedicated STORAGE_DYNAMIC_OUTBOX archive queue.
-- Never apply this file to the operational ERP/customer/payment database.
CREATE TABLE IF NOT EXISTS storage_dynamic_mirror_targets_v1 (
 tenant_id TEXT NOT NULL,
 family TEXT NOT NULL CHECK(family IN ('backup','media')),
 object_id TEXT NOT NULL,
 source_id TEXT NOT NULL,
 target_provider_id TEXT NOT NULL,
 PRIMARY KEY(tenant_id,family,object_id)
);
CREATE INDEX IF NOT EXISTS storage_dynamic_mirror_provider_v1
 ON storage_dynamic_mirror_targets_v1(tenant_id,target_provider_id);
-- One latest observation per configured provider, no URLs, credentials or
-- payload, and no scanning disabled providers. Existing queue receipts remain.
CREATE TABLE IF NOT EXISTS storage_dynamic_provider_health_v1 (
 tenant_id TEXT NOT NULL, provider_id TEXT NOT NULL, revision TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('verified_read','unavailable','quota_blocked','write_review','verified_write')),
 checked_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,provider_id)
);`);
const mirrorSaved=await call(mirrorFixture.env,{op:"save_rule",family:"backup",mode:"mirror",enabled:true,providerIds:mirrorIds,revision:null});
assert.equal(mirrorSaved.state.rules.find(r=>r.family==="backup").mode,"mirror");
assert.deepEqual((await loadDynamicStorage(mirrorFixture.env)).alerts,[]);
assert.equal(await enqueueDynamicStorage(mirrorFixture.env,"backup","copy1","encrypted fixture"),"queued");
assert.equal(await enqueueDynamicStorage(mirrorFixture.env,"backup","copy1","encrypted fixture"),"duplicate");
assert.equal(mirrorFixture.box.prepare("SELECT count(*) n FROM storage_dynamic_outbox_v1").get().n,2);
assert.equal(mirrorFixture.box.prepare("SELECT count(*) n FROM storage_dynamic_mirror_targets_v1 WHERE source_id='copy1'").get().n,2);
const mirrorStart=puts.length;
await drainDynamicStorage(mirrorFixture.env,provider);
const waiting=mirrorFixture.box.prepare("SELECT m.target_provider_id FROM storage_dynamic_mirror_targets_v1 m JOIN storage_dynamic_outbox_v1 q USING(tenant_id,family,object_id) WHERE q.state='pending'").get();
assert.ok(waiting);
const waitingProvider=(await loadDynamicStorage(mirrorFixture.env)).providers.find(p=>p.id===waiting.target_provider_id);
const waitingOff=await call(mirrorFixture.env,{op:"set_enabled",id:waitingProvider.id,revision:waitingProvider.revision,enabled:false,password:authPassword});
const noProbe=providerCalls;
await drainDynamicStorage(mirrorFixture.env,provider);
assert.equal(providerCalls,noProbe,"OFF pinned copy must neither probe nor fail over");
assert.equal(puts.length,mirrorStart+1);
assert.ok((await loadDynamicStorage(mirrorFixture.env)).alerts.every(a=>a.id!==waitingProvider.id));
const offProvider=waitingOff.state.providers.find(p=>p.id===waitingProvider.id);
await call(mirrorFixture.env,{op:"set_enabled",id:offProvider.id,revision:offProvider.revision,enabled:true,password:authPassword});
mirrorFixture.box.exec("UPDATE storage_dynamic_outbox_v1 SET next_ms=0 WHERE state='pending'");
await new Promise(r=>setTimeout(r,5));
await drainDynamicStorage(mirrorFixture.env,provider);
assert.equal(puts.length,mirrorStart+2);
assert.equal(mirrorFixture.box.prepare("SELECT count(*) n FROM storage_dynamic_outbox_v1 WHERE state='verified'").get().n,2);
assert.ok(puts.slice(mirrorStart).some(p=>p.includes("first-bucket"))&&puts.slice(mirrorStart).some(p=>p.includes("backup-bucket")));
await enqueueDynamicBinary(mirrorFixture.env,"backup","mirror-bin",by,"application/octet-stream");
await enqueueDynamicBinary(mirrorFixture.env,"backup","mirror-bin",by,"application/octet-stream");
assert.equal(mirrorFixture.box.prepare("SELECT count(*) n FROM storage_dynamic_mirror_targets_v1 WHERE source_id='mirror-bin'").get().n,4);
const routeBeforeModeChange=(await loadDynamicStorage(mirrorFixture.env)).rules.find(r=>r.family==="backup");
await call(mirrorFixture.env,{op:"save_rule",family:"backup",mode:"failover",enabled:true,providerIds:mirrorIds,revision:routeBeforeModeChange.revision});
assert.equal(await enqueueDynamicStorage(mirrorFixture.env,"backup","copy1","encrypted fixture"),"duplicate");
assert.equal(mirrorFixture.box.prepare("SELECT count(*) n FROM storage_dynamic_outbox_v1").get().n,6);
const afterModeChange=providerCalls;await drainDynamicStorage(mirrorFixture.env,provider);
assert.equal(providerCalls,afterModeChange,"pinned mirror copy must not change purpose on mode switch");

// Dynamic provider presets are existing authenticated native contracts,
// not generic public file uploads or unlimited backup promises.
const adaptersFixture=fixture("tenant-adapters");
adaptersFixture.env.STORAGE_DYNAMIC_ADMISSIONS_JSON=JSON.stringify([
 {tenant:"tenant-adapters",kind:"cloudinary",accountRef:"fixturecloud",resourceRef:"encrypted-raw",usageEndpoint:quotaDom+"media"},
 {tenant:"tenant-adapters",kind:"github_private_vault",accountRef:"",resourceRef:"fixture-owner/private-archive",usageEndpoint:quotaDom+"github"},
 {tenant:"tenant-adapters",kind:"gitlab_private_vault",accountRef:"https://git.example.com/",resourceRef:"123456",usageEndpoint:quotaDom+"gitlab",origin:"https://git.example.com"},
 {tenant:"tenant-adapters",kind:"webdav",accountRef:"fixture-dav",resourceRef:"https://dav.example.com/private/archives/",usageEndpoint:quotaDom+"dav",origin:"https://dav.example.com"},
]);
let providerReadCount=0;
const adapterFetch=async(url,opts={})=>{
 const u=new URL(url);
 if(u.hostname==="quota.example.com")return provider(url,opts);
 assert.equal(opts.redirect,"error");providerReadCount++;
 if(u.hostname==="api.cloudinary.com"){assert.match(u.pathname,/fixturecloud\/ping$/);return Response.json({status:"ok"});}
 if(u.hostname==="api.github.com"){assert.equal(u.pathname,"/repos/fixture-owner/private-archive");return Response.json({private:true,full_name:"fixture-owner/private-archive",default_branch:"main"});}
 if(u.hostname==="git.example.com"){
   assert.equal(opts.headers["PRIVATE-TOKEN"],"synthetic-gitlab-token");
   if(u.pathname==="/api/v4/projects/123456")return Response.json({id:123456,visibility:"private",archived:false,default_branch:"main"});
   assert.equal(u.pathname,"/api/v4/projects/123456/repository/branches/archive");
   return Response.json({name:"archive",can_push:true});
 }
 if(u.hostname==="dav.example.com"){
   assert.equal(u.pathname,"/private/archives/");
   if(!opts.headers?.Authorization)return new Response(null,{status:401});
   if(opts.method==="OPTIONS")return new Response(null,{status:200,headers:{DAV:"1"}});
   assert.equal(opts.method,"HEAD");return new Response(null,{status:200});
 }
 throw Error("unexpected host");
};
const adapterCall=data=>dynamicStorageAction(adaptersFixture.env,new Request("https://erp.example.invalid/storage-governance?dynamicStorage=1",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)}),actor,adapterFetch);
const preparedAdapters=[
 {kind:"cloudinary",accountRef:"fixturecloud",resourceRef:"encrypted-raw",credentials:{apiKey:"1234567",apiSecret:"synthetic-cloudinary-secret"},usage:"media",family:"media"},
 {kind:"github_private_vault",accountRef:"",resourceRef:"fixture-owner/private-archive",credentials:{token:"synthetic-github-token",branch:"archive"},usage:"github",family:"backup"},
 {kind:"gitlab_private_vault",accountRef:"https://git.example.com/",resourceRef:"123456",credentials:{token:"synthetic-gitlab-token",branch:"archive"},usage:"gitlab",family:"backup"},
 {kind:"webdav",accountRef:"fixture-dav",resourceRef:"https://dav.example.com/private/archives/",credentials:{username:"fixture-user",password:crypto.randomUUID()},usage:"dav",family:"backup"},
];
for(const item of preparedAdapters){
 const c=await adapterCall({op:"save_provider",id:null,revision:null,kind:item.kind,label:item.kind,profile:{accountRef:item.accountRef,resourceRef:item.resourceRef},credentials:item.credentials,usageProfile:{endpoint:quotaDom+item.usage,token:"synthetic-meter-token"},freeTierConfirmed:true,password:authPassword});
 const p=c.state.providers.find(p=>p.kind===item.kind);
 assert.deepEqual(p.families,item.kind==="webdav"?["backup","media"]:[item.family]);assert.equal(p.enabled,false);
 const beforeEnable=providerReadCount;await assert.rejects(()=>adapterCall({op:"probe",id:p.id,revision:p.revision}),e=>e.status===409);assert.equal(providerReadCount,beforeEnable);
 const after=await adapterCall({op:"set_enabled",id:p.id,revision:p.revision,enabled:true,password:authPassword});
 assert.equal(after.state.providers.find(v=>v.id===p.id).enabled,true);
}
assert.equal(providerReadCount,7);
console.log("PASS dynamic storage: AES-encrypted endpoints/credentials and records, RBAC/tenant fence, strict quota, ordered failover, no retry on ambiguous writes, fragment idempotency, zero OFF provider I/O, no empty-route writes, guarded unused deletion, admitted multi-save per-target receipts and atomic mirror fragments, Cloudinary, private GitHub/GitLab and HTTPS WebDAV admission.");
