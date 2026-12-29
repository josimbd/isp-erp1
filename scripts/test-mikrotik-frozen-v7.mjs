import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
const load=(path,imports={})=>{
 const exports={};const js=ts.transpileModule(read(path),{fileName:path,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 runInNewContext(js,{exports,module:{exports},Date,URL,Response,require:id=>{if(!Object.hasOwn(imports,id))throw Error("Unexpected import "+id);return imports[id];}},{filename:path,timeout:5000});
 return exports;
};
const source=load("app/lib/mikrotik-router-agent-installer.ts",{"./mikrotik-telemetry-source":{}});
const policy=read("app/lib/mikrotik-v7-frozen-reference.txt");
assert.equal(source.resolveV7ScriptSlug({organizationName:"Jupiter Online Services"}),"jupiter");
assert.equal(source.resolveV7ScriptSlug({organizationName:"SpeedNet"}),"speednet");
assert.equal(source.resolveV7ScriptSlug({organizationName:"বাংলা প্রতিষ্ঠান"}),"isp");
assert.equal(source.resolveV7ScriptSlug({organizationName:"A",brandShortName:"Beta",customPrefix:"Gamma-2"}),"gamma-2");
for(const prefix of ['a--b','a-','x"; /system reboot','_unsafe','a'.repeat(33)])assert.throws(()=>source.resolveV7ScriptSlug({customPrefix:prefix}));
const fence=String.fromCharCode(96).repeat(3),blocks=Array.from(policy.matchAll(new RegExp("^"+fence+"routeros\\s*\\r?\\n([\\s\\S]*?)\\r?\\n"+fence+"\\s*$","gm")),m=>m[1]);
for(const mode of ["agent","hybrid"])for(const interval of [10,15,20,30]){
 const plan=source.frozenV7Review(policy,{organizationName:"Synthetic ISP"},mode,interval);
 assert.equal(plan.installAllowed,false);assert.equal(plan.templates.length,2);
 assert.equal(plan.templates[0].name,"synthetic-erp-pppoe-sync");assert.equal(plan.templates[1].name,"synthetic-erp-monitor-readonly");
 assert.equal(plan.templates[0].policy,"read,write,test");assert.equal(plan.templates[1].policy,"read,test");
 for(const [index,t] of plan.templates.entries()){
  assert.equal(t.schedulerName,t.name);
  assert.equal(t.source,blocks[index].replaceAll("{{ISP_SLUG}}","synthetic").replaceAll(index===0?"{{SYNC_INTERVAL}}":"{{MONITOR_INTERVAL}}",interval+"s"));
  for(const k of ["EXPECTED_SERIAL","AGENT_TOKEN","ERP_BASE_URL","ROUTER_ID"])assert.ok(t.source.includes("{{"+k+"}}"));
 }
}
for(const mode of ["api","api_ssl","snmp","v6"])assert.throws(()=>source.frozenV7Review(policy,{},mode,15));
assert.throws(()=>source.frozenV7Review(policy,{},"agent",1));
assert.throws(()=>source.frozenV7Review(policy.replace("{{AGENT_TOKEN}}","removed"),{},"agent",15));
const identity=load("app/lib/payment-tenant-policy.server.ts");
const binding=load("app/lib/mikrotik-v7-identity.server.ts",{"./payment-tenant-policy.server":identity});
const sql=new DatabaseSync(":memory:");
sql.exec("PRAGMA foreign_keys=ON;CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER,connection_mode TEXT);CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,token_hash TEXT,is_active INTEGER);CREATE TABLE mikrotik_router_connection_modes(router_id INTEGER,mode_key TEXT,enabled INTEGER);");
sql.exec(read("migrations/2026-11-29-mikrotik-v7-identity-lock.sql"));
sql.exec(read("migrations/2026-11-29-mikrotik-v7-identity-lock.sql"));
for(let id=1;id<=5;id++){sql.prepare("INSERT INTO erp_mikrotik_routers VALUES(?,1,?)").run(id,id===4?"direct_api":"router_agent");sql.prepare("INSERT INTO mikrotik_router_agent_tokens VALUES(?,?,1)").run(id,String(id).repeat(64));}
const insert=sql.prepare("INSERT INTO mikrotik_v7_identity_locks(tenant_id,router_id,isp_slug,mode,interval_seconds) VALUES(?,?,?,?,15)");
insert.run("tenant-a",1,"synthetic","agent");insert.run("tenant-a",2,"synthetic","agent");insert.run("tenant-b",3,"other","agent");insert.run("tenant-a",4,"synthetic","hybrid");
const db={prepare(query){return {bind(...args){return {first:async()=>sql.prepare(query).get(...args)??null,run:async()=>({success:true,meta:{changes:Number(sql.prepare(query).run(...args).changes)}})};}};}};
const env=tenant=>({DB:db,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:tenant,PAYMENT_POLICY_DB:{}});
const evidence={serial_kind:"routerboard",serial:"SERIAL-123",identity:"Synthetic Router",board_name:"Fixture",routeros_version:"7.24.5"};
const token=(id,mode="agent")=>({routerId:id,mode,credentialHash:String(id).repeat(64)});
const attempt=(tenant,id,raw=evidence,mode="agent")=>binding.bindV7RouterIdentity(env(tenant),token(id,mode),raw);
assert.equal((await attempt("tenant-b",1)).bound,false);
assert.equal((await binding.bindV7RouterIdentity(env("tenant-a"),{...token(1),credentialHash:"f".repeat(64)},evidence)).bound,false);
assert.equal((await attempt("tenant-a",1,{...evidence,routeros_version:"6.49.10"})).bound,false);
assert.equal((await attempt("tenant-a",1,{...evidence,serial:"unknown"})).bound,false);
const bound=await attempt("tenant-a",1);assert.equal(bound.bound,true);assert.equal(bound.writeAllowed,false);
const timestamp=sql.prepare("SELECT bound_at_ms FROM mikrotik_v7_identity_locks WHERE router_id=1").get().bound_at_ms;
assert.equal((await attempt("tenant-a",1)).bound,true);
assert.equal(sql.prepare("SELECT bound_at_ms FROM mikrotik_v7_identity_locks WHERE router_id=1").get().bound_at_ms,timestamp);
assert.equal((await attempt("tenant-a",1,{...evidence,serial:"SERIAL-OTHER"})).bound,false);
assert.equal((await attempt("tenant-a",2)).bound,false);
assert.equal((await attempt("tenant-b",3)).bound,true);
assert.equal((await attempt("tenant-a",4,evidence,"hybrid")).bound,false);
sql.prepare("INSERT INTO mikrotik_router_connection_modes VALUES(4,'outbound_agent',1)").run();
assert.equal((await attempt("tenant-a",4,{...evidence,serial:"HYBRID-123"},"hybrid")).bound,true);
assert.equal((await attempt("tenant-a",5)).bound,false);
assert.throws(()=>sql.prepare("UPDATE mikrotik_v7_identity_locks SET serial_value='OTHER' WHERE router_id=1").run());
assert.throws(()=>sql.prepare("UPDATE mikrotik_v7_identity_locks SET isp_slug='changed' WHERE router_id=1").run());
sql.prepare("UPDATE mikrotik_router_agent_tokens SET is_active=0 WHERE router_id=1").run();
assert.equal((await attempt("tenant-a",1)).bound,false);
sql.close();
console.log("PASS frozen v7 naming/reference preservation, interval/mode guards and dormant tenant-scoped first-serial binding; no install/write authorization");
