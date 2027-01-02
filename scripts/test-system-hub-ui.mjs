/** Synthetic SSR + metadata projection tests. No real D1, HTTP, secret, provider,
 * repository mutation or external browser session. The component itself renders. */
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import * as router from "react-router";
import * as jsx from "react/jsx-runtime";
import {build} from "esbuild";

function load(path,deps){
 const result=ts.transpileModule(readFileSync(path,"utf8"),{fileName:path,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});
 assert.deepEqual(result.diagnostics,[],path);
 const exports={};
 new vm.Script(result.outputText,{filename:path}).runInNewContext({exports,Date,Response,Request,URL,fetch:()=>{throw Error("Fixture attempted network")},require(name){if(!Object.hasOwn(deps,name))throw Error("Unexpected dependency "+name);return deps[name];}});
 return exports;
}
let language="en",root={platformOwner:true,hiddenMenuPaths:["/storage-governance"]};
const displayFormat=load("app/lib/display-format.ts",{});
const {CommercialLifecycleWorkspace}=load("app/components/CommercialLifecycleWorkspace.tsx",{react:React,"react/jsx-runtime":jsx,"react-router":router,"../lib/display-format":displayFormat});
const {ModuleHealth}=load("app/components/ModuleHealth.tsx",{react:React,"react/jsx-runtime":jsx,"../lib/display-format":displayFormat,"../config/module-names":load("app/config/module-names.ts")});
const {SystemHubWorkspace}=load("app/components/SystemHubWorkspace.tsx",{
 react:React,"react/jsx-runtime":jsx,"react-router":{...router,useRevalidator:()=>({state:"idle",revalidate(){throw Error("No mutation in SSR")}}),useNavigation:()=>({state:"idle"}),useRouteLoaderData:()=>root},
 "../lib/use-ui-language":{useUiLanguage:()=>({language})},
 "../lib/passkey-browser":{authenticateBrowserPasskey:()=>{throw Error("No credential request during SSR")}},
 "./CommercialLifecycleWorkspace":{CommercialLifecycleWorkspace},
 "./ModuleHealth":{ModuleHealth},
 "./LicenseManager":{LicenseManager:()=>null},
 "./SystemHubAiTraining":load("app/components/SystemHubAiTraining.tsx",{react:React,"react/jsx-runtime":jsx,"react-router":router}),
 "./SystemHubSmsResale":load("app/components/SystemHubSmsResale.tsx",{react:React,"react/jsx-runtime":jsx,"react-router":router}),
 "./SystemHubGatewayCenter":load("app/components/SystemHubGatewayCenter.tsx",{react:React,"react/jsx-runtime":jsx,"react-router":router}),
 "../lib/system-hub-tabs":load("app/lib/system-hub-tabs.ts",{}),
 "../lib/display-format":displayFormat
});
const unlocked={ready:true,pinConfigured:true,unlocked:true,passkeyReady:true,expiresAt:Date.now()+600_000};
const locked={...unlocked,unlocked:false,expiresAt:null};
const poison={section:"vault",metrics:[{label:"SECRET_FIXTURE",value:"DO_NOT_RENDER"}],rows:[{secret:"FORBIDDEN_FIXTURE"}],links:[{to:"/storage-governance",label:"FORBIDDEN_LINK"}]};
const render=(status,section="overview",projection=null,moduleHealthAvailable=false,releaseTracker=null)=>renderToStaticMarkup(React.createElement(router.MemoryRouter,null,React.createElement(SystemHubWorkspace,{data:{status,section,projection,moduleHealthAvailable,releaseTracker}})));
const lockHTML=render(locked,"vault",poison);
assert.match(lockHTML,/Unlock required/);
assert.match(lockHTML,/type="password"/);
assert.doesNotMatch(lockHTML,/SECRET_FIXTURE|DO_NOT_RENDER|FORBIDDEN_FIXTURE|FORBIDDEN_LINK|hub-rail|Commercial lifecycle review/);
assert.match(render(unlocked,"overview",{section:"overview",metrics:[]}),/Commercial lifecycle review/);
const overview={section:"overview",metrics:[]};
for(const platformOwner of [true,false]){
 root={platformOwner,sessionPermissions:["*"],hiddenMenuPaths:[]};
 assert.doesNotMatch(render(unlocked,"overview",overview),/data-hub-module-health|1-Click System Health/);
 assert.doesNotMatch(render(locked,"overview",overview,true),/section=module-health/);
 if(!platformOwner)assert.doesNotMatch(render(unlocked,"overview",overview,true),/section=module-health/);
}
root={platformOwner:true,hiddenMenuPaths:["/storage-governance"]};
const setup=render({...locked,pinConfigured:false});
assert.match(setup,/Set PIN with passkey/);
assert.match(setup,/Current ERP password/);
assert.equal((setup.match(/type="password"/g)||[]).length,3);
const unavailable=render({...locked,ready:false,passkeyReady:false},"vault",poison);
assert.match(unavailable,/Security setup is unavailable/);
assert.doesNotMatch(unavailable,/type="password"|SECRET_FIXTURE|hub-rail/);
const audit=render(unlocked,"audit",poison);
assert.match(audit,/I confirm this read-only, redacted audit review/);
assert.match(audit,/type="password"/);
assert.doesNotMatch(audit,/SECRET_FIXTURE|DO_NOT_RENDER|FORBIDDEN_FIXTURE/);
const safetyBackup={section:"backup",metrics:[],safetyBackup:{status:"review_ready",reason:"ready",retentionDays:30,watermarkPercent:85,capacityBytes:100000,usedBytes:90000,afterBytes:50000,observedAt:"2026-12-29",timeTravelDays:7,timeTravelCheckedAt:"2026-12-29",verifiedArchives:3,fifo:[{id:"synthetic-old",bytes:40000,createdAt:"2026-11-01",verifiedAt:"2026-11-01"}],restores:[{id:"synthetic-good",bytes:40000,createdAt:"2026-12-28",verifiedAt:"2026-12-28"}],destructiveAction:false}};
const safetyHtml=render(unlocked,"backup",safetyBackup);assert.match(safetyHtml,/Mandatory same-account D1 safety backup/);assert.match(safetyHtml,/Preview isolated restore/);assert.match(safetyHtml,/no backup, deletion or restore is executed here/);
assert.doesNotMatch(safetyHtml,/method="post"|name="archive"/);
assert.doesNotMatch(render(locked,"backup",safetyBackup),/Mandatory same-account|Preview isolated restore/);
root={...root,platformOwner:false};assert.doesNotMatch(render(unlocked,"backup",safetyBackup),/Mandatory same-account|Preview isolated restore/);root={...root,platformOwner:true};
assert.doesNotMatch(render(unlocked,"backup",{...safetyBackup,safetyBackup:{...safetyBackup.safetyBackup,status:"HOLD",reason:"stale_or_incomplete"}}),/Preview isolated restore/);
language="bn";assert.match(render(unlocked,"backup",safetyBackup),/বাধ্যতামূলক একই অ্যাকাউন্টের D1 নিরাপত্তা ব্যাকআপ/);language="en";
const nativeRelease={section:"release-tracker",metrics:[],releaseReview:{releaseSha:"c".repeat(40),workerVersion:{id:"12345678-1234-1234-1234-123456789abc",createdAt:null},checkedAt:"2027-01-01T00:00:00Z",repository:"fixture/erp",github:"ok",prs:{state:"ok",rows:[{number:7,title:"Synthetic PR",head:"a".repeat(40),branch:"qa/example",state:"draft"}]},runs:{state:"ok",rows:[]},notes:{state:"ok",rows:[]}}};
const trackerOn={enabled:true,revision:"fixture"},trackerOff={enabled:false,revision:"fixture"};
const releaseHtml=render(unlocked,"release-tracker",nativeRelease,false,trackerOn);
assert.match(releaseHtml,/data-hub-release-tracker/);assert.match(releaseHtml,/12345678-1234-1234-1234-123456789abc/);assert.match(releaseHtml,/Synthetic PR/);
assert.match(releaseHtml,/href="\/system-hub\?section=release-tracker"/);assert.doesNotMatch(releaseHtml,/api\/system-hub\?open=release-tracker|target="_blank"/);
assert.doesNotMatch(render(unlocked,"release-tracker",nativeRelease,false,trackerOff),/data-hub-release-tracker|Synthetic PR/);
assert.doesNotMatch(render(locked,"release-tracker",nativeRelease,false,trackerOn),/data-hub-release-tracker|Synthetic PR/);
root={...root,platformOwner:false};assert.doesNotMatch(render(unlocked,"release-tracker",nativeRelease,false,trackerOn),/data-hub-release-tracker|Synthetic PR/);root={...root,platformOwner:true};
language="bn";assert.match(render(unlocked,"release-tracker",nativeRelease,false,trackerOn),/রিলিজ ট্র্যাকার/);language="en";
const vaultProjection={section:"vault",metrics:[{label:"Encrypted payment profiles",value:2}],links:[{to:"/storage-governance",label:"Open native Storage Governance"},{to:"/settings/payments",label:"Open native Payment Gateways"}]};
const vault=render(unlocked,"vault",vaultProjection);
assert.match(vault,/Encrypted payment profiles/);
assert.match(vault,/href="\/settings\/payments"/);
assert.doesNotMatch(vault,/href="\/storage-governance"/);
// One current command-center tab and one current section inside it.
assert.equal((vault.match(/aria-current="page"/g)||[]).length,2);
assert.match(vault,/data-menu-key="system-hub-tab-license"[^>]*aria-current="page"/);
assert.equal((vault.match(/class="hub-tab[ "]/g)||[]).length,8);
root={...root,platformOwner:false};
assert.doesNotMatch(render(unlocked,"vault",vaultProjection),/href="\/settings\/payments"/);
root={...root,platformOwner:true};
language="bn";
assert.match(render(locked),/আনলক করা প্রয়োজন/);
assert.match(render(unlocked,"vault",vaultProjection),/এনক্রিপ্টেড পেমেন্ট প্রোফাইল/);
assert.match(render({...locked,pinConfigured:false}),/পাসকি দিয়ে পিন সেট করুন/);
const css=readFileSync("app/styles/system-hub.css","utf8");
assert.match(css,/@media\(max-width:700px\)/);
assert.match(css,/minmax\(0,1fr\)/);

const queries=[],fixture={staff_id:7,role:"staff",is_active:1,login_enabled:1,account_revoked_after_ms:0,created_at_ms:1760000000000,last_activity_at_ms:1760000000001,expires_at_ms:Date.now()+100000,revoked_at_ms:null,session_digest:"RAW_SESSION_FIXTURE",email:"CONTACT_FIXTURE"};
const fakeDb={prepare(sql){
 const record={sql,args:[]};queries.push(record);
 return {bind(...args){record.args=args;return this;},async first(){assert.match(sql,/count\(\*\)/);return 3;},async all(){
  if(sql.includes("staff_auth_session_records"))return {results:[fixture]};
  if(sql.includes("staff_login_activity"))return {results:[{staff_id:7,role:"staff",event_type:"login_success",ip_address:"198.51.100.42",user_agent:"Chrome/1 UA_SECRET_FIXTURE",created_at:"2026-12-24 00:00:00",name:"CONTACT_FIXTURE",email:"CONTACT_FIXTURE"}]};
  if(sql.includes("erp_audit_logs"))return {results:[{id:1,actor_staff_id:7,module:"system_hub",action:"system_hub.unlock",entity_type:"staff",created_at:"2026-12-24 00:00:00",before_json:"SECRET_PAYLOAD_FIXTURE",after_json:"SECRET_PAYLOAD_FIXTURE"},{id:2,actor_staff_id:7,module:"security",action:"UNRECOGNIZED_FIXTURE",entity_type:"UNRECOGNIZED_FIXTURE",created_at:"2026-12-24 00:00:00"}]};
  throw Error("Unexpected fixture query "+sql);
 }};
}};
let nativeOwner=true;
const {hubProjection,hubAuditReview}=load("app/lib/system-hub-projections.server.ts",{
 "./auth.server":{hasPermission:()=>true},
 "./master-settings-access.server":{platformSettingsOwner:async()=>nativeOwner},
 "./storage-governance.server":{readStorageGovernance:async()=>({d1_bytes:11,d1_usage_percent:25})},
 "./storage-routing-draft.server":{readStorageRoutingDraft:async()=>({draft:{profiles:[]}})}
});
const c={env:{DB:fakeDb},tenant:"fixture-tenant",actor:{staffId:7,role:"super_admin"}};
for(const [section,to,label] of [["constitution","/settings/ai-constitution","Open native AI & System Rules"],["security-monitor","/settings/security-audit-monitor","Open native Platform Security Audit Monitor"]]){
 const start=queries.length; const p=await hubProjection(c,section); assert.equal(queries.length,start);
 assert.equal(p.links?.length,1);assert.equal(p.links?.[0]?.to,to);assert.equal(p.links?.[0]?.label,label);
 language="en";assert.ok(render(unlocked,section,p).includes('href="'+to+'"'));assert.ok(!render(locked,section,p).includes(to));
 root={platformOwner:false,hiddenMenuPaths:[]};assert.ok(!render(unlocked,section,p).includes('href="'+to+'"'));
 root={platformOwner:true,hiddenMenuPaths:[to]};assert.ok(!render(unlocked,section,p).includes('href="'+to+'"'));
 root={platformOwner:true,hiddenMenuPaths:["/storage-governance"]};language="bn";
 assert.ok(render(unlocked,section,p).includes(section==="constitution"?"এআই ও সিস্টেম নিয়ম":"প্ল্যাটফর্ম নিরাপত্তা অডিট"));
 nativeOwner=false;assert.equal((await hubProjection(c,section)).links?.length??0,0);nativeOwner=true;
}
const sessions=await hubProjection(c,"sessions"),json=JSON.stringify(sessions);
assert.match(json,/198\.51\.100\.\*/);
assert.match(json,/"browser":"Chrome"/);
assert.doesNotMatch(json,/198\.51\.100\.42|UA_SECRET_FIXTURE|RAW_SESSION_FIXTURE|CONTACT_FIXTURE/);
const sessionQuery=queries.find(q=>q.sql.includes("staff_auth_session_records")&&q.sql.includes("JOIN"));
assert.deepEqual(sessionQuery.args,["fixture-tenant"]);
assert.ok(queries.find(q=>q.sql.includes("staff_login_activity")).sql.includes("='staff'"));
// Exercise the canonical lifecycle projection on real isolated SQLite, not
// just a mock. Disabled, globally revoked and expired records never count.
const sessionDb=new DatabaseSync(":memory:");
sessionDb.exec(`CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER);CREATE TABLE hrm_staff_account_controls(staff_id INTEGER,login_enabled INTEGER,revoked_after_ms INTEGER);CREATE TABLE staff_auth_session_records(tenant_id TEXT,staff_id INTEGER,created_at_ms INTEGER,last_activity_at_ms INTEGER,expires_at_ms INTEGER,revoked_at_ms INTEGER);CREATE TABLE staff_login_activity(id INTEGER,staff_id INTEGER,actor_type TEXT,event_type TEXT,ip_address TEXT,user_agent TEXT,created_at TEXT);`);
const n=Date.now();
for(let i=1;i<=6;i++){
 sessionDb.prepare("INSERT INTO staff VALUES(?,?,?)").run(i,"staff",i===2?0:1);
 sessionDb.prepare("INSERT INTO hrm_staff_account_controls VALUES(?,?,?)").run(i,i===3?0:1,i===4?n-100:0);
 sessionDb.prepare("INSERT INTO staff_auth_session_records VALUES(?,?,?,?,?,?)").run(i===6?"different-tenant":"fixture-tenant",i,n-200,n-150,i===5?n-1:n+100000,null);
}
sessionDb.prepare("INSERT INTO staff_auth_session_records VALUES(?,?,?,?,?,?)").run("fixture-tenant",1,n-100,n-50,n+100000,n-25);
const wrap={prepare(sql){const bound=(args)=>({first:async col=>sessionDb.prepare(sql).get(...args)?.[col]??null,all:async()=>({results:sessionDb.prepare(sql).all(...args)})});return {...bound([]),bind(...args){return bound(args);}};}};
const realSessions=await hubProjection({...c,env:{DB:wrap}},"sessions");
assert.equal(realSessions.metrics[0].value,1);
assert.deepEqual(Array.from(realSessions.rows,r=>r.status).sort(),["Active","Disabled","Disabled","Expired","Revoked","Revoked"]);
assert.ok(realSessions.rows.every(r=>r.staff_id!==6));sessionDb.close();
const before=queries.length;
const review=await hubProjection(c,"audit");
assert.equal(queries.length,before);
assert.equal(review.section,"audit");
assert.doesNotMatch(JSON.stringify(review),/SECRET_PAYLOAD_FIXTURE/);
const auditRows=await hubAuditReview(c);
assert.match(JSON.stringify(auditRows),/system_hub.unlock/);
assert.doesNotMatch(JSON.stringify(auditRows),/SECRET_PAYLOAD_FIXTURE|UNRECOGNIZED_FIXTURE/);
assert.doesNotMatch(queries.at(-1).sql,/before_json|after_json|session_digest|customer_audit_logs/);
await hubProjection(c,"vault");
assert.ok(queries.some(q=>q.args.includes("fixture-tenant")));
assert.ok(queries.some(q=>q.args.includes("sms_vault:fixture-tenant:")));
assert.ok(queries.some(q=>q.args.includes("storage.provider.credentials.v1.fixture-tenant.")));
console.log("PASS System Hub actual SSR EN/BN setup, unavailable, locked, audit and owner-native visibility; read-only tenant metadata SQL and leakage masks; responsive CSS contract.");

// Actual projection, existing local health probes and configured features in a disposable SQLite database.
const source=await build({entryPoints:["app/lib/module-health-review.server.ts"],bundle:true,write:false,platform:"node",format:"esm",define:{"import.meta.env":JSON.stringify({VITE_JUPITERBD_RELEASE_SHA:"a".repeat(40)})}});
const monitor=await import("data:text/javascript;base64,"+Buffer.from(source.outputFiles[0].contents).toString("base64"));
const healthDb=new DatabaseSync(":memory:");
healthDb.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE staff(id INTEGER);CREATE TABLE customers(id INTEGER);CREATE TABLE payment_settlements(payment_id INTEGER);CREATE TABLE mikrotik_agent_commands(router_id INTEGER);CREATE TABLE hrm_attendance_events(id INTEGER);CREATE TABLE invoices(id INTEGER);INSERT INTO settings VALUES('enterprise.owner_standalone.mikrotik_workspace','off'),('enterprise.owner_standalone.network_device_workspace','on'),('enterprise.owner_standalone.ai_command_center','on'),('sms_module_enabled','0'),('enterprise.other.ai_command_center','SECRET_OTHER_TENANT_FIXTURE'),('sms_api_key','SECRET_PROVIDER_FIXTURE');`);
const healthQueries=[],cacheKeys=[];
const metadataDb={prepare(query){assert.match(query,/^SELECT /);const statement=healthDb.prepare(query);const stmt=(args)=>({bind(...v){return stmt(v)},async first(){return statement.get(...args)??null},async all(){return {results:statement.all(...args)}}});healthQueries.push(query);return stmt([]);}};
const now=Date.now(),cache={async get(key){cacheKeys.push(key);return key.endsWith(":BILLING")?new Date(now-1000).toISOString():key.endsWith(":CLIENT_POP")?new Date(now-25*60*60_000).toISOString():key.endsWith(":AUTH")?new Date(now+60000).toISOString():null;}};
const authority=JSON.parse(readFileSync("app/config/license-authority.json","utf8")).authority;
const ownerCtx={tenant:"owner_standalone",env:{DB:metadataDb,CACHE:cache,PAYMENT_POLICY_MODE:"owner_standalone",MASTER_INSTALLATION:"true",STAFF_WEBAUTHN_ORIGIN:authority},actor:{role:"super_admin",permissions:["roles.manage"],staffId:1},auth:{staff_passkey_required:1},pin:{revision:1},scope:{origin:authority,tenantId:"owner_standalone",staffId:1},credential:{origin:authority}};
for(const denied of [{...ownerCtx,tenant:"foreign"},{...ownerCtx,env:{...ownerCtx.env,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"fixture-tenant",PAYMENT_POLICY_DB:{}}},{...ownerCtx,scope:{...ownerCtx.scope,staffId:9}},{...ownerCtx,env:{...ownerCtx.env,MASTER_INSTALLATION:undefined}},{...ownerCtx,env:{...ownerCtx.env,ERP_INSTALL_MODE:"isolated-d1-v1"}},{...ownerCtx,env:{...ownerCtx.env,STAFF_WEBAUTHN_ORIGIN:"https://wrong.invalid"}},{...ownerCtx,scope:{origin:"https://wrong.invalid"}},{...ownerCtx,credential:null},{...ownerCtx,pin:null},{...ownerCtx,actor:{...ownerCtx.actor,role:"admin"}},{...ownerCtx,actor:{...ownerCtx.actor,permissions:[]}}]){
 assert.equal(monitor.moduleHealthAllowed(denied),false);await assert.rejects(()=>monitor.moduleHealthReview(denied),e=>e.status===403);
}
assert.equal(healthQueries.length,0);assert.equal(cacheKeys.length,0);
const result=await monitor.moduleHealthReview(ownerCtx);
assert.equal(result.releaseSha,"a".repeat(40));assert.equal(result.rollback,"HOLD");assert.equal(result.mutations,false);assert.equal(result.overviewControl,null,"roles.manage without dashboard.view never exposes setting controls");
assert.equal(result.modules.length,26);assert.equal(result.features.length,Object.keys(JSON.parse(readFileSync("app/config/enterprise-features.json","utf8"))).length+1);assert.ok(result.features.some(row=>row.id==="quick_setup_wizard"));
const row=id=>result.modules.find(row=>row.id===id),flag=id=>result.features.find(row=>row.id===id);
assert.equal(row("billing").health,"recent_error");assert.equal(row("billing").recentErrorMinimum,1);
assert.equal(row("clients").health,"stale");assert.equal(row("clients").recentErrorMinimum,null);
assert.equal(row("auth").health,"unknown");assert.equal(row("auth").lastErrorAt,null);
assert.equal(row("olt_onu").health,"unavailable");assert.equal(row("olt_onu").lastErrorAt,null);
assert.equal(row("mikrotik").health,"not_checked");assert.equal(row("notifications").health,"not_checked");
assert.equal(row("inventory").configuration,"entitled");assert.equal(row("inventory").health,"unknown");
assert.equal(flag("mikrotik_workspace").configuration,"disabled");assert.equal(flag("sms_module").configuration,"disabled");assert.equal(flag("ai_command_center").configuration,"active");
assert.ok(!healthQueries.some(q=>q.includes("mikrotik_agent_commands")));assert.ok(!cacheKeys.some(key=>/MIKROTIK_API|SMS_SWITCH/.test(key)));
assert.ok(cacheKeys.every(key=>key.startsWith("module-health:v1:owner_standalone:")));
assert.doesNotMatch(JSON.stringify(result),/SECRET_|ticket|invoice_id|router_id|staff_id|private|stack/i);
const report={section:"module-health",metrics:[],moduleHealth:result};
language="en";root={platformOwner:true,hiddenMenuPaths:[]};
const monitorHtml=render(unlocked,"module-health",report,true);
assert.match(monitorHtml,/Module Health &amp; Safe Update Monitor/);assert.match(monitorHtml,/HOLD — rollback verification required/);assert.match(monitorHtml,/At least one error in 24h/);assert.doesNotMatch(monitorHtml,/name="pin"|type="submit"|Retry job|SECRET_|method="post"/);
assert.doesNotMatch(render(locked,"module-health",report,true),/module-health-review|HOLD — rollback|section=module-health/);
root={platformOwner:false,hiddenMenuPaths:[]};assert.doesNotMatch(render(unlocked,"module-health",report,true),/module-health-review|section=module-health|HOLD — rollback|Module Health &amp; Safe Update Monitor/);
root={platformOwner:true,hiddenMenuPaths:[]};assert.doesNotMatch(render(unlocked,"module-health",report,false),/module-health-review|section=module-health/);
language="bn";assert.match(render(unlocked,"module-health",report,true),/মডিউল স্বাস্থ্য ও নিরাপদ আপডেট/);
healthQueries.length=0;cacheKeys.length=0;
healthDb.exec("UPDATE settings SET value='1' WHERE key='sms_module_enabled'");
const smsOn=await monitor.moduleHealthReview(ownerCtx);assert.equal(smsOn.features.find(row=>row.id==="sms_module").configuration,"active");assert.equal(smsOn.modules.find(row=>row.id==="notifications").health,"readable");assert.ok(cacheKeys.includes("module-health:v1:owner_standalone:SMS_SWITCH"));
healthDb.exec("UPDATE settings SET value='invalid' WHERE key='sms_module_enabled'");cacheKeys.length=0;
const smsUnknown=await monitor.moduleHealthReview(ownerCtx);assert.equal(smsUnknown.features.find(row=>row.id==="sms_module").configuration,"unknown");assert.equal(smsUnknown.modules.find(row=>row.id==="notifications").health,"not_checked");assert.ok(!cacheKeys.some(key=>key.endsWith("SMS_SWITCH")));
healthDb.close();console.log("PASS actual primary authority module metadata review: strict owner/PIN/passkey and role, no external access, disabled probe skip, scoped feature settings, stale/error/unknown, no identifiers, SSR EN/BN, no writes or rollback action");
