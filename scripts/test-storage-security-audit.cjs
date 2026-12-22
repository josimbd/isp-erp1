
const ts=require("typescript");
const fs=require("node:fs"); const source=path=>fs.readFileSync(new URL(path,require("node:url").pathToFileURL(__filename)),"utf8");
const assert=require("node:assert/strict");
const {DatabaseSync}=require("node:sqlite");
const sources={auth:source("../app/lib/auth.server.ts"),login:source("../app/lib/staff-login.server.ts"),audit:source("../src/core/auditLogger.ts"),auditApi:source("../app/routes/api.security-activity.tsx"),auditUi:source("../app/routes/security-activity.tsx"),access:source("../app/lib/master-settings-access.server.ts"),schema:source("../migrations/2026-11-29-staff-session-d1-authority.sql"),customer:source("../migrations/0011_customer_audit_logs.sql")};
function compile(code,imports={}){const m={exports:{}};const x=ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});assert.deepEqual(x.diagnostics.filter(x=>x.category===ts.DiagnosticCategory.Error),[]);new Function("exports","module","require",x.outputText)(m.exports,m,p=>{if(!Object.hasOwn(imports,p))throw Error("unexpected "+p);return imports[p]});return m.exports}
const transpiled=ts.transpileModule(sources.auditUi,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});assert.deepEqual(transpiled.diagnostics.filter(x=>x.category===ts.DiagnosticCategory.Error),[]);
const db=new DatabaseSync(":memory:");db.exec(`CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,role TEXT,is_active INTEGER);
CREATE TABLE staff_auth(staff_id INTEGER,password_hash TEXT,password_salt TEXT,iterations INTEGER);
CREATE TABLE hrm_staff_account_controls(staff_id INTEGER,login_id TEXT,login_enabled INTEGER);
CREATE TABLE staff_login_activity(staff_id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy,actor_type,actor_identifier);
CREATE TABLE enterprise_staff_scopes(staff_id);
CREATE TABLE staff_branch_scopes(staff_id);
CREATE TABLE staff_direct_pop_scopes(staff_id);
CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,before_json TEXT,after_json TEXT,created_at TEXT);
INSERT INTO staff VALUES(1,'Root','admin@example.test','admin',1),(2,'Scoped','scope@example.test','admin',1);
INSERT INTO staff_auth VALUES(1,'hash','salt',1),(2,'hash','salt',1);`);
db.exec(sources.schema);db.exec(sources.customer);
function prepare(sql){let args=[];return {bind(...a){args=a;return this},async first(){return db.prepare(sql).get(...args)||null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){return {meta:db.prepare(sql).run(...args)}}}}
const DB={prepare,async batch(stmts){db.exec("BEGIN");try{const r=[];for(const s of stmts)r.push(await s.run());db.exec("COMMIT");return r}catch(e){db.exec("ROLLBACK");throw e}}};
const cache=new Map(),CACHE={get:async k=>cache.get(k),put:async(k,v)=>cache.set(k,v),delete:async k=>cache.delete(k)};
const env={DB,CACHE,PAYMENT_POLICY_MODE:"owner_standalone",STAFF_SESSION_D1_MODE:"authoritative"};
const auth=compile(sources.auth);
let factor=false, sessionCount=0;
const login=compile(sources.login,{"./auth.server":{...auth,verifyPassword:async p=>p==="valid",staffGeoPolicyMode:async()=>"disabled",createAdminSession:async()=>{sessionCount++;return "test-token"},isSameOrigin:()=>true},"./login-location.server":{loginLocationRequired:async()=>false,loginFix:()=>null},"./staff-network-guard.server":{checkNetworkGuard:async()=>null},"./hrm-login-geofence":{},"./staff-webauthn.server":{configuredPasskeyScope:()=>({origin:"https://erp.example.test",rpId:"example.test"}),readPasskeyRequirement:async()=>({required:factor,schemaReady:false}),loadStaffPasskey:async()=>({origin:"https://erp.example.test",credential_id:"fake"}),issueNativeChallenge:async()=>({fake:true}),consumeNativeAssertion:async()=>false,consumeNativeRecoveryCode:async(_db,_scope,_hash,code)=>code==="valid"}})
const runLogin=(password,mfa)=>login.handleStaffLogin({request:new Request("https://erp.example.test/api/login",{method:"POST",headers:{"Content-Type":"application/json","CF-Connecting-IP":"198.51.100.10"},body:JSON.stringify({email:"admin@example.test",password,mfa})}),context:{cloudflare:{env}}})
;(async()=>{
for(let i=0;i<5;i++)assert.equal((await runLogin("wrong")).status,401);
assert.equal((await runLogin("valid")).status,429);
assert.equal(sessionCount,0);
db.exec("DELETE FROM staff_auth_login_limits");factor=true;
for(let i=0;i<7;i++)assert.equal((await runLogin("valid")).status,428);
assert.equal(db.prepare("SELECT count(*) FROM staff_auth_login_limits WHERE bucket_key LIKE 'account:%'").get()["count(*)"],0);
assert.equal((await runLogin("valid",{method:"recovery",code:"valid"})).status,200);
assert.equal(sessionCount,1);
for(let i=0;i<5;i++)assert.equal((await runLogin("valid",{method:"recovery",code:"wrong"})).status,401)
assert.equal((await runLogin("valid")).status,429);
db.exec("DELETE FROM staff_auth_login_limits");
const key=await auth.digestHex("acct"),ip=await auth.digestHex("ip"),now=Date.now();
const a=await auth.reserveStaffPasswordQuota(env,key,ip,now);
await auth.reserveStaffPasswordQuota(env,key,ip,now);
await auth.releaseStaffPasswordQuota(env,a);
assert.equal(db.prepare("SELECT attempts FROM staff_auth_login_limits WHERE bucket_key=?").get("account:"+key).attempts,1);
assert.equal(db.prepare("SELECT attempts FROM staff_auth_login_limits WHERE bucket_key=?").get("ip:"+ip).attempts,2);
const next=await auth.reserveStaffPasswordQuota(env,key,ip,now+900001);
await auth.releaseStaffPasswordQuota(env,a); // old window cannot reduce new reservation
assert.equal(db.prepare("SELECT attempts FROM staff_auth_login_limits WHERE bucket_key=?").get("account:"+key).attempts,1);
for(let i=0;i<7;i++)assert.equal(await auth.reserveStaffLoginQuota(env,key,ip,now+900001),true)
assert.equal(await auth.reserveStaffLoginQuota(env,key,ip,now+900001),false)
delete env.STAFF_SESSION_D1_MODE;factor=false;cache.clear();
for(let i=0;i<5;i++)assert.equal((await runLogin("wrong")).status,401);
assert.equal((await runLogin("valid")).status,429);
console.log("PASS canonical password 5-failure D1 and legacy KV, valid passkey challenge, MFA failure cap, success, IP reservation, stale window/refund and existing enrollment threshold");
const access=compile(sources.access,{"./payment-tenant-policy.server":{paymentPortalTenant:e=>e.PAYMENT_POLICY_MODE==="owner_standalone"?"owner_standalone":null},"./enterprise-controls.server":{},"./master-settings-groups":{}});
const audit=compile(sources.audit,{"../../app/lib/master-settings-access.server":access});
const admin={staffId:1,role:"admin"},scoped={staffId:2,role:"admin"};
db.exec(`INSERT INTO staff_branch_scopes VALUES(2);INSERT INTO erp_audit_logs VALUES(1,1,'invoice.manual.create','billing','invoice','1','bad-secret','bad-secret','2026-01-03');
INSERT INTO erp_audit_logs VALUES(2,1,'storage.provider.credentials.save','storage','provider_profile','fake-secret','bad-secret','bad-secret','2026-01-02');
INSERT INTO erp_audit_logs VALUES(3,1,'license.changed','security','commercial_license','a0123456-1234-1234-1234-abcdef123456','bad-secret','bad-secret','2026-01-01');
INSERT INTO erp_audit_logs VALUES(4,1,'other','network','router','4','bad-secret','bad-secret','2026-01-01');
INSERT INTO customer_audit_logs (customer_id,actor_staff_id,action,changes_json,created_at) VALUES (42,1,'update','bad-secret','2026-01-04');`);
let rows=await audit.readOperationalAudit(env,admin);
assert.equal(rows.length,4);assert.equal(rows[0].source,"customer");assert.equal(rows.find(x=>x.module==="storage").entity_id,null);assert.equal(JSON.stringify(rows).includes("secret"),false);
await assert.rejects(()=>audit.readOperationalAudit(env,scoped),x=>x.status===403);await assert.rejects(()=>audit.readOperationalAudit(env,{staffId:2,role:"staff"}),x=>x.status===403);
assert.equal((await audit.readOperationalAudit(env,admin,1)).length,1);
let current=null;
const api=compile(sources.auditApi,{"../lib/auth.server":{getStaffSession:async()=>current,hasPermission:()=>false},"../../src/core/auditLogger":audit});
const get=()=>api.loader({request:new Request("https://erp.example.test/api/security-activity?view=audit"),context:{cloudflare:{env}}});
assert.equal((await get()).status,401);current=scoped;assert.equal((await get()).status,403);current=admin;assert.equal((await get()).status,200);assert.equal(typeof api.action,"undefined");
console.log("PASS canonical audited row ordering, actor metadata, sensitive identifier and JSON exclusion, scoped/unauthorized rejection, bounded view and no write action");
})().catch(e=>{console.error(e);process.exitCode=1})
