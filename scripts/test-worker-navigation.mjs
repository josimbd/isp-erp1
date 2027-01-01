// Exercise the built Worker at the HTTP boundary, including React Router's transport.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

registerHooks({resolve(id, context, next) {
  return id === "cloudflare:sockets"
    ? {url:"data:text/javascript,export function connect(){throw Error('Unexpected connection')}", shortCircuit:true}
    : next(id, context);
}});
const { default: worker } = await import("../build/server/index.js");
const origin = JSON.parse(readFileSync("app/config/license-authority.json","utf8")).authority;
const token = randomBytes(32).toString("hex");
let role = "staff";
let grantedPermissions=[];
const scopes = new DatabaseSync(":memory:");
scopes.exec(`
  CREATE TABLE staff(id INTEGER PRIMARY KEY);
  CREATE TABLE pops(id INTEGER PRIMARY KEY, branch_id INTEGER);
  CREATE TABLE staff_branch_scopes(staff_id INTEGER, branch_id INTEGER, pop_id INTEGER);
  INSERT INTO staff VALUES (1);
  INSERT INTO pops VALUES (7,NULL);
`);
for (const name of ["2026-12-02-direct-pop-scopes.sql", "2026-12-02-hardware-permissions.sql"]) {
  scopes.exec(readFileSync(new URL("../migrations/"+name, import.meta.url), "utf8"));
}
let workspaceEnabled=true;
const env = {
  PAYMENT_POLICY_MODE:'owner_standalone', MASTER_INSTALLATION:'true', STAFF_WEBAUTHN_ORIGIN:origin,
  CACHE: { delete:async key=>assert.equal(key,"auth:session:"+token),get: async key => key === "auth:session:" + token ? JSON.stringify({staffId:1,createdAt:Date.now()}) : null },
  DB: { prepare(sql) {
    if (sql === "SELECT 1 AS ready FROM sqlite_master WHERE type='table' AND name=?" ||
        (/\bFROM enterprise_staff_scopes sc\s+LEFT JOIN scope_hardware_permissions p\b/i.test(sql)||
         sql==="SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1"||
         sql==="SELECT branch_id,pop_id FROM enterprise_staff_scopes WHERE staff_id=? ORDER BY branch_id,pop_id")) {
      const statement = scopes.prepare(sql);
      return {bind: (...args) => ({
        first: async () => statement.get(...args) ?? null,
        all: async () => ({results: statement.all(...args)})
      })};
    }
    return {
      bind(){return this;},
      async first() {
        if(sql==="SELECT id,name,role FROM staff WHERE id=? AND is_active=1")return {id:1,role,name:"Test"};
        if (sql.includes("FROM staff s LEFT JOIN hrm_staff_account_controls")) {
          return {id:1, role, name:"Test", email:"test@example.test", is_active:1, login_enabled:1, revoked_after_ms:0};
        }
        if (sql.includes("erp_ui_publication") || sql.includes("FROM settings") || sql.includes("FROM pop_view_sessions")) return null;
        throw Error("Unexpected query: " + sql);
      },
      async all() {
        if (sql.includes("FROM settings WHERE key>=? AND key<?")) return {results: workspaceEnabled?[]:[{key:"enterprise.owner_standalone.mikrotik_workspace",value:"off"}]};
        if(sql.startsWith("SELECT DISTINCT p.permission_key FROM staff_role_assignments"))return {results:grantedPermissions.map(permission_key=>({permission_key}))};
        if (sql.includes("staff_role_assignments") || sql.includes("hrm_staff_permission_overrides")) return {results:[]};
        throw Error("Unexpected query: " + sql);
      }
    };
  } }
};
const request = (path, options={}) => worker.fetch(new Request(origin+path, options),env,{});
const installer=await request("/downloads/collector-node.py");
assert.equal(installer.status,200);
const py=await installer.text();
assert.match(py,/^#!\/usr\/bin\/env python3/);assert.match(py,/^def host_health\(/m);
assert.equal((await request("/api/collector/node",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"})).status,401);
for (const page of ["/customers?status=active", "/customers/inactive-pending", "/billing/list", "/my-profile", "/client", "/client/login"]) {
  const response=await request(page);
  assert.equal(response.status,302);
  assert.equal(response.headers.get("Location"),origin+"/login");
}
for (const [path,login] of [
  ["/_root.data","/login"], ["/customers.data?status=active","/login"], ["/customers/inactive-pending.data","/login"], ["/billing/list.data","/login"],
  ["/client.data","/login"], ["/client/usage.data","/login"], ["/client/login.data","/login"]
]) {
  const res=await request(path);
  assert.equal(res.status,204,path);
  assert.equal(res.headers.get("X-Remix-Redirect"),login,path);
  assert.equal(res.headers.get("X-Remix-Reload-Document"),"true");
  assert.equal(await res.text(),"");
}
for (const path of ["/login.data", "/client/register.data", "/forgot-password.data"]) {
  const response=await request(path);
  assert.equal(response.status,200,path);
  assert.equal(response.headers.get("X-Remix-Response"),"yes");
  assert.match(response.headers.get("content-type"),/text\/x-script/);
  assert.ok((await response.text()).length);
}
const expiry=await request("/internet-expired",{headers:{Accept:"text/html"}});
assert.equal(expiry.status,200);
const expiryHtml=await expiry.text();
assert.ok(expiryHtml.includes("Bill Due")&&expiryHtml.includes("/client#billing-payment"));
assert.equal(expiry.headers.get("Location"),null);
assert.equal((await request("/internet-expired/other")).status,302);
assert.notEqual((await request("/internet-expired",{method:"POST"})).status,200);
const manifest=await request("/__manifest?paths=%2Fcustomers&version=old");
assert.equal(manifest.status,204);
assert.equal(manifest.headers.get("X-Remix-Reload-Document"),"true");
assert.equal((await request("/__manifest",{method:"POST"})).status,405);
assert.equal((await request("/api/dashboard")).status,401);
const deniedSession=await request("/api/dashboard",{headers:{Authorization:"Bearer "+token}});
assert.equal(deniedSession.status,401);
assert.equal(deniedSession.headers.get("X-Jupiter-Staff-Session"),"expired");
assert.equal((await deniedSession.json()).should_logout,true);
// Preserve a valid session for the independent per-route 403 assertions.
grantedPermissions=["billing.view"];
for (const [path,permission] of [["/_root.data","dashboard.view"],["/network/nms.data","network.nms.view"],["/customers.data","customers.view"]]) {
  const response=await request(path,{headers:{Authorization:"Bearer "+token}});
  assert.equal(response.status,403,path);
  assert.equal((await response.json()).required_permission,permission,path);
}
console.log("PASS Worker navigation: public login data, staff/client redirects, expired tabs, role checks, protected APIs.");


role="admin";
// A branch-scoped admin cannot use a POP's grant until explicitly assigned there.
scopes.exec(`
  INSERT INTO staff_branch_scopes VALUES (1,3,NULL);
  INSERT INTO scope_hardware_permissions VALUES ('branch:3','[]'),('pop:7','["mikrotik.view"]');
`);
const setupRequest = () => request("/modules/mikrotik/telemetry/setup", {headers:{Authorization:"Bearer "+token,Accept:"text/html"}});
assert.equal((await setupRequest()).status,403,"Scoped admin cannot regain wildcard access without a live network view grant");
grantedPermissions=["network.mikrotik.view"];
workspaceEnabled=false;
assert.equal((await setupRequest()).status,404);
workspaceEnabled=true;
const denied = await setupRequest();
assert.equal(denied.status,403);
assert.equal((await denied.json()).error,"Hardware permission denied");
scopes.exec("INSERT INTO staff_direct_pop_scopes(staff_id,pop_id) VALUES(1,7)");
assert.equal((await setupRequest()).status,200);
grantedPermissions=["billing.view"];
const revokedNetwork=await setupRequest();
assert.equal(revokedNetwork.status,403,"Hardware grant cannot revive revoked ordinary permission");
assert.equal((await revokedNetwork.json()).required_permission,"network.mikrotik.view");
grantedPermissions=["customers.view"];
for(const [path,method,permission] of [
 ["/customers/new","GET","customers.create"],["/customers/9/edit.data","GET","customers.update"],
 ["/api/payments","POST","payments.create"],["/api/customers","POST","customers.create"]
]){
 const response=await request(path,{method,headers:{Authorization:"Bearer "+token,Origin:origin}});
 assert.equal(response.status,403,path);
 assert.equal(response.headers.get("X-Jupiter-Staff-Session"),null);
 assert.equal((await response.json()).required_permission,permission);
}
scopes.exec("DELETE FROM staff_branch_scopes; DELETE FROM staff_direct_pop_scopes");
// Exercise the compiled routes: React Router wraps route exports with its own props.
for(const [path,section] of [
  ["/network","olt-topology-details"],
  ["/modules/mikrotik/telemetry/setup","mikrotik-agent-setup"],
  ["/modules/mikrotik/telemetry/live","mikrotik-operations"]
]){
  const response=await request(path,{headers:{Authorization:"Bearer "+token,Accept:"text/html"}});
  assert.equal(response.status,200,path);
  const html=await response.text();
  for(const marker of ["olt-topology-details","mikrotik-agent-setup","mikrotik-operations"]){
    assert.equal(html.includes('id="'+marker+'"'),marker===section,path+" renders "+marker);
  }
  assert.ok(!html.includes('class="mikrotik-workspace-tabs"'),"no second router navigation bar");
}
console.log("PASS compiled Worker renders distinct diagram, telemetry setup and live monitoring pages.");

// Standalone mode dispatches only installed, origin-bound monitoring requests
// through the same session, agent, and permission checks as integrated ERP.
let installation="fixture-monitor",monitorPageLocked=false;
const isolated={...env,ISP_PRODUCT_MODE:"monitoring",ERP_INSTALL_ORIGIN:origin,PAYMENT_POLICY_MODE:"central_managed",
  PAYMENT_POLICY_TENANT_ID:"fixture-monitor",PAYMENT_POLICY_DB:{prepare(sql){
    if(/^SELECT blocked,public_key,last_signed_ms FROM saas_installation_guard WHERE tenant_id=\?$/.test(sql))
      return {bind(tenant){assert.equal(tenant,"fixture-monitor");return {first:async()=>null};}};
    return {bind(tenant){assert.equal(tenant,"fixture-monitor");return {all:async()=>{
      if(sql.includes("FROM saas_enterprise_controls"))return {results:monitorPageLocked?[{control_key:"level.page.network-nms",policy:"locked"}]:[]};
      if(sql.includes("FROM saas_module_grants"))return {results:[{module_key:"mikrotik"},{module_key:"olt_onu"},{module_key:"switch_monitoring"}]};
      if(sql.includes("FROM saas_payment_grants"))return {results:[]};
      throw Error("Unexpected monitoring registry query: "+sql);
    }};}};
  }},DB:{prepare(sql){
    if(sql.includes("FROM tenant_installation_state"))return {all:async()=>({results:[{tenant_id:installation}]})};
    return env.DB.prepare(sql);
  }}};
const monitor=(path,opts={})=>worker.fetch(new Request(origin+path,opts),isolated,{});
assert.equal((await monitor("/")).headers.get("location"),origin+"/network/nms");
assert.equal((await monitor("/_root.data")).headers.get("X-Remix-Redirect"),"/network/nms");
monitorPageLocked=true;
assert.equal((await monitor("/network/nms")).status,403,"Allowed product route still obeys the module policy lock");
monitorPageLocked=false;
assert.equal((await monitor("/network/nms")).status,302,"Enabled monitoring page still requires login");
for(const path of ["/billing/list","/billing/list.data","/client","/api/payments","/api/global-search"]){
  assert.equal((await monitor(path,{headers:{Authorization:"Bearer "+token}})).status,404,path);
}
const otherHost=await worker.fetch(new Request("https://other.test/network/nms"),isolated,{});
assert.equal(otherHost.status,403);
assert.equal(otherHost.headers.get("X-ERP-License"),"locked");
assert.equal((await monitor("/api/nms")).status,401);
assert.equal((await monitor("/api/nms/ingest",{method:"POST"})).status,401);
installation="other";assert.equal((await monitor("/api/nms")).status,503);
console.log("PASS standalone monitoring origin and installation checks, product routes, agent and staff authentication.");
await import("./fixtures/compiled-license-check.mjs").then(m=>m.checkLicense(worker));
