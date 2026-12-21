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
  runInNewContext(transpiled.outputText,{exports,URL,AbortSignal,...ctx});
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
const {sendSms,isSmsModuleEnabled}=load("app/lib/sms.ts",{fetch:async (...args)=>{calls.push(args);return {ok:true,status:200}}});
const send=()=>sendSms(db,"01700000000","fixture");
assert.equal(await isSmsModuleEnabled(db),false);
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
const select=dispatch.match(/SELECT q\.id,q\.invoice_id,q\.channel,q\.attempts[\s\S]*?(?=`\)\.bind\(limit\))/)?.[0];
const claim=dispatch.match(/UPDATE invoice_notification_queue SET status='sending',attempts=attempts\+1[\s\S]*?(?=`\))/)?.[0];
assert.ok(select&&claim);
setting(key,"0");
assert.equal(sql.prepare(auto).run("fixture",1).changes,0);
setting(key,"1");
assert.equal(sql.prepare(auto).run("fixture",1).changes,1);
sql.exec("INSERT INTO invoice_notification_queue(invoice_id, channel) VALUES(1, 'email')");
const sms=sql.prepare(select).all(25).find(r=>r.channel==="sms");
assert.ok(sms);
setting(key,"0");
assert.deepEqual(sql.prepare(select).all(25).map(x=>x.channel),["email"]);
assert.equal(sql.prepare(claim).run(sms.id,sms.status,sms.attempts,sms.updated_at).changes,0);
assert.equal(sql.prepare("SELECT attempts FROM invoice_notification_queue WHERE channel='sms'").get().attempts,0);
console.log("PASS: strict persisted ON, OFF/unknown/DB failure/final-check race block provider fetch, HTTPS only, masked logs, automatic queue SQL gates preserve email.");

// Regression: the browser-facing template helper cannot resolve a server-only vault.
const sharedSms=read("app/lib/sms.ts"), vaultSms=read("app/lib/sms-vault.server.ts");
assert.doesNotMatch(sharedSms,/payment-merchant-vault|sms-vault\.server|export\s+async\s+function\s+(?:saveSmsGatewayCredentials|revealSmsGatewayCredentials|sendSmsViaVault|smsGatewayConfigured)\b/);
assert.match(vaultSms,/from "\.\/payment-merchant-vault\.server"/);
for(const name of ["saveSmsGatewayCredentials","revealSmsGatewayCredentials","sendSmsViaVault","smsGatewayConfigured"])assert.ok(vaultSms.includes("export async function "+name+"("));
const shared=load("app/lib/sms.ts",{fetch:()=>{throw Error("Template rendering must not send")}});
assert.equal(shared.renderSmsTemplate("Hello {{name}}",{name:"Sample"}).message,"Hello Sample");
assert.equal(shared.renderSmsTemplate("^".repeat(81),{}).parts,2);
assert.equal(shared.renderSmsTemplate("অ".repeat(71),{}).parts,2);
assert.throws(()=>shared.renderSmsTemplate("{{missing}}",{}),/Missing SMS template variable/);
console.log("PASS: SMS client template helper is isolated from credential vault and dispatch exports");

const {selectableSmsGateways}=shared;
const providerFixture=[
 {provider:"ssl_wireless",configured:true,approved:true},
 {provider:"custom_bd_http",configured:false,approved:true},
 {provider:"twilio",configured:true,approved:false},
 {provider:"telegram_bot",configured:true,approved:true},
 {provider:"viber",configured:true,approved:true},
 {provider:"unknown",configured:true,approved:true},
];
assert.deepEqual(Array.from(selectableSmsGateways(false,providerFixture)),[]);
assert.deepEqual(Array.from(selectableSmsGateways(true,providerFixture),row=>row.provider),["ssl_wireless"]);

let staffFixture=null,switchFixture=false,switchReads=0;
const legacy=load("app/routes/sms-management.tsx",{Response,require(name){
  if(name==="react-router")return {redirect:(target,init)=>new Response(null,{...init,status:302,headers:{...init.headers,Location:target}})};
  if(name==="../lib/auth.server")return {getStaffSession:async()=>staffFixture,hasPermission:(_actor,key)=>key==="roles.manage"&&staffFixture.manage===true};
  if(name==="../lib/sms")return {isSmsModuleEnabled:async()=>{switchReads++;return switchFixture;}};
  throw Error("Unexpected dependency "+name);
}});
const legacyArgs={request:new Request("https://fixture.invalid/settings/sms-management"),context:{cloudflare:{env:{DB:db}}}};
await assert.rejects(legacy.loader(legacyArgs),{status:401});
staffFixture={role:"staff",manage:true};
assert.equal((await legacy.loader(legacyArgs)).headers.get("Location"),"/modules/settings");
assert.equal(switchReads,0);
staffFixture={role:"admin",manage:true};
assert.equal((await legacy.loader(legacyArgs)).headers.get("Location"),"/modules/settings");
switchFixture=true;
const redirected=await legacy.loader(legacyArgs);
assert.equal(redirected.headers.get("Location"),"/modules/sms");
assert.equal(redirected.headers.get("Cache-Control"),"private, no-store");
console.log("PASS: legacy SMS alias has no fake data; server authorization and OFF gate stay in force; send picker admits only configured and approved live gateways.");
