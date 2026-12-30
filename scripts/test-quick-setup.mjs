import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {webcrypto} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

function load(path,imports={}){
 const exports={};
 const js=ts.transpileModule(readFileSync(new URL("../"+path,import.meta.url),"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
 runInNewContext(js,{exports,module:{exports},Date,URL,Response,Request,Headers,FormData,File,crypto:webcrypto,JSON,Math,structuredClone,require:name=>{if(!Object.hasOwn(imports,name))throw Error("Unexpected import: "+name);return imports[name];}},{filename:path,timeout:5000});
 return exports;
}
function fixtureDb(sql){
 const statement=(query,args=[])=>({
  bind:(...args)=>statement(query,args),first:async()=>sql.prepare(query).get(...args)||null,
  all:async()=>({results:sql.prepare(query).all(...args),success:true}),
  run:async()=>({meta:{changes:sql.prepare(query).run(...args).changes},success:true}),
  sync:()=>({meta:{changes:sql.prepare(query).run(...args).changes},success:true})
 });
 return {prepare:query=>statement(query),batch:async statements=>{
  sql.exec("BEGIN");try{const results=statements.map(s=>s.sync());sql.exec("COMMIT");return results;}catch(e){sql.exec("ROLLBACK");throw e;}
 }};
}
const tenant="fixture-a",sql=new DatabaseSync(":memory:"),control=new DatabaseSync(":memory:");
sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
CREATE TABLE tenant_installation_state(tenant_id TEXT PRIMARY KEY,completed_at_ms INTEGER);
INSERT INTO tenant_installation_state VALUES('fixture-a',1);
CREATE TABLE enterprise_staff_scopes(staff_id,branch_id,pop_id);
CREATE TABLE staff_branch_scopes(staff_id);
CREATE TABLE staff_direct_pop_scopes(staff_id);
CREATE TABLE erp_ui_assets(asset_id TEXT PRIMARY KEY,purpose TEXT);
CREATE TABLE customers(id INTEGER PRIMARY KEY);
CREATE TABLE invoices(id INTEGER PRIMARY KEY);
CREATE TABLE payments(id INTEGER PRIMARY KEY);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER,last_test_status TEXT,last_test_at TEXT);
CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER,speed_mbps INTEGER,price REAL,duration_days INTEGER);
CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);`);
control.exec(`CREATE TABLE saas_tenants(tenant_id TEXT PRIMARY KEY,state TEXT);
INSERT INTO saas_tenants VALUES('fixture-a','active');
CREATE TABLE saas_licenses(tenant_id TEXT,starts_at_ms INTEGER,expires_at_ms INTEGER);
INSERT INTO saas_licenses VALUES('fixture-a',0,NULL);
CREATE TABLE saas_enterprise_controls(tenant_id TEXT,control_key TEXT,policy TEXT);
INSERT INTO saas_enterprise_controls VALUES('fixture-a','feature.quick_setup_wizard','default_off'),('fixture-a','feature.tenant_ui_studio','default_on'),('fixture-a','feature.mikrotik_workspace','default_on');`);
const env={DB:fixtureDb(sql),PAYMENT_POLICY_DB:fixtureDb(control),PAYMENT_POLICY_TENANT_ID:tenant,PAYMENT_POLICY_MODE:"central_managed",BRAND_ASSETS:{}};
let actor={staffId:7,role:"super_admin",permissions:["*"]},deniedPaths=new Set(),deniedPermissions=new Set(),sms=true;
const auth={getStaffSession:async()=>actor,hasPermission:(s,p)=>s.permissions.includes("*")||s.permissions.includes(p),isSameOrigin:r=>r.headers.get("Origin")===new URL(r.url).origin};
const policy=load("app/lib/payment-tenant-policy.server.ts"),identity=load("app/lib/installation-identity.server.ts",{"./payment-tenant-policy.server":policy});
const controlFeatures=load("app/lib/enterprise-controls.server.ts",{"../config/enterprise-features.json":JSON.parse(readFileSync(new URL("../app/config/enterprise-features.json",import.meta.url),"utf8")),"./installation-identity.server":identity,"./payment-tenant-policy.server":policy});
const tenantSettings=load("app/lib/master-settings-access.server.ts",{"./payment-tenant-policy.server":policy,"./enterprise-controls.server":controlFeatures,"./master-settings-groups":{}});
let brand={revision:0,config:{branding:{companyName:"Fixture Company",helpline:"",address:"",logoMode:"hidden",logoAsset:null},navigation:{preserved:true},theme:{preserved:true}}},publications=[],uploads=[];
const settings={published:async()=>structuredClone(brand),persist:async(e,r)=>{
 const b=await r.json();
 assert.equal(b.op,"publish");assert.equal(b.base,brand.revision||null);assert.equal(b.version,0);
 assert.deepEqual(b.config.navigation,brand.config.navigation);assert.deepEqual(b.config.theme,brand.config.theme);
 publications.push(b);brand={revision:brand.revision+1,config:b.config};
}};
const shared=load("app/lib/quick-setup.ts");
const wizard=load("app/lib/quick-setup.server.ts",{"./auth.server":auth,"./installation-identity.server":identity,"./master-settings-access.server":tenantSettings,"./enterprise-controls.server":controlFeatures,"./cascade.server":{cascade:async()=>({pathLevel:p=>deniedPaths.has(p)?0:3,permission:p=>!deniedPermissions.has(p)})},"./ui-settings.server":settings,"./payment-settings-access.server":{settingsTabAccess:async()=>({payments:true,mfs:true})},"./sms":{isSmsModuleEnabled:async()=>sms}});
const route=load("app/routes/settings.quick-setup.tsx",{"react-router":{data:(value,init)=>({value,headers:init.headers}),redirect:(to,status)=>new Response(null,{status,headers:{Location:to}})},"../lib/auth.server":auth,"../lib/quick-setup.server":wizard,"../lib/ui-settings.server":settings,"../lib/brand-image.server":{saveBrandImage:async(e,file,purpose,id)=>{assert.equal(purpose,"logo");assert.equal(id,7);uploads.push(file.size);sql.prepare("INSERT INTO erp_ui_assets VALUES(?,?)").run("fixture-logo","logo");return "fixture-logo";}},"../lib/ui-contract":{validateUi:()=>{}},"../lib/quick-setup":shared,"../components/QuickSetupWizard":{default:()=>null}});
const origin="https://fixture.invalid",url=origin+"/settings/quick-setup",context={cloudflare:{env}};
function args(form,originHeader=origin){return {context,request:new Request(url,form?{method:"POST",headers:{Origin:originHeader},body:form}:{})};}
const fields=(values)=>{const f=new FormData();for(const [k,v] of Object.entries(values))f.set(k,v);return f;};
const fail=async(fn,status)=>assert.rejects(fn,e=>e instanceof Response&&e.status===status);
const enable=mode=>control.prepare("UPDATE saas_enterprise_controls SET policy=? WHERE control_key='feature.quick_setup_wizard'").run(mode);
assert.equal(await wizard.quickSetupVisible(env,actor),false);
assert.equal(await wizard.quickSetupPrompt(env,actor),false);
await fail(()=>route.loader(args()),404);await fail(()=>route.action(args(fields({intent:"later",expected:""}))),404);
enable("default_on");actor=null;await fail(()=>route.loader(args()),401);actor={staffId:7,role:"staff",permissions:["*"]};await fail(()=>route.loader(args()),404);
actor={staffId:7,role:"super_admin",permissions:["*"]};
await fail(()=>route.action(args(fields({intent:"later",expected:""}),"https://different.invalid")),403);
sql.exec("INSERT INTO staff_direct_pop_scopes VALUES(7)");await fail(()=>route.loader(args()),404);sql.exec("DELETE FROM staff_direct_pop_scopes");
enable("locked");await fail(()=>route.loader(args()),404);enable("default_on");
sql.exec("INSERT INTO settings VALUES('enterprise.fixture-a.quick_setup_wizard','off')");await fail(()=>route.loader(args()),404);sql.exec("DELETE FROM settings");
env.PAYMENT_POLICY_TENANT_ID="fixture-b";await fail(()=>route.loader(args()),404);env.PAYMENT_POLICY_TENANT_ID=tenant;
assert.equal(await wizard.quickSetupPrompt(env,actor),true);
assert.equal(await wizard.quickSetupOperation(env,actor,"router"),true);
assert.equal(await wizard.quickSetupOperation(env,actor,"package"),true);
deniedPaths.add("/modules/mikrotik");deniedPaths.add("/configuration/package");
assert.equal(await wizard.quickSetupOperation(env,actor,"router"),false);
assert.equal(await wizard.quickSetupOperation(env,actor,"package"),false);
deniedPaths.clear();
deniedPermissions.add("network.mikrotik.manage");
assert.equal(await wizard.quickSetupOperation(env,actor,"router"),false);
deniedPermissions.clear();
sql.exec("INSERT INTO customers DEFAULT VALUES");assert.equal(await wizard.quickSetupPrompt(env,actor),false);sql.exec("DELETE FROM customers");
const first=await route.loader(args());assert.equal(first.value.step,1);assert.equal(first.headers["Cache-Control"],"private, no-store");assert.equal(first.value.brand.companyName,"Fixture Company");
await fail(()=>route.action(args(fields({intent:"finish",expected:""}))),409);
const brandFields=fields({intent:"save-brand",revision:"0",companyName:"Fixture Updated",helpline:"Synthetic support",address:"Fixture address"});
brandFields.set("logo",new File([new Uint8Array(20)],"fixture.png",{type:"image/png"}));
deniedPermissions.add("ui.brand.assets");await fail(()=>route.action(args(brandFields)),403);deniedPermissions.clear();
assert.equal(uploads.length,0);assert.equal(publications.length,0);
assert.equal((await route.action(args(brandFields))).headers.get("Location"),"/settings/quick-setup?step=2");
assert.equal(publications.length,1);assert.equal(uploads.length,1);
await fail(()=>route.action(args(brandFields)),409);assert.equal(publications.length,1);
assert.equal((await route.loader(args())).value.step,2);
sql.exec("INSERT INTO erp_mikrotik_routers VALUES(1,1,'connected','fixture');INSERT INTO mikrotik_managed_routers VALUES(1,'fixture-b')");
assert.equal((await route.loader(args())).value.ready.router,false);
sql.exec("DELETE FROM mikrotik_managed_routers;UPDATE erp_mikrotik_routers SET last_test_status='failed'");
assert.equal((await route.loader(args())).value.ready.router,false);
sql.exec("UPDATE erp_mikrotik_routers SET last_test_status='connected'");
assert.equal((await route.loader(args())).value.step,3);
sql.exec("INSERT INTO packages VALUES(1,'Fixture package',1,20,100,30)");
assert.equal((await route.loader(args())).value.step,4);
deniedPaths.add("/modules/mikrotik");deniedPaths.add("/settings/payments");sms=false;
const hidden=(await route.loader(args())).value;assert.equal(hidden.routerAllowed,false);assert.equal(hidden.routerPresent,false);assert.equal(hidden.ready.router,false);assert.equal(hidden.paymentAllowed,false);assert.equal(hidden.relayAllowed,false);
deniedPaths.clear();sms=true;
const later=await route.action(args(fields({intent:"later",expected:"",tenant_id:"fixture-b"})));
assert.equal(later.headers.get("Location"),"/");assert.equal(await wizard.quickSetupPrompt(env,actor),false);
assert.equal(sql.prepare("SELECT value FROM settings WHERE key='quick_setup.fixture-a.state'").get().value,"later");
assert.equal(sql.prepare("SELECT value FROM settings WHERE key='quick_setup.fixture-b.state'").get(),undefined);
await fail(()=>route.action(args(fields({intent:"finish",expected:""}))),409);
const finished=await route.action(args(fields({intent:"skip-integrations",expected:"later"})));assert.equal(finished.status,303);
assert.equal((await route.loader(args())).value.state,"complete_deferred");assert.equal(await wizard.quickSetupPrompt(env,actor),false);
assert.equal(sql.prepare("SELECT count(*) AS n FROM erp_audit_logs").get().n,2);
assert.equal(sql.prepare("SELECT count(*) AS n FROM erp_audit_logs WHERE entity_id<>'fixture-a'").get().n,0);
assert.equal(sql.prepare("SELECT count(*) AS n FROM customers").get().n,0);
console.log("PASS quick setup: managed tenant, OFF/locked/scope/CSRF gates, first empty dashboard, native branding revision, verified router, package, stale progress, optional skip, no cross-tenant writes");

const worker=readFileSync(new URL("../workers/app.ts",import.meta.url),"utf8");
const native=worker.slice(worker.indexOf('if(op!=="save-test")return'),worker.indexOf("async function handleNetworkDevices"));
assert.ok(native.indexOf('if(quickSetup&&existingRouter)')>0);
assert.ok(native.indexOf('if(quickSetup&&existingRouter)')<native.indexOf('const result=await testRouterApi'));
assert.ok(native.indexOf('m.quickSetupOperation')<native.indexOf('const result=await testRouterApi'));
console.log("PASS guarded wizard-only router requests before native connector execution");
