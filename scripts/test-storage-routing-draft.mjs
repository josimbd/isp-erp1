import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
const exports={};
const compiled=ts.transpileModule(readFileSync("app/lib/storage-routing-draft.server.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
assert.deepEqual(compiled.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error),[]);
runInNewContext(compiled.outputText,{exports,require:id=>{
 if(id==="./installation-identity.server")return {installationTenant:async env=>env.tenant};
 throw Error("Unexpected dependency: "+id);
},crypto,Request,Response,URL,AbortSignal,TextDecoder,TextEncoder});
const {defaultStorageRoutingDraft,parseStorageRoutingRules,destinationAllowed,loadStorageRoutingDraft,saveStorageRoutingDraft,parseStorageRoutingRequest,parseStorageProviderProfiles,providerDestinations,testCloudflareStorageProfile,parseStorageProbeRequest}=exports;
const json=v=>JSON.parse(JSON.stringify(v));
const catalog=[{id:"cf:d1",label:"D1",kind:"cloudflare",online:null},{id:"cf:r2",label:"R2",kind:"cloudflare",online:null},{id:"collector:node-1",label:"Node",kind:"collector",online:true},{id:"log:node-2",label:"Log",kind:"log",online:false}];
const fresh=()=>defaultStorageRoutingDraft().rules;
let r=fresh();assert.deepEqual(json(parseStorageRoutingRules(r,catalog)),json(r));
r.ping={enabled:true,mode:"failover",destinations:["collector:node-1","cf:d1"]};
r.graph={enabled:true,mode:"mirror",destinations:["cf:r2","collector:node-1"]};
r.btrc={enabled:true,mode:"mirror",destinations:["log:node-2"]};
assert.deepEqual(json(parseStorageRoutingRules(r,catalog)),json(r));
assert.equal(destinationAllowed("ping",catalog[3]),false);
for(const bad of [
 {...fresh(),ping:{enabled:true,mode:"failover",destinations:[]}},
 {...fresh(),ping:{enabled:true,mode:"mirror",destinations:["cf:d1","cf:d1"]}},
 {...fresh(),ping:{enabled:true,mode:"mirror",destinations:["collector:other-tenant"]}},
 {...fresh(),ping:{enabled:true,mode:"mirror",destinations:["log:node-2"]}},
 {...fresh(),ping:{enabled:true,mode:"mirror",destinations:["https://example.test"]}},
 {...fresh(),ping:{enabled:1,mode:"mirror",destinations:["cf:d1"]}},
 {...fresh(),ping:{enabled:true,mode:"unknown",destinations:["cf:d1"]}},
 {...fresh(),billing:{enabled:false,mode:"mirror",destinations:[]}},
])assert.throws(()=>parseStorageRoutingRules(bad,catalog));
console.log("Storage routing draft validation PASS");

const sql=new DatabaseSync(":memory:");
sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
CREATE TABLE collector_hosts(tenant_id TEXT,id TEXT,name TEXT,enabled INTEGER,token_hash TEXT,last_seen_at TEXT);
CREATE TABLE tenant_log_servers(tenant_id TEXT,id TEXT,server_name TEXT,pairing_token_digest TEXT,status TEXT,last_heartbeat_at TEXT);
CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
INSERT INTO collector_hosts VALUES('isp-a','node-a','Node A',1,'fixture',CURRENT_TIMESTAMP),('isp-b','node-b','Node B',1,'fixture',CURRENT_TIMESTAMP);
INSERT INTO tenant_log_servers VALUES('isp-a','log-a','Log A','fixture','online',CURRENT_TIMESTAMP);
`);
const db={prepare(query){const statement=sql.prepare(query);let args=[];return{bind(...values){args=values;return this;},async first(){return statement.get(...args)??null;},async all(){return {results:statement.all(...args)};},async run(){const result=statement.run(...args);return {success:true,meta:{changes:Number(result.changes)}};}};},async batch(items){sql.exec("BEGIN");try{const results=[];for(const item of items)results.push(await item.run());sql.exec("COMMIT");return results;}catch(error){sql.exec("ROLLBACK");throw error;}}};
const env={DB:db,tenant:"isp-a"};
const initial=await loadStorageRoutingDraft(env);
assert.equal(initial.applied,false);assert.equal(initial.draft.revision,null);
assert.ok(initial.destinations.some(d=>d.id==="collector:node-a"));assert.ok(!initial.destinations.some(d=>d.id==="collector:node-b"));
const rules=fresh();rules.ping={enabled:true,mode:"failover",destinations:["collector:node-a","cf:d1"]};
const saved=await saveStorageRoutingDraft(env,9,{revision:null,rules});
assert.equal(saved.success,true);assert.equal(saved.applied,false);
assert.deepEqual(json((await loadStorageRoutingDraft(env)).draft),json(saved.draft));
assert.equal(sql.prepare("SELECT count(*) AS n FROM erp_audit_logs").get().n,1);
assert.equal((await saveStorageRoutingDraft(env,9,{revision:null,rules})).conflict,true);
const denied=fresh();denied.ping={enabled:true,mode:"mirror",destinations:["collector:node-b"]};
await assert.rejects(()=>saveStorageRoutingDraft(env,9,{revision:saved.draft.revision,rules:denied}));
assert.equal((await loadStorageRoutingDraft({...env,tenant:"isp-b"})).draft.revision,null);
assert.equal(sql.prepare("SELECT count(*) AS n FROM erp_audit_logs").get().n,1);
const request=new Request("https://erp.invalid/storage-governance",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({revision:null,rules})});
assert.deepEqual(json(await parseStorageRoutingRequest(request)),json({revision:null,rules}));
await assert.rejects(()=>parseStorageRoutingRequest(new Request("https://erp.invalid/storage-governance",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({revision:null,rules,tenant:"isp-b"})})));
const profile={id:"11111111-1111-4111-8111-111111111111",kind:"cloudflare_r2",label:"Second account",accountRef:"a".repeat(32),resourceRef:"private-media",credentialRef:"vault:second-r2"};
const profiles=parseStorageProviderProfiles([profile]);assert.deepEqual(json(profiles),[profile]);
assert.throws(()=>parseStorageProviderProfiles([{...profile,accountRef:"not-an-account"}]));
assert.throws(()=>parseStorageProviderProfiles([{...profile,credentialRef:"raw-token"}]));
assert.throws(()=>parseStorageProviderProfiles([{...profile,resourceRef:"https://user:password@example.test"}]));
assert.throws(()=>parseStorageProviderProfiles([profile,profile]));
assert.equal(destinationAllowed("ping",providerDestinations(profiles)[0]),false);
const next=fresh();next.media={enabled:true,mode:"mirror",destinations:["external:"+profile.id,"cf:r2"]};
const second=await saveStorageRoutingDraft(env,9,{revision:saved.draft.revision,rules:next,profiles});
assert.equal(second.success,true);assert.equal(second.applied,false);
assert.deepEqual(json((await loadStorageRoutingDraft(env)).draft.profiles),[profile]);
assert.equal((await loadStorageRoutingDraft({...env,tenant:"isp-b"})).draft.profiles.length,0);
const legacyRules={ping:fresh().ping,graph:fresh().graph,monitoring:fresh().monitoring,btrc:fresh().btrc};
sql.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run("storage.history-routing-draft.v1.isp-legacy",JSON.stringify({version:1,revision:profile.id,rules:legacyRules}));
const legacy=(await loadStorageRoutingDraft({...env,tenant:"isp-legacy"})).draft;
assert.equal(legacy.rules.media.enabled,false);assert.equal(legacy.rules.backup.enabled,false);assert.equal(legacy.profiles.length,0);
console.log("PASS persisted draft, isolated destination catalog, atomic audit, stale revision, provider validation, v1 upgrade and bounded request checks; no live writer activation.");

let probes=0;
const fakeToken="a".repeat(40);
const trusted={...env,STORAGE_PROVIDER_CONNECTIONS_JSON:JSON.stringify([{tenant:"isp-a",credentialRef:profile.credentialRef,kind:profile.kind,accountRef:profile.accountRef,resourceRef:profile.resourceRef,readToken:fakeToken}])};
const probeInput={revision:second.draft.revision,profileId:profile.id};
const fakeFetch=async(url,init)=>{
 probes++;assert.equal(init.method,"GET");assert.equal(init.redirect,"error");assert.equal(new URL(url).hostname,"api.cloudflare.com");
 assert.equal(init.headers.Authorization,"Bearer "+fakeToken);
 return Response.json({success:true,result:{name:profile.resourceRef}});
};
assert.equal((await testCloudflareStorageProfile(env,probeInput,fakeFetch)).state,"not_configured");
assert.equal(probes,0);
const readResult=await testCloudflareStorageProfile(trusted,probeInput,fakeFetch);
assert.equal(readResult.state,"verified_read");assert.equal(readResult.write_verified,false);assert.equal(readResult.applied,false);
assert.equal(probes,1);
assert.equal((await testCloudflareStorageProfile({...trusted,tenant:"isp-b"},probeInput,fakeFetch)).state,"stale");
assert.equal((await testCloudflareStorageProfile(trusted,probeInput,async()=>Response.json({success:true,result:{name:"other"}}))).state,"unavailable");
assert.equal(probes,1);
assert.deepEqual(json(await parseStorageProbeRequest(new Request("https://erp.invalid/storage-governance?storageTest=1",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(probeInput)}))),probeInput);
console.log("PASS read-only exact-resource probe, separate credential authority, no write or activation claim.");
