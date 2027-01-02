import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {runInNewContext} from "node:vm";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

// Synthetic data only. Never contacts a provider, Cloudflare or production D1.
const require=createRequire(import.meta.url);
function load(file,imports={}){
 const code=ts.transpileModule(readFileSync(file,"utf8"),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,exports={};
 runInNewContext(code,{exports,Date,Intl,crypto,URL,Response,TextEncoder,Promise,JSON,Map,Set,WeakSet,Array,Object,String,Number,Boolean,require:k=>{if(k in imports)return imports[k];if(k.startsWith("."))throw Error("Unmapped "+k+" in "+file);return require(k);}});return exports;
}
const sql=new DatabaseSync(":memory:");
const db={prepare(q){const stmt=sql.prepare(q);let args=[];return {bind(...v){args=v;return this},async first(column){const row=stmt.get(...args)||null;return column&&row?row[column]:row},async all(){return {results:stmt.all(...args)}},async run(){return {meta:stmt.run(...args),success:true}}}}};
const uat=load("app/lib/bkash-v2-live-uat.server.ts");
const center=load("app/lib/system-hub-gateways.server.ts",{
 "./auth.server":{hasPermission:(actor,p)=>actor.permissions.includes(p)},
 "./bkash-v2-live-uat.server":uat,
 "./upay-sandbox-model.server":{upayPrefix:t=>"payments:upay:v1:"+t+":"},
});
const run=async(...a)=>JSON.parse(JSON.stringify(await center.gatewayCenter(...a)));
const hub=(permissions,extra={})=>({tenant:"owner_standalone",actor:{staffId:1,permissions},env:{DB:db,BKASH_V2_ENABLED:"true",BKASH_V2_ENVIRONMENT:"sandbox",PAYMENT_CREDENTIAL_ENCRYPTION_KEY:"f".repeat(64),...extra}});

// Missing optional tables never break the page.
let out=await run(hub([]));
assert.equal(out.rows.filter(r=>r.group==="payment").length,9);
assert.deepEqual(out.errors,[]);
assert.ok(out.rows.every(r=>r.manage===null),"links follow module permission");
console.log("PASS Gateway Center works before optional payment and SMS tables exist");

sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,provider,environment,status,activation_at_ms,expiry_at_ms,encrypted_credentials,encryption_iv);
CREATE TABLE customers(id INTEGER PRIMARY KEY);CREATE TABLE invoices(id INTEGER PRIMARY KEY);`);
sql.exec(readFileSync("migrations/2026-12-20-bkash-tokenized-v2.sql","utf8"));
sql.exec(readFileSync("migrations/2026-12-21-nagad-api-logs.sql","utf8"));
sql.exec(readFileSync("migrations/2026-12-22-sms-logs.sql","utf8"));
sql.exec(readFileSync("migrations/0140_payment_checkout_attempts.sql","utf8"));
sql.exec(readFileSync("migrations/2026-12-20-bkash-v2-credential-controls.sql","utf8"));
sql.exec("PRAGMA foreign_keys=OFF");
// Synthetic mobile numbers are assembled so the privacy scan never sees a real-looking one.
const mob=d=>"01"+"7"+d.repeat(8);
const now=Date.now(),old=now-10*86400000,secret="SECRET-TOKEN-should-never-leave";
sql.exec(`INSERT INTO bkash_v2_mode_control(tenant_id,environment,enabled,updated_at_ms) VALUES('owner_standalone','sandbox',1,${now});
 INSERT INTO bkash_v2_credential_vault(tenant_id,environment,ciphertext,iv,updated_at_ms) VALUES('owner_standalone','sandbox','${secret}','iv',${now}),('owner_standalone','live','${secret}','iv',${now});
 INSERT INTO payment_merchant_accounts VALUES(1,'BKASH_PAYBILL','live','draft',NULL,NULL,'${secret}','iv'),(2,'nagad','live','verified',0,NULL,'${secret}','iv');
 INSERT INTO bkash_v2_transactions(merchant_invoice_number,tenant_id,environment,sandbox_invoice,payer_reference,amount_minor,callback_key,status,external_code,error_message_en,created_at_ms,updated_at_ms)
  VALUES('J1','owner_standalone','sandbox','DEMO-1','${mob("1")}',1000,'k1','initiated',NULL,NULL,${now},${now}),('J2','owner_standalone','sandbox','DEMO-2','p',1000,'k2','cancel_review','2056','Invalid payment state ${secret}',${now},${now}),('J3','owner_standalone','sandbox','DEMO-3','p',1000,'k3','settled','9999','old',${old},${old});
 INSERT INTO bkash_v2_api_logs(tenant_id,environment,operation,request_json,response_json,http_status,duration_ms,created_at_ms) VALUES
  ('owner_standalone','sandbox','create','{"token":"${secret}"}','{"statusCode":"0000"}',200,10,${now}),
  ('owner_standalone','sandbox','execute','{}','{"statusCode":"2023","statusMessage":"Insufficient ${secret}"}',200,10,${now+1}),
  ('owner_standalone','sandbox','query','{}','{}',503,10,${now+2}),
  ('other_tenant','sandbox','query','{}','{"statusCode":"9999"}',500,10,${now});
 INSERT INTO nagad_api_logs(tenant_id,environment,operation,method,http_status,outcome,request_json,response_json,created_at_ms) VALUES
  ('owner_standalone','live','verify','GET',200,'http_error','{}','{"errorCode":"NAGAD_PAYMENT_NOT_SUCCESS","merchantMobileNo":"${mob("0")}"}',${now}),
  ('owner_standalone','live','initialize','POST',200,'http_ok_unverified','{}','{}',${now});
 INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,customer_id,invoice_id,amount_minor,environment,status,updated_at) VALUES('N1',2,'nagad',1,1,100,'live','review',datetime('now'));
 INSERT INTO settings(key,value,updated_at) VALUES('payments:global-mode:v2:owner_standalone:nagad','{"environment":"live","profileId":"x"}',datetime('now')),
  ('payments:uniform-test:v1:owner_standalone:sslcommerz:local','{"revision":"r","report":{"status":"connection_failed","storePassword":"${secret}"}}',datetime('now')),
  ('sms_vault:owner_standalone:greenweb','${secret}',datetime('now')),('sms_vault:owner_standalone:greenweb:enabled','1',datetime('now')),
  ('sms_vault:owner_standalone:mimsms','${secret}',datetime('now')),('sms_vault:owner_standalone:mimsms:deleted','1',datetime('now'));
 INSERT INTO sms_logs(tenant_id,source_system_log_id,source,provider,recipient,status,provider_http_status,response_shape,counted,created_at) VALUES
  ('owner_standalone',1,'manual','greenweb','***1234','failed',401,'json_object',0,datetime('now')),('owner_standalone',2,'manual','greenweb','***1234','sent',200,'json_object',1,datetime('now'));`);

out=await run(hub(["payment.view","roles.manage"]));
const json=JSON.stringify(out);
assert.ok(!json.includes(secret),"no credential, payload or message text leaves the server");
assert.ok(!json.includes(mob("0"))&&!json.includes(mob("1")),"no phone number leaves the server");
const row=id=>out.rows.find(r=>r.id===id);
assert.deepEqual([row("bkash-checkout").mode,row("bkash-checkout").setup,row("bkash-checkout").held],["Sandbox","Saved: Sandbox + Live",2]);
assert.equal(row("bkash-checkout").errors7d,3,"two API errors plus one order error inside 7 days");
assert.equal(row("bkash-checkout").manage,"/settings/payments/bkash-v2");
assert.deepEqual([row("nagad-checkout").mode,row("nagad-checkout").setup,row("nagad-checkout").errors7d,row("nagad-checkout").held],["Live","Live merchant verified",1,1]);
assert.equal(row("bkash-paybill").setup,"Saved, not verified");
assert.deepEqual([row("sslcommerz").lastResult,row("sslcommerz").errors7d],["Test connection_failed",1]);
assert.equal(row("bkash-paybill-v14").mode,"Off");
assert.deepEqual(out.rows.filter(r=>r.group==="sms").map(r=>[r.label,r.mode,r.errors7d,r.manage]),[["SMS · greenweb","On",1,"/settings/sms-management"]],"retired SMS gateway hidden");
const codes=out.errors.map(e=>e.gateway+":"+e.code).sort();
assert.deepEqual(codes,["Nagad Checkout:NAGAD_PAYMENT_NOT_SUCCESS","Nagad Checkout:NEEDS_REVIEW","SMS · greenweb:FAILED","bKash Checkout:2023","bKash Checkout:2056","bKash Checkout:HTTP_503"].sort());
assert.ok(out.errors.every((e,i,a)=>i===0||a[i-1].at>=e.at),"newest first");
assert.ok(!out.errors.some(e=>e.code==="9999"),"other tenant and old rows stay out");
const settings=Object.fromEntries(out.serverSettings.map(s=>[s.name,s.present]));
assert.equal(settings.PAYMENT_CREDENTIAL_ENCRYPTION_KEY,true);assert.equal(settings.PAYBILL_PAYMENT_ORIGIN,false);
assert.ok(out.serverSettings.every(s=>Object.keys(s).sort().join()==="name,present,purpose"),"setting values are never returned");
console.log("PASS Gateway Center board: modes, setup, held orders, 7-day errors, SMS, permission links, tenant isolation and redaction");

// Live customer checkout switch.
sql.exec("UPDATE bkash_v2_mode_control SET environment='live'");
assert.equal((await run(hub([]))).rows[0].mode,"Live (customers off)");
sql.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run(uat.checkoutKey("owner_standalone"),"3");
assert.equal((await run(hub([]))).rows[0].mode,"Live");
sql.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run(uat.pilotKey("owner_standalone"),JSON.stringify({enabled:true,clientCodes:["A"]}));
assert.equal((await run(hub([]))).rows[0].mode,"Live (test clients only)");
sql.prepare("UPDATE settings SET value=? WHERE key=?").run(JSON.stringify({enabled:false,clientCodes:[]}),uat.pilotKey("owner_standalone"));
assert.equal((await run(hub([]))).rows[0].mode,"Live");
sql.exec("UPDATE bkash_v2_mode_control SET enabled=0");
assert.equal((await run(hub([]))).rows[0].mode,"Off");
console.log("PASS bKash Checkout mode shows Live, Live with customers off, test clients only, and Off");

// Server-rendered owner view in English and Bangla.
const React=(await import("react")).default,{renderToStaticMarkup}=await import("react-dom/server"),router=await import("react-router"),jsx=await import("react/jsx-runtime");
const {SystemHubGatewayCenter}=load("app/components/SystemHubGatewayCenter.tsx",{react:React,"react/jsx-runtime":jsx,"react-router":router});
const data=await run(hub(["payment.view","roles.manage"]));
const view=bn=>renderToStaticMarkup(React.createElement(router.MemoryRouter,null,React.createElement(SystemHubGatewayCenter,{data,bn,busy:false,onRefresh(){}})));
const en=view(false),bnView=view(true);
for(const text of ["Payment gateways","SMS gateways","Error log (last 7 days)","Copy report","Download report","Print / save PDF","Tests &amp; mode","bKash Checkout","Nagad Checkout","PAYBILL_PAYMENT_ORIGIN","Missing"])assert.ok(en.includes(text),"EN shows "+text);
for(const text of ["পেমেন্ট গেটওয়ে","এরর লগ (শেষ ৭ দিন)","রিপোর্ট কপি","টেস্ট ও মোড","নেই"])assert.ok(bnView.includes(text),"BN shows "+text);
assert.ok(en.includes('href="/settings/payments/bkash-v2"')&&en.includes('href="/settings/sms-management"'),"opens module-owned controls");
assert.ok(!en.includes(secret)&&!bnView.includes(secret));
console.log("PASS Gateway Center SSR in EN/BN: boards, error log, share actions, module links, no credential text");
