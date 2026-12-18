import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
const {outputFiles}=await build({stdin:{resolveDir:process.cwd(),contents:`export * from './app/lib/storage-dynamic.server.ts'; export { quotaPressure } from './app/lib/resource-quota-display.ts'; export { hashPassword } from './app/lib/auth.server.ts';`},platform:"node",format:"esm",bundle:true,write:false});
const m=await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].text).toString("base64"));
const {validDynamicQuota,canRouteDynamicQuota,dynamicStorageAction,enqueueDynamicStorage,enqueueDynamicBinary,drainDynamicStorage,loadDynamicStorage,deliverDynamic,hashPassword,reconcileDynamicStorageAttempt,verifiedDynamicStorageLocator}=m;
for(const [used,limit,expected] of [[0,100,0],[69,100,0],[70,100,70],[84,100,70],[85,100,85],[94,100,85],[95,100,95],[125,100,95],[null,100,null],[1,null,null],[-1,100,null],[1,0,null],[1.5,100,null],[Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,95]])assert.equal(m.quotaPressure(used,limit),expected);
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
function fixture(tenant,withLedger=true){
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
 if(withLedger)box.exec(readFileSync("migrations/2026-12-19-dynamic-storage-attempts.sql","utf8"));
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
let constrained=false,ambiguous=false,hiddenUpload=null;
const objectReads=[];
async function provider(url,opts={}){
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
 if(opts.method==="PUT"){puts.push(u.pathname);if(ambiguous){hiddenUpload={key:u.pathname,wire:opts.body};throw Error("lost remote write");}stored.set(u.pathname,opts.body);return Response.json({success:true,result:{}});}
 objectReads.push(u.pathname);
 const str=stored.get(u.pathname);
 return str===undefined?new Response(null,{status:404}):new Response(str);
}
const call=(env,data)=>dynamicStorageAction(env,new Request("https://erp.example.invalid/storage-governance?dynamicStorage=1",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)}),actor,provider);
const a1=await call(a.env,{op:"save_provider",id:null,revision:null,kind:"cloudflare_r2",label:"Fixture primary",profile:{accountRef:acc,resourceRef:"first-bucket"},credentials:{token:"synthetic-provider-token-1"},usageProfile:{endpoint:quotaDom+"first",token:"synthetic-meter-token-1"},freeTierConfirmed:true,password:authPassword});
const a2=await call(a.env,{op:"save_provider",id:null,revision:null,kind:"cloudflare_r2",label:"Fixture fallback",profile:{accountRef:other,resourceRef:"backup-bucket"},credentials:{token:"synthetic-provider-token-2"},usageProfile:{endpoint:quotaDom+"other",token:"synthetic-meter-token-2"},freeTierConfirmed:true,password:authPassword});
assert.equal(a1.state.providers[0].enabled,false);
const raw=a.db.prepare("SELECT value FROM settings").get().value;
for(const s of ["first-bucket","backup-bucket",acc,quotaDom,"synthetic-provider-token","synthetic-meter-token"])assert.ok(!raw.includes(s));
assert.ok(raw.includes("hkdf-v1"));
assert.equal((await loadDynamicStorage(b.env)).providers.length,0);
await assert.rejects(()=>call(b.env,{op:"set_enabled",id:a1.state.providers[0].id,revision:a1.state.providers[0].revision,enabled:true,password:authPassword}),e=>e.status===409);
const providerIds=a2.state.providers.map(p=>p.id);
for(const p of a2.state.providers){
 const probe=await call(a.env,{op:"probe",id:p.id,revision:p.revision});assert.equal(probe.ok,true);
 await call(a.env,{op:"set_enabled",id:p.id,revision:p.revision,enabled:true,password:authPassword});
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
const verified=await verifiedDynamicStorageLocator(a.env,"backup","event1");
assert.equal(verified.locator.id,"event1");
assert.equal(verified.locator.tenant,"tenant-a");
assert.equal(Object.hasOwn(verified.locator,"wire"),false);
assert.match(verified.locator.digest,/^[a-f0-9]{64}$/);
assert.equal(verified.providerId,providerIds[1]);
assert.equal(await verifiedDynamicStorageLocator(b.env,"backup","event1"),null);
await enqueueDynamicStorage(a.env,"backup","event2","uncertain delivery");
ambiguous=true;
await new Promise(r=>setTimeout(r,5));
await drainDynamicStorage(a.env,provider);
assert.equal(a.box.prepare("SELECT state FROM storage_dynamic_outbox_v1 WHERE object_id='event2'").get().state,"review_required");
assert.equal(puts.length,2);
await drainDynamicStorage(a.env,provider);
assert.equal(puts.length,2);
assert.equal(await verifiedDynamicStorageLocator(a.env,"backup","event2"),null);
assert.equal(await reconcileDynamicStorageAttempt(b.env,"backup","event2",provider),"not_pinned");
const held=a.box.prepare("SELECT record_json,provider_id FROM storage_dynamic_outbox_v1 WHERE object_id='event2'").get();
const pin=a.box.prepare("SELECT * FROM storage_dynamic_attempt_v1 WHERE object_id='event2'").get();
assert.equal(pin.wire_digest,JSON.parse(held.record_json).digest);
assert.equal(pin.provider_id,held.provider_id);
assert.equal(await reconcileDynamicStorageAttempt(a.env,"backup","event2",provider),"held","cache or missing response is not a safe retry signal");
assert.deepEqual(objectReads.slice(-1),[hiddenUpload.key]);
stored.set(hiddenUpload.key,"incorrect remote contents");
assert.equal(await reconcileDynamicStorageAttempt(a.env,"backup","event2",provider),"held");
assert.equal(a.box.prepare("SELECT record_json FROM storage_dynamic_outbox_v1 WHERE object_id='event2'").get().record_json,held.record_json);
const oldCfg=a.db.prepare("SELECT value FROM settings").get().value;
const cfg=JSON.parse(oldCfg);
cfg.providers.find(p=>p.id===pin.provider_id).revision="77777777-7777-4777-8777-777777777777";
a.db.prepare("UPDATE settings SET value=?").run(JSON.stringify(cfg));
stored.set(hiddenUpload.key,hiddenUpload.wire);
const readsBeforeRotation=objectReads.length;
assert.equal(await reconcileDynamicStorageAttempt(a.env,"backup","event2",provider),"held","rotated/moved profile does not prove old destination");
assert.equal(objectReads.length,readsBeforeRotation);
a.db.prepare("UPDATE settings SET value=?").run(oldCfg);
const resolutions=await Promise.all([
 reconcileDynamicStorageAttempt(a.env,"backup","event2",provider),
 reconcileDynamicStorageAttempt(a.env,"backup","event2",provider),
]);
assert.ok(resolutions.includes("verified"));
assert.equal(await reconcileDynamicStorageAttempt(a.env,"backup","event2",provider),"verified");
assert.equal((await verifiedDynamicStorageLocator(a.env,"backup","event2")).locator.digest,pin.wire_digest);
assert.equal(a.box.prepare("SELECT record_json FROM storage_dynamic_outbox_v1 WHERE object_id='event2'").get().record_json,null);
assert.equal(puts.length,2,"reconciliation never sends again or fails over");
const beforeMigration=fixture("tenant-a",false);
beforeMigration.env.STORAGE_DYNAMIC_ADMISSIONS_JSON=a.env.STORAGE_DYNAMIC_ADMISSIONS_JSON;
beforeMigration.db.prepare("INSERT INTO settings VALUES(?,?,?)").run("storage.dynamic.v1.tenant-a",oldCfg,new Date().toISOString());
await enqueueDynamicStorage(beforeMigration.env,"backup","migration-gate","do not send before ledger");
await assert.rejects(()=>drainDynamicStorage(beforeMigration.env,provider),/storage_dynamic_attempt_v1/);
assert.equal(beforeMigration.box.prepare("SELECT state FROM storage_dynamic_outbox_v1").get().state,"pending","missing ledger rolls back the entire claim");
assert.equal(puts.length,2);
const by=new Uint8Array(32_000).fill(6);
await enqueueDynamicBinary(a.env,"backup","testgroup",by,"application/octet-stream");
await enqueueDynamicBinary(a.env,"backup","testgroup",by,"application/octet-stream");
assert.equal(a.box.prepare("SELECT count(*) AS n FROM storage_dynamic_outbox_v1 WHERE object_id LIKE 'testgroup-p%'").get().n,2);
assert.equal(a.box.prepare("SELECT count(*) AS n FROM storage_dynamic_outbox_v1 WHERE tenant_id='tenant-b'").get().n,0);
const scoped=fixture("tenant-scoped");
const scopeResource={accountRef:"fixture-project",resourceRef:"private-archive"};
scoped.env.STORAGE_DYNAMIC_ADMISSIONS_JSON=JSON.stringify([{tenant:"tenant-scoped",kind:"supabase_storage",
 ...scopeResource,usageEndpoint:quotaDom+"mirror"}]);
const scopedToken="fixture-storage-user-token";
const publishable="sb_publishable_fixture_dynamic";
const savedScoped=await call(scoped.env,{op:"save_provider",id:null,revision:null,kind:"supabase_storage",label:"Scoped fixture",
 profile:scopeResource,credentials:{token:scopedToken,apiKey:publishable},
 usageProfile:{endpoint:quotaDom+"mirror",token:"fixture-meter-token"},freeTierConfirmed:true,password:authPassword});
const selectedScoped=savedScoped.state.providers[0];
for(const value of [scopedToken,publishable]){
 assert.ok(!JSON.stringify(savedScoped).includes(value));
 assert.ok(!scoped.db.prepare("SELECT value FROM settings").get().value.includes(value));
}
let scopedRequests=0;
const scopedConnector=async(url,options)=>{
 if(new URL(url).hostname==="quota.example.com")return provider(url,options);
 assert.equal(url,"https://fixture-project.supabase.co/storage/v1/bucket/private-archive");
 assert.equal(options.headers.Authorization,"Bearer "+scopedToken);
 assert.equal(options.headers.apikey,publishable);
 scopedRequests++;
 return Response.json({id:"private-archive",public:false});
};
const scopedProbe=await dynamicStorageAction(scoped.env,new Request("https://erp.example.invalid/storage-governance?dynamicStorage=1",{
 method:"POST",headers:{"content-type":"application/json"},
 body:JSON.stringify({op:"probe",id:selectedScoped.id,revision:selectedScoped.revision})}),actor,scopedConnector);
assert.equal(scopedProbe.ok,true);
assert.equal(scopedRequests,1);
console.log("PASS dynamic storage: AES-encrypted endpoints/credentials and records, RBAC/tenant fence, strict quota, ordered failover, no retry on ambiguous writes, fragment idempotency.");
