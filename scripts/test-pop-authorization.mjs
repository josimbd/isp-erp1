import assert from "node:assert/strict";
import { canAccessPopSection } from "../app/lib/pop-authorization.server.mjs";
import {hardwareRights} from "../app/lib/hardware-permissions.ts";
import {readPopMode} from "../app/lib/pop-mode.ts";

const actor = (role, permissions) => ({ staffId: 1, role, permissions });

assert.equal(canAccessPopSection(null, "list"), false, "unauthenticated request is denied");
assert.equal(canAccessPopSection(undefined, "payments"), false, "missing session is denied");
assert.equal(canAccessPopSection(actor("staff", []), "list"), false, "staff without branch permission is denied");
assert.equal(canAccessPopSection(actor("staff", ["payments.manage"]), "payments"), false,
  "finance permission alone cannot access the POP module");
assert.equal(canAccessPopSection(actor("staff", ["branches.manage"]), "list"), true,
  "branch manager can use non-financial POP sections");
assert.equal(canAccessPopSection(actor("staff", ["branches.manage"]), "funding"), false,
  "branch manager without finance permission cannot use funding");
assert.equal(canAccessPopSection(actor("staff", ["branches.manage", "payments.manage"]), "payments"), true,
  "branch and payment permissions allow payment register access");
assert.equal(canAccessPopSection(actor("staff", ["branches.manage", "billing.manage"]), "settlement"), true,
  "branch and billing permissions allow finance access");
assert.equal(canAccessPopSection(actor("admin", []), "settlement"), true, "admin can use financial sections");
assert.equal(canAccessPopSection(actor("super_admin", []), "payments"), true,
  "super admin can use financial sections");
assert.equal(canAccessPopSection(actor("staff", ["*"]), "funding"), true,
  "explicit wildcard permission is honored");

console.log("PASS: POP authentication and section permission policy");

/* Execute the actual directory aggregate and hierarchy SQL against synthetic data.
 * No production/customer data or device calls. */
import fs from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {runInNewContext} from "node:vm";
import {DatabaseSync} from "node:sqlite";
const route=fs.readFileSync(new URL("../app/routes/branches.tsx",import.meta.url),"utf8");
const directory=fs.readFileSync(new URL("../app/lib/db.ts",import.meta.url),"utf8");
const routerMatch=directory.match(/CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL = `([\s\S]*?)`;/)?.[1];
const rawAggregate=route.match(/WITH mapped AS \([\s\S]*?GROUP BY pop\.id/)?.[0];
assert.ok(routerMatch&&rawAggregate,"use the real canonical directory mapping and aggregate");
const sql=(network,scope)=>rawAggregate.replace('${CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL}',routerMatch)
 .replace(/\$\{canSeeNetwork\?`([\s\S]*?)`:"NULL"\}/g,(_,v)=>network?v:"NULL")
 .replace('${access("pop.branch_id","pop.id")}',scope);
const db=new DatabaseSync(":memory:");
db.exec(`
CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_code TEXT UNIQUE,name TEXT,
 pop_mode TEXT DEFAULT 'own',status TEXT DEFAULT 'active',address TEXT,contact_person TEXT,
 phone TEXT,zone_id INTEGER,sub_zone_id INTEGER,box_id INTEGER,created_at TEXT,
 updated_at TEXT NOT NULL DEFAULT '2026-01-01 00:00:00');
CREATE TABLE branches(id INTEGER PRIMARY KEY,name TEXT,branch_code TEXT UNIQUE,address TEXT,contact_person TEXT,phone TEXT,status TEXT DEFAULT 'active',created_by INTEGER,updated_at TEXT);
CREATE TABLE staff(id,name,email,role,is_active);
CREATE TABLE scope_hardware_permissions(scope TEXT PRIMARY KEY,grants_json TEXT NOT NULL CHECK(json_valid(grants_json) AND json_type(grants_json)='array'));
CREATE TABLE pop_tariffs(pop_id,monthly_charge);
CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
INSERT INTO branches(id,name,branch_code) VALUES(10,'North','NORTH'),(20,'South','SOUTH');
INSERT INTO scope_hardware_permissions VALUES('pop:1','[]');
INSERT INTO pop_tariffs VALUES(1,37);
CREATE TABLE packages(id,mikrotik_router_id);
CREATE TABLE customers(id,mikrotik_router_id,package_id,archived_at,status,billing_status);
CREATE TABLE erp_mikrotik_routers(id,is_active,branch_id,pop_id);
CREATE TABLE customer_network_devices(customer_id,router_id,status);
CREATE TABLE reseller_wallet_installation(singleton,tenant_id);
CREATE TABLE mikrotik_managed_routers(router_id,tenant_id);
CREATE TABLE customer_connection_state(customer_id,connection_status,last_checked_at);
CREATE TABLE customer_connection_control(customer_id,desired_state,sync_state);
CREATE TABLE enterprise_staff_scopes(staff_id,branch_id,pop_id,id);
CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
CREATE TABLE config_options(id,category,parent_id,status,name);
INSERT INTO pops(id,branch_id,pop_code,name) VALUES(1,10,'AA','Alpha'),(2,20,'BB','Beta'),(3,NULL,'CC','Gamma'),(4,10,'DD','Delta');
INSERT INTO reseller_wallet_installation VALUES(1,'synthetic');
INSERT INTO erp_mikrotik_routers VALUES(11,1,10,1),(12,1,20,2),(13,1,NULL,3),(14,1,10,1),(15,0,10,1),(16,1,99,1);
INSERT INTO mikrotik_managed_routers VALUES(14,'different-synthetic-tenant');
INSERT INTO packages VALUES(1,11);
INSERT INTO customers VALUES(1,11,NULL,NULL,'active','active'),(2,NULL,1,NULL,'active','active'),(3,11,NULL,NULL,'active','left'),(4,12,NULL,NULL,'active','active'),(5,13,NULL,NULL,'active','active'),(6,14,NULL,NULL,'active','active'),(7,15,NULL,NULL,'active','active'),(8,11,NULL,NULL,'active','active'),(9,11,NULL,'archived','active','active'),(10,16,NULL,NULL,'active','active'),(11,11,NULL,NULL,'active','active');
INSERT INTO customer_network_devices VALUES(8,12,'active');
INSERT INTO customer_connection_state VALUES(1,'online',datetime('now')),(2,'online',datetime('now','-10 minutes')),(11,'offline',datetime('now')),(4,'online',datetime('now')),(5,'online',datetime('now'));
INSERT INTO customer_connection_control VALUES(1,'on','synced'),(2,'off','pending'),(11,'off','synced');
INSERT INTO enterprise_staff_scopes(staff_id,branch_id,pop_id) VALUES(42,10,1),(43,NULL,3),(44,10,NULL);
INSERT INTO config_options(id,category,parent_id,status) VALUES(1,'zone',NULL,'active'),(2,'sub-zone',1,'active'),(3,'box',2,'active'),(4,'zone',NULL,'active'),(5,'box',2,'inactive');
`);
try{
 const staffFence="EXISTS(SELECT 1 FROM enterprise_staff_scopes mine WHERE mine.staff_id=? AND mine.branch_id IS pop.branch_id AND (mine.pop_id IS NULL OR mine.pop_id=pop.id))";
 const run=(network,staff)=>db.prepare(sql(network,staff===null?"1":staffFence)).all(...(staff===null?[]:[staff])).map(row=>({...row}));
 assert.deepEqual(run(true,42),[{id:1,clients:3,online:1,enabled:1,disabled:1}],"scoped POP counts exclude Left, archived, conflicting and foreign routers; stale and pending are not verified");
 assert.deepEqual(run(false,42),[{id:1,clients:3,online:null,enabled:null,disabled:null}],"network details withheld");
 assert.deepEqual(run(true,43),[{id:3,clients:1,online:1,enabled:0,disabled:0}],"direct POP scope works without branch");
 assert.deepEqual(run(true,44).map(x=>x.id),[1,4],"branch scope includes all its POPs and no other branch");
 assert.equal(run(true,99).length,0,"no scope is not global access");
 assert.equal(run(true,null).reduce((n,x)=>n+x.clients,0),5);
 const hierarchy=route.match(/SELECT 1 WHERE\s+\(\? IS NULL OR EXISTS\(SELECT 1 FROM config_options[\s\S]*?category='box'[\s\S]*?status='active'\)\)/)?.[0];
 assert.ok(hierarchy);
 const check=(z,s,b)=>!!db.prepare(hierarchy).get(z,z,s,s,z,b,b,s);
 assert.equal(check(1,2,3),true);
 assert.equal(check(4,2,3),false);
 assert.equal(check(1,2,5),false);
 assert.match(route,/if\(\(sub&&!zone\)\|\|\(box&&!sub\)\)/);
 assert.match(route,/if\(!headOffice\)return Response\.json\(\{error:"Head-office administrator required/);
 assert.match(route,/WHERE id=\? AND zone_id IS \? AND sub_zone_id IS \? AND box_id IS \?/);
 assert.match(route,/pop\.details\.update[\s\S]*?WHERE changes\(\)=1/);
 console.log("PASS: scoped POP counts, verified ON/OFF and presence, location hierarchy and edit guards");
 await exerciseEdit(db);
}finally{db.close();}

// Execute the route itself, including its scoped loader, validation, bindings and
// conditional audit. Inject only the imported services this synthetic path uses.
async function exerciseEdit(db){
 const workspace=fs.readFileSync(new URL("../app/components/BranchWorkspace.tsx",import.meta.url),"utf8");
 assert.match(workspace,/intent==="pop-update-details"&&<>\s*<input type="hidden" name="pop_id"[^>]+>\s*<input type="hidden" name="original_revision" value=\{record\?\.edit_revision\?\?""\}/);
 assert.equal(workspace.match(/name="original_revision"/g)?.length,1);
 const source=route.replace(/^import .*$/gm,"").split("export default function")[0]
  .replaceAll("export async function","async function");
 const {loader,action}=runInNewContext(stripTypeScriptTypes(source)+"\n;({loader,action})",{
  Response,URL,TextEncoder,crypto,CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL:routerMatch,
  getStaffSession:env=>env.session,hasPermission:(user,key)=>user.permissions.includes(key),
  isSameOrigin:req=>req.headers.get("origin")===new URL(req.url).origin,hardwareRights,readPopMode,
  // The extra form fields have their own checks in test-branch-pop-suite.mjs.
  popProfiles:async()=>null,popSetupChoices:async()=>null,popListDetails:async()=>null,profileWrites:async()=>[],newPopWrites:async()=>[]
 });
 let beforeBatch;
 const DB={
  prepare(sql){
   const stmt=db.prepare(sql);
   let args=[];
   return {
    bind(...values){args=values;return this;},
    first:()=>stmt.get(...args)??null,all:()=>({results:stmt.all(...args)}),
    run:()=>({meta:stmt.run(...args)})
   };
  },
  async batch(statements){
   const interrupt=beforeBatch;
   beforeBatch=undefined;
   await interrupt?.();
   db.exec("BEGIN");
   try{
    const results=statements.map(q=>q.run());
    db.exec("COMMIT");
    return results;
   }catch(error){db.exec("ROLLBACK");throw error;}
  }
 };
 // Editors see POP type, as 2027-01-01-staff-finance-scope.sql grants with branches.view/manage.
 const admin=actor("admin",["branches.type.view"]),other={...actor("super_admin",["branches.type.view"]),staffId:2};
 const scoped={...actor("admin",["branches.manage"]),staffId:42};
 const context=session=>({cloudflare:{env:{DB,session}}});
 // Reserved test origin for Request/Response only. No fetch or network.
 const url=new URL("https://example.invalid/branches");
 const list=async(session=admin)=>(await loader({context:context(session),request:new Request(url)})).pops;
 const open=async(session=admin)=>(await list(session)).find(row=>row.id===1);
 const inputs=["name","address","contact_person","phone","zone_id","sub_zone_id","box_id"];
 const save=(row,changes={},session=admin,origin=url.origin)=>{
  const body=new FormData();
  body.set("intent","pop-update-details");
  body.set("pop_id",String(row.id));
  for(const key of inputs)body.set(key,String(row[key]??""));
  body.set("original_revision",row.edit_revision);
  for(const [key,value] of Object.entries(changes)){
   body.delete(key);
   for(const v of [].concat(value))body.append(key,v);
  }
  return action({context:context(session),request:new Request(url,{method:"POST",headers:{origin},body})});
 };
 const rows=table=>db.prepare("SELECT * FROM "+table+" ORDER BY rowid").all();
 const state=()=>["pops","erp_audit_logs","scope_hardware_permissions","pop_tariffs"].map(rows);
 const reject=async(call,status=409)=>{
  const before=state(),response=await call();
  assert.equal(response.status,status);
  if(status===409)assert.equal((await response.json()).error,"POP changed. Refresh and review.");
  assert.deepEqual(state(),before,"rejected request must not change any row or audit");
 };
 const original=state(),a=await open(),b=await open(other);
 assert.match(a.edit_revision,/^[0-9a-f]{64}$/);
 assert.equal(a.edit_revision,b.edit_revision);
 const limited=await list(scoped);
 assert.equal(limited.length,1);
 assert.equal(limited[0].id,1);
 assert.ok(!("edit_revision" in limited[0])&&!("updated_at" in limited[0]));
 for(const user of [null,scoped,actor("staff",["branches.manage"])])await reject(()=>save(a,{},user),403);
 await reject(()=>save(a,{},admin,"null"),403);
 await reject(()=>save(a,{rights:"invalid"}),403);
 await reject(()=>save(a,{pop_id:"999"}),404);
 await reject(()=>save(a,{pop_id:"2"}));
 await reject(()=>save(a,{zone_id:"4",sub_zone_id:"2",box_id:"3"}),400);
 for(const value of [[],"","bad","0".repeat(64),a.edit_revision+" ",[a.edit_revision,a.edit_revision]]){
  await reject(()=>save(a,{original_revision:value}));
 }
 console.log("PASS: Edit POP hidden field, scoped loader, origin, permissions, hierarchy and revision validation");

 const success=await save(a,{
  name:"পপ এক",phone:"extension-A",branch_id:"20",pop_mode:"other",status:"inactive",pop_code:"ZZ"
 });
 assert.equal(success.status,303);
 assert.equal(success.headers.get("location"),new URL("?tab=pops",url).href);
 const saved=await open();
 assert.equal(saved.name,"পপ এক");
 assert.equal(saved.phone,"extension-A");
 for(const key of ["branch_id","pop_code","pop_mode","status"])assert.equal(saved[key],a[key]);
 assert.notEqual(saved.edit_revision,b.edit_revision);
 assert.deepEqual({...rows("erp_audit_logs")[0]},{
  actor_staff_id:1,action:"pop.details.update",module:"branches",entity_type:"pop",entity_id:"1",
  after_json:JSON.stringify({name:"পপ এক",zone_id:null,sub_zone_id:null,box_id:null})
 });
 await reject(()=>save(b,{name:"Admin B edit"},other));
 await reject(()=>save(a));
 assert.equal((await save(saved,{zone_id:"1",sub_zone_id:"2",box_id:"3"},other)).status,303);
 await reject(()=>save(saved,{name:"restore old locations"}));
 assert.equal(rows("erp_audit_logs").length,2);
 console.log("PASS: two editors, stale contact and location, replay, refresh, redirect and audit payload");

 // Each field changes alone, both before POST and after the action reads the row.
 // The other writer deliberately leaves the second-resolution timestamp untouched.
 const edits={name:"Changed",address:"",contact_person:"Second",phone:null,zone_id:4,sub_zone_id:null,
  box_id:null,branch_id:null,pop_code:"XX",pop_mode:"bw_reseller",status:"maintenance",updated_at:"2026-02-01 00:00:00"};
 for(const [key,value] of Object.entries(edits)){
  const old=await open();
  const change=db.prepare("UPDATE pops SET "+key+"=? WHERE id=1");
  change.run(value);
  assert.notEqual((await open()).edit_revision,old.edit_revision,key);
  await reject(()=>save(old,{address:"stale"}));
  change.run(old[key]);
  let winner;
  beforeBatch=()=>{change.run(value);winner=state();};
  const lost=await save(old,{address:"racing"});
  assert.ok(winner,"interleaving reached for "+key);
  assert.equal(lost.status,409,key);
  assert.equal((await lost.json()).error,"POP changed. Refresh and review.",key);
  assert.deepEqual(state(),winner,key+" changed during validation");
  change.run(old[key]);
 }
 console.log("PASS: 12 fields × 2 race windows including unchanged timestamps and NULL vs empty");

 const current=await open();
 let first;
 beforeBatch=async()=>{first=await save(current,{contact_person:"Winner"},other);};
 const second=await save(current,{address:"Loser"});
 assert.equal(first.status,303);
 assert.equal(second.status,409);
 assert.equal((await open()).contact_person,"Winner");
 assert.equal((await open()).address,null);
 assert.equal(rows("erp_audit_logs").length,3);
 assert.equal(rows("erp_audit_logs").at(-1).actor_staff_id,2);
 assert.deepEqual(state().slice(2),original.slice(2));
 assert.deepEqual(rows("pops").slice(1),original[0].slice(1));
 console.log("PASS: interleaved Admin/Super Admin saves, one winner, one audit, tariff and hardware unchanged");

 // A saved inactive location may remain untouched, but cannot be newly assigned.
 const saveAfterReload=async changes=>save(await open(),changes);
 await reject(()=>saveAfterReload({box_id:"5"}),400);
 db.exec("UPDATE pops SET box_id=5 WHERE id=1");
 assert.equal((await saveAfterReload({address:"Retained"})).status,303);
 assert.equal((await open()).box_id,5);
 console.log("PASS: inactive saved location retained, new inactive choice denied");

 // Force the same-tick branch deterministically, independent of machine speed.
 db.exec("UPDATE pops SET updated_at='2099-01-01 00:00:00.000' WHERE id=1");
 const same=await open();
 assert.equal((await save(same)).status,303);
 assert.notEqual((await open()).edit_revision,same.edit_revision);
 await reject(()=>save(same,{name:"stale after identical save"}));
 // Use the actual shared matrix persistence for all authorized create/edit forms.
 const post=async(fields,session=admin)=>{
  const body=new FormData();
  for(const [key,value] of Object.entries(fields))for(const entry of [].concat(value))body.append(key,String(entry));
  return action({context:context(session),request:new Request(url,{method:"POST",headers:{origin:url.origin},body})});
 };
 const grants=scope=>JSON.parse(db.prepare("SELECT grants_json FROM scope_hardware_permissions WHERE scope=?").get(scope).grants_json);
 assert.equal((await post({intent:"branch",branch_code:"NEWW",name:"New branch",status:"active",hardware_matrix:"1",rights:["collector.view","switch.view"]})).status,303);
 const branchId=db.prepare("SELECT id FROM branches WHERE branch_code='NEWW'").get().id;
 assert.deepEqual(grants("branch:"+branchId),["collector.view","switch.view"]);
 assert.equal((await post({intent:"branch-status",branch_id:branchId,status:"inactive",rights:["switch.view"]})).status,303);
 assert.deepEqual(grants("branch:"+branchId),["collector.view","switch.view"],"Unchanged form does not reset stored rights");
 assert.equal((await post({intent:"branch-status",branch_id:branchId,status:"active",hardware_matrix:"1",rights:["collector.edit"]})).status,303);
 assert.deepEqual(grants("branch:"+branchId),["collector.edit"]);
 assert.equal((await post({intent:"pop-create",pop_code:"NEWW",name:"New POP",status:"active",pop_mode:"own",branch_id:branchId,hardware_matrix:"1",rights:["olt.view","collector.view"]})).status,303);
 const popId=db.prepare("SELECT id FROM pops WHERE pop_code='NEWW'").get().id;
 assert.deepEqual(grants("pop:"+popId),["olt.view","collector.view"]);
 db.prepare("INSERT INTO scope_hardware_permissions VALUES(?,?)").run("branch:1",JSON.stringify(["switch.add"]));
 db.prepare("UPDATE scope_hardware_permissions SET grants_json=? WHERE scope='pop:1'").run(JSON.stringify(["collector.view","mikrotik.view"]));
 // An ordinary detail save, including checked FormData, cannot overwrite a
 // concurrently changed permission policy when the user did not change it.
 const scopeSnapshot=await open();
 db.prepare("UPDATE scope_hardware_permissions SET grants_json=? WHERE scope='pop:1'").run(JSON.stringify(["collector.edit","olt.view"]));
 assert.equal((await save(scopeSnapshot,{rights:["collector.view","mikrotik.view"]})).status,303);
 assert.deepEqual(grants("pop:1"),["collector.edit","olt.view"]);
 assert.equal((await saveAfterReload({hardware_matrix:"1",rights:["switch.edit","collector.view","collector.view"]})).status,303);
 assert.deepEqual(grants("pop:1"),["switch.edit","collector.view"]);
 assert.deepEqual(JSON.parse(rows("erp_audit_logs").at(-1).after_json).rights,["switch.edit","collector.view"]);
 assert.deepEqual(grants("branch:1"),["switch.add"],"Same numeric branch scope is unchanged");
 assert.deepEqual(grants("pop:"+popId),["olt.view","collector.view"],"Other POP is unchanged");
 assert.equal((await post({intent:"pop-assign",pop_id:1,pop_mode:"own",branch_id:10})).status,303);
 assert.deepEqual(grants("pop:1"),["switch.edit","collector.view"],"Assignment still preserves permissions");
 await reject(()=>saveAfterReload({hardware_matrix:"1",rights:["invalid"]}),403);
 await reject(async()=>save(await open(),{hardware_matrix:"1",rights:["switch.edit"]},scoped),403);
 let raceWinner;
 const race=await open();
 beforeBatch=()=>{db.exec("UPDATE pops SET name='Race winner' WHERE id=1");raceWinner=state();};
 assert.equal((await save(race,{hardware_matrix:"1",rights:["olt.add"]})).status,409);
 assert.deepEqual(state(),raceWinner,"Losing POP CAS cannot mutate grant or audit");
 assert.equal((await saveAfterReload({hardware_matrix:"1",rights:[]})).status,303);
 assert.deepEqual(grants("pop:1"),[],"Explicit deny-all is preserved");
 assert.deepEqual(grants("branch:1"),["switch.add"]);
 console.log("PASS actual Branch/POP create and edit grants, unchanged/concurrent preservation, exact scope, deny-all and no permission overwrite on failed revision");
 db.exec("CREATE TRIGGER block_audit BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
 const beforeFailure=state();
 const failed=await saveAfterReload({name:"must roll back",hardware_matrix:"1",rights:["olt.edit"]});
 assert.equal(failed.status,409);
 assert.match((await failed.json()).error,/Could not save/);
 assert.deepEqual(state(),beforeFailure);
 console.log("PASS: identical save advances revision and audit failure rolls back the edit");
}

// Native Branch Package route regression: it must not redirect administrators
// to Client Package Manager, and scoped actors use the existing package policy.
{
 const {build}=await import("esbuild"),{createRequire}=await import("node:module");
 const {default:React}=await import("react"),{renderToStaticMarkup}=await import("react-dom/server");
 const {createMemoryRouter,RouterProvider}=await import("react-router"),h=React.createElement;
 const output=(await build({stdin:{resolveDir:process.cwd(),contents:`
   export {default as BranchPackagePage,loader,action} from "./app/routes/pop.$section";
   export {defaultMenu,destinations} from "./app/lib/ui-catalog";
   export {UiLanguageContext} from "./app/lib/ui-language-context";
 `},bundle:true,write:false,platform:"node",format:"cjs",jsx:"automatic",loader:{".css":"empty"},external:["react","react/*","react-router"],
 plugins:[{name:"local-branch-package-auth",setup(build){
   build.onResolve({filter:/(?:auth|package-tariff|ui-fields)\.server$/},args=>({path:args.path.split("/").pop(),namespace:"isolated-server"}));
   build.onLoad({filter:/.*/,namespace:"isolated-server"},args=>({contents:args.path==="auth.server"?
     'export const getStaffSession=async env=>env.actor;export const isSameOrigin=()=>true;export const hasPermission=(actor,p)=>actor.permissions.includes("*")||actor.permissions.includes(p);':
     args.path==="package-tariff.server"?'export const packageAdministration=()=>{throw Error("Unrelated tariff call")};export const savePackageAdministration=packageAdministration;':
     'export const captureFields=()=>{throw Error("Unrelated form call")};export const fieldInput=captureFields;export const fieldWrites=captureFields;export const formSections=captureFields;'}));
 }}]})).outputFiles[0].text;
 const module={exports:{}};new Function("module","exports","require",output)(module,module.exports,createRequire(import.meta.url));
 const {BranchPackagePage,loader,action,defaultMenu,destinations,UiLanguageContext}=module.exports;
 const flatten=items=>items.flatMap(n=>[n,...flatten(n.children)]);
 const paths=flatten(defaultMenu()).map(n=>destinations[n.routeKey]?.path);
 assert.equal(paths.filter(x=>x==="/pop/package").length,1);
 assert.equal(paths.filter(x=>x==="/configuration/package").length,1);
 assert.equal(paths.filter(x=>x==="/pop/tariff-config").length,1);
 const sql=new DatabaseSync(":memory:");
 sql.exec(`
 CREATE TABLE packages(id INTEGER PRIMARY KEY,name,speed_mbps,price,duration_days,is_active,mikrotik_router_id,client_form_mode,network_protocol,pppoe_server,ip_pool,mikrotik_profile_name);
 CREATE TABLE erp_mikrotik_routers(id,name,is_active,branch_id,pop_id);
 CREATE TABLE pops(id,branch_id,pop_mode);
 CREATE TABLE package_tariff_rates(package_id,scope,use_global,sell_minor,monthly_minor);
 CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
 CREATE TABLE staff_direct_pop_scopes(staff_id,pop_id);
 CREATE VIEW enterprise_staff_scopes AS SELECT staff_id,branch_id,pop_id FROM staff_branch_scopes UNION ALL SELECT staff_id,NULL,pop_id FROM staff_direct_pop_scopes;
 INSERT INTO erp_mikrotik_routers VALUES(11,'North router',1,10,1),(22,'South router',1,20,2),(33,'Direct POP router',1,NULL,3),(44,'Inactive router',0,10,1);
 INSERT INTO pops VALUES(1,10,'own'),(2,20,'own'),(3,NULL,'own');
 INSERT INTO packages(id,name,speed_mbps,price,duration_days,is_active,mikrotik_router_id) VALUES
  (1,'North plan',20,500,30,1,11),(2,'South plan',50,800,30,1,22),(3,'Direct POP plan',10,250,30,1,33),
  (4,'Inactive plan',10,300,30,0,11),(5,'Unmapped plan',30,600,30,1,NULL),(6,'Stale router plan',40,650,30,1,44);
 INSERT INTO staff_branch_scopes VALUES(2,10,1),(4,10,1);
 INSERT INTO staff_direct_pop_scopes VALUES(3,3);
 `);
 const DB={prepare(query){let args=[];const stmt=sql.prepare(query);return{bind(...values){args=values;return this},first:()=>stmt.get(...args)??null,all:()=>({results:stmt.all(...args)})}}};
 const admin={staffId:1,role:"super_admin",permissions:["*"]},staff={staffId:2,role:"staff",permissions:["branches.manage"]};
 const direct={...staff,staffId:3},scopedAdmin={...admin,staffId:4},unassigned={...staff,staffId:5};
 const call=(actor,suffix="")=>loader({context:{cloudflare:{env:{DB,actor}}},params:{section:"package"},request:new Request("https://fixture.invalid/pop/package"+suffix)});
 try{
   const hq=await call(admin);
   assert.equal(hq.section,"package");assert.equal(hq.meta.title,"Branch Package");
   assert.deepEqual(hq.packages.map(x=>x.id).sort(),[1,2,3,4,5,6]);
   assert.equal(hq.packages.find(x=>x.id===1).price,500);
   assert.deepEqual((await call(admin,"?view=register")).packages,hq.packages);
   assert.deepEqual((await call(staff)).packages.map(x=>x.id),[1]);
   assert.deepEqual((await call(scopedAdmin)).packages.map(x=>x.id),[1]);
   assert.deepEqual((await call(direct)).packages.map(x=>x.id),[3]);
   assert.deepEqual((await call(unassigned)).packages,[]);
   await assert.rejects(()=>call(null),e=>e.status===403);
   await assert.rejects(()=>call({...staff,permissions:[]}),e=>e.status===403);
   for(const lang of ["en","bn"]){
     const router=createMemoryRouter([{id:"branch",path:"/pop/package",element:h(UiLanguageContext.Provider,{value:lang},h(BranchPackagePage))}],{initialEntries:["/pop/package"],hydrationData:{loaderData:{branch:hq}}});
     try{const html=renderToStaticMarkup(h(RouterProvider,{router}));
       assert.match(html,lang==="en"?/<h1[^>]*>Branch Package<\/h1>/:/<h1[^>]*>শাখা প্যাকেজ<\/h1>/);
       assert.match(html,/North plan/);
       assert.doesNotMatch(html,/Add Package|Client network settings &amp; package tariffs|Package Manager/);
     }finally{router.dispose()}
   }
   // A malformed/missing authoritative scope cannot make a scoped administrator global.
   sql.exec("DROP VIEW enterprise_staff_scopes;CREATE VIEW enterprise_staff_scopes AS SELECT staff_id,branch_id,pop_id FROM staff_branch_scopes WHERE 0");
   assert.deepEqual((await call(scopedAdmin)).packages,[]);
   sql.exec("DROP VIEW enterprise_staff_scopes");
   await assert.rejects(()=>call(scopedAdmin),/no such table/);
   console.log("PASS native Branch Package independent route, owner/manager/direct POP scope, active catalog, missing scope deny and bilingual read-only view.");
 }finally{sql.close()}
}
