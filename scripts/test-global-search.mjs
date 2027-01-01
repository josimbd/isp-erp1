import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import vm from "node:vm";
import ts from "typescript";

function fixture(file, imports = {}) {
  const compiled = ts.transpileModule(readFileSync(file, "utf8"), {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  const api = {};
  vm.runInNewContext(compiled.outputText,{exports:api,Response,URL,require:name=>{
    assert.ok(Object.hasOwn(imports,name),name);
    return imports[name];
  }});
  return api;
}
const scope = fixture("app/lib/customer-branch-scope.server.ts");
const duration = fixture("app/lib/connection-duration.ts");
const monitoring = fixture("app/lib/online-client-monitoring.server.ts",{"./customer-branch-scope.server":scope,"./connection-duration":duration});
const masterGroups = fixture("app/lib/master-settings-groups.ts");
const controls = {centralControls:async()=>({})};
const access = fixture("app/lib/master-settings-access.server.ts",{
  "./master-settings-groups":masterGroups,
  "./enterprise-controls.server":controls,
  "./payment-tenant-policy.server":fixture("app/lib/payment-tenant-policy.server.ts"),
});
function database(prefix) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE customers(id INTEGER,name,client_code,username,phone,mobile_number,archived_at,package_id,mikrotik_router_id);
    CREATE TABLE packages(id,mikrotik_router_id); CREATE TABLE customer_network_devices(customer_id,router_id,status);
    CREATE TABLE erp_mikrotik_routers(id,name,branch_id,pop_id,is_active); CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
  ${process.getBuiltinModule('fs').readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
    CREATE TABLE invoices(id,invoice_number,customer_id,archived_at); CREATE TABLE tickets(id,ticket_number,subject,customer_id);
    CREATE TABLE network_devices(id,name,device_type,type,branch_id,pop_id);
    INSERT INTO staff_branch_scopes VALUES(7,1,1);
    INSERT INTO erp_mikrotik_routers VALUES(1,'Match router',1,1,1),(2,'Match private router',1,2,1);
    INSERT INTO network_devices VALUES(1,'Match OLT','olt','olt',1,1),(2,'Match private OLT','olt','olt',1,2);
    INSERT INTO invoices VALUES(1,'Match invoice',1,NULL),(2,'Match private invoice',2,NULL);
    INSERT INTO tickets VALUES(1,'Match ticket','Request',1);`);
  const add = sqlite.prepare("INSERT INTO customers VALUES(?,?,?,?,?,?,NULL,NULL,?)");
  add.run(1,prefix+" Match name","Code1","Match PPPoE","Match mobile",null,1);
  add.run(2,prefix+" Match private","Code2","Match private user","Match private phone",null,2);
  return {prepare(sql){return {bind(...values){return {async first(){return sqlite.prepare(sql).get(...values)},async all(){return {results:sqlite.prepare(sql).all(...values)}}}}}}};
}
const paths=["/customers","/billing","/network/online-clients","/support","/network/olt-dashboard","/modules/mikrotik","/settings/payments"];
const menu=paths.map(path=>({routeKey:path,children:[],label:{en:"Match setting",bn:"সেটিংস"}}));
let visible=menu, fields=[], staff={role:"staff",staffId:7,permissions:["customers.view","billing.view","network.mikrotik.view","network.olt.view"]};
const route=fixture("app/routes/api.global-search.ts",{
  "../lib/enterprise-controls.server":controls,
  "../lib/master-settings-access.server":access,
  "../lib/system-hub-owner.server":fixture("app/lib/system-hub-owner.server.ts",{"./commercial-license-config.server":{isLicenseAuthority:env=>env.MASTER_INSTALLATION==="true"},"./master-settings-access.server":access}),
  "../lib/master-settings-groups":masterGroups,
  "../lib/auth.server":{getStaffSession:async()=>staff,hasPermission:(actor,perm)=>actor.permissions.includes(perm)||actor.permissions.includes("*")},
  "../lib/customer-branch-scope.server":scope,
  "../lib/list-layout":{columnNames:{clients:["Customer Name","Mobile Number"],billing:["Customer Name","Mobile Number"]}},
  "../lib/list-layout.server":{readListLayout:async()=>({items:fields}),listActionGranted:()=>true},
  "../lib/online-client-monitoring.server":monitoring,
  "../lib/ui-catalog":{destinations:Object.fromEntries(paths.map(p=>[p,{path:p}])),defaultMenu:()=>menu},
  "../lib/ui-settings.server":{published:async()=>({config:{navigation:{items:menu}}}),staffProjection:async()=>({navigation:{items:visible}})},
  "../lib/ui-table.server":{tableSettings:async()=>({}),mergeTable:async(_db,_list,layout)=>layout}
});
const a=database("Tenant A"), b=database("Tenant B");
const call=(db,term="Match")=>route.loader({request:new Request("https://fixture.invalid/api/global-search?q="+encodeURIComponent(term)),context:{cloudflare:{env:{DB:db}}}});
let response=await call(a);assert.equal(response.headers.get("Cache-Control"),"private, no-store");
let groups=(await response.json()).groups;
const find=key=>groups.find(g=>g.category===key)?.matches??[];
assert.equal(find("Clients")[0].label,"Tenant A Match name");
for(const key of ["Mobile","PPPoE","Invoices","OLT","Routers","Settings"])assert.ok(find(key).length,key);
assert.equal(find("Tickets").length,0);
assert.doesNotMatch(JSON.stringify(groups),/private|Tenant B/);
groups=(await (await call(b)).json()).groups;assert.equal(find("Clients")[0].label,"Tenant B Match name");
fields=[{id:"c1",enabled:false}];groups=(await (await call(a)).json()).groups;assert.equal(find("Mobile").length,0);
visible=menu.filter(n=>n.routeKey!=="/billing");groups=(await (await call(a)).json()).groups;assert.equal(find("Invoices").length,0);
assert.deepEqual((await (await call(a,"%_")).json()).groups,[]);
staff={role:"admin",permissions:["*"],staffId:7};groups=(await (await call(a)).json()).groups;assert.equal(find("Tickets").length,1);
assert.doesNotMatch(JSON.stringify(groups),/private/);
staff={...staff,staffId:1};groups=(await (await call(a)).json()).groups;assert.match(JSON.stringify(groups),/private/);
staff=null;assert.equal((await call(a)).status,401);
console.log("PASS global search: shared SQL on isolated D1 fixtures, distinct POPs, hidden fields and menus, role gates, literal wildcard search and unauthenticated access.");
