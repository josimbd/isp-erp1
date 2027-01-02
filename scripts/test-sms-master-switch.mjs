import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { runInNewContext } from "node:vm";
import { spawnSync } from "node:child_process";
import ts from "typescript";

function read(p) { return readFileSync(p,"utf8"); }
function load(p,ctx={}) {
  const transpiled=ts.transpileModule(read(p),{reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  assert.deepEqual(transpiled.diagnostics,[]);
  const exports={};
  runInNewContext(transpiled.outputText,{exports,URL,URLSearchParams,AbortSignal,...ctx});
  return exports;
}
const sql=new DatabaseSync(":memory:");
sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE system_logs(level TEXT,category TEXT,message TEXT);
CREATE TABLE customers(id INTEGER PRIMARY KEY, name TEXT, phone TEXT, mobile_number TEXT, email TEXT);
CREATE TABLE invoices(id INTEGER PRIMARY KEY, customer_id INTEGER, invoice_number TEXT,amount REAL,due_date TEXT,billing_run_id TEXT);
CREATE TABLE invoice_notification_queue(id INTEGER PRIMARY KEY, invoice_id INTEGER, channel TEXT, attempts INTEGER DEFAULT 0,status TEXT DEFAULT 'queued',updated_at TEXT DEFAULT (datetime('now')),next_attempt_at TEXT);
INSERT INTO customers VALUES(1,'Sample','01700000000',NULL,'fixture@example.invalid');
INSERT INTO invoices VALUES(1,1,'FIXTURE',50,NULL,'fixture');`);
const key="sms_module_enabled";
const setting=(k,v)=>sql.prepare("INSERT OR REPLACE INTO settings VALUES(?,?)").run(k,v);
let calls=[], flipAfterConfig=false;
const db={prepare(q){
  const st=sql.prepare(q);let args=[];
  return {bind(...a){args=a;return this},async first(){return st.get(...args)??null},async all(){
    const results=st.all(...args);
    if(flipAfterConfig&&q.includes("key IN"))setting(key,"0");
    return {results};
  },async run(){return {meta:st.run(...args)}}};
}};
const {sendSms,isSmsModuleEnabled,smsVaultLiveAllowed}=load("app/lib/sms.ts",{fetch:async (...args)=>{calls.push(args);return {ok:true,status:200}}});
const send=()=>sendSms(db,"01700000000","fixture");
assert.equal(await isSmsModuleEnabled(db),false);
assert.equal(await smsVaultLiveAllowed(db),false);
assert.equal(await smsVaultLiveAllowed(db,"1"),true);
setting("sms_vault_live_enabled","1");
assert.equal(await smsVaultLiveAllowed(db),true);
for(const kill of ["0","false","invalid"])assert.equal(await smsVaultLiveAllowed(db,kill),false);
setting("sms_vault_live_enabled","0");
assert.equal(await smsVaultLiveAllowed(db,"1"),false);
assert.equal(await smsVaultLiveAllowed({prepare(){throw Error("fixture unavailable")}}),false);
setting("sms_api_url","https://fixture.invalid/gateway");
setting("sms_api_key","fixture-secret");
setting("sms_sender_id","FIXTURE");
for(const mode of ["0","true"," 1","2",null]){
 setting(key,mode);
 assert.equal((await send()).skipped,true);
}
assert.equal((await sendSms({prepare(){throw Error("unready D1")}},"01700000000","fixture")).skipped,true);
assert.equal(calls.length,0);
assert.equal(sql.prepare("SELECT count(*) AS n FROM system_logs").get().n,0);
setting(key,"1");
setting("sms_api_url","http://fixture.invalid/gateway");
assert.equal((await send()).success,false);
assert.equal(calls.length,0);
setting("sms_api_url","https://fixture.invalid/gateway");
flipAfterConfig=true;
assert.equal((await send()).skipped,true);
assert.equal(calls.length,0);
flipAfterConfig=false;
setting(key,"1");
assert.equal((await send()).success,true);
assert.equal(calls.length,1);
assert.equal(calls[0][1].redirect,"error");
assert.equal(JSON.parse(calls[0][1].body).to,"8801700000000");
const log=sql.prepare("SELECT message FROM system_logs").get().message;
assert.ok(log.endsWith("***0000")&&!log.includes("01700000000")&&!log.includes("fixture-secret"));

// Execute the actual SQL from the existing monthly billing producer and cron worker.
const monthly=read("app/lib/monthly-billing.server.ts");
const auto=monthly.match(/INSERT OR IGNORE INTO invoice_notification_queue \(invoice_id, channel\)\s+SELECT i.id, 'sms'[\s\S]*?(?=`\)\.bind)/)?.[0];
assert.ok(auto);
const dispatch=read("workers/app.ts");
const select=dispatch.match(/SELECT q\.id,q\.invoice_id,q\.channel,q\.attempts[\s\S]*?(?=`\)\.bind\(smsVaultLiveLocked\(deploymentLiveSetting\)\?0:1,legacyEmail\?1:0,limit\))/)?.[0];
const claim=dispatch.match(/UPDATE invoice_notification_queue SET status='sending',attempts=attempts\+1[\s\S]*?(?=`\))/)?.[0];
assert.ok(select&&claim);
setting(key,"0");
assert.equal(sql.prepare(auto).run("fixture",1).changes,0);
setting(key,"1");
assert.equal(sql.prepare(auto).run("fixture",1).changes,1);
sql.exec("INSERT INTO invoice_notification_queue(invoice_id, channel) VALUES(1, 'email')");
assert.deepEqual(sql.prepare(select).all(0,1,25).map(x=>x.channel),["email"],"Deployment OFF must not starve queued email");
assert.deepEqual(sql.prepare(select).all(0,0,25),[],"The guarded billing email lane owns queued email when it is configured");
const sms=sql.prepare(select).all(1,1,25).find(r=>r.channel==="sms");
assert.ok(sms);
setting(key,"0");
assert.deepEqual(sql.prepare(select).all(1,1,25).map(x=>x.channel),["email"]);
assert.equal(sql.prepare(claim).run(sms.id,sms.status,sms.attempts,sms.updated_at).changes,0);
assert.equal(sql.prepare("SELECT attempts FROM invoice_notification_queue WHERE channel='sms'").get().attempts,0);
console.log("PASS: strict persisted ON, OFF/unknown/DB failure/final-check race block provider fetch, HTTPS only, masked logs, automatic queue SQL gates preserve email.");

// Regression: the browser-facing template helper cannot resolve a server-only vault.
const sharedSms=read("app/lib/sms.ts"), vaultSms=read("app/lib/sms-vault.server.ts");
assert.doesNotMatch(sharedSms,/payment-merchant-vault|sms-vault\.server|export\s+async\s+function\s+(?:saveSmsGatewayCredentials|revealSmsGatewayCredentials|sendSmsViaVault|smsGatewayConfigured|setSmsGatewayEnabled|smsGatewayEnabled|updateSmsGatewayCredentials)\b/);
assert.match(vaultSms,/from "\.\/payment-merchant-vault\.server"/);
for(const name of ["saveSmsGatewayCredentials","revealSmsGatewayCredentials","sendSmsViaVault","smsGatewayConfigured","setSmsGatewayEnabled","smsGatewayEnabled","updateSmsGatewayCredentials"])assert.ok(vaultSms.includes("export async function "+name+"("));
const shared=load("app/lib/sms.ts",{fetch:()=>{throw Error("Template rendering must not send")}});
assert.equal(shared.renderSmsTemplate("Hello {{name}}",{name:"Sample"}).message,"Hello Sample");
assert.equal(shared.renderSmsTemplate("^".repeat(81),{}).parts,2);
assert.equal(shared.renderSmsTemplate("অ".repeat(71),{}).parts,2);
assert.throws(()=>shared.renderSmsTemplate("{{missing}}",{}),/Missing SMS template variable/);
console.log("PASS: SMS client template helper is isolated from credential vault and dispatch exports");

assert.equal(shared.SMS_STANDARD_TEMPLATES.length,21);
assert.equal(new Set(shared.SMS_STANDARD_TEMPLATES.map(row=>row.id)).size,21);
assert.ok(shared.SMS_STANDARD_TEMPLATES.every(row=>!row.enabled&&row.bn.length>0&&!/\d{11}/.test(row.bn)));
assert.equal(shared.countSmsMessage("^".repeat(81)).parts,2);
assert.equal(shared.countSmsMessage("অ".repeat(71)).parts,2);
assert.equal(shared.previewSmsBody("প্রিয় {CustomerName}").message,"প্রিয় [CustomerName]");
setting("sms_event_template:due_reminder",JSON.stringify({enabled:true,bn:"Existing fixture",en:"Existing English",language:"bn"}));
const library=await shared.readSmsTemplateLibrary(db);
assert.equal(library.find(row=>row.id==="due_reminder").bn,"Existing fixture");
assert.equal(library.find(row=>row.id==="due_reminder").enabled,true);
assert.equal(shared.SMS_OFFICIAL_ENDPOINTS.khudebarta_v2,undefined);
console.log("PASS: 21 Bengali defaults, existing setting preservation, Unicode/GSM count, no unverified Khudebarta destination");


// Khudebarta native provider contract, synthetic inputs only. No live network.
const khudeSql=new DatabaseSync(":memory:");
khudeSql.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);CREATE TABLE system_logs(level TEXT,category TEXT,message TEXT,staff_id INTEGER,created_at TEXT DEFAULT (datetime('now')));INSERT INTO settings VALUES('sms_module_enabled','1',datetime('now'));");
const khudeDb={prepare(q){const stmt=khudeSql.prepare(q);let args=[];return {bind(...v){args=v;return this},async first(){return stmt.get(...args)??null},async all(){return {results:stmt.all(...args)}},async run(){return {success:true,meta:stmt.run(...args)}}}},async batch(ops){const results=[];for(const op of ops)results.push(await op.run());return results}};
let providerResponse={Status:"0",Text:"ACCEPTD",Message_ID:"7001"},khudeCalls=[];
const envelopes=load("app/lib/payment-merchant-vault.server.ts",{crypto:globalThis.crypto,btoa,atob,TextEncoder,TextDecoder});
const mapped=load("app/lib/sms-http-mapping.server.ts",{Headers,crypto:globalThis.crypto});
const diagnostics=load("app/lib/sms-diagnostics.server.ts",{Headers,URLSearchParams});
const events=load("src/core/eventBus.ts",{console});
const circuit=load("src/core/circuitBreaker.ts",{crypto:globalThis.crypto,console,require:p=>{
  if(p==="./eventBus")return events;throw Error("Unexpected circuit module: "+p);
}});
const khudeVault=load("app/lib/sms-vault.server.ts",{Headers,crypto:globalThis.crypto,TextEncoder,btoa,
 require:(p)=>p==="./sms"?shared:p==="./payment-merchant-vault.server"?envelopes:p==="./sms-http-mapping.server"?mapped:p==="./sms-diagnostics.server"?diagnostics:p==="../../src/core/circuitBreaker"?circuit:assert.fail("Unexpected module: "+p),
 fetch:async(url,init)=>{khudeCalls.push({url,init});return {ok:true,status:200,json:async()=>providerResponse}}
});
const khudeCtx={db:khudeDb,tenantId:"owner_standalone",rootSecret:"f".repeat(64),approvedEndpoints:{}};
const khudeProvider="khudebarta_v2",khudeFields={apiKey:"synthetic-key",apiSecret:"synthetic-secret",senderId:"FIXTURE"};
await assert.rejects(khudeVault.updateSmsGatewayCredentials(khudeCtx,khudeProvider,{apiKey:"synthetic-key"},"",1),/Missing SMS gateway field/);
await khudeVault.updateSmsGatewayCredentials(khudeCtx,khudeProvider,khudeFields,"",1);
assert.equal(await khudeVault.smsGatewayConfigured(khudeCtx,khudeProvider),true);
assert.equal(await khudeVault.smsGatewayEnabled(khudeCtx,khudeProvider),false);
await assert.rejects(khudeVault.setSmsGatewayEnabled(khudeCtx,khudeProvider,true,1),/Unapproved/);
assert.equal((await khudeVault.sendSmsViaVault(khudeCtx,khudeProvider,"01700000000","synthetic")).skipped,true);
assert.equal(khudeCalls.length,0);
const khudeHttps={...khudeCtx,approvedEndpoints:{khudebarta_v2:"https://gateway.example.com/sendtext"}};
const khudeHttp={...khudeCtx,approvedEndpoints:{khudebarta_v2:"http://gateway.example.com/sendtext"}};
await assert.rejects(khudeVault.setSmsGatewayEnabled(khudeHttp,khudeProvider,true,1),/Unapproved/);
await assert.rejects(khudeVault.setSmsGatewayEnabled(khudeHttps,khudeProvider,true,1),/Save the approved/);
await khudeVault.updateSmsGatewayCredentials(khudeHttps,khudeProvider,{},khudeHttps.approvedEndpoints.khudebarta_v2,1);
assert.equal(await khudeVault.smsGatewayEnabled(khudeHttps,khudeProvider),false);
providerResponse={statusInfo:{statusCode:"0",errordescription:"ACCEPTD",availablebalance:"12.25"}};
assert.equal(await khudeVault.refreshSmsGatewayBalance(khudeHttps,khudeProvider),12.25);
assert.equal(new URL(khudeCalls.at(-1).url).pathname,"/api/v3/balance");
assert.deepEqual(JSON.parse(khudeCalls.at(-1).init.body),{apikey:"synthetic-key",secretkey:"synthetic-secret"});
providerResponse={statusInfo:{statusCode:"109",errordescription:"REJECTD",availablebalance:"0"}};
await assert.rejects(khudeVault.refreshSmsGatewayBalance(khudeHttps,khudeProvider),/Balance unavailable/);
await khudeVault.setSmsGatewayEnabled(khudeHttps,khudeProvider,true,1);
const noLiveCalls=khudeCalls.length;
assert.equal((await khudeVault.sendSmsViaVault(khudeHttps,khudeProvider,"01700000000","synthetic")).skipped,true);
khudeSql.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now'))").run("sms_vault_live_enabled","1");
assert.equal((await khudeVault.sendSmsViaVault({...khudeHttps,deploymentLiveSetting:"0"},khudeProvider,"01700000000","synthetic")).skipped,true);
assert.equal(khudeCalls.length,noLiveCalls);
providerResponse={Status:"0",Text:"ACCEPTD",Message_ID:"7001"};
const khudeResult=await khudeVault.sendSmsViaVault(khudeHttps,khudeProvider,"01700000000","synthetic ইউনিকোড");
assert.equal(khudeResult.success,true);assert.equal(khudeResult.providerMessageId,"7001");
assert.equal(new URL(khudeCalls.at(-1).url).pathname,"/sendtext");
assert.equal(khudeCalls.at(-1).init.redirect,"error");
assert.deepEqual(JSON.parse(khudeCalls.at(-1).init.body),{apikey:"synthetic-key",secretkey:"synthetic-secret",callerID:"FIXTURE",toUser:"8801700000000",messageContent:"synthetic ইউনিকোড"});
providerResponse={Status:"0",Text:"ACCEPTD",Message_ID:"-1"};
assert.equal((await khudeVault.sendSmsViaVault(khudeHttps,khudeProvider,"01700000000","fixture")).success,false);
providerResponse={Status:"-1",Text:"REJECTD",Message_ID:"-1"};
assert.equal((await khudeVault.sendSmsViaVault(khudeHttps,khudeProvider,"01700000000","fixture")).error,"Gateway rejected message");
for(const [status,text,expected] of [["0","DELIVRD","delivered"],["4","SENT","sent"],["2","PENDING","pending"],["1","REJECTD","failed"]]){
 providerResponse={Status:status,Text:text,Message_ID:"7001"};
 assert.equal(await khudeVault.checkKhudebartaDelivery(khudeHttps,"7001",khudeResult.providerProfileId),expected);
 assert.equal(new URL(khudeCalls.at(-1).url).pathname,"/getstatus");
}
providerResponse={Status:"0",Text:"DELIVRD",Message_ID:"7002"};
await assert.rejects(khudeVault.checkKhudebartaDelivery(khudeHttps,"7001",khudeResult.providerProfileId),/identity unconfirmed/);
const beforeKhude=khudeCalls.length;
await assert.rejects(khudeVault.checkKhudebartaDelivery(khudeHttps,"7001","changed-profile"),/profile changed/);
const changedEndpoint={...khudeCtx,approvedEndpoints:{khudebarta_v2:"https://other.example.com/sendtext"}};
assert.equal((await khudeVault.sendSmsViaVault(changedEndpoint,khudeProvider,"01700000000","fixture")).success,false);
await assert.rejects(khudeVault.updateSmsGatewayCredentials(khudeHttps,khudeProvider,{apiSecret:"synthetic-replacement"},"",1),/Turn the gateway OFF/);
assert.equal(khudeCalls.length,beforeKhude);
await khudeVault.setSmsGatewayEnabled(khudeHttps,khudeProvider,false,1);
assert.equal((await khudeVault.sendSmsViaVault(khudeHttps,khudeProvider,"01700000000","fixture")).skipped,true);
assert.equal(khudeCalls.length,beforeKhude);
console.log("PASS: Khudebarta encrypted OFF draft, explicit approved TLS binding, JSON POST, strict acceptance and DLR match, balance, no credentials in URL, changed-profile/endpoint and OFF guards");

const report=read("src/modules/SMS_Gateway/delivery-report/report.server.ts");
const rawReportUnion=report.match(/const rawUnion=\x60([\s\S]*?)\x60;/)?.[1];
assert.ok(rawReportUnion);
const {boundedSmsReportUnion}=load("src/modules/SMS_Gateway/delivery-report/report.server.ts",{require:()=>({})});
const reportUnion=boundedSmsReportUnion(rawReportUnion.split("\n    UNION ALL "));

const reportKpi=report.match(/const kpi=await env\.DB\.prepare\(\x60([\s\S]*?)\x60\)/)?.[1].replace('$'+'{queryUnion}',reportUnion);
assert.ok(reportKpi);
const reportSql=new DatabaseSync(":memory:");
reportSql.exec("CREATE TABLE system_logs(id INTEGER,category TEXT,message TEXT,created_at TEXT);CREATE TABLE invoice_notifications(id INTEGER,channel TEXT,status TEXT,detail TEXT,created_at TEXT);CREATE TABLE invoice_notification_queue(id INTEGER,channel TEXT,status TEXT,created_at TEXT);CREATE TABLE notification_outbox(id INTEGER,channel TEXT,status TEXT,support_tenant TEXT,support_stage TEXT,created_at TEXT,sent_at TEXT)");
const insertReport=reportSql.prepare("INSERT INTO system_logs VALUES(?,'sms',?,datetime('now'))");
insertReport.run(1,JSON.stringify({status:"accepted",transport:"vault",provider:"khudebarta_v2",provider_message_id:"7001",provider_profile_id:"fixture",delivery_status:"failed"}));
insertReport.run(2,JSON.stringify({status:"accepted",transport:"vault",provider:"khudebarta_v2",provider_message_id:"7002",provider_profile_id:"fixture",delivery_status:"delivered"}));
insertReport.run(3,JSON.stringify({status:"rejected",transport:"vault",provider:"khudebarta_v2"}));
insertReport.run(4,"malformed");
const reportCounts=reportSql.prepare(reportKpi).get();
assert.equal(reportCounts.today,2);assert.equal(reportCounts.monthly,2);assert.equal(reportCounts.failed,2);
const reportRows=reportSql.prepare("SELECT id,delivery_status,can_refresh FROM ("+reportUnion+") ORDER BY id").all();
assert.equal(reportRows[0].delivery_status,"failed");assert.equal(reportRows[0].can_refresh,1);
assert.equal(reportRows[2].can_refresh,0);assert.equal(reportRows[3].can_refresh,0);
// The D1 report previously failed at prepare time with six flat SELECT terms.
const reportList=report.match(/const \{results\}=await env\.DB\.prepare\(\x60([\s\S]*?)\x60\)/)?.[1].replace('$'+'{queryUnion}',reportUnion);
assert.ok(reportList);
const groups=reportUnion.split(/UNION\s+ALL\s+SELECT\s+\*\s+FROM\s*\(/i);
assert.equal(groups.length,2);
assert.ok(groups[0].split(/UNION\s+ALL/i).length+1<=5 && groups[1].split(/UNION\s+ALL/i).length<=5);
reportSql.exec(`SAVEPOINT seven_sources;
  INSERT INTO system_logs VALUES(5,'system','SMS submitted: ***0005',datetime('now'));
  INSERT INTO invoice_notifications VALUES(6,'sms','sent',NULL,datetime('now'));
  INSERT INTO invoice_notification_queue VALUES(7,'sms','sent',datetime('now'));
  INSERT INTO notification_outbox VALUES(8,'sms','submitted','owner_standalone','opened',datetime('now'),NULL);
  INSERT INTO notification_outbox VALUES(9,'sms','submitted','unrelated','opened',datetime('now'),NULL);
  INSERT INTO system_logs VALUES(10,'sms-probe','{"provider":"fixture","status":"accepted"}',datetime('now'));
  INSERT INTO system_logs VALUES(11,'sms-auto-diagnostic','{"tenant":"owner_standalone","provider":"auto_gateway","status":"accepted"}',datetime('now'));
`);
const listReport=(source="",q="",limit=50)=>reportSql.prepare(reportList).all("","",source,source,q,q,"","","","",limit);
const allLogs=listReport();
assert.equal(allLogs.length,10);
assert.deepEqual([...new Set(allLogs.map(r=>r.source))].sort(),["automatic_api","connection_check","invoice","invoice_queue","legacy","manual","outbox"]);
assert.deepEqual(listReport("outbox").map(r=>r.id),[8]);
assert.equal(listReport("legacy","0005")[0].recipient,"***0005");
assert.equal(listReport("","fixture",1)[0].source,"connection_check");
assert.deepEqual({...reportSql.prepare(reportKpi).get()},{today:4,monthly:4,failed:2});
reportSql.exec("ROLLBACK TO seven_sources;RELEASE seven_sources");
console.log("PASS: Khudebarta accepted submissions and failed delivery counts remain separate; malformed legacy rows are safe");

reportSql.exec("ALTER TABLE system_logs ADD COLUMN staff_id INTEGER;CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);CREATE TABLE enterprise_staff_scopes(staff_id);CREATE TABLE staff_branch_scopes(staff_id);CREATE TABLE staff_direct_pop_scopes(staff_id)");
const compoundQueries=[{sql:reportList,args:["","","","","","","","","","",50]},{sql:reportKpi,args:[]}];
let reportQueries=0,retryLookupUnavailable=false;
const reportDb={prepare(q){let args=[];const remember=()=>{reportQueries++;if(/UNION ALL/i.test(q))compoundQueries.push({sql:q,args});if(retryLookupUnavailable&&q.includes(" AS retry_of FROM system_logs"))throw Error("Retry lookup unavailable")};return {bind(...v){args=v;return this},async first(){remember();return reportSql.prepare(q).get(...args)??null},async all(){remember();return {results:reportSql.prepare(q).all(...args)}},async run(){reportQueries++;return {meta:reportSql.prepare(q).run(...args)}}}}};
const reportActor={role:"admin",staffId:1};
const scopeAccess=load("app/lib/master-settings-access.server.ts",{Response,require:name=>{
 if(name==="./payment-tenant-policy.server")return {paymentPortalTenant:env=>env.PAYMENT_POLICY_MODE==="owner_standalone"?"owner_standalone":null};
 if(name==="./enterprise-controls.server"||name==="./master-settings-groups")return {};
 throw Error("Unexpected dependency "+name);
}});
const projection=load("app/lib/sms-log.server.ts");
const reportBalance=load("app/lib/sms-report-balance.server.ts");
const reportFactory=load("src/modules/SMS_Gateway/delivery-report/report.server.ts",{Response});
const reportApi=load("app/routes/api.sms-logs.tsx",{Response,require:name=>{if(name==="../lib/sms-report-module.server")return {smsReportReader:async()=>reportFactory.createSmsReportReader({smsProjectionTable:projection.smsProjectionTable,readBalances:reportBalance.readSmsReportBalances})};if(name==="../lib/sms-report-balance.server")return reportBalance;if(name==="../lib/sms")return {isSmsModuleEnabled:async db=>(await db.prepare("SELECT value FROM settings WHERE key=?").bind("sms_module_enabled").first())?.value==="1"};if(name==="../lib/master-settings-access.server")return scopeAccess;assert.equal(name,"../lib/auth.server");return {getStaffSession:async()=>reportActor,hasPermission:()=>true}}});
reportSql.exec("INSERT INTO settings(key,value) VALUES('sms_module_enabled','1')");
const reportRequest=(query="")=>reportApi.loader({request:new Request("https://fixture.invalid/api/sms-logs"+query),context:{cloudflare:{env:{DB:reportDb,PAYMENT_POLICY_MODE:"owner_standalone"}}}});
assert.equal(await projection.projectSmsLog(reportDb,"owner_standalone",1,"manual"),false,"Missing new migration cannot throw or resubmit");
for(const table of ["enterprise_staff_scopes","staff_branch_scopes","staff_direct_pop_scopes"]){
 reportSql.prepare("INSERT INTO "+table+" VALUES(1)").run();
 assert.equal((await reportRequest()).status,403);
 reportSql.prepare("DELETE FROM "+table+" WHERE staff_id=1").run();
}
const oldReport=await reportRequest();assert.equal(oldReport.status,200);
const oldData=await oldReport.json();assert.equal(oldData.kpi.today,2);assert.equal(oldData.coverage.complete,false);assert.ok(oldData.coverage.unavailable_sources.includes("sms_logs"));
reportSql.exec("SAVEPOINT history_fixture; CREATE TABLE sms_logs(id INTEGER PRIMARY KEY,mobile TEXT,message TEXT); INSERT INTO sms_logs VALUES(1,'fixture','private-history-fixture')");
reportSql.exec(read("migrations/2026-12-24-sms-delivery-projection.sql"));
assert.equal(await projection.projectSmsLog(reportDb,"owner_standalone",1,"manual"),true);
assert.equal(await projection.projectSmsLog(reportDb,"owner_standalone",1,"manual"),true);
assert.equal(reportSql.prepare("SELECT COUNT(*) n FROM sms_delivery_projection").get().n,1);
assert.equal(reportSql.prepare("SELECT message FROM sms_logs").get().message,"private-history-fixture");
const isolatedHistory=await (await reportRequest()).json();
assert.equal(isolatedHistory.coverage.complete,true);
assert.equal(isolatedHistory.kpi.today,2);
assert.doesNotMatch(JSON.stringify(isolatedHistory),/private-history-fixture/);
reportSql.exec("ROLLBACK TO history_fixture;RELEASE history_fixture");
const migration=read("migrations/2026-12-22-sms-logs.sql");reportSql.exec(migration);reportSql.exec(migration);
assert.equal(await projection.projectSmsLog(reportDb,"owner_standalone",1,"manual"),true);
await projection.projectSmsLog(reportDb,"owner_standalone",1,"manual");
assert.equal(reportSql.prepare("SELECT COUNT(*) n FROM sms_logs").get().n,1);
for(const index of ["sms_logs_tenant_created_idx","sms_logs_provider_idx","sms_logs_recipient_idx","sms_logs_status_idx"])assert.ok(reportSql.prepare("SELECT name FROM sqlite_master WHERE name=?").get(index));
const current=await (await reportRequest()).json();assert.equal(current.coverage.complete,true);assert.equal(current.kpi.today,2);assert.equal(current.data.filter(r=>r.source==="manual"&&r.id===1).length,1);
reportSql.prepare("INSERT INTO system_logs VALUES(?,'sms-auto-diagnostic',?,datetime('now'),NULL)").run(5,JSON.stringify({tenant:"owner_standalone",provider:"fixture_gateway",phone:"***0000",status:"accepted",payment_id:29,request_preview:"fixture diagnostic",response_preview:"response fixture",retry_envelope:"opaque fixture"}));
assert.equal(await projection.projectSmsLog(reportDb,"owner_standalone",5,"automatic_api"),true);
const projected=reportSql.prepare("SELECT * FROM sms_logs WHERE source_system_log_id=5").get();assert.equal(projected.recipient,"***0000");assert.equal(projected.counted,0);assert.doesNotMatch(JSON.stringify(projected),/opaque fixture|fixture diagnostic|response fixture/);
assert.equal(await projection.projectSmsLog(reportDb,"other",5,"automatic_api"),false);
reportSql.prepare("INSERT INTO sms_logs VALUES('other',5,'automatic_api','other_gateway',NULL,'accepted',NULL,NULL,0,datetime('now'))").run();
const fullBody=await (await reportRequest()).json();assert.equal(fullBody.data.filter(r=>r.id===5).length,1);assert.equal(fullBody.data.find(r=>r.id===5).provider,"fixture_gateway");assert.equal(fullBody.kpi.today,2);assert.equal(fullBody.data.find(r=>r.id===5).payment_id,29);
assert.equal(fullBody.data.find(r=>r.id===5).can_retry,false);
assert.ok(fullBody.data.every(r=>r.id===5||r.payment_id===undefined));
// Dense Free-tier report must remain read-only and bounded even when many
// own, recent, definitely rejected submissions have replay envelopes.
reportSql.exec("SAVEPOINT dense_retry_budget");
const rejectedIds=Array.from({length:60},(_,i)=>1000+i);
const insertDense=reportSql.prepare("INSERT INTO system_logs VALUES(?,'sms',?,datetime('now'),1)");
for(const id of rejectedIds)insertDense.run(id,JSON.stringify({status:"rejected",transport:"vault",provider:"fixture_gateway",phone:"***0012",definite_rejection:true,retry_envelope:"opaque synthetic retry",request_preview:"masked fixture"}));
for(const id of rejectedIds.slice(0,3))insertDense.run(id+1000,JSON.stringify({status:"sending",transport:"vault",retry_of:id}));
const denseRows=body=>body.data.filter(r=>rejectedIds.includes(r.id));
const beforeDense=reportQueries;
const dense=await (await reportRequest("?limit=100")).json();
assert.equal(dense.success,true);assert.equal(dense.coverage.complete,true);
assert.equal(denseRows(dense).length,60);
assert.equal(denseRows(dense).filter(r=>r.can_retry).length,57);
assert.deepEqual(denseRows(dense).filter(r=>!r.can_retry).map(r=>r.id).sort(),rejectedIds.slice(0,3));
assert.equal(denseRows(dense).filter(r=>r.request_preview==="masked fixture").length,60);
assert.doesNotMatch(JSON.stringify(dense),/opaque synthetic retry/);
assert.ok(reportQueries-beforeDense<=9,"Dense report query budget");
retryLookupUnavailable=true;
const unavailable=await (await reportRequest("?limit=100")).json();
assert.equal(unavailable.coverage.complete,false);assert.ok(unavailable.coverage.unavailable_sources.includes("retry_history"));
assert.equal(denseRows(unavailable).filter(r=>r.can_retry).length,0);
assert.equal(denseRows(unavailable).filter(r=>r.request_preview==="masked fixture").length,60);
retryLookupUnavailable=false;
reportSql.exec("ALTER TABLE notification_outbox DROP COLUMN support_stage");
const beforeDenseFallback=reportQueries;
const denseFallback=await (await reportRequest("?limit=100")).json();
assert.equal(denseFallback.success,true);assert.equal(denseFallback.kpi,null);
assert.ok(denseFallback.coverage.unavailable_sources.includes("outbox"));
assert.equal(denseRows(denseFallback).filter(r=>r.can_retry).length,57);
assert.ok(reportQueries-beforeDenseFallback<=21,"Dense degraded report query budget");
reportSql.exec("ROLLBACK TO dense_retry_budget;RELEASE dense_retry_budget");
console.log("PASS 60 rejected rows, claimed retries, degraded read-only report and bounded Free D1 query budget");
reportSql.exec("ALTER TABLE notification_outbox DROP COLUMN support_stage");
const partial=await (await reportRequest()).json();assert.equal(partial.success,true);assert.equal(partial.kpi,null);assert.ok(partial.coverage.unavailable_sources.includes("outbox"));assert.ok(partial.data.length>=4);
reportSql.exec("DROP TABLE system_logs");
const recovered=await (await reportRequest()).json();assert.equal(recovered.success,true);assert.equal(recovered.kpi,null);assert.ok(recovered.data.some(r=>r.source==="automatic_api"&&r.id===5));assert.ok(!recovered.data.some(r=>r.can_retry||r.provider==="other_gateway"));
reportActor.role="staff";assert.equal((await reportRequest()).status,403);
console.log("PASS: actual SMS log loader fallback, additive migration re-run, tenant-isolated projection, duplicate exclusion, masked data and unavailable KPI");
// Validate actual SQL emitted by the loader, including fallback plans, under
// SQLite's real five-term compound SELECT limit (same D1 constraint).
const d1Limit=spawnSync("python3",["-c",`import sqlite3,json,sys
p=json.load(sys.stdin); db=sqlite3.connect(":memory:")
db.executescript("CREATE TABLE system_logs(id INTEGER,category TEXT,message TEXT,created_at TEXT,staff_id INTEGER);CREATE TABLE invoice_notifications(id INTEGER,channel TEXT,status TEXT,detail TEXT,created_at TEXT);CREATE TABLE invoice_notification_queue(id INTEGER,channel TEXT,status TEXT,created_at TEXT);CREATE TABLE notification_outbox(id INTEGER,channel TEXT,status TEXT,support_tenant TEXT,support_stage TEXT,created_at TEXT,sent_at TEXT);CREATE TABLE settings(key TEXT,value TEXT,updated_at TEXT);CREATE TABLE enterprise_staff_scopes(staff_id);CREATE TABLE staff_branch_scopes(staff_id);CREATE TABLE staff_direct_pop_scopes(staff_id);")
db.executescript(p["migration"])
db.setlimit(sqlite3.SQLITE_LIMIT_COMPOUND_SELECT,5)
for q in p["queries"]: db.execute(q["sql"],q["args"]).fetchall()
print(len(p["queries"]))
`],{input:JSON.stringify({migration:migration+"\n"+read("migrations/2026-12-24-sms-delivery-projection.sql"),queries:compoundQueries}),encoding:"utf8"});
assert.equal(d1Limit.status,0,d1Limit.stderr);
assert.ok(Number(d1Limit.stdout.trim())>=8);
console.log("PASS D1 five-term compound SELECT limit on complete and degraded list/KPI SQL");


const pendingProvider="sms_bangladesh",bulk24Provider="bulk24_sms_bd",fixtureLegacySecret=crypto.randomUUID(),passwordParameter="password";
await khudeVault.updateSmsGatewayCredentials(khudeCtx,pendingProvider,{apiKey:"fixture-user",apiSecret:fixtureLegacySecret,smsType:"non_masking"},"",1);
assert.equal(await khudeVault.smsGatewayEnabled(khudeCtx,pendingProvider),false);
await assert.rejects(khudeVault.setSmsGatewayEnabled(khudeCtx,pendingProvider,true,1),/contract not verified/);
assert.equal(await khudeVault.smsGatewayServiceEnabled(khudeCtx,pendingProvider,"non_masking"),false);
// Explicitly upgrade the old encrypted OFF draft without reinterpreting its secrets.
const mapFields={
 user:"fixture-user-new",password:"fixture-password-new",senderId:"FIXTURE",
 requestMethod:"POST_FORM",parameterMap:JSON.stringify({user:"user",[passwordParameter]:passwordParameter,from:"senderId",to:"to",text:"message"}),
 acceptanceRule:JSON.stringify({success:1,response_code:100}),
 rejectionRule:JSON.stringify({success:0,message:"User name empty"})
};
const mappedBefore=khudeCalls.length;
await assert.rejects(khudeVault.updateSmsGatewayCredentials(khudeCtx,pendingProvider,{requestMethod:"POST_FORM",parameterMap:mapFields.parameterMap},"",1),/Invalid SMSBangladesh parameter mapping/);
await assert.rejects(khudeVault.updateSmsGatewayCredentials(khudeCtx,pendingProvider,{...mapFields,requestMethod:"GET"},"",1),/Invalid SMSBangladesh parameter mapping/);
await khudeVault.updateSmsGatewayCredentials(khudeCtx,pendingProvider,mapFields,"",1);
assert.equal(khudeCalls.length,mappedBefore,"Saving does not send a test SMS");
assert.equal(await khudeVault.smsGatewayEnabled(khudeCtx,pendingProvider),false);
assert.equal(await khudeVault.smsGatewayServiceEnabled(khudeCtx,pendingProvider,"non_masking"),true);
let profile=(await khudeVault.readSmsGatewayCatalog(khudeCtx)).find(row=>row.provider===pendingProvider);
assert.equal(profile.approved,true);assert.equal(profile.enabled,false);assert.equal(profile.connected,false);
await khudeVault.setSmsGatewayEnabled(khudeCtx,pendingProvider,true,1);
assert.equal(khudeCalls.length,mappedBefore,"Toggle ON requires no test SMS");
assert.equal((await khudeVault.sendSmsViaVault({...khudeCtx,deploymentLiveSetting:"0"},pendingProvider,"01700000000","fixture")).skipped,true);
providerResponse={success:0,message:"User name empty",response_code:100};
const rejected=await khudeVault.sendSmsViaVault(khudeCtx,pendingProvider,"01700000000","fixture");
assert.equal(rejected.success,false);assert.equal(rejected.definiteRejection,true);assert.equal(rejected.providerHttpStatus,200);
assert.equal(khudeCalls.at(-1).init.method,"POST");assert.equal(new URL(khudeCalls.at(-1).url).search,"");
assert.equal(new URLSearchParams(khudeCalls.at(-1).init.body).get("user"),mapFields.user);
assert.equal(new URLSearchParams(khudeCalls.at(-1).init.body).get("password"),mapFields.password);
assert.equal(new URLSearchParams(khudeCalls.at(-1).init.body).get("to"),"8801700000000");
assert.equal(new URLSearchParams(khudeCalls.at(-1).init.body).get("text"),"fixture");
providerResponse={success:0,response_code:100};
const unknown=await khudeVault.sendSmsViaVault(khudeCtx,pendingProvider,"01700000000","fixture");
assert.equal(unknown.success,false);assert.equal(unknown.definiteRejection,false);
providerResponse={success:1,response_code:100};
assert.equal((await khudeVault.sendSmsViaVault(khudeCtx,pendingProvider,"01700000000","fixture")).success,true,"Synthetic owner-mapped paired rule only; not provider verification");
const callsAfterSubmit=khudeCalls.length;
await khudeVault.setSmsGatewayEnabled(khudeCtx,pendingProvider,false,1);
assert.equal((await khudeVault.sendSmsViaVault(khudeCtx,pendingProvider,"01700000000","fixture")).skipped,true);
assert.equal(khudeCalls.length,callsAfterSubmit);
await assert.rejects(khudeVault.updateSmsGatewayCredentials(khudeCtx,pendingProvider,{...mapFields,requestMethod:"GET"},"",1),/Invalid SMSBangladesh parameter mapping/);
await assert.rejects(khudeVault.updateSmsGatewayCredentials(khudeCtx,pendingProvider,{requestMethod:"GET",allowSecretQuery:"1"},"",1),/Invalid SMSBangladesh parameter mapping/);
assert.equal(khudeCalls.length,callsAfterSubmit);
await khudeVault.updateSmsGatewayCredentials(khudeCtx,pendingProvider,{requestMethod:"POST_JSON"},"",1);
assert.equal(await khudeVault.smsGatewayEnabled(khudeCtx,pendingProvider),false,"Mapping edits atomically return gateway OFF");
await khudeVault.setSmsGatewayEnabled(khudeCtx,pendingProvider,true,1);
assert.equal((await khudeVault.sendSmsViaVault(khudeCtx,pendingProvider,"01700000000","fixture বাংলা")).success,true);
assert.deepEqual(JSON.parse(khudeCalls.at(-1).init.body),{user:mapFields.user,password:mapFields.password,from:"FIXTURE",to:"8801700000000",text:"fixture বাংলা"});
// Explicit empty from on Non-Masking is omitted in both approved POST formats.
await khudeVault.updateSmsGatewayCredentials(khudeCtx,pendingProvider,{senderId:"",requestMethod:"POST_FORM"},"",1);
assert.equal(await khudeVault.smsGatewayEnabled(khudeCtx,pendingProvider),false);
await khudeVault.setSmsGatewayEnabled(khudeCtx,pendingProvider,true,1);
providerResponse={success:1,response_code:"100"};
assert.equal((await khudeVault.sendSmsViaVault(khudeCtx,pendingProvider,"+8801700000000","fixture")).success,true);
assert.equal(new URLSearchParams(khudeCalls.at(-1).init.body).has("from"),false);
assert.equal(new URLSearchParams(khudeCalls.at(-1).init.body).get("to"),"8801700000000");
for(const code of [103,105,110,112]){
 providerResponse={success:0,response_code:String(code),message:"synthetic-secret-not-logged"};
 const result=await khudeVault.sendSmsViaVault(khudeCtx,pendingProvider,"01700000000","fixture");
 assert.equal(result.success,false);assert.equal(result.definiteRejection,[103,105].includes(code));
 assert.equal(JSON.parse(result.responsePreview).response_code,code);
 assert.match(result.error,new RegExp("response code "+code));
 assert.doesNotMatch(JSON.stringify(result),/synthetic-secret-not-logged/);
}
const beforeInvalid=khudeCalls.length;
assert.equal((await khudeVault.sendSmsViaVault(khudeCtx,pendingProvider,"+12025550100","fixture")).success,false);
assert.equal(khudeCalls.length,beforeInvalid);
await assert.rejects(khudeVault.updateSmsGatewayCredentials(khudeCtx,pendingProvider,{smsType:"masking",senderId:""},"",1),/Invalid SMSBangladesh parameter mapping/);
await khudeVault.updateSmsGatewayCredentials(khudeCtx,pendingProvider,{requestMethod:"POST_JSON"},"",1);
assert.equal(await khudeVault.smsGatewayEnabled(khudeCtx,pendingProvider),false);
await khudeVault.setSmsGatewayEnabled(khudeCtx,pendingProvider,true,1);
providerResponse={success:1,response_code:100};
assert.equal((await khudeVault.sendSmsViaVault(khudeCtx,pendingProvider,"8801700000000","fixture বাংলা")).success,true);
assert.deepEqual(JSON.parse(khudeCalls.at(-1).init.body),{user:mapFields.user,password:mapFields.password,to:"8801700000000",text:"fixture বাংলা"});
const beforeBadEndpoint=khudeCalls.length;
assert.equal((await khudeVault.sendSmsViaVault({...khudeCtx,approvedEndpoints:{sms_bangladesh:"https://wrong.example.com/api"}},pendingProvider,"01700000000","fixture")).success,false);
assert.equal(khudeCalls.length,beforeBadEndpoint);
assert.doesNotMatch(khudeSql.prepare("SELECT group_concat(value) AS allValues FROM settings").get().allValues,/fixture-user-new|fixture-password-new/);
assert.doesNotMatch(khudeSql.prepare("SELECT group_concat(message) AS allMessages FROM system_logs").get().allMessages,/fixture-user-new|fixture-password-new/);
await khudeVault.setSmsGatewayEnabled(khudeCtx,pendingProvider,false,1);
// Shared builder: arbitrary mapping aliases, custom credential header, balance
// without recipient/message, no HTTP/private destinations, no redirect or response guessing.
const parsedAlias={requestMethod:"POST_JSON",parameterMap:'{"username":"user","api_key":"apiKey","recipient":"to","text":"message"}',headerMap:'{"X-Custom-Auth":"credential_token"}',user:"fixture",apiKey:"fixture-api",credential_token:"fixture-secret"};
const aliasRequest=mapped.buildMappedSmsRequest(new URL("https://gateway.example.com/send"),parsedAlias,"8801700000000","fixture");
assert.deepEqual(JSON.parse(aliasRequest.init.body),{username:"fixture",api_key:"fixture-api",recipient:"8801700000000",text:"fixture"});
assert.equal(aliasRequest.init.headers.get("X-Custom-Auth"),"fixture-secret");
assert.throws(()=>mapped.buildMappedSmsRequest(new URL("https://gateway.example.com/send"),{...parsedAlias,requestMethod:"GET"},"0","fixture"),/acknowledgement/);
const customGet=mapped.buildMappedSmsRequest(new URL("https://gateway.example.com/send"),{...parsedAlias,requestMethod:"GET",allowSecretQuery:"1"},"0","fixture");
assert.equal(customGet.init.method,"GET");assert.equal(customGet.url.searchParams.get("username"),"fixture");assert.equal(customGet.init.redirect,"error");assert.equal(customGet.init.cache,"no-store");
assert.throws(()=>mapped.buildMappedSmsRequest(new URL("http://gateway.example.com/send"),parsedAlias,"0","fixture"),/Invalid approved SMS endpoint/);
assert.throws(()=>mapped.buildMappedSmsRequest(new URL("https://127.0.0.1/send"),parsedAlias,"0","fixture"),/Invalid approved SMS endpoint/);
assert.throws(()=>mapped.buildMappedSmsRequest(new URL("https://gateway.example.com/send"),{...parsedAlias,headerMap:'{"Host":"user"}'},"0","fixture"),/Invalid SMS header mapping/);
assert.equal(mapped.classifyMappedSmsResponse({...parsedAlias,acceptanceRule:'{"response_code":100}'},{success:0,response_code:100}),"unknown");
assert.equal(mapped.classifyMappedSmsResponse(parsedAlias,{success:1,response_code:100}),"unknown");
assert.equal(mapped.classifyMappedSmsResponse({...parsedAlias,acceptanceRule:'{"accepted":true}'},{accepted:"true"}),"unknown");
assert.throws(()=>mapped.buildMappedSmsRequest(new URL("https://gateway.example.com/balance"),parsedAlias,"","",undefined,{balance:true}),/Required or forbidden SMS mapping/);
const balance=mapped.buildMappedSmsRequest(new URL("https://gateway.example.com/balance"),{...parsedAlias,parameterMap:'{"username":"user"}'},"","",undefined,{balance:true});
assert.deepEqual(JSON.parse(balance.init.body),{username:"fixture"});
console.log("PASS: mapped SMSBangladesh manual opt-in, exact user/password aliases, POST form/JSON and SMSBangladesh GET credential rejection, global OFF and destination safety, explicit/unknown response classification, encrypted-only storage, shared custom-header and non-sending balance mapping");

const initialCalls=khudeCalls.length;
await khudeVault.updateSmsGatewayCredentials(khudeCtx,bulk24Provider,{accountSid:"fixture-id",apiKey:"fixture-key",smsType:"non_masking"},"",1);
assert.equal(await khudeVault.smsGatewayEnabled(khudeCtx,bulk24Provider),false);
await khudeVault.saveSmsGatewayPortal(khudeCtx,bulk24Provider,"https://portal.example.com/login",1);
await assert.rejects(khudeVault.saveSmsGatewayPortal(khudeCtx,bulk24Provider,"https://portal.example.com/?secret=fixture",1),/Invalid SMS endpoint/);
let controls=await khudeVault.readSmsGatewayControls(khudeCtx,bulk24Provider);
assert.equal(controls.portal,"https://portal.example.com/login");
assert.equal(controls.activeService,"non_masking");
assert.equal(controls.services.non_masking.enabled,true);
assert.equal(controls.services.voice.available,false);
assert.equal(controls.services.balance.enabled,false);
await assert.rejects(khudeVault.setSmsGatewayService(khudeCtx,bulk24Provider,"voice",true,1),/adapter unavailable/);
providerResponse={fixture:"unknown balance format"};
const probe=await khudeVault.probeBulk24Gateway(khudeCtx);
assert.equal(probe.httpStatus,200);assert.equal(probe.responseShape,"json_object");
assert.equal(new URL(khudeCalls.at(-1).url).pathname,"/api/balance");
assert.equal(new URL(khudeCalls.at(-1).url).search,"");
assert.ok(khudeCalls.at(-1).init.body.toString().includes("customer_id=fixture-id"));
await khudeVault.setSmsGatewayEnabled(khudeCtx,bulk24Provider,true,1);
await khudeVault.setSmsGatewayService(khudeCtx,bulk24Provider,"non_masking",false,1);
assert.equal((await khudeVault.sendSmsViaVault(khudeCtx,bulk24Provider,"01700000000","fixture")).skipped,true);
assert.equal(khudeCalls.length,initialCalls+1);
await khudeVault.setSmsGatewayService(khudeCtx,bulk24Provider,"non_masking",true,1);
const bulkResult=await khudeVault.sendSmsViaVault(khudeCtx,bulk24Provider,"01700000000","fixture");
assert.equal(bulkResult.success,false);assert.equal(bulkResult.error,"Gateway acceptance unconfirmed");assert.equal(bulkResult.providerHttpStatus,200);
assert.equal(new URL(khudeCalls.at(-1).url).pathname,"/api/smsSendApi");
assert.equal(khudeCalls.at(-1).init.body.toString(),"customer_id=fixture-id&api_key=fixture-key&mobile_no=01700000000&message=fixture");
await khudeVault.setSmsGatewayEnabled(khudeCtx,bulk24Provider,false,1);
await khudeVault.updateSmsGatewayCredentials(khudeCtx,bulk24Provider,{smsType:"masking"},"",1);
await khudeVault.setSmsGatewayEnabled(khudeCtx,bulk24Provider,true,1);
assert.equal((await khudeVault.sendSmsViaVault(khudeCtx,bulk24Provider,"01700000000","fixture")).success,false);
assert.equal(new URL(khudeCalls.at(-1).url).pathname,"/api/sendMaskingApi");
assert.equal(await khudeVault.smsGatewayServiceEnabled(khudeHttps,khudeProvider,"balance"),false);
await khudeVault.setSmsGatewayService(khudeHttps,khudeProvider,"balance",true,1);
assert.equal(await khudeVault.smsGatewayServiceEnabled(khudeHttps,khudeProvider,"balance"),true);
console.log("PASS: SMSBangladesh encrypted OFF, 24Bulk secure non-sending probe and exact POST paths, unconfirmed response, portal and independent service gates; no actual network");

// Each catalog provider owns a distinct vault, switch and trusted destination.
// The normalized relay is exercised solely through the fetch stub above.
const catalog=Object.keys(shared.SMS_GATEWAY_PRESETS).filter(shared.smsCatalogRelay);
assert.deepEqual(catalog.sort(),[
  "khudebarta_v1","sys_sms","automass_sms","anbernet_sms","lsms_bd","blastsms","chithi_sms",
  "bartabohok_v2","digitalsquare_bulk_sms","smsnet_24","boomcast","smart_lab_bulk_sms","sys_solution_bulk_sms","icombd",
].sort());
for(const [i,provider] of catalog.entries()){
  assert.equal(shared.SMS_GATEWAY_PRESETS[provider],"relay");
  assert.equal(khudeVault.smsGatewayEndpoint(khudeCtx,provider),"");
  assert.equal(await khudeVault.smsGatewayEnabled(khudeCtx,provider),false);
  const count=khudeCalls.length;
  const url="https://relay.example.com/"+provider;
  const approved={...khudeCtx,approvedEndpoints:{[provider]:url}};
  const changed={...khudeCtx,approvedEndpoints:{[provider]:url+"/other"}};
  const fields={apiKey:"fixture-token-"+provider,senderId:"FIXTURE",smsType:i%2?"masking":"non_masking"};
  const save=(ctx,patch,endpoint)=>khudeVault.updateSmsGatewayCredentials(ctx,provider,patch,endpoint,1);
  const enable=ctx=>khudeVault.setSmsGatewayEnabled(ctx,provider,true,1);
  const sendFixture=ctx=>khudeVault.sendSmsViaVault(ctx,provider,"01700000000","fixture");
  for(const key of Object.keys(fields))await assert.rejects(save(khudeCtx,{...fields,[key]:""},""));
  await assert.rejects(save(khudeCtx,{...fields,apiSecret:"unused"},""),/Unexpected relay field/);
  await assert.rejects(save(khudeCtx,fields,url),/endpoint changed/);
  await save(khudeCtx,fields,"");
  assert.equal(await khudeVault.smsGatewayEnabled(khudeCtx,provider),false);
  const key="sms_vault:"+khudeCtx.tenantId+":"+provider;
  const stored=khudeSql.prepare("SELECT value FROM settings WHERE key=?").get(key).value;
  assert.equal(stored.includes(fields.apiKey),false);
  assert.equal(await khudeVault.smsGatewayConfigured({...khudeCtx,tenantId:"other"},provider),false);
  await assert.rejects(enable(khudeCtx),/Unapproved/);
  await assert.rejects(enable(approved),/Save the approved relay/);
  await assert.rejects(save(approved,{},""),/endpoint changed/);
  await save(approved,{},url);
  assert.equal((await sendFixture(approved)).skipped,true);
  await enable(approved);
  await assert.rejects(save(approved,{apiKey:"replacement"},url),/gateway OFF/);
  await assert.rejects(enable(changed),/Save the approved relay/);
  assert.equal((await sendFixture(changed)).success,false);
  assert.equal((await sendFixture({...approved,deploymentLiveSetting:"0"})).skipped,true);
  assert.equal(khudeCalls.length,count);
  providerResponse={accepted:true,message_id:"fixture-id"};
  assert.equal((await sendFixture(approved)).success,true);
  const request=khudeCalls.at(-1);
  assert.equal(request.url,url);
  assert.equal(request.init.method,"POST");
  assert.equal(request.init.redirect,"error");
  assert.equal(request.init.headers.get("Authorization"),"Bearer "+fields.apiKey);
  assert.deepEqual(JSON.parse(request.init.body),{provider,to:"8801700000000",message:"fixture",sender:"FIXTURE"});
  providerResponse={accepted:true};
  assert.equal((await sendFixture(approved)).error,"Gateway acceptance unconfirmed");
  await khudeVault.setSmsGatewayEnabled(approved,provider,false,1);
  await save(changed,{},changed.approvedEndpoints[provider]);
  assert.equal((await sendFixture(changed)).skipped,true);
  await assert.rejects(enable(approved),/Save the approved relay/);
  assert.equal(khudeCalls.length,count+2);
}
assert.equal(khudeSql.prepare("SELECT COUNT(*) AS n FROM system_logs WHERE message LIKE '%fixture-token-%'").get().n,0);
console.log("PASS: 14 distinct encrypted relay profiles, OFF drafts, reauthenticated destination binding, service guards and synthetic acceptance. No real network.");

const authorizedCatalog={...khudeCtx,approvedEndpoints:Object.fromEntries(catalog.map(key=>[key,"https://relay.example.com/"+key+"/other"]))};
const rows=await khudeVault.readSmsGatewayCatalog(authorizedCatalog);
assert.equal(rows.length,36);
assert.equal(new Set(rows.map(row=>row.provider)).size,36);
assert.doesNotMatch(JSON.stringify(rows),/fixture-token-|encrypted_credentials|encryption_iv|apiKey|apiSecret|approvedEndpoint/);
for(const row of rows.filter(row=>shared.smsCatalogRelay(row.provider))){
  assert.ok(row.configured&&row.approved&&!row.enabled&&!row.connected);
  assert.ok(row.controls.activeService);
}
for(const row of await khudeVault.readSmsGatewayCatalog(khudeCtx)){
  if(shared.smsCatalogRelay(row.provider))assert.ok(row.configured&&!row.approved&&!row.enabled);
}
assert.ok((await khudeVault.readSmsGatewayCatalog({...authorizedCatalog,tenantId:"ownerxstandalone"})).every(row=>!row.configured&&!row.enabled));
assert.ok((await khudeVault.readSmsGatewayCatalog({...authorizedCatalog,rootSecret:"0".repeat(64)})).every(row=>!row.configured&&!row.enabled));
console.log("PASS: 36 gateway summaries, tenant scoping, changed destinations and no credential disclosure");

// No-Code generic instances share the encrypted vault, never use a provider
// name as a secret or a fixed endpoint. Negative/unknown never imply acceptance.
const customA="custom_00000000-0000-4000-8000-000000000001",customB="custom_00000000-0000-4000-8000-000000000002";
const customEndpoint="https://gateway.example.com/send";
const customFields={name:"Fixture custom",priority:"1",smsType:"non_masking",user:"synthetic-user",password:crypto.randomUUID(),requestMethod:"POST_FORM",parameterMap:JSON.stringify({user:"user",[passwordParameter]:passwordParameter,to:"to",body:"message"}),headerMap:"{}",acceptanceRule:'{"success":1}',rejectionRule:'{"success":0,"response_code":100}',balanceEndpoint:"https://gateway.example.com/balance",balanceMethod:"POST_FORM",balanceParameterMap:JSON.stringify({user:"user",[passwordParameter]:passwordParameter}),balanceHeaderMap:"{}",balanceField:"remaining"};
const beforeCustom=khudeCalls.length;
await khudeVault.updateSmsGatewayCredentials(khudeCtx,customA,customFields,customEndpoint,1);
await khudeVault.updateSmsGatewayCredentials(khudeCtx,customB,{...customFields,priority:"2",name:"Second"},customEndpoint,1);
assert.equal(khudeCalls.length,beforeCustom);
assert.equal(await khudeVault.smsGatewayEnabled(khudeCtx,customA),false);
assert.equal(await khudeVault.smsGatewayEnabled(khudeCtx,customB),false);
await khudeVault.setSmsGatewayEnabled(khudeCtx,customA,true,1);
await assert.rejects(khudeVault.updateSmsGatewayCredentials(khudeCtx,customA,{name:"changed"},customEndpoint,1),/Turn gateway OFF/);
providerResponse={success:0,message:"User name empty",response_code:100,token:"never-log",data:customFields.password};
const customPhone="01"+7+String(crypto.getRandomValues(new Uint32Array(1))[0]%100000000).padStart(8,"0");
const customResult=await khudeVault.sendSmsViaVault(khudeCtx,customA,customPhone,"secret-message","fixture-identity");
assert.equal(customResult.definiteRejection,true);
assert.equal(customResult.providerHttpStatus,200);
assert.match(customResult.responsePreview,/User name empty/);
assert.match(customResult.requestPreview,/"password":"\[masked\]"/);
for(const value of [customFields.password,"synthetic-user","secret-message","never-log",customPhone])assert.ok(!JSON.stringify(customResult).includes(value),value);
providerResponse={remaining:"12.5"};
assert.equal(await khudeVault.refreshSmsGatewayBalance(khudeCtx,customA),12.5);
assert.equal(new URL(khudeCalls.at(-1).url).pathname,"/balance");
assert.ok(!khudeCalls.at(-1).init.body.includes("to="));
const customCatalog=await khudeVault.readSmsGatewayCatalog(khudeCtx);
assert.equal(customCatalog.find(r=>r.provider===customA).label,"Fixture custom");
assert.equal(customCatalog.find(r=>r.provider===customA).approved,true);
assert.ok(!JSON.stringify(customCatalog).includes(customFields.password));
await assert.rejects(khudeVault.retireCustomSmsGateway(khudeCtx,customA,1),/OFF/);
await khudeVault.setSmsGatewayEnabled(khudeCtx,customA,false,1);
await khudeVault.retireCustomSmsGateway(khudeCtx,customA,1);
assert.equal((await khudeVault.readSmsGatewayCatalog(khudeCtx)).some(r=>r.provider===customA),false);
await assert.rejects(khudeVault.setSmsGatewayEnabled(khudeCtx,customA,true,1),/retired/);
await assert.rejects(khudeVault.updateSmsGatewayCredentials(khudeCtx,customA,customFields,customEndpoint,1),/retired/);
await assert.rejects(khudeVault.updateSmsGatewayCredentials(khudeCtx,"custom_00000000-0000-4000-8000-000000000003",customFields,"https://127.0.0.1/send",1),/Invalid SMS endpoint/);
console.log("PASS custom instances, immediate ON/OFF, exact masked diagnostic, non-sending balance, audited retirement and private endpoint refusal");

// Existing reviewed encryption boundary also binds retry envelopes to the
// tenant, provider and unique request, without a new payment-module import.
const retryEnvelope=await khudeVault.sealSmsRetry(khudeCtx,customB,"fixture-retry","8801700000000","fixture-retry-message");
assert.doesNotMatch(JSON.stringify(retryEnvelope),/fixture-retry-message|8801700000000/);
assert.deepEqual({...await khudeVault.openSmsRetry(khudeCtx,customB,"fixture-retry",retryEnvelope)},{phone:"8801700000000",message:"fixture-retry-message"});
for(const [ctx,provider,id] of [[{...khudeCtx,tenantId:"other_tenant"},customB,"fixture-retry"],[khudeCtx,customA,"fixture-retry"],[khudeCtx,customB,"other-request"]]){
 await assert.rejects(khudeVault.openSmsRetry(ctx,provider,id,retryEnvelope));
}
console.log("PASS retry envelope encrypted and tenant/provider/request-bound via original reviewed vault boundary");

let aliasActor=null;
const alias=load("app/routes/sms-management.tsx",{Response,require(name){
 if(name==="react-router")return {redirect:(target,init)=>new Response(null,{status:302,headers:{...init.headers,Location:target}})};
 if(name==="../lib/auth.server")return {getStaffSession:async()=>aliasActor,hasPermission:actor=>actor.manage===true};
 if(name==="../lib/master-settings-access.server")return scopeAccess;
 if(name==="../lib/sms")return {isSmsModuleEnabled};
 throw Error("Unexpected alias dependency "+name);
}});
const aliasArgs={request:new Request("https://fixture.invalid/settings/sms-management"),context:{cloudflare:{env:{DB:reportDb,PAYMENT_POLICY_MODE:"owner_standalone"}}}};
await assert.rejects(alias.loader(aliasArgs),{status:401});
aliasActor={role:"staff",staffId:1,manage:true};
assert.equal((await alias.loader(aliasArgs)).headers.get("Location"),"/modules/settings");
aliasActor={role:"admin",staffId:1,manage:true};
const aliasSetting=reportSql.prepare("INSERT INTO settings(key,value) VALUES('sms_module_enabled',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
aliasSetting.run("0");assert.equal((await alias.loader(aliasArgs)).headers.get("Location"),"/modules/settings");
aliasSetting.run("1");const aliasRedirect=await alias.loader(aliasArgs);
assert.equal(aliasRedirect.headers.get("Location"),"/modules/sms");
assert.equal(aliasRedirect.headers.get("Cache-Control"),"private, no-store");
reportSql.exec("INSERT INTO staff_direct_pop_scopes VALUES(1)");assert.equal((await alias.loader(aliasArgs)).headers.get("Location"),"/modules/settings");
reportSql.exec("DELETE FROM staff_direct_pop_scopes WHERE staff_id=1");
console.log("PASS authorized SMS alias, scoped/global log denial, numeric receipt association and unchanged projection totals");
