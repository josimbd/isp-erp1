import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {buildSync} from "esbuild";
const compiled=buildSync({entryPoints:["app/lib/dashboard-protocol-reporting.server.ts"],bundle:true,platform:"node",format:"cjs",write:false}).outputFiles[0].text;
const module={exports:{}};new Function("module","exports","require",compiled)(module,module.exports,createRequire(import.meta.url));
const {readDashboardProtocolReporting}=module.exports;
const now=new Date("2026-12-29T00:04:30.000Z"),start=Date.parse("2026-12-29T00:04:00.000Z");
const date="2026-12-29 00:01:00";
function fixture(tenant="owner_standalone"){
 const sql=new DatabaseSync(":memory:");
 sql.exec(`CREATE TABLE staff(id INTEGER PRIMARY KEY,name,role,is_active); INSERT INTO staff VALUES(1,'Fixture owner','super_admin',1),(2,'Scoped administrator','admin',1),(3,'Other POP staff','staff',1),(4,'Legacy-only administrator','admin',1);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE roles(id,role_name,role_key,is_active); CREATE TABLE staff_role_assignments(staff_id,role_id);
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT); CREATE TABLE tenant_installation_state(tenant_id TEXT);
 CREATE TABLE enterprise_staff_scopes(staff_id,branch_id,pop_id); CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id); CREATE TABLE staff_direct_pop_scopes(staff_id,pop_id);
 INSERT INTO enterprise_staff_scopes VALUES(2,10,21),(3,10,22); INSERT INTO staff_branch_scopes VALUES(4,10,21);
 CREATE TABLE scope_hardware_permissions(scope TEXT PRIMARY KEY,grants_json TEXT);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active,branch_id,pop_id,connection_config_at,connection_mode);
 INSERT INTO erp_mikrotik_routers VALUES(1,1,10,21,'2026-12-29 00:00:00','router_agent'),(2,1,10,22,'2026-12-29 00:00:00','router_agent'),(3,0,10,21,'2026-12-29 00:00:00','router_agent');
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id); INSERT INTO packages VALUES(1,1),(2,2);
 CREATE TABLE customer_network_devices(customer_id,router_id,status);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,username,protocol_type,status,billing_status,archived_at,updated_at,package_id,mikrotik_router_id);
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id);
 CREATE TABLE mikrotik_managed_routers(tenant_id,router_id); CREATE TABLE mikrotik_sync_policy(tenant_id,router_id,config_json);
 CREATE TABLE mikrotik_router_agent_tokens(router_id,is_active,token_hash,pending_token_hash);
 CREATE TABLE mikrotik_router_connection_modes(router_id,mode_key,enabled,updated_at);
 CREATE TABLE router_maintenance_policies(tenant_id,router_id,paused);
 CREATE TABLE network_workspace_visibility(tenant_id,role,disabled_json);
 CREATE TABLE mikrotik_sync_snapshots(tenant_id,router_id,generation,collected_at,transport);
 CREATE TABLE mikrotik_sync_objects(tenant_id,router_id,generation,kind,name,profile,disabled);
 CREATE TABLE customer_connection_state(customer_id,connection_status,status_source,last_checked_at);
 CREATE TABLE customer_connection_control(customer_id,desired_state,sync_state);
 `);
 sql.exec(readFileSync("migrations/2026-12-02-mikrotik-agent-batch-sync.sql","utf8"));
 sql.prepare("INSERT INTO reseller_wallet_installation VALUES(1,?)").run(tenant);sql.prepare("INSERT INTO tenant_installation_state VALUES(?)").run(tenant);
 const c=sql.prepare("INSERT INTO customers VALUES(?,?,?,?,?,?,?,?,?)");
 const add=(id,{username="client-"+id,protocol="pppoe",status="active",billing="active",archived=null,updated=date,packageId=1,router=1}={})=>c.run(id,username,protocol,status,billing,archived,updated,packageId,router);
 // Counts use the existing archived/Left exclusion, not online or active billing filter.
 add(1);add(2,{status:"inactive",billing:"pending"});add(3,{protocol:"static-ip"});add(4,{protocol:"hotspot"});add(5,{protocol:"custom"});add(6,{status:"left",billing:"left"});add(7,{archived:date});add(8,{router:2,packageId:2});
 // Desired ON/OFF and Online presence are deliberately not authoritative inventory membership.
 sql.exec(`INSERT INTO customer_connection_state VALUES(2,'online','manual','2026-12-29 00:04:00'); INSERT INTO customer_connection_control VALUES(2,'on','synced'),(1,'off','synced');`);
 const token=(router)=>"fixture-hash-"+router;
 const seed=(router,names,transport="outbound_agent")=>{
  const gen="fixture-gen-"+router,tag=token(router);
  sql.prepare("INSERT INTO mikrotik_router_agent_tokens VALUES(?,1,?,NULL)").run(router,tag);
  sql.prepare("INSERT INTO mikrotik_sync_snapshots VALUES(?,?,?,?,?)").run(tenant,router,gen,"2026-12-29 00:04:00",transport);
  for(const name of names)sql.prepare("INSERT INTO mikrotik_sync_objects VALUES(?,?,?,?,?,'fixture-profile',1)").run(tenant,router,gen,"pppoe",name);
  const expected=JSON.stringify({pppoe:names.length,hotspot:0,profile:0,pool:0,queue:0});
  if(names.length){const payload=JSON.stringify(names.map(name=>({kind:"pppoe",name,profile:"fixture-profile",disabled:1})));sql.prepare("INSERT INTO mikrotik_agent_sync_pages VALUES(?,?,'inventory',?,0,?,?,?,?)").run(tenant,router,gen,payload,createHash("sha256").update(payload).digest("hex"),names.length,Buffer.byteLength(payload));}
  sql.prepare(`INSERT INTO mikrotik_agent_sync_batches(tenant_id,router_id,stream,generation,token_hash,collection_json,policy_json,expected_json,received_json,row_total,next_offset,page_count,byte_total,started_at_ms,expires_at_ms,completed_at_ms,commit_nonce,published_generation,published_at_ms,published_token_hash)
   VALUES(?,?,'inventory',?,?,NULL,NULL,?,?,?,?,?,0,?,?,?,?,?,?,?)`).run(tenant,router,gen,tag,expected,expected,names.length,names.length,Number(names.length>0),start,start+600000,start+1000,"fixture-commit",gen,start,tag);
 };
 seed(1,["client-1","orphan-router-account"]);seed(2,["client-8"]);
 const calls=[];const prepare=(query,args=[])=>{
  assert.match(query.trim(),/^(SELECT|WITH)\b/i,"no writes in Dashboard protocol report");
  return {bind:(...values)=>prepare(query,values),first:async()=>{calls.push(query);return sql.prepare(query).get(...args)??null},all:async()=>{calls.push(query);return {results:sql.prepare(query).all(...args)}}};
 };
 const DB={prepare};return {sql,DB,env:{DB,PAYMENT_POLICY_MODE:"owner_standalone"},add,calls};
}
const actor=(staffId,role,permissions=["dashboard.view","customers.view","network.mikrotik.view"])=>({staffId,role,permissions,name:"Fixture",email:"fixture@example.invalid"});
const owner=actor(1,"super_admin",["*"]),scoped=actor(2,"admin",["*"]),other=actor(3,"staff"),legacy=actor(4,"admin",["*"]);
const f=fixture(),read=(a=owner,at=now)=>readDashboardProtocolReporting(f.env,a,at);
const startConfiguredOnly=f.calls.length;
const configuredOnly=await readDashboardProtocolReporting(f.env,owner,now,false);
assert.equal(configuredOnly.configured.status,"ready");
assert.equal(configuredOnly.pppoeMatch.reason,"exact_inventory_not_requested");
assert.equal(configuredOnly.allProtocolMatch.reason,"exact_inventory_not_requested");
assert.ok(!f.calls.slice(startConfiguredOnly).some(sql=>/mikrotik_(?:agent_sync_batches|agent_sync_pages|sync_snapshots|router_objects)/i.test(sql)),"configured-only never reads complete inventory data");

let r=await read();assert.deepEqual(r.configured,{status:"ready",total:6,pppoe:3,staticIp:1,other:1,unknown:1});
assert.deepEqual(r.pppoeMatch,{status:"ready",total:3,matched:2,missing:1,asOf:"2026-12-29T00:04:00.000Z"},JSON.stringify(r));assert.deepEqual(r.allProtocolMatch,{status:"unavailable",reason:"unsupported_protocol_inventory"});
assert.ok(!JSON.stringify(r).includes("client-"));assert.ok(!JSON.stringify(r).includes("fixture-hash"));assert.ok(!JSON.stringify(r).includes("fixture-profile"));
const scopeResult=await read(scoped);assert.deepEqual(scopeResult.configured,{status:"ready",total:5,pppoe:2,staticIp:1,other:1,unknown:1});assert.equal(scopeResult.pppoeMatch.matched,1);assert.equal(scopeResult.pppoeMatch.missing,1);
assert.equal((await read(other)).pppoeMatch.matched,1);assert.deepEqual((await read(legacy)).configured,{status:"ready",total:0,pppoe:0,staticIp:0,other:0,unknown:0});assert.equal((await read(legacy)).pppoeMatch.reason,"no_pppoe_accounts");
assert.equal((await read(actor(2,"admin",["dashboard.view","customers.view"]))).pppoeMatch,null);
assert.deepEqual(await read(actor(2,"admin",["dashboard.view","network.mikrotik.view"])),{configured:null,pppoeMatch:null,allProtocolMatch:null});
console.log("PASS configured scope/archived/Left/current protocol counts; exact fresh complete PPPoE-only matches, known missing despite desired ON and online claims; generic Static/Other match unavailable");

f.sql.exec("INSERT INTO scope_hardware_permissions VALUES('pop:21','[\"mikrotik.view\"]')");assert.equal((await read(scoped)).pppoeMatch.reason,"router_access_unavailable");f.sql.exec("DELETE FROM scope_hardware_permissions");
f.sql.exec("INSERT INTO network_workspace_visibility VALUES('owner_standalone','admin','[\"tab.unmapped\"]')");assert.equal((await read(scoped)).pppoeMatch,null);f.sql.exec("DELETE FROM network_workspace_visibility");
f.sql.exec("INSERT INTO settings VALUES('enterprise.owner_standalone.mikrotik_workspace','off')");assert.equal((await read()).pppoeMatch,null);assert.equal((await read()).configured.status,"ready");f.sql.exec("DELETE FROM settings");
assert.equal((await read(owner,new Date(start+301000))).pppoeMatch.reason,"fresh_complete_inventory_required");
f.sql.exec("UPDATE mikrotik_sync_snapshots SET transport='api' WHERE router_id=2");assert.equal((await read()).pppoeMatch.reason,"fresh_complete_inventory_required");assert.equal((await read(scoped)).pppoeMatch.status,"ready");f.sql.exec("UPDATE mikrotik_sync_snapshots SET transport='outbound_agent' WHERE router_id=2");
f.sql.exec("UPDATE mikrotik_agent_sync_batches SET completed_at_ms=NULL WHERE router_id=2");assert.equal((await read()).pppoeMatch.reason,"fresh_complete_inventory_required");f.sql.prepare("UPDATE mikrotik_agent_sync_batches SET completed_at_ms=? WHERE router_id=2").run(start+1000);
f.sql.exec("UPDATE mikrotik_sync_objects SET generation='old' WHERE router_id=2");assert.equal((await read()).pppoeMatch.reason,"fresh_complete_inventory_required");f.sql.exec("UPDATE mikrotik_sync_objects SET generation='fixture-gen-2' WHERE router_id=2");
f.sql.exec("UPDATE mikrotik_agent_sync_pages SET row_count=2 WHERE router_id=2");assert.equal((await read()).pppoeMatch.reason,"fresh_complete_inventory_required");f.sql.exec("UPDATE mikrotik_agent_sync_pages SET row_count=1 WHERE router_id=2");
f.sql.exec("INSERT INTO settings VALUES('network.mikrotik.collection.inventory.2','{}')");assert.equal((await read()).pppoeMatch.reason,"fresh_complete_inventory_required");f.sql.exec("DELETE FROM settings");
f.sql.exec("UPDATE mikrotik_router_agent_tokens SET is_active=0 WHERE router_id=2");assert.equal((await read()).pppoeMatch.reason,"fresh_complete_inventory_required");f.sql.exec("UPDATE mikrotik_router_agent_tokens SET is_active=1 WHERE router_id=2");
f.sql.exec("UPDATE erp_mikrotik_routers SET connection_config_at='2026-12-29 00:05:00' WHERE id=2");assert.equal((await read()).pppoeMatch.reason,"fresh_complete_inventory_required");f.sql.exec("UPDATE erp_mikrotik_routers SET connection_config_at='2026-12-29 00:00:00' WHERE id=2");
f.sql.exec("INSERT INTO mikrotik_sync_policy VALUES('owner_standalone',2,'{}')");assert.equal((await read()).pppoeMatch.reason,"fresh_complete_inventory_required");f.sql.exec("DELETE FROM mikrotik_sync_policy");
f.sql.exec("INSERT INTO router_maintenance_policies VALUES('owner_standalone',2,1)");assert.equal((await read()).pppoeMatch.reason,"fresh_complete_inventory_required");f.sql.exec("DELETE FROM router_maintenance_policies");
f.sql.exec("INSERT INTO mikrotik_managed_routers VALUES('other-tenant',2)");assert.equal((await read()).pppoeMatch.reason,"customer_mapping_unverified");f.sql.exec("DELETE FROM mikrotik_managed_routers");
f.sql.exec("UPDATE mikrotik_agent_sync_batches SET row_total=50000,next_offset=50000 WHERE router_id=1");assert.equal((await read()).pppoeMatch.reason,"coverage_limit");f.sql.exec("UPDATE mikrotik_agent_sync_batches SET row_total=2,next_offset=2 WHERE router_id=1");
console.log("PASS hardware grants/role visibility/OFF, freshness, direct/partial/old generation, revoked token, changed router/policy, maintenance, foreign identity, bounded coverage all fail closed");

f.sql.exec("UPDATE customers SET username='CLIENT-1' WHERE id=1");assert.equal((await read()).pppoeMatch.reason,"ambiguous_membership");f.sql.exec("UPDATE customers SET username='client-1' WHERE id=1");
f.add(9,{username:"CLIENT-1"});assert.equal((await read()).pppoeMatch.reason,"ambiguous_membership");f.sql.exec("DELETE FROM customers WHERE id=9");
f.sql.exec("UPDATE customers SET updated_at='2026-12-29 00:04:05' WHERE id=1");assert.equal((await read()).pppoeMatch.reason,"customer_mapping_unverified");f.sql.prepare("UPDATE customers SET updated_at=? WHERE id=1").run(date);
f.sql.exec("INSERT INTO customer_network_devices VALUES(1,2,'active')");assert.equal((await read()).pppoeMatch.reason,"customer_mapping_unverified");f.sql.exec("DELETE FROM customer_network_devices");
f.sql.exec("UPDATE customers SET mikrotik_router_id=NULL,package_id=NULL WHERE id=1");assert.equal((await read()).pppoeMatch.reason,"customer_mapping_unverified");f.sql.exec("UPDATE customers SET mikrotik_router_id=1,package_id=1 WHERE id=1");
f.sql.exec("DELETE FROM customers WHERE id IN (3,4,5)");r=await read();assert.deepEqual(r.allProtocolMatch,r.pppoeMatch);assert.equal(r.allProtocolMatch.status,"ready");
f.sql.exec("DROP TABLE mikrotik_sync_snapshots");r=await read();assert.equal(r.configured.status,"ready");assert.equal(r.pppoeMatch.reason,"schema_unavailable");
f.sql.exec("UPDATE reseller_wallet_installation SET tenant_id='wrong'");assert.deepEqual(await read(),{configured:null,pppoeMatch:null,allProtocolMatch:null});
console.log("PASS exact case/duplicate/mapping/current customer identity fences, all-protocol match only pure PPPoE, unavailable schema not zero, installation mismatch hidden");

const isolated=fixture("tenant-a"),registrySql=new DatabaseSync(":memory:");registrySql.exec(readFileSync("apps/control-plane/schema.sql","utf8"));
registrySql.exec("INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES('tenant-a','Fixture A','active'),('tenant-b','Fixture B','active'); INSERT INTO saas_licenses(tenant_id,term,starts_at_ms) VALUES('tenant-a','lifetime',0),('tenant-b','lifetime',0)");
const registryPrepare=(query,args=[])=>({bind:(...values)=>registryPrepare(query,values),all:async()=>({results:registrySql.prepare(query).all(...args)}),first:async()=>registrySql.prepare(query).get(...args)??null});
const managed={DB:isolated.DB,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"tenant-a",PAYMENT_POLICY_DB:{prepare:registryPrepare}};
assert.deepEqual(await readDashboardProtocolReporting(managed,owner,now),{configured:null,pppoeMatch:null,allProtocolMatch:null});
for(const module of ["dashboard","clients","mikrotik"])registrySql.prepare("INSERT INTO saas_module_grants(tenant_id,module_key,enabled) VALUES(?,?,1)").run("tenant-a",module);
const managedResult=await readDashboardProtocolReporting(managed,owner,now);assert.equal(managedResult.configured.status,"ready",JSON.stringify(managedResult));assert.equal(managedResult.pppoeMatch.status,"ready");
registrySql.exec("UPDATE saas_module_grants SET enabled=0 WHERE tenant_id='tenant-a' AND module_key='mikrotik'");assert.equal((await readDashboardProtocolReporting(managed,owner,now)).pppoeMatch,null);
assert.deepEqual(await readDashboardProtocolReporting({...managed,PAYMENT_POLICY_TENANT_ID:"tenant-b"},owner,now),{configured:null,pppoeMatch:null,allProtocolMatch:null});
console.log("PASS exact managed installation and module grants, OFF MikroTik and foreign identity hidden");
