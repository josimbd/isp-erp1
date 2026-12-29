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
const {SystemHubWorkspace}=load("app/components/SystemHubWorkspace.tsx",{
 react:React,"react/jsx-runtime":jsx,"react-router":{...router,useRevalidator:()=>({revalidate(){throw Error("No mutation in SSR")}}),useNavigation:()=>({state:"idle"}),useRouteLoaderData:()=>root},
 "../lib/use-ui-language":{useUiLanguage:()=>({language})},
 "../lib/passkey-browser":{authenticateBrowserPasskey:()=>{throw Error("No credential request during SSR")}},
 "./CommercialLifecycleWorkspace":{CommercialLifecycleWorkspace},
 "./LicenseManager":{LicenseManager:()=>React.createElement("div",null,"Native license manager fixture")},
 "./ModuleHealth":{ModuleHealth:()=>React.createElement("div",null,"Module health fixture")}
});
const unlocked={ready:true,pinConfigured:true,unlocked:true,passkeyReady:true,expiresAt:Date.now()+600_000};
const locked={...unlocked,unlocked:false,expiresAt:null};
const poison={section:"vault",metrics:[{label:"SECRET_FIXTURE",value:"DO_NOT_RENDER"}],rows:[{secret:"FORBIDDEN_FIXTURE"}],links:[{to:"/storage-governance",label:"FORBIDDEN_LINK"}]};
const render=(status,section="overview",projection=null,releaseTrackerAvailable=false)=>renderToStaticMarkup(React.createElement(router.MemoryRouter,null,React.createElement(SystemHubWorkspace,{data:{status,section,projection,legacyLicenseAvailable:true,moduleHealthAvailable:true,releaseTrackerAvailable}})));
const lockHTML=render(locked,"vault",poison);
assert.match(lockHTML,/Unlock required/);
assert.match(lockHTML,/type="password"/);
assert.doesNotMatch(lockHTML,/SECRET_FIXTURE|DO_NOT_RENDER|FORBIDDEN_FIXTURE|FORBIDDEN_LINK|hub-rail|Commercial lifecycle review/);
assert.doesNotMatch(render(unlocked,"overview",{section:"overview",metrics:[]}),/Commercial lifecycle review|Native license manager fixture/);
assert.match(render(unlocked,"overview",{section:"overview",metrics:[]}),/OFF/);
assert.match(render(unlocked,"licenses",{section:"licenses",metrics:[]}),/Commercial lifecycle review/);
assert.match(render(unlocked,"licenses",{section:"licenses",metrics:[]}),/Native license manager fixture/);
assert.doesNotMatch(render(locked,"licenses",poison),/Native license manager fixture|SECRET_FIXTURE/);
assert.match(render(unlocked,"module-health",{section:"module-health",metrics:[]}),/Module health fixture/);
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
const trackerProjection={section:"release-tracker",metrics:[],externalTrackerUrl:"https://fixture.chatgpt.site/"};
assert.doesNotMatch(render(locked,"release-tracker",trackerProjection,true),/fixture.chatgpt.site|Release &amp; QA Tracker/);
assert.doesNotMatch(render(unlocked,"release-tracker",trackerProjection,false),/fixture.chatgpt.site|Release &amp; QA Tracker/);
const tracker=render(unlocked,"release-tracker",trackerProjection,true);
assert.match(tracker,/href="https:\/\/fixture.chatgpt.site\/" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"/i);
assert.match(tracker,/Manual tracker records are not verified live status/);
assert.match(tracker,/Running Worker response SHA/);
root={...root,platformOwner:false}; assert.doesNotMatch(render(unlocked,"release-tracker",trackerProjection,true),/fixture.chatgpt.site|Release &amp; QA Tracker/);
root={...root,platformOwner:true};
const vaultProjection={section:"vault",metrics:[{label:"Encrypted payment profiles",value:2}],links:[{to:"/storage-governance",label:"Open native Storage Governance"},{to:"/settings/payments",label:"Open native Payment Gateways"}]};
const vault=render(unlocked,"vault",vaultProjection);
assert.match(vault,/Encrypted payment profiles/);
assert.match(vault,/href="\/settings\/payments"/);
assert.doesNotMatch(vault,/href="\/storage-governance"/);
assert.equal((vault.match(/aria-current="page"/g)||[]).length,1);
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
const {hubProjection,hubAuditReview,releaseTrackerUrl}=load("app/lib/system-hub-projections.server.ts",{
 "./auth.server":{hasPermission:()=>true},
 "./master-settings-access.server":{platformSettingsOwner:async()=>nativeOwner},
 "./storage-governance.server":{readStorageGovernance:async()=>({d1_bytes:11,d1_usage_percent:25})},
 "./storage-routing-draft.server":{readStorageRoutingDraft:async()=>({draft:{profiles:[]}})}
});
assert.equal(releaseTrackerUrl("https://fixture.chatgpt.site/"),"https://fixture.chatgpt.site/");
for(const url of ["http://fixture.chatgpt.site/","https://fixture.chatgpt.site.evil.invalid/","https://fixture.chatgpt.site/path","https://user:secret@fixture.chatgpt.site/","https://fixture.chatgpt.site/?secret=token","https://fixture.chatgpt.site/#fragment","https://fixture.chatgpt.site:444/","javascript:alert(1)","https://chatgpt.site/",null])assert.equal(releaseTrackerUrl(url),null);
const c={env:{DB:fakeDb},tenant:"fixture-tenant",actor:{staffId:7,role:"super_admin"}};
const queryCount=queries.length;
assert.equal((await hubProjection(c,"release-tracker")).externalTrackerUrl,undefined);
assert.equal((await hubProjection({...c,env:{...c.env,SYSTEM_HUB_RELEASE_TRACKER_URL:"https://fixture.chatgpt.site/"}},"release-tracker")).externalTrackerUrl,"https://fixture.chatgpt.site/");
assert.equal(queries.length,queryCount);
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
