const assert=require("node:assert/strict");
const fs=require("node:fs"), vm=require("node:vm");
const {DatabaseSync}=require("node:sqlite");
const ts=require("typescript");
const compile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
const scopeExports={};vm.runInNewContext(compile(fs.readFileSync("app/lib/customer-branch-scope.server.ts","utf8")),{exports:scopeExports});
const path="app/routes/support.noc.tsx";
const route={};
let actor={staffId:1,role:"admin",permissions:["*"]};
vm.runInNewContext(compile(fs.readFileSync(path,"utf8")),{exports:route,Response,Request,URL,crypto,Date,require:n=>{
 if(n.endsWith("auth.server"))return {
  getStaffSession:async()=>actor,hasPermission:(a,p)=>a.permissions.includes("*")||a.permissions.includes(p),isSameOrigin:()=>true,
  readActiveRoles:async fn=>{try{return await fn("r.is_active=1")}catch(e){if(!String(e).includes("no such column: r.is_active"))throw e;return fn("NOT EXISTS(SELECT 1 FROM pragma_table_info('roles') WHERE name='is_active')")}}
 };
 if(n.endsWith("customer-branch-scope.server"))return scopeExports;
 if(n.endsWith("support-assistant.server"))return {supportTenant:async()=>"fixture",assistantConfig:async()=>({app_enabled:1,portal_enabled:1}),supportError:(status,error)=>{throw Response.json({error},{status})}};
 return {};
}},{filename:"actual-support-noc-route"});
function fixture(){
 const sql=new DatabaseSync(":memory:");
 sql.exec(`CREATE TABLE staff(id INTEGER PRIMARY KEY,role,is_active); INSERT INTO staff VALUES(1,'admin',1),(2,'technician',1),(3,'manager',1);
 CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id); CREATE TABLE staff_direct_pop_scopes(staff_id,pop_id);
 CREATE VIEW enterprise_staff_scopes AS SELECT staff_id,branch_id,pop_id FROM staff_branch_scopes UNION ALL SELECT staff_id,NULL,pop_id FROM staff_direct_pop_scopes;
 CREATE TABLE hrm_staff_account_controls(staff_id,login_enabled,revoked_after_ms);
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key); INSERT INTO permissions VALUES(1,'tickets.manage');
 CREATE TABLE roles(id INTEGER PRIMARY KEY,is_active); INSERT INTO roles VALUES(1,1);
 CREATE TABLE staff_role_assignments(staff_id,role_id); INSERT INTO staff_role_assignments VALUES(1,1),(3,1);
 CREATE TABLE role_permissions(role_id,permission_id,allowed); INSERT INTO role_permissions VALUES(1,1,1);
 CREATE TABLE hrm_staff_permission_overrides(staff_id,permission_id,allowed);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,name,archived_at,mikrotik_router_id,package_id); INSERT INTO customers VALUES(7,'synthetic branch',NULL,1,NULL),(8,'synthetic direct',NULL,2,NULL),(9,'foreign tenant',NULL,1,NULL);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id,pop_id,is_active); INSERT INTO erp_mikrotik_routers VALUES(1,4,5,1),(2,NULL,6,1);
 CREATE TABLE customer_network_devices(customer_id,router_id,status);
 CREATE TABLE support_assistant_messages(tenant_id,customer_id,request_id,sender,staff_id,original_message,ip_address,flagged,created_at);
 CREATE TABLE support_assistant_revisions(id INTEGER PRIMARY KEY,tenant_id,customer_id,request_id,body);
 CREATE TABLE support_assistant_conversations(tenant_id,customer_id,operator_id,PRIMARY KEY(tenant_id,customer_id));
 CREATE TABLE support_assistant_settings(tenant_id,app_enabled,portal_enabled);
 CREATE TABLE tickets(id INTEGER PRIMARY KEY,customer_id,subject,ticket_number,status,assigned_to,updated_at,resolved_at);
 CREATE TABLE support_assistant_requests(ticket_id,customer_id,tenant_id);
 INSERT INTO support_assistant_messages VALUES('fixture',7,'fixture-id','customer',NULL,'fixture-message',NULL,0,'2026-12-28'),('fixture',8,'fixture-2','customer',NULL,'direct-message',NULL,0,'2026-12-28'),('foreign',9,'fixture-3','customer',NULL,'foreign-message',NULL,0,'2026-12-28');
 INSERT INTO support_assistant_conversations VALUES('fixture',7,1),('fixture',8,2),('foreign',9,1);
 INSERT INTO tickets VALUES(1,7,'Fixture','T-1','open',NULL,NULL,NULL),(2,8,'Direct','T-2','open',NULL,NULL,NULL),(3,9,'Other','T-3','open',NULL,NULL,NULL);
 INSERT INTO support_assistant_requests VALUES(1,7,'fixture'),(2,8,'fixture'),(3,9,'foreign');`);
 let hookRead=null,hookWrite=null;
 const db={prepare(query){let args=[];let stmt=sql.prepare(query);return {bind(...v){args=v;return this},first(){const result=stmt.get(...args);
  if(hookRead&&query.startsWith("SELECT c.id FROM customers c WHERE c.id=?")){const change=hookRead;hookRead=null;change();}
  return result;},all(){return {results:stmt.all(...args)}},run(){if(hookWrite){const change=hookWrite;hookWrite=null;change();}return {meta:stmt.run(...args)}}}}};
 const call=(op,id=7)=>route.action({context:{cloudflare:{env:{DB:db}}},request:new Request("https://fixture.invalid/support/noc",{method:"POST",body:new URLSearchParams({op,id:String(id),message:"synthetic-reply"})})});
 const load=(id=7)=>route.loader({context:{cloudflare:{env:{DB:db}}},request:new Request("https://fixture.invalid/support/noc?customer="+id)});
 return {sql,call,load,readRace:fn=>hookRead=()=>sql.exec(fn),writeRace:fn=>hookWrite=()=>sql.exec(fn)};
}
const denied=promise=>assert.rejects(promise,e=>e instanceof Response&&[403,404,409].includes(e.status));
(async()=>{
 actor={staffId:1,role:"admin",permissions:["*"]};
 let t=fixture();
 assert.deepEqual(Array.from((await t.load()).chats,x=>x.id).sort(),[7,8]);
 assert.equal((await t.load(9)).messages.length,0);
 await denied(t.call("reply",9));
 assert.equal((await t.call("reply")).ok,true);
 assert.equal((await t.call("release")).ok,true);
 assert.equal((await t.call("takeover")).ok,true);
 assert.equal((await t.call("claim",1)).ok,true);
 assert.equal((await t.call("close",1)).ok,true);
 t.sql.close();
 for(const op of ["reply","takeover","release"]){
  t=fixture();t.readRace("INSERT INTO staff_branch_scopes VALUES(1,4,99)");
  await denied(t.call(op));
  assert.equal(t.sql.prepare("SELECT COUNT(*) AS n FROM support_assistant_messages WHERE sender='staff'").get().n,0);
  assert.equal(t.sql.prepare("SELECT operator_id FROM support_assistant_conversations WHERE customer_id=7").get().operator_id,1);
  t.sql.close();
 }
 for(const change of ["INSERT INTO staff_direct_pop_scopes VALUES(1,6)","UPDATE staff SET is_active=0 WHERE id=1","INSERT INTO hrm_staff_account_controls VALUES(1,0,0)","INSERT INTO hrm_staff_account_controls VALUES(1,1,9999999999999)","INSERT INTO support_assistant_settings VALUES('fixture',0,0)"]){
   t=fixture();t.writeRace(change);await denied(t.call("claim",1));assert.equal(t.sql.prepare("SELECT status FROM tickets WHERE id=1").get().status,"open");t.sql.close();
 }
 // Direct POP technician stays scoped. Network-only user cannot see chat.
 actor={staffId:2,role:"technician",permissions:[]};t=fixture();t.sql.exec("INSERT INTO staff_direct_pop_scopes VALUES(2,6)");
 assert.deepEqual(Array.from((await t.load(8)).chats,x=>x.id),[8]);assert.equal((await t.load(7)).messages.length,0);
 await denied(t.call("reply",7));assert.equal((await t.call("reply",8)).ok,true);t.sql.close();
 actor={staffId:3,role:"manager",permissions:["network.view"]};t=fixture();await denied(t.load());t.sql.close();
 // Current effective permissions are checked even after authorized read.
 actor={staffId:3,role:"manager",permissions:["tickets.manage"]};t=fixture();t.sql.exec("INSERT INTO staff_branch_scopes VALUES(3,4,5);UPDATE support_assistant_conversations SET operator_id=3 WHERE customer_id=7;");
 assert.equal((await t.call("reply")).ok,true);
 t.readRace("INSERT INTO hrm_staff_permission_overrides VALUES(3,1,0)");await denied(t.call("reply"));
 assert.equal(t.sql.prepare("SELECT COUNT(*) AS n FROM support_assistant_messages WHERE sender='staff'").get().n,1);t.sql.close();
 actor={staffId:1,role:"scoped_admin",permissions:["tickets.manage"]};t=fixture();t.sql.exec("INSERT INTO staff_branch_scopes VALUES(1,4,5)");
 assert.deepEqual(Array.from((await t.load()).chats,x=>x.id),[7]);await denied(t.call("reply",8));assert.equal((await t.call("reply")).ok,true);t.sql.close();
 console.log("PASS actual Smart NOC scope: all reads and write-time Branch/POP/role/account/permission/module revocation, strict cross-tenant and network-only denial, direct POP and scoped admin; synthetic DB only.");
})().catch(e=>{console.error(e);process.exitCode=1});
