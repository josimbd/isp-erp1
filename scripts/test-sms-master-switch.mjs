import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { runInNewContext } from "node:vm";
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
const select=dispatch.match(/SELECT q\.id,q\.invoice_id,q\.channel,q\.attempts[\s\S]*?(?=`\)\.bind\(smsVaultLiveLocked\(deploymentLiveSetting\)\?0:1,limit\))/)?.[0];
const claim=dispatch.match(/UPDATE invoice_notification_queue SET status='sending',attempts=attempts\+1[\s\S]*?(?=`\))/)?.[0];
assert.ok(select&&claim);
setting(key,"0");
assert.equal(sql.prepare(auto).run("fixture",1).changes,0);
setting(key,"1");
assert.equal(sql.prepare(auto).run("fixture",1).changes,1);
sql.exec("INSERT INTO invoice_notification_queue(invoice_id, channel) VALUES(1, 'email')");
assert.deepEqual(sql.prepare(select).all(0,25).map(x=>x.channel),["email"],"Deployment OFF must not starve queued email");
const sms=sql.prepare(select).all(1,25).find(r=>r.channel==="sms");
assert.ok(sms);
setting(key,"0");
assert.deepEqual(sql.prepare(select).all(1,25).map(x=>x.channel),["email"]);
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
const khudeDb={prepare(q){const stmt=khudeSql.prepare(q);let args=[];return {bind(...v){args=v;return this},async first(){return stmt.get(...args)??null},async all(){return {results:stmt.all(...args)}},async run(){return {success:true,meta:stmt.run(...args)}}}},async batch(ops){for(const op of ops)await op.run()}};
let providerResponse={Status:"0",Text:"ACCEPTD",Message_ID:"7001"},khudeCalls=[];
const envelopes=load("app/lib/payment-merchant-vault.server.ts",{crypto:globalThis.crypto,btoa,atob,TextEncoder,TextDecoder});
const khudeVault=load("app/lib/sms-vault.server.ts",{Headers,crypto:globalThis.crypto,btoa,
 require:(p)=>p==="./sms"?shared:p==="./payment-merchant-vault.server"?envelopes:assert.fail("Unexpected module: "+p),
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

const report=read("app/routes/api.sms-logs.tsx");
const reportUnion=report.match(/const legacyUnion=\x60([\s\S]*?)\x60;/)?.[1];
assert.ok(reportUnion);
const reportKpi=report.match(/const kpi=await env\.DB\.prepare\(\x60([\s\S]*?)\x60\)/)?.[1].replace('$'+'{union}',reportUnion);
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
const reportList=report.match(/const \{results\}=await env\.DB\.prepare\(\x60([\s\S]*?)\x60\)/)?.[1].replace('$'+'{union}',reportUnion);
assert.ok(reportList);
const groups=reportUnion.split(/UNION\s+ALL\s+SELECT\s+\*\s+FROM\s*\(/i);
assert.equal(groups.length,2);
assert.ok(groups[0].split(/UNION\s+ALL/i).length+1<=5 && groups[1].split(/UNION\s+ALL/i).length<=5);
reportSql.exec(`
  INSERT INTO system_logs VALUES(5,'system','SMS submitted: ***0005',datetime('now'));
  INSERT INTO invoice_notifications VALUES(6,'sms','sent',NULL,datetime('now'));
  INSERT INTO invoice_notification_queue VALUES(7,'sms','sent',datetime('now'));
  INSERT INTO notification_outbox VALUES(8,'sms','submitted','owner_standalone','opened',datetime('now'),NULL);
  INSERT INTO notification_outbox VALUES(9,'sms','submitted','unrelated','opened',datetime('now'),NULL);
  INSERT INTO system_logs VALUES(10,'sms-probe','{"provider":"fixture","status":"accepted"}',datetime('now'));
`);
const listReport=(source="",q="",limit=50)=>reportSql.prepare(reportList).all("","",source,source,q,q,"","","","",limit);
const allLogs=listReport();
assert.equal(allLogs.length,9);
assert.deepEqual([...new Set(allLogs.map(r=>r.source))].sort(),["connection_check","invoice","invoice_queue","legacy","manual","outbox"]);
assert.deepEqual(listReport("outbox").map(r=>r.id),[8]);
assert.equal(listReport("legacy","0005")[0].recipient,"***0005");
assert.equal(listReport("","fixture",1)[0].source,"connection_check");
assert.deepEqual({...reportSql.prepare(reportKpi).get()},{today:4,monthly:4,failed:2});
// Migration absent: the preceding six-source report works with no sms_logs.
// When installed, one extra top-level SELECT adds the previously unlogged
// payment confirmation attempts, never mirrored manual/invoice/outbox rows.
const receiptUnion=report.match(/const receiptUnion=\x60([\s\S]*?)\x60;/)?.[1];
assert.ok(receiptUnion);
reportSql.exec(read("migrations/2026-12-22-sms-receipt-logs.sql"));
reportSql.exec(read("migrations/2026-12-22-sms-receipt-logs.sql"));
reportSql.exec(`INSERT INTO sms_logs(tenant_id,event_type,payment_id,provider,recipient,status) VALUES
 ('owner_standalone','payment_confirmation',1,'alpha_sms','***1234','accepted'),
 ('owner_standalone','payment_confirmation',2,'alpha_sms','***4321','failed'),
 ('owner_standalone','payment_confirmation',3,'alpha_sms','***5432','review'),
 ('other','payment_confirmation',4,'alpha_sms','***1111','accepted');`);
assert.throws(()=>reportSql.exec("INSERT INTO sms_logs(tenant_id,event_type,payment_id,provider,recipient,status) VALUES('owner_standalone','payment_confirmation',5,'alpha_sms','01700000000','accepted')"));
const combined=reportUnion+" UNION ALL "+receiptUnion;
assert.ok(groups[0].split(/UNION\s+ALL/i).length+2<=5);
assert.equal(reportSql.prepare("SELECT COUNT(*) AS n FROM ("+combined+") WHERE source='receipt'").get().n,3);
assert.deepEqual({...reportSql.prepare(reportKpi.replace(reportUnion,combined)).get()},{today:5,monthly:5,failed:3});
console.log("PASS: six-source fallback, seven-source receipt report, tenant/masked data and nonduplicated KPI; malformed legacy rows safe");

const pendingProvider="sms_bangladesh",bulk24Provider="bulk24_sms_bd";
await khudeVault.updateSmsGatewayCredentials(khudeCtx,pendingProvider,{apiKey:"fixture-user",apiSecret:"fixture-password",smsType:"non_masking"},"",1);
assert.equal(await khudeVault.smsGatewayEnabled(khudeCtx,pendingProvider),false);
const beforePending=khudeCalls.length;
await khudeVault.setSmsGatewayEnabled(khudeCtx,pendingProvider,true,1);
assert.equal(await khudeVault.smsGatewayEnabled(khudeCtx,pendingProvider),false);
const pendingStatus=(await khudeVault.readSmsGatewayCatalog(khudeCtx)).find(row=>row.provider===pendingProvider);
assert.ok(pendingStatus.requestedEnabled&&!pendingStatus.enabled&&!pendingStatus.approved&&!pendingStatus.connected);
assert.equal((await khudeVault.sendSmsViaVault(khudeCtx,pendingProvider,"01700000000","fixture")).skipped,true);
assert.equal(khudeCalls.length,beforePending);
assert.equal(await khudeVault.smsGatewayServiceEnabled(khudeCtx,pendingProvider,"non_masking"),false);
await khudeVault.setSmsGatewayEnabled(khudeCtx,pendingProvider,false,1);
assert.equal((await khudeVault.readSmsGatewayCatalog(khudeCtx)).find(row=>row.provider===pendingProvider).requestedEnabled,false);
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
