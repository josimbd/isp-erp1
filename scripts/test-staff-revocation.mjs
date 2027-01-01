import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

function load(file,imports={}){
 const source=readFileSync(file,"utf8");
 const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,esModuleInterop:true,jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS}}).outputText;
 const mod={exports:{}};
 new Function("module","exports","require",js)(mod,mod.exports,name=>{
  if(!Object.hasOwn(imports,name))throw Error("Unexpected dependency "+name);
  return imports[name];
 });
 return mod.exports;
}
const levels=load("app/lib/access-levels.ts",{"../config/access-resources.json":JSON.parse(readFileSync("app/config/access-resources.json","utf8"))});
const cut=load("app/lib/staff-revocation.server.ts");
const access={has:()=>true,capabilityAllowed:()=>true,pathAllowed:()=>true,permissionAllowed:()=>true,level:()=>3};
const roleDefaults=load("app/lib/default-role-access.ts",{"./access-levels":levels,"../config/default-role-access.json":JSON.parse(readFileSync("app/config/default-role-access.json","utf8"))});
const cascade=load("app/lib/cascade.server.ts",{
 "./default-role-access":roleDefaults,
 "./staff-revocation.server":cut,"./access-levels":levels,
 "../config/access-actions.json":JSON.parse(readFileSync("app/config/access-actions.json","utf8")),
 "../config/access-capabilities.json":{},"./installation-identity.server":{installationTenant:async()=>"owner_standalone"},
 "./module-access.server":{moduleAccess:async()=>access}
});
const auth=load("app/lib/auth.server.ts",{"./cascade.server":cascade});
const login=load("app/lib/staff-login.server.ts",{
 "./auth.server":auth,"./login-location.server":{loginLocationRequired:async()=>false,loginFix:()=>null},
 "./staff-network-guard.server":{checkNetworkGuard:async()=>null},"./hrm-login-geofence":{},
 "./staff-webauthn.server":{readPasskeyRequirement:async()=>({required:false,schemaReady:true})},"./totp.server":{totpEnabled:async()=>false}
});
const api=load("app/routes/api.login.tsx",{"../lib/staff-login.server":login});
const unified=load("app/routes/api.mobile.unified-login.tsx",{
 "../lib/auth.server":auth,"./api.login":api,"../lib/staff-login.server":login,"./api.client.login":{}
});
const portal=load("app/routes/api.portal.login.tsx",{
 "../lib/auth.server":auth,"./api.mobile.unified-login":unified,"../lib/billing-portal.server":{},
 "../lib/login-location.server":{},"../lib/client-auth.server":{},
 "../lib/login-landing":load("app/lib/login-landing.ts"),"../lib/cascade.server":cascade
});
const imports={"../lib/auth.server":auth,"../lib/staff-revocation.server":cut,
 "../lib/customer-onboarding-otp.server":{normalizeBangladeshMobile:v=>v==="1234567"?"8800000000000":""},
 "../lib/module-access.server":{moduleAccess:async()=>access},
 "../lib/master-settings-access.server":{tenantSettingsAdmin:async(_,s)=>s.role==="admin"},
 "../lib/cascade.server":cascade,"../lib/access-levels":levels,
 "../config/access-actions.json":JSON.parse(readFileSync("app/config/access-actions.json","utf8"))};
const controls=load("app/routes/api.hrm.staff-account.tsx",imports);
const overrides=load("app/routes/api.hrm.staff-permissions.tsx",imports);
const roles=load("app/routes/api.role-permissions.tsx",imports);
// The real route handlers run with synthetic published configuration. The UI
// boundary calls the real session and permission functions; no bypass identity.
const config={navigation:{items:[{key:"current",routeKey:"example",label:{en:"Example"},children:[]}]},documents:[],widgets:[],actions:[],tables:[]};
const uiRoles=load("app/routes/api.ui-roles.ts",{
 "../lib/staff-revocation.server":cut,
 "../lib/ui-settings.server":{
  sidebarPublication:async()=>({config,aliases:{example:["retired"]}}),
  requireUi:async(env,request,permission)=>{
   const staff=await auth.getStaffSession(env,request,false,{throwOnError:true});
   if(!staff||!auth.hasPermission(staff,permission)||!auth.isSameOrigin(request))throw new Response("Denied",{status:403});
   return staff;
  }
 },
 "../lib/sidebar-menu":{menuNodes:items=>items},
 "../lib/ui-catalog":{capability:(kind,key,verb="view")=>"ui.resource."+kind+"."+key+"."+verb,defaultMenu:()=>[],defaultMenuAliases:{}}
});
const branchRoute=load("app/routes/branches.tsx",{
 "../lib/staff-revocation.server":cut,"../lib/auth.server":auth,
 "../lib/hardware-permissions":{hardwareRights:{}},
 "../lib/db":{},"../components/BranchWorkspace":{},"../lib/pop-mode":{},"../lib/pop-setup.server":{},"../lib/pop-client-switch.server":{},"../lib/pop-identity.server":{},
 "react-router":{},"react/jsx-runtime":{}
});
const password=crypto.randomUUID();
const {passwordHash,passwordSalt,iterations}=await auth.hashPassword(password);
const origin="https://qa.example.invalid";
for(const mode of ["authoritative","kv"]){
 const db=new DatabaseSync(":memory:");
 db.exec(`
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name,email,role,is_active);
 INSERT INTO staff VALUES(1,'Admin','admin@example.invalid','admin',1),(2,'Staff','staff@example.invalid','staff',1),(3,'Peer','peer@example.invalid','staff',1);
 CREATE TABLE staff_auth(staff_id PRIMARY KEY,password_hash,password_salt,iterations);
 CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_id,login_enabled DEFAULT 1,staff_passkey_required DEFAULT 0,revoked_after_ms DEFAULT 0,changed_by,changed_at,password_created_at);
 CREATE TABLE staff_login_activity(staff_id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy,actor_type,actor_identifier);
 CREATE TABLE staff_geo_active_sessions(session_digest,staff_id,last_verified_ms);
 CREATE TABLE staff_geo_login_policies(staff_id,mode);
 CREATE TABLE staff_branch_scopes(id INTEGER PRIMARY KEY,staff_id,branch_id,pop_id,assigned_by,UNIQUE(staff_id,branch_id,pop_id));
 CREATE TABLE staff_direct_pop_scopes(id INTEGER PRIMARY KEY,staff_id,pop_id,assigned_by,UNIQUE(staff_id,pop_id));
 CREATE VIEW enterprise_staff_scopes AS SELECT id,staff_id,branch_id,pop_id FROM staff_branch_scopes UNION ALL SELECT -id,staff_id,NULL,pop_id FROM staff_direct_pop_scopes;
 CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
 CREATE TABLE customers(id,client_code,status);
 CREATE TABLE customer_portal_auth(customer_id,is_enabled);
 CREATE TABLE branches(id,name,status);
 CREATE TABLE pops(id,name,branch_id,status);
 CREATE TABLE roles(id PRIMARY KEY,role_key,is_active,role_name);
 INSERT INTO roles VALUES(1,'reader',1,'Reader');
 CREATE TABLE staff_role_assignments(staff_id,role_id);
 INSERT INTO staff_role_assignments VALUES(2,1),(3,1);
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,module,permission_key UNIQUE,action,description);
 INSERT INTO permissions(id,module,permission_key,action) VALUES(1,'customers','customers.view','view'),(2,'customers','customers.update','update');
 CREATE TABLE erp_ui_capabilities(resource_kind,resource_key,verb,permission_id UNIQUE);
 CREATE TABLE role_permissions(role_id,permission_id,allowed,PRIMARY KEY(role_id,permission_id));
 INSERT INTO role_permissions VALUES(1,1,1),(1,2,1);
 CREATE TABLE hrm_staff_permission_overrides(staff_id,permission_id,allowed,changed_by,changed_at,PRIMARY KEY(staff_id,permission_id));
 `);
 db.exec(readFileSync("migrations/2026-11-29-staff-session-d1-authority.sql","utf8"));
 db.prepare("INSERT INTO staff_auth VALUES(2,?,?,?)").run(passwordHash,passwordSalt,iterations);
 function prepare(sql,args=[]){return {bind:(...v)=>prepare(sql,v),first:async()=>db.prepare(sql).get(...args)??null,
  all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:db.prepare(sql).run(...args)})};}
 const DB={prepare,batch:async list=>{
  db.exec("BEGIN");
  try{const results=[];for(const stmt of list)results.push(await stmt.run());db.exec("COMMIT");return results;}
  catch(error){db.exec("ROLLBACK");throw error;}
 }};
 const cache=new Map();
 const env={DB,STAFF_SESSION_D1_MODE:mode,PAYMENT_POLICY_MODE:"owner_standalone",
  CACHE:{get:async k=>cache.get(k)??null,put:async(k,v)=>cache.set(k,v),delete:async k=>cache.delete(k)}};
 const context={cloudflare:{env}};
 const request=(token,body,mobile=false)=>new Request(origin+"/api/test",{method:body?"POST":"GET",
  headers:{Origin:origin,"Content-Type":"application/json",...(mobile?{"X-Jupiter-Mobile":"1"}:{}),
   ...(token?mobile?{Authorization:"Bearer "+token}:{Cookie:"jupiter_session="+token}:{})},body:body?JSON.stringify(body):undefined});
 const admin=await auth.createAdminSession(env,1);
 const peer=await auth.createAdminSession(env,3);
 const post=async(route,body,token=admin)=>route.action({context,request:request(token,body)});
 const signIn=async(mobile=false,pw=password)=>{
  await new Promise(resolve=>setTimeout(resolve,5));
  return (mobile?unified:portal).action({context,request:request(null,{identifier:"staff@example.invalid",password:pw},mobile)});
 };
 const blocked=async mobile=>{
  const r=await signIn(mobile);
  assert.equal(r.status,403);assert.equal(r.headers.get("Set-Cookie"),null);
  const body=await r.json();assert.equal(body.mobileToken,undefined);
  assert.equal(body.error,"Your account or permissions are disabled. Please contact administrator.");
 };
 const cookie=async()=>{const r=await signIn();assert.equal(r.status,200);return r.headers.get("Set-Cookie").split(";")[0].split("=")[1];};
 const verify=(token,mobile=false)=>auth.getStaffSession(env,request(token,null,mobile),false,{throwOnError:true});
 const toggle=enabled=>post(controls,{staff_id:2,operation:"set_login_enabled",enabled});
 // Super Admin may switch an Admin's login only; an Admin may not, and nothing else opens up.
 const adminLogin=(id,token,operation="set_login_enabled",extra={})=>post(controls,{staff_id:id,operation,enabled:false,current_password:password,...extra},token);
 db.prepare("INSERT INTO staff_auth VALUES(1,?,?,?)").run(passwordHash,passwordSalt,iterations);
 db.exec("ALTER TABLE staff ADD COLUMN phone; ALTER TABLE customers ADD COLUMN portal_username; CREATE TABLE staff_password_resets(staff_id,used_at)");
 const roleOf=id=>db.prepare("SELECT role FROM staff WHERE id=?").get(id).role;
 const before=[roleOf(1),roleOf(3)];
 db.exec("UPDATE staff SET role='admin' WHERE id IN (1,3)");
 const plainAdmin=await auth.createAdminSession(env,1);
 assert.equal((await adminLogin(3,plainAdmin)).status,403);
 db.exec("UPDATE staff SET role='super_admin' WHERE id=1");
 const superAdmin=await auth.createAdminSession(env,1),target=await auth.createAdminSession(env,3);
 assert.equal((await adminLogin(3,superAdmin,"set_login_enabled",{current_password:"wrong password"})).status,403);
 assert.equal((await adminLogin(3,superAdmin,"set_email",{current_password:"",value:"x@example.invalid"})).status,403);
 const peerEmail=db.prepare("SELECT email FROM staff WHERE id=3").get().email;
 assert.equal((await adminLogin(3,superAdmin,"set_email",{value:"not-an-email"})).status,400);
 assert.equal((await adminLogin(3,superAdmin,"set_email",{value:"staff@example.invalid"})).status,409);
 assert.equal((await adminLogin(3,superAdmin,"set_email",{value:"moved@example.invalid"})).status,200);
 assert.equal((await adminLogin(3,superAdmin,"set_mobile",{value:"1234567"})).status,200);
 assert.equal(db.prepare("SELECT email FROM staff WHERE id=3").get().email,"moved@example.invalid");
 assert.ok(db.prepare("SELECT phone FROM staff WHERE id=3").get().phone==="8800000000000");
 assert.equal((await adminLogin(3,superAdmin,"set_login_id",{login_id:"second.admin"})).status,200);
 assert.equal((await adminLogin(3,superAdmin,"reset_password")).status,200);
 db.prepare("UPDATE staff SET email=?,phone=NULL WHERE id=3").run(peerEmail);
 db.exec("DELETE FROM staff_auth WHERE staff_id=3");
 assert.equal((await adminLogin(1,superAdmin)).status,403);
 assert.equal((await adminLogin(3,superAdmin)).status,200);
 assert.equal(await verify(target),null);
 assert.equal(db.prepare("SELECT login_enabled FROM hrm_staff_account_controls WHERE staff_id=3").get().login_enabled,0);
 db.exec("DELETE FROM hrm_staff_account_controls WHERE staff_id=3; DELETE FROM staff_auth WHERE staff_id=1");
 db.prepare("UPDATE staff SET role=? WHERE id=1").run(before[0]);
 db.prepare("UPDATE staff SET role=? WHERE id=3").run(before[1]);
 const deny=key=>post(overrides,{staff_id:2,permission_key:key,mode:"deny"});
 const web=await cookie(),mobile=(await (await signIn(true)).json()).mobileToken;
 assert.ok(await verify(mobile,true));
 assert.equal((await post(controls,{staff_id:3,operation:"set_login_enabled",enabled:false},web)).status,403);
 assert.equal((await toggle(false)).status,200);
 await blocked(false);assert.equal((await signIn(true,"incorrect")).status,401);
 assert.equal(await verify(web),null);assert.equal((await toggle(true)).status,200);
 assert.equal(await verify(mobile,true),null);
 const active=await cookie();
 assert.equal((await deny("customers.update")).status,200);
 assert.equal(await verify(active),null);
 assert.ok(await verify(peer));
 const readOnly=await cookie();
 assert.deepEqual((await verify(readOnly)).permissions,["customers.view"]);
 assert.equal((await deny("customers.view")).status,200);
 await blocked(true);assert.equal(await verify(readOnly),null);
 db.exec("DELETE FROM hrm_staff_permission_overrides");
 assert.equal((await post(roles,{role_key:"reader",permission_key:"customers.update",allowed:false})).status,200);
 assert.equal(await verify(peer),null);
 const stale=await auth.createAdminSession(env,2);
 db.exec("UPDATE roles SET is_active=0");
 assert.equal(await verify(stale),null);
 db.exec("UPDATE roles SET is_active=1; UPDATE staff SET is_active=0 WHERE id=2");
 await blocked(false);
 db.exec("UPDATE staff SET is_active=1 WHERE id=2");
 // Only staff 2 has the UI-specific grant. Peer and administrator must remain
 // valid while the staff 2 browser and bearer tokens cannot regain validity.
 db.exec(`INSERT INTO roles VALUES(2,'ui-reader',1,'UI reader');
 INSERT INTO staff_role_assignments VALUES(2,2);
 INSERT INTO permissions(id,module,permission_key,action) VALUES(10,'ui_resources','ui.resource.menu.current.view','view'),(11,'ui_resources','ui.resource.menu.retired.view','view');
 INSERT INTO erp_ui_capabilities VALUES('menu','current','view',10),('menu','retired','view',11);
 INSERT INTO role_permissions VALUES(2,10,1),(2,11,1)`);
 const issue=async id=>{await new Promise(r=>setTimeout(r,5));return auth.createAdminSession(env,id);};
 const uiWeb=await issue(2),uiMobile=await issue(2),unrelated=await issue(3);
 assert.ok(await verify(uiWeb));assert.ok(await verify(uiMobile,true));
 const previousCutoff=db.prepare("SELECT revoked_after_ms FROM hrm_staff_account_controls WHERE staff_id=2").get().revoked_after_ms;
 assert.equal((await post(uiRoles,{op:"release",kind:"menu",key:"current",roles:[]})).status,200);
 assert.ok(db.prepare("SELECT revoked_after_ms FROM hrm_staff_account_controls WHERE staff_id=2").get().revoked_after_ms>previousCutoff);
 assert.ok(await verify(unrelated));
 // Regrant before the token is checked; a cutoff, not merely current grants,
 // must prohibit both old token types.
 assert.equal((await post(uiRoles,{op:"restrict",kind:"menu",key:"current",roles:["ui-reader","reader"]})).status,200);
 assert.equal(await verify(uiWeb),null);assert.equal(await verify(uiMobile,true),null);
 assert.ok(await verify(unrelated));
 // An independent retired alias grant is removed by organizer restriction.
 db.exec("INSERT INTO erp_ui_capabilities VALUES('menu','retired','view',11);INSERT INTO role_permissions VALUES(2,11,1)");
 const alias=await issue(2);
 assert.equal((await post(uiRoles,{op:"restrict",kind:"menu",key:"current",roles:["ui-reader","reader"]})).status,200);
 assert.equal(await verify(alias),null);assert.ok(await verify(unrelated));
 // Branch and direct POP scope removals use the actual authenticated action
 // and signed IDs; regrant before verification cannot restore old sessions.
 db.exec("INSERT INTO branches VALUES(5,'Branch','active');INSERT INTO pops VALUES(6,'POP',NULL,'active');INSERT INTO staff_branch_scopes VALUES(8,2,5,NULL,1);INSERT INTO staff_direct_pop_scopes VALUES(9,2,6,1)");
 const branchPost=async fields=>branchRoute.action({context,request:new Request(origin+"/branches",{method:"POST",headers:{Origin:origin,Cookie:"jupiter_session="+admin},body:new URLSearchParams(fields)})});
 for(const [scopeId,regrant] of [[8,{staff_id:"2",branch_id:"5"}],[-9,{staff_id:"2",pop_id:"6"}]]){
  const old=await issue(2);assert.ok(await verify(old));
  assert.equal((await branchPost({intent:"scope-remove",scope_id:String(scopeId)})).status,303);
  assert.equal((await branchPost({intent:"staff-scope",...regrant})).status,303);
  assert.equal(await verify(old),null);assert.ok(await verify(unrelated));
 }
 db.exec("DELETE FROM staff_branch_scopes;DELETE FROM staff_direct_pop_scopes;DELETE FROM staff_role_assignments WHERE role_id=2;DELETE FROM role_permissions WHERE permission_id IN (10,11);DELETE FROM erp_ui_capabilities;DELETE FROM permissions WHERE id IN (10,11)");
 const beforePolicy=await auth.createAdminSession(env,2);
 const rights=await cascade.cascade(env,await verify(admin));
 await rights.save("staff:2","action.customers.view",false,0);
 assert.equal(await verify(beforePolicy),null);
 assert.deepEqual((await auth.interactiveStaff(env,{id:2,role:"staff"},false)).permissions,[]);
 assert.ok(await verify(admin));
 db.exec("INSERT INTO permissions(id,module,permission_key,action) VALUES(3,'legacy','*','all');INSERT INTO role_permissions VALUES(1,3,1);INSERT INTO hrm_staff_permission_overrides(staff_id,permission_id,allowed) VALUES(3,2,0)");
 assert.deepEqual(await auth.currentStaffPermissions(DB,3,"staff"),["customers.view"]);
 db.exec("INSERT INTO hrm_staff_permission_overrides(staff_id,permission_id,allowed) VALUES(3,1,0)");
 assert.deepEqual(await auth.currentStaffPermissions(DB,3,"staff"),[]);
 db.close();
 console.log("PASS staff access, web/mobile login, account, role, per-action and policy revocation:",mode);
}
