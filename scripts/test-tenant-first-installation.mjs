import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {webcrypto} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
import validConfig from "../app/lib/ui-schema.generated.js";
const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
function load(path,imports={}){
 const exports={};const js=ts.transpileModule(read(path),{fileName:path,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
 runInNewContext(js,{exports,module:{exports},crypto:webcrypto,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,Date,Intl,URL,atob,btoa,Response,Request,structuredClone,require:n=>{if(!Object.hasOwn(imports,n))throw Error("Unexpected import "+n);return imports[n];}},{filename:path,timeout:5000});
 return exports;
}
const registry=load("app/config/modules.registry.ts");
const verifier=load("app/server/license/verifier.ts",{"../../config/modules.registry":registry});
const locale=load("app/lib/tenant-localization.ts"),identity=load("app/lib/payment-tenant-policy.server.ts");
const nav=load("app/lib/ui-navigation.ts",{"./inventory-navigation.ts":load("app/lib/inventory-navigation.ts")});
// Exercise the canonical dictionaries in both modules. The isolated loader
// stays fail-closed for every unexpected dependency; no translation stub.
const messages=load("app/locales/index.ts",{"./en":load("app/locales/en.ts"),"./bn":load("app/locales/bn.ts")});
const catalog=load("app/lib/ui-catalog.ts",{"./sidebar-menu":load("app/lib/sidebar-menu.ts",{"../locales":messages}),"../../docs/white-label/jupiter-defaults.json":JSON.parse(read("docs/white-label/jupiter-defaults.json")),"./ui-navigation":nav,"../locales":messages});
const design=load("app/lib/bill-receive-design.ts");
const contract=load("app/lib/ui-contract.ts",{"./bill-receive-design":design,"./ui-schema.generated.js":validConfig,"./ui-catalog":catalog});
const auth={hashPassword:async()=>({passwordHash:"fixture-hash",passwordSalt:"fixture-salt",iterations:100000}),isSameOrigin:req=>req.headers.get("Origin")===new URL(req.url).origin,safeSecretEqual:(a,b)=>a===b};
const packageSync=load("app/lib/tenant-package-sync.server.ts",{"./installation-identity.server":{},"../server/license/verifier":verifier});
const collectorPolicy=load("app/lib/collector-policy.server.ts");
const install=load("app/lib/tenant-installation.server.ts",{"./tenant-package-sync.server":packageSync,"./auth.server":auth,"./payment-tenant-policy.server":identity,"./ui-catalog":catalog,"./ui-contract":contract,"./tenant-localization":locale,"../server/license/verifier":verifier,"./collector-policy.server":collectorPolicy});
const route=load("app/routes/api.bootstrap-admin.tsx",{"../lib/auth.server":auth,"../lib/tenant-installation.server":install});
const key=await webcrypto.subtle.generateKey("Ed25519",true,["sign","verify"]);
const publicKey=Buffer.from(await webcrypto.subtle.exportKey("raw",key.publicKey)).toString("base64url");
const origin="https://erp.example.test",secret="fixture-setup-token-not-a-real-secret";
const claims={version:1,license_id:"fixture-license",tenant_id:"tenant-a",client_name:"Fixture",allowed_domains:["erp.example.test"],allowed_modules:["dashboard"],expires_at:"lifetime"};
async function sign(claims){const bytes=Buffer.from(JSON.stringify(claims)),signature=await webcrypto.subtle.sign("Ed25519",key.privateKey,Buffer.concat([Buffer.from("ERP-LICENSE-V1\n"),bytes]));return bytes.toString("base64url")+"."+Buffer.from(signature).toString("base64url");}
const body={setupToken:secret,license:await sign(claims),organization_name:"Fixture ISP",name:"Initial Admin",email:"admin@example.test",phone:"+447700900123",password:"fixture-password-only",localization:locale.suggestTenantLocalization("US")};
function fixture(id="tenant-a",{countTriggers=false,packageTable=false}={}){
 const sql=new DatabaseSync(":memory:");
 sql.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)");
 sql.exec("PRAGMA foreign_keys=ON;CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT NOT NULL,email TEXT UNIQUE NOT NULL,phone TEXT,role TEXT,is_active INTEGER);CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,before_json TEXT,after_json TEXT);"+["customers","invoices","payments","payment_merchant_accounts","network_ingest_routers","erp_mikrotik_routers","packages","pop_funding","customer_network_devices","roles","permissions","role_permissions"].filter(t=>t!=="permissions"&&t!=="pop_funding").map(t=>"CREATE TABLE "+t+"(id INTEGER PRIMARY KEY);").join("")+"CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);CREATE TABLE pop_funding(id INTEGER PRIMARY KEY,entry_type TEXT);");
 for(const path of ["migrations/0001_staff_auth.sql","migrations/0153_erp_ui_customizer.sql","migrations/2026-11-29-tenant-localization-settings.sql","migrations/2026-11-29-tenant-installation-state.sql"])sql.exec(read(path));
 if(packageTable)sql.exec("CREATE TABLE pops(id INTEGER PRIMARY KEY);"+read("migrations/2026-11-30-signed-package-limits.sql"));
 // countTriggers reports changes the way a host may that counts trigger writes too.
 const total=()=>sql.prepare("SELECT total_changes() n").get().n;
 const stmt=(query,args=[])=>({bind(...v){return stmt(query,v);},async first(){return sql.prepare(query).get(...args)??null;},runSync(){const before=total(),r=sql.prepare(query).run(...args);return {success:true,meta:{changes:countTriggers?total()-before:Number(r.changes)}};}});
 const db={prepare:stmt,async batch(statements){sql.exec("BEGIN");try{const out=statements.map(s=>s.runSync());sql.exec("COMMIT");return out;}catch(e){sql.exec("ROLLBACK");throw e;}}};
 return {sql,env:{DB:db,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:id,PAYMENT_POLICY_DB:{},ERP_INSTALL_MODE:"isolated-d1-v1",ERP_INSTALL_ORIGIN:origin,ERP_LICENSE_PUBLIC_KEY:publicKey,ADMIN_SETUP_TOKEN:secret}};
}
const request=(payload=body,header=origin,url=origin+"/api/bootstrap-admin")=>new Request(url,{method:"POST",headers:{Origin:header,"Content-Type":"application/json"},body:JSON.stringify(payload)});
const perform=(fixture,payload=body,header=origin)=>route.action({request:request(payload,header),context:{cloudflare:{env:fixture.env}}});
const count=(f,t)=>f.sql.prepare("SELECT count(*) n FROM "+t).get().n;
const a=fixture(),b=fixture("tenant-b");
assert.equal(await install.installationReady(a.env,new Request(origin+"/install")),true);
assert.equal(await install.installationReady({...a.env,ERP_INSTALL_MODE:undefined},new Request(origin+"/install")),false);
assert.equal(await install.installationReady(a.env,new Request("https://wrong.example.test/install")),false);
assert.equal((await perform(a,{...body,setupToken:"incorrect"})).status,403);
assert.equal((await perform(a,{...body,license:await sign({...claims,expires_at:"2000-01-01T00:00:00.000Z"})})).status,403);
assert.equal((await perform(b)).status,403);
assert.equal((await perform(a,{...body,localization:{...body.localization,timezone:"Wrong/Zone"}})).status,400);
assert.equal((await perform(a,body,"https://wrong.example.test")).status,403);
assert.equal(count(a,"staff"),0);assert.equal(count(b,"staff"),0);assert.equal(count(a,"settings"),0);assert.equal(count(b,"settings"),0);
const occupied=fixture();occupied.sql.exec("INSERT INTO customers VALUES(1)");
assert.equal((await perform(occupied)).status,409);assert.equal(count(occupied,"customers"),1);assert.equal(count(occupied,"staff"),0);
const rollback=fixture();rollback.sql.exec("CREATE TRIGGER fixture_abort BEFORE INSERT ON erp_ui_revisions BEGIN SELECT RAISE(ABORT,'synthetic failure'); END");
assert.equal((await perform(rollback)).status,503);for(const table of ["staff","staff_auth","auth_bootstrap","tenant_installation_state","tenant_localization_settings","erp_ui_revisions","settings"])assert.equal(count(rollback,table),0,table);
const results=await Promise.all([perform(a),perform(a)]);
assert.deepEqual(results.map(r=>r.status).sort(),[200,201],"A double submit of the same setup reports the finished installation, not an error");
assert.equal((await results.find(r=>r.status===200).json()).already,true);
assert.equal(results.find(r=>r.status===201).headers.has("Set-Cookie"),false);
for(const table of ["staff","staff_auth","auth_bootstrap","tenant_installation_state","tenant_localization_settings","erp_ui_revisions"])assert.equal(count(a,table),1,table);
assert.equal(a.sql.prepare("SELECT role FROM staff").get().role,"super_admin");
assert.equal(a.sql.prepare("SELECT password_hash FROM staff_auth").get().password_hash,"fixture-hash");
assert.equal(a.sql.prepare("SELECT tenant_id FROM tenant_localization_settings").get().tenant_id,"tenant-a");
assert.equal(a.sql.prepare("SELECT json_extract(config_json,'$.branding.companyName') brand FROM erp_ui_revisions").get().brand,"Fixture ISP");
assert.equal(a.sql.prepare("SELECT json_extract(config_json,'$.branding.logoMode') mode FROM erp_ui_revisions").get().mode,"hidden");
assert.equal(a.sql.prepare("SELECT revision_id FROM erp_ui_publication").get().revision_id,1);
const installedControl=a.sql.prepare("SELECT value FROM settings WHERE key=?").get(collectorPolicy.collectorControlKey).value;
assert.equal(installedControl,JSON.stringify(collectorPolicy.collectorControlDefaults()));
assert.equal(count(a,"settings"),1,"Concurrent installation seeds one durable collector policy");
assert.equal(await install.installationReady(a.env,new Request(origin+"/install")),false);
// Retrying after success (lost response) never repeats initialization.
const snapshot=()=>JSON.stringify(["staff","staff_auth","auth_bootstrap","tenant_installation_state","tenant_localization_settings","erp_ui_revisions","settings","erp_audit_logs"].map(t=>a.sql.prepare("SELECT * FROM "+t).all()));
const settled=snapshot(),retry=await perform(a);
assert.equal(retry.status,200);assert.equal((await retry.json()).success,true);assert.equal(snapshot(),settled,"A retry writes nothing");
assert.equal((await perform(a,{...body,email:"other@example.test"})).status,409,"Another administrator cannot claim a finished installation");
assert.equal((await perform(a,{...body,setupToken:"incorrect"})).status,403,"The finished state is shown only with the setup token");
// Synthetic hosts: one that counts trigger writes in meta.changes (the UI
// publish trigger writes two more rows), and a capped signed package.
for(const [label,options,payload] of [["trigger-counted changes",{countTriggers:true},body],
 ["signed package limits",{packageTable:true},{...body,license:await sign({...claims,issued_at_ms:1,limits:{clients:5,routers:5,pops:5}})}]]){
 const f=fixture("tenant-a",options);
 const first=await perform(f,payload);
 assert.equal(first.status,201,label);
 assert.equal(count(f,"tenant_installation_state"),1,label);assert.equal(count(f,"staff"),1,label);
 assert.equal((await perform(f,payload)).status,200,label+": retry");assert.equal(count(f,"staff"),1,label);
 f.sql.close();
}
// Partial results are recovery, not a lock: never a false 409.
const partial=fixture();partial.sql.exec("CREATE TRIGGER fixture_drop_locale AFTER INSERT ON tenant_localization_settings BEGIN DELETE FROM tenant_localization_settings; END");
assert.equal((await perform(partial)).status,503);partial.sql.close();
const explicitOff=JSON.stringify({...collectorPolicy.collectorControlDefaults(),enabled:false,offline_after_seconds:300});
a.sql.prepare("UPDATE settings SET value=? WHERE key=?").run(explicitOff,collectorPolicy.collectorControlKey);
assert.equal((await perform(a)).status,200,"A repeated setup reports completion and writes nothing");
assert.equal(a.sql.prepare("SELECT value FROM settings WHERE key=?").get(collectorPolicy.collectorControlKey).value,explicitOff,"Duplicate setup cannot reset a saved OFF policy");
const preseeded=fixture();
preseeded.sql.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run(collectorPolicy.collectorControlKey,explicitOff);
preseeded.sql.exec("INSERT INTO settings(key,value) VALUES('fixture.unrelated','preserved')");
assert.equal((await perform(preseeded)).status,201,"Explicit preseeded policy remains eligible for fresh installation");
assert.equal(preseeded.sql.prepare("SELECT value FROM settings WHERE key=?").get(collectorPolicy.collectorControlKey).value,explicitOff,"Fresh installation must preserve explicit OFF byte-for-byte");
assert.equal(preseeded.sql.prepare("SELECT value FROM settings WHERE key='fixture.unrelated'").get().value,"preserved");
assert.equal(count(b,"staff"),0);
const audit=JSON.stringify(a.sql.prepare("SELECT * FROM erp_audit_logs").all());
assert.equal(audit.includes(secret)||audit.includes(body.password)||audit.includes(body.license),false);
// Support tokens are explicitly consented, narrowly scoped, hashed, revocable
// and bound to the signed license and the verified registry grant.
a.sql.exec(read("migrations/2026-11-29-tenant-support-consent.sql"));
b.sql.exec(read("migrations/2026-11-29-tenant-support-consent.sql"));
const supportAuth={...auth,getStaffSession:async env=>env.actor??null,hasPermission:(actor,key)=>actor.permissions.includes("*")||actor.permissions.includes(key),digestHex:async value=>Buffer.from(await webcrypto.subtle.digest("SHA-256",Buffer.from(value))).toString("hex")};
const support=load("app/lib/tenant-support-consent.server.ts",{"./auth.server":supportAuth,"./payment-tenant-policy.server":identity,"../server/license/verifier":verifier});
const control=new DatabaseSync(":memory:");
control.exec("CREATE TABLE saas_tenants(tenant_id TEXT,state TEXT);CREATE TABLE saas_licenses(tenant_id TEXT,starts_at_ms INTEGER,expires_at_ms INTEGER);CREATE TABLE saas_module_grants(tenant_id TEXT,module_key TEXT,enabled INTEGER);CREATE TABLE saas_domains(tenant_id TEXT,hostname TEXT,verified_at_ms INTEGER);INSERT INTO saas_tenants VALUES('tenant-a','active');INSERT INTO saas_licenses VALUES('tenant-a',0,NULL);INSERT INTO saas_module_grants VALUES('tenant-a','support',1);INSERT INTO saas_domains VALUES('tenant-a','erp.example.test',1)");
const controlDb={prepare:q=>({bind:(...args)=>({first:async()=>control.prepare(q).get(...args)??null})})};
const admin={staffId:1,role:"super_admin",permissions:["*"],name:"Fixture",email:"admin@example.test"};
const supportEnv={...a.env,ERP_SUPPORT_MODE:"consent-diagnostics-v1",PAYMENT_POLICY_DB:controlDb,actor:admin};
const management=body=>new Request(origin+"/api/support/consent",body===undefined?{}:{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify(body)});
assert.equal((await support.handleSupportConsent(supportEnv,management({action:"issue",consent:true}))).status,403,"unlicensed support");
const supportLicense=await sign({...claims,allowed_modules:["dashboard","support"]});
a.sql.prepare("UPDATE tenant_installation_state SET signed_license=?").run(supportLicense);
assert.equal((await support.handleSupportConsent({...supportEnv,actor:{...admin,role:"staff"}},management())).status,403);
assert.equal((await support.handleSupportConsent(supportEnv,management({action:"issue",consent:false}))).status,400);
const issued=await support.handleSupportConsent(supportEnv,management({action:"issue",consent:true}));
assert.equal(issued.status,201);const grant=await issued.json();
assert.match(grant.token,/^[A-Za-z0-9_-]{43}$/);
assert.ok(grant.grant.expires_at_ms>Date.now()&&grant.grant.expires_at_ms<=Date.now()+7200000);
assert.equal(a.sql.prepare("SELECT token_digest FROM tenant_support_grants").get().token_digest,await supportAuth.digestHex(grant.token));
assert.equal(JSON.stringify(a.sql.prepare("SELECT * FROM tenant_support_grants").all()).includes(grant.token),false);
assert.equal((await support.handleSupportConsent(supportEnv,management({action:"issue",consent:true}))).status,409);
const diagnostics=()=>new Request(origin+"/api/support/consent-diagnostics",{headers:{Authorization:"Bearer "+grant.token}});
assert.equal((await support.handleSupportDiagnostics({...supportEnv,ERP_SUPPORT_MODE:undefined},diagnostics())).status,404);
assert.equal((await support.handleSupportDiagnostics(supportEnv,new Request(origin+"/api/support/consent-diagnostics?token="+grant.token))).status,403);
assert.equal((await support.handleSupportDiagnostics({...supportEnv,PAYMENT_POLICY_TENANT_ID:"tenant-b"},diagnostics())).status,403);
const diagnostic=await support.handleSupportDiagnostics(supportEnv,diagnostics());
assert.equal(diagnostic.status,200);assert.equal((await diagnostic.json()).scope,"installation.readiness");
assert.equal((await support.handleSupportDiagnostics(supportEnv,diagnostics())).status,429);
control.exec("UPDATE saas_tenants SET state='suspended'");
assert.equal((await support.handleSupportDiagnostics(supportEnv,diagnostics())).status,403);
control.exec("UPDATE saas_tenants SET state='active'");
assert.equal((await support.handleSupportConsent(supportEnv,management({action:"revoke",grant_id:grant.grant.grant_id}))).status,200);
assert.equal((await support.handleSupportDiagnostics(supportEnv,diagnostics())).status,403);
assert.equal(JSON.stringify(a.sql.prepare("SELECT * FROM erp_audit_logs").all()).includes(grant.token),false);
control.close();
for(const f of [a,b,occupied,rollback])f.sql.close();
console.log("PASS isolated first installation: signed tenant/domain/expiry, authorization, empty DB, atomic setup/rollback, durable collector defaults preserving OFF, canonical branding, concurrent claim lock, no auto-login");

const {signPackage}=await import("../apps/control-plane/isp-licenses.mjs");
const encodedPrivate=Buffer.from(await webcrypto.subtle.exportKey("pkcs8",key.privateKey)).toString("base64");
const issueMs=Date.now(),capClaims={...claims,issued_at_ms:issueMs,limits:{clients:1,routers:0,pops:1},expires_at:"lifetime"};
const tokenCap=await signPackage(capClaims,encodedPrivate);
const verifiedCap=await verifier.verifyLicense(tokenCap,publicKey,{tenantId:claims.tenant_id,origin});
assert.equal(verifiedCap.status,"active");
assert.equal((await verifier.verifyLicense(tokenCap,publicKey,{tenantId:"other",origin})).status,"invalid");
assert.equal((await verifier.verifyLicense(await signPackage({...capClaims,limits:{clients:-1,routers:0,pops:1}},encodedPrivate),publicKey,{tenantId:claims.tenant_id,origin})).status,"invalid");
const quotas=new DatabaseSync(":memory:");
quotas.exec("CREATE TABLE customers(id INTEGER PRIMARY KEY);CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY);CREATE TABLE pops(id INTEGER PRIMARY KEY);CREATE TABLE tenant_installation_state(tenant_id TEXT PRIMARY KEY,signed_license TEXT);");
quotas.exec(read("migrations/2026-11-30-signed-package-limits.sql"));
quotas.prepare("INSERT INTO tenant_installation_state VALUES(?,?)").run(claims.tenant_id,tokenCap);
const quotaDb={prepare(sql){return {bind(...v){return {run:()=>quotas.prepare(sql).run(...v)}}}}};
packageSync.packageWrite(quotaDb,claims.tenant_id,verifiedCap.claims,tokenCap).run();
quotas.exec("INSERT INTO customers DEFAULT VALUES;INSERT INTO pops DEFAULT VALUES");
for(const table of ["customers","erp_mikrotik_routers","pops"])assert.throws(()=>quotas.exec("INSERT INTO "+table+" DEFAULT VALUES"),/resource limit/);
console.log("Control-plane Ed25519 package, tenant binding and atomic client/router/POP quotas passed");
