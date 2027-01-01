// Real configuration actions, saved customer option queries and installed SQL on two isolated SQLite databases.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
const read=p=>readFileSync(p,"utf8");
function compile(p,deps={}){
 const {outputText}=ts.transpileModule(read(p),{fileName:p,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
 const exports={};Function("require","exports",outputText)(name=>deps[name]||{},exports);return exports;
}
const options=compile("app/lib/configuration-options.ts");
const identity=compile("app/lib/installation-identity.server.ts",{"./payment-tenant-policy.server":{paymentPortalTenant:e=>e.tenant}});
const events=compile("src/core/eventBus.ts");
const cache=compile("src/core/cacheLayer.ts",{"./eventBus":events,"../../app/lib/installation-identity.server":identity});
let vasOn=true;
const route=compile("app/routes/configuration.$type.tsx",{
 "../lib/billing-discount":compile("app/lib/billing-discount.ts"),
 "../../src/core/cacheLayer":cache,
 "../lib/configuration-options":options,"../lib/installation-identity.server":identity,
 "../lib/auth.server":{getStaffSession:async e=>e.actor,hasPermission:(a,k)=>a?.permissions.includes(k),isSameOrigin:r=>r.headers.get("Origin")===new URL(r.url).origin},
 "../lib/package-schema.server":{ensurePackageSchema:async()=>{}},
 "../lib/package-network.server":{headquarters:async()=>true,networkPolicy:async()=>null},
 "../lib/ui-fields.server":{captureFields:async()=>[],fieldInput:()=>({}),fieldWrites:()=>[]},
 "../lib/module-access.server":{moduleAccess:async()=>({has:key=>key!=="vas"||vasOn})}
});
const migration=read("migrations/2026-12-06-unified-configuration.sql")+read("migrations/2026-12-22-worker-reliability.sql");
function fixture(tenant){
 const cx=new DatabaseSync(":memory:");cx.exec("PRAGMA foreign_keys=ON;"+read("migrations/0002_config_options.sql"));
 cx.exec(`ALTER TABLE config_options ADD COLUMN operational_id INTEGER;
 CREATE TABLE tenant_installation_state(tenant_id TEXT);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,client_type TEXT,connection_type TEXT,protocol_type TEXT,billing_status TEXT,district TEXT,upazila TEXT,box_id INTEGER,zone TEXT,package_id INTEGER);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,speed_mbps INTEGER,price REAL,duration_days INTEGER,description TEXT,is_active INTEGER,mikrotik_router_id INTEGER,mikrotik_profile_name TEXT,client_form_mode TEXT);
 CREATE TABLE zones(id INTEGER PRIMARY KEY,name TEXT,description TEXT,status TEXT);
 CREATE TABLE customer_locations(zone TEXT);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,package_id INTEGER);CREATE TABLE customer_requests(id INTEGER PRIMARY KEY,requested_package_id INTEGER,zone_id INTEGER,subzone_id INTEGER);
 CREATE TABLE payments(id INTEGER,customer_id INTEGER,invoice_id INTEGER);CREATE TABLE customer_network_devices(customer_id INTEGER);
 `+read("migrations/0059_configuration_package_vas.sql")+read("migrations/0152_protect_client_billing_history.sql")+migration);
 cx.prepare("INSERT INTO tenant_installation_state VALUES(?)").run(tenant);
 function statement(sql,args=[]){return {bind:(...xs)=>statement(sql,xs),first:async()=>cx.prepare(sql).get(...args),all:async()=>({results:cx.prepare(sql).all(...args)}),run:async()=>{const r=cx.prepare(sql).run(...args);return {success:true,meta:{changes:r.changes,last_row_id:r.lastInsertRowid}}}}}
 const DB={prepare:statement,batch:async xs=>{cx.exec("BEGIN");try{const rs=[];for(const x of xs)rs.push(await x.run());cx.exec("COMMIT");return rs}catch(e){cx.exec("ROLLBACK");throw e}}};
 const env={tenant,DB,PAYMENT_POLICY_MODE:"central_managed",actor:{staffId:1,permissions:["roles.manage"]}};
 return {cx,env};
}
const a=fixture("alpha"),b=fixture("beta");
async function submit(type,values,env=a.env){
 const f=new FormData();for(const [k,v] of Object.entries(values))f.set(k,String(v));
 const req=new Request("https://fixture.invalid/configuration/"+type,{method:"POST",headers:{Origin:"https://fixture.invalid"},body:f});
 try{return await route.action({params:{type},request:req,context:{cloudflare:{env}}})}catch(e){if(e instanceof Response)return e;throw e}
}
const list=db=>db.prepare(options.billingChoicesSql).all();
assert.deepEqual(list(a.cx).map(s=>s.value).sort(),["active","free","inactive","left","pending","personal"]);
let r=await submit("billing-status",{name:"On hold",code:"on-hold",description:"Hold / অপেক্ষা"});assert.ok(r.ok);
assert.equal(list(b.cx).length,6);
const id=a.cx.prepare("SELECT id FROM config_options WHERE code='on-hold'").get().id;
a.cx.exec("INSERT INTO customers(id,billing_status) VALUES(1,'on-hold')");
assert.ok((await submit("billing-status",{intent:"update",id,code:"forged",name:"Review",description:"পর্যালোচনা"})).ok);
assert.equal(list(a.cx).find(x=>x.value==="on-hold").label,"Review");
assert.equal((await submit("billing-status",{intent:"delete",id})).status,409);
assert.ok((await submit("billing-status",{intent:"toggle",id,previous:"active"})).ok);
assert.equal((await submit("billing-status",{intent:"toggle",id,previous:"active"})).status,409);
assert.equal(list(a.cx).length,6);assert.equal(a.cx.prepare("SELECT billing_status FROM customers").get().billing_status,"on-hold");
assert.equal((await submit("district",{name:"foreign"},{...a.env,tenant:"beta"})).status,403);
assert.equal((await submit("district",{name:"unauthorized"},{...a.env,actor:{permissions:[]}})).status,403);
a.cx.exec("UPDATE customers SET billing_status='pending' WHERE id=1");assert.ok((await submit("billing-status",{intent:"delete",id})).ok);
a.cx.exec("DELETE FROM config_options WHERE code='personal'");a.cx.exec(migration);assert.equal(list(a.cx).length,5);
for(const category of ["connection-type","protocol-type"]){
 const id=a.cx.prepare("SELECT id FROM config_options WHERE category=? LIMIT 1").get(category).id;
 assert.ok((await submit(category,{intent:"toggle",id,previous:"active"})).ok);
}
const pack={name:"Fixture plan",speed_mbps:20,price:"523.15",duration_days:30,status:"active",bandwidth_allocation_mb:1024,vat_percent:"7.5",assignment_mode:"automatic",display_on_profile:1,description:"Test"};
r=await submit("package",pack);assert.ok(r.ok,await r.clone().text());const pid=(await r.json()).packageId;
assert.deepEqual({...a.cx.prepare("SELECT vat_percent,assignment_mode FROM package_configuration_details WHERE package_id=?").get(pid)},{vat_percent:7.5,assignment_mode:"automatic"});
r=await submit("package",{...pack,intent:"update",id:pid,vat_percent:"5",display_on_profile:0});assert.ok(r.ok,await r.clone().text());
assert.equal(a.cx.prepare("SELECT display_on_profile FROM packages WHERE id=?").get(pid).display_on_profile,0);
assert.equal((await submit("package",{...pack,intent:"update",id:pid,vat_percent:"101"})).status,400);
assert.equal(a.cx.prepare("SELECT vat_percent FROM package_configuration_details WHERE package_id=?").get(pid).vat_percent,5);
// OTT & VAS off: the form has no VAS fields, a direct POST is refused and saved links survive a package edit.
{
 const {assignment_mode,...plain}=pack,links=()=>a.cx.prepare("SELECT vas_service_id,assignment_mode FROM package_vas_services WHERE package_id=?").all(pid).map(row=>({...row}));
 a.cx.exec("INSERT INTO vas_services(id,name,price,billing_cycle,is_active) VALUES(9,'Fixture OTT',100,'monthly',1)");
 assert.ok((await submit("package",{...pack,intent:"update",id:pid,vas_service_ids:9})).ok);
 const linked=[{vas_service_id:9,assignment_mode:"automatic"}];assert.deepEqual(links(),linked);
 vasOn=false;
 for(const forged of [{vas_service_ids:9},{assignment_mode}])assert.equal((await submit("package",{...plain,...forged,intent:"update",id:pid})).status,403);
 r=await submit("package",{...plain,intent:"update",id:pid,price:"600"});assert.ok(r.ok,await r.clone().text());
 assert.equal(a.cx.prepare("SELECT price FROM packages WHERE id=?").get(pid).price,600);assert.deepEqual(links(),linked);
 assert.equal(a.cx.prepare("SELECT assignment_mode FROM package_configuration_details WHERE package_id=?").get(pid).assignment_mode,"automatic");
 vasOn=true;assert.ok((await submit("package",{...pack,intent:"update",id:pid})).ok);assert.deepEqual(links(),[]);
}

const actor={staffId:1,role:"admin",permissions:["billing.vat.manage"]};
const auth={hasPermission:(a,k)=>a.permissions.includes(k)};
const admin=compile("app/lib/master-settings-access.server.ts",{"./payment-tenant-policy.server":{paymentPortalTenant:e=>e.tenant}});
const vat=compile("app/lib/billing-vat.server.ts",{
 "./billing-discount":compile("app/lib/billing-discount.ts"),"./auth.server":auth,
 "./installation-identity.server":identity,"./master-settings-access.server":admin,
 "./customer-release-fields":compile("app/lib/customer-release-fields.ts")
});
for(const f of [a,b]){
 f.cx.exec("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);CREATE TABLE staff_branch_scopes(staff_id INTEGER);CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER);CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);CREATE TABLE tenant_localization_settings(tenant_id TEXT,tax_enabled INTEGER,tax_rate_bps INTEGER,tax_inclusive INTEGER);CREATE TRIGGER invoice_vat_policy_snapshot AFTER INSERT ON invoices BEGIN SELECT 1;END;");
}
const save=(f,rate,mode,previous="",who=actor)=>{
 const form=new FormData();for(const [key,value] of Object.entries({vat_rate:rate,vat_mode:mode,vat_previous:previous}))form.set(key,value);
 return vat.saveVatPreset(f.env,who,form);
};
assert.equal((await vat.readVatPreset(a.env)).preset,null);
b.cx.prepare("INSERT INTO tenant_localization_settings VALUES('beta',1,750,1)").run();
assert.equal((await vat.readVatPreset(b.env)).preset.rate,7.5);
await assert.rejects(()=>save(a,"5","excluded","",{...actor,permissions:[]}),e=>e.status===403);
await save(a,"5","excluded");
const preset=await vat.readVatPreset(a.env);assert.equal(preset.preset.rate,5);assert.equal(preset.preset.mode,"excluded");
await assert.rejects(()=>save(a,"6","included"),e=>e.status===409);
assert.equal((await vat.readVatPreset(a.env)).preset.rate,5);
assert.equal((await vat.readVatPreset(b.env)).preset.rate,7.5);
assert.equal(a.cx.prepare("SELECT count(*) n FROM erp_audit_logs").get().n,1);
a.cx.prepare("INSERT INTO enterprise_staff_scopes VALUES(1)").run();
await assert.rejects(()=>save(a,"6","included",preset.stored),e=>e.status===403);
await assert.rejects(()=>vat.readVatPreset({...a.env,tenant:"beta"}),e=>e.status===403);
console.log("PASS VAT tenant preset, existing configured rate, stale CAS, authorized audit, scoped staff and wrong-tenant denial.");
a.cx.close();b.cx.close();console.log("PASS configuration CRUD, in-use guard, bilingual details, two tenant databases, inactive choices, migration replay and package metadata.");

// Native package list and explicit settings use the same protected loader.
// The list must not query merchant/tariff administration or widen scoped inventory.
let administrationReads=0,inventoryReads=0,administrationSaves=0;
const policy={mode:"selectable",protocols:["pppoe"],fields:[]};
const listRoute=compile("app/routes/configuration.$type.tsx",{
 "../lib/auth.server":{getStaffSession:async e=>e.actor,hasPermission:(actor,key)=>actor.permissions.includes(key),isSameOrigin:r=>r.headers.get("Origin")===new URL(r.url).origin},
 "../lib/installation-identity.server":{installationTenant:async()=>{}},
 "../lib/billing-discount":{vatSchemaReady:async()=>false},
 "../lib/package-schema.server":{ensurePackageSchema:async()=>{}},
 "../lib/configuration-options":{choicesSql:"SELECT fixture_choices",configuredProtocols:(p)=>p},
 "../lib/package-network.server":{headquarters:async(_db,actor)=>actor.role==="admin",networkPolicy:async()=>policy,networkInventory:async()=>{inventoryReads++;return {packages:[{id:2}],routers:[],profiles:[]}}},
 "../lib/package-tariff.server":{packageAdministration:async()=>{administrationReads++;return {policy,tariffsReady:true,rates:[],branches:[],pops:[],merchants:[]}},savePackageAdministration:async(_db,actor)=>{if(actor.role!=="admin")throw new Response("forbidden",{status:403});administrationSaves++}},
 "../lib/ui-fields.server":{formSections:async()=>[]},
 "../lib/module-access.server":{moduleAccess:async()=>({has:key=>key!=="vas"||vasOn})}
});
const loadEnv={actor:{role:"admin",permissions:["roles.manage"]},DB:{prepare(sql){return {all:async()=>({results:sql.includes("SELECT p.id AS operational_id")?[{operational_id:1},{operational_id:2}]:[]})}}}};
const loadView=(query="",env=loadEnv)=>listRoute.loader({context:{cloudflare:{env}},params:{type:"package"},request:new Request("https://fixture.invalid/configuration/package"+query)});
let view=await loadView();
assert.equal(view.administration,null);assert.equal(view.canManageAdministration,true);assert.equal(view.items.length,2);assert.equal(administrationReads,0);assert.equal(inventoryReads,0);
assert.deepEqual(view.vasServices,[]);vasOn=false;assert.equal((await loadView()).vasServices,null,"OTT & VAS off leaves the VAS section out");vasOn=true;
view=await loadView("?view=administration&workspace=master");assert.equal(view.administrationView,true);assert.ok(view.administration);assert.equal(administrationReads,1);
const scoped={...loadEnv,actor:{role:"staff",permissions:["roles.manage"]}};
view=await loadView("",scoped);assert.equal(view.administration,null);assert.equal(view.canManageAdministration,false);assert.deepEqual(view.items.map(x=>x.operational_id),[2]);assert.equal(inventoryReads,1);
await assert.rejects(()=>loadView("?view=administration&workspace=master",scoped),e=>e.status===403);assert.equal(administrationReads,1);
await assert.rejects(()=>loadView("",{...loadEnv,actor:null}),e=>e.status===401);
async function saveSetting(env,query,origin="https://fixture.invalid"){
 const payload=new FormData();payload.set("intent","network-policy");
 return listRoute.action({context:{cloudflare:{env}},params:{type:"package"},request:new Request("https://fixture.invalid/configuration/package"+query,{method:"POST",headers:{Origin:origin},body:payload})});
}
let redirect=await saveSetting(loadEnv,"?view=administration&workspace=master");assert.equal(redirect.status,303);assert.equal(new URL(redirect.headers.get("location")).search,"?view=administration&workspace=master");assert.equal(administrationSaves,1);
await assert.rejects(()=>saveSetting(scoped,"?view=administration&workspace=master"),e=>e.status===403);
await assert.rejects(()=>saveSetting(loadEnv,"?view=administration","https://foreign.invalid"),e=>e.status===403);assert.equal(administrationSaves,1);
console.log("PASS native package list excludes tariff/merchant metadata, authorized explicit administration preserves context, and scoped/direct/foreign-origin requests fail closed.");
