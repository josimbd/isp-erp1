import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import worker from "../apps/control-plane/worker.mjs";
globalThis.fetch=()=>{throw Error("External requests prohibited")};
// Bundle the actual application modules using the same JSON module import
// semantics as the build; Node-only native import attributes are not needed.
const {moduleAccess,accessLevels,cascade,containsScope}=createRequire(import.meta.url)("./fixtures/cascade-route-fixture.cjs");
const {moduleGate}=moduleAccess;
const {checkAction,denial,forbidden:response}=accessLevels;
for (const [level,method,permission,ok] of [
 [0,"GET","customers.view",false],[1,"GET","customers.view",true],[1,"POST","customers.create",false],
 [2,"POST","customers.create",true],[2,"PUT","customers.update",true],[2,"POST","settings.update",false],
 [2,"POST","customers.export",false],[2,"DELETE","customers.delete",false],[3,"DELETE","customers.delete",true]
])assert.equal(checkAction(level,method,permission),ok);
for (const message of denial){
 const result=response(message);
 assert.equal(result.status,403);
 assert.equal((await result.json()).message,message);
 assert.match(message,/[A-Za-z]/);
 assert.match(message,/[\u0980-\u09FF]/);
}
function memory(){
 const sql=new DatabaseSync(":memory:");
 function prepare(q,v=[]){return {bind:(...args)=>prepare(q,args),first:()=>sql.prepare(q).get(...v)??null,
  all:()=>({results:sql.prepare(q).all(...v)}),run:()=>({meta:sql.prepare(q).run(...v)})}}
 return {sql,prepare,batch:async list=>{sql.exec("BEGIN");try{const r=list.map(s=>s.run());sql.exec("COMMIT");return r;}catch(err){sql.exec("ROLLBACK");throw err;}}};
}
const registry=memory(),db=memory();
registry.sql.exec(readFileSync(new URL("../apps/control-plane/schema.sql",import.meta.url),"utf8"));
registry.sql.exec(`INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES('a','Fixture A','active'),('b','Fixture B','active');
INSERT INTO saas_licenses(tenant_id,term,starts_at_ms) VALUES('a','lifetime',0),('b','lifetime',0);`);
db.sql.exec(`CREATE TABLE tenant_installation_state(tenant_id); INSERT INTO tenant_installation_state VALUES('a');
CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
CREATE TABLE staff(id INTEGER PRIMARY KEY,name,role,is_active);
CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,revoked_after_ms INTEGER DEFAULT 0,changed_by INTEGER,changed_at TEXT);
INSERT INTO staff VALUES(1,'Owner','super_admin',1),(2,'POP lead','manager',1),(3,'Collector','staff',1),(4,'Other POP','staff',1),(5,'Multiple POPs','staff',1);
CREATE TABLE branches(id,name); INSERT INTO branches VALUES(10,'North');
CREATE TABLE pops(id,name,branch_id,status); INSERT INTO pops VALUES(21,'First',10,'active'),(22,'Second',10,'active');
CREATE TABLE permissions(permission_key,module,action); INSERT INTO permissions VALUES('customers.view','customers','view'),('customers.delete','customers','delete');
CREATE TABLE roles(id,role_name,role_key,is_active); INSERT INTO roles VALUES(7,'Reader','reader',1);
CREATE TABLE staff_role_assignments(staff_id,role_id); INSERT INTO staff_role_assignments VALUES(3,7);
CREATE TABLE enterprise_staff_scopes(staff_id,branch_id,pop_id);
INSERT INTO enterprise_staff_scopes VALUES(2,10,21),(3,10,21),(4,10,22),(5,10,21),(5,10,22);`);
const env={DB:db,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"a",PAYMENT_POLICY_DB:registry};
const origin="https://owner.example.test",email="owner@example.test";
const master={MASTER_ORIGIN:origin,MASTER_ACCESS_AUD:"fixture",MASTER_EMAIL_ALLOWLIST:email,CONTROL_DB:registry};
function matrix(fields,source=origin){
 return worker.fetch(new Request(origin+"/tenants/feature-matrix?tenant_id=a",fields?{method:"POST",headers:{Origin:source},body:new URLSearchParams(fields)}:{}),master,{access:{aud:"fixture",getIdentity:async()=>({email})}});
}
const toggle=async(key,enabled)=>assert.equal((await matrix({intent:"module",key,enabled:String(enabled)})).status,303);
const cap=async(key,policy="allow",revision=0)=>assert.equal((await matrix({key:"access."+key,policy,revision:String(revision)})).status,303);
const user=id=>cascade(env,{staffId:id,role:id===1?"super_admin":id===2?"manager":"staff",permissions:["clients.view"]});
const save=async(by,id,key,on=true,level)=>(await user(by)).save(id,key,on,level);
const forbidden=async cb=>assert.rejects(cb,r=>r.status===403);
assert.match(await (await matrix()).text(),/Export clients/);
assert.equal((await matrix({intent:"module",key:"clients",enabled:"1"},"https://foreign.example.test")).status,403);
for(const path of ["/customers","/customers.data","/api/customers","/api/%63ustomers","/settings/payments/bkash-v2","/api/payments/bkash-v2/query","/api/payBill","/api/sms-send","/network/collector/ubuntu","/backup-settings","/modules/hrm-attendance-devices"])
 assert.equal((await moduleGate(env,path)).status,403,path);
await toggle("clients",1);await toggle("branches",1);
assert.equal(await moduleGate(env,"/api/customers"),null);
assert.equal((await matrix({key:"action.customers.view",policy:"locked",revision:"0"})).status,303);
for(const id of [1,2,3]){
 const ceiling=await user(id);
 assert.equal(ceiling.permission("customers.view"),false);
 const effective=await ceiling.interactivePermissions(id===1?["*"]:["customers.view"]);
 assert.ok(!effective.includes("*")&&!effective.includes("customers.view"));
}
assert.equal((await matrix({key:"action.customers.view",policy:"allow",revision:"1"})).status,303);
assert.equal((await user(3)).permission("customers.view"),true);
assert.ok((await (await user(1)).interactivePermissions(["*"])).includes("customers.view"));
assert.equal(registry.sql.prepare("SELECT count(*) n FROM saas_module_grants WHERE tenant_id='b'").get().n,0);
assert.equal((await moduleGate({...env,PAYMENT_POLICY_TENANT_ID:"b"},"/customers")).status,503);
assert.ok(!(await user(1)).allowed.has("clients.export"));
for(const k of ["branches.delegate","clients.export","clients.import"]){
 await cap(k);await save(1,"branch:10",k);await save(1,"pop:21",k);
 if(k!=="clients.import")await save(1,"staff:2",k);
}
assert.equal((await user(2)).canManage,true);
assert.deepEqual((await (await user(2)).editor()).targets.map(t=>t.id),["staff:3"]);
assert.ok(!(await user(3)).allowed.has("clients.export"));
for(const id of ["staff:1","staff:2","staff:4","staff:5","role:7","branch:10","pop:22"])await forbidden(()=>save(2,id,"clients.export"));
for(const k of ["branches.delegate","clients.import","payments.print"])await forbidden(()=>save(2,"staff:3",k));
await save(2,"staff:3","clients.export");
await forbidden(async()=> (await user(2)).restoreAccess("staff:4"));
await forbidden(async()=> (await user(3)).restoreAccess("staff:3"));
await (await user(2)).restoreAccess("staff:3");
assert.equal((await user(3)).allowed.has("clients.export"),false);
assert.equal((await user(2)).allowed.has("clients.export"),true);
await save(2,"staff:3","clients.export");
const child=await user(3);
assert.ok(child.allowed.has("clients.export"));
await child.audit("clients.export","csv");
const audit=JSON.parse(db.sql.prepare("SELECT after_json FROM erp_audit_logs WHERE action='clients.export'").get().after_json);
assert.ok(audit.at&&audit.actor===3&&audit.role==="staff"&&audit.tier==="Staff"&&audit.fileType==="csv"&&audit.tenant==="a");
await forbidden(()=>child.audit("payments.export","xls"));
await save(1,"staff:2","branches.delegate",false);
assert.ok(!(await user(3)).allowed.has("clients.export"));
await save(1,"staff:2","branches.delegate");
await save(1,"branch:10","clients.export",false);
assert.ok(!(await user(3)).allowed.has("clients.export"));
await save(1,"branch:10","clients.export");
assert.ok((await user(3)).allowed.has("clients.export"));
await cap("clients.export","locked",1);
for(const id of [1,2,3])assert.ok(!(await user(id)).allowed.has("clients.export"));
await save(1,"staff:3","page.customers",true,1);
assert.equal((await user(3)).pathLevel("/api/customers"),1);
assert.ok(!(await user(3)).permission("customers.delete"));
await save(1,"staff:3","page.customers",true,2);
assert.ok(!(await user(3)).permission("customers.delete"));
assert.ok((await user(3)).permission("customers.update"));
await save(1,"staff:3","page.customers",false,0);
assert.equal((await user(3)).pathLevel("/customers/new"),0);
await forbidden(()=>save(2,"staff:3","page.customers",true,3));
await toggle("dashboard",1);
await save(1,"staff:3","widget.today",false,0);
assert.equal((await user(3)).cards("widget.today"),false);
assert.equal((await user(3)).cards("widget.month"),true);
await save(1,"staff:3","action.customers.view",false,0);
assert.equal((await user(3)).permission("customers.view"),false);
await toggle("clients",0);
assert.equal((await moduleGate(env,"/api/customers")).status,403);
assert.ok(!(await (await user(1)).editor()).labels["clients.import"]);
assert.equal(containsScope([{branch_id:10,pop_id:null}],[{branch_id:10,pop_id:21}]),true);
assert.equal(containsScope([{branch_id:null,pop_id:21}],[{branch_id:null,pop_id:22}]),false);
console.log("PASS Master UI form, managed module denial, role/POP ceilings, delegation, isolation, independent transfers, audit and revocation");
