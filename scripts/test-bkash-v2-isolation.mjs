// Canonical QA invokes test entrypoints with plain Node; TS parameter properties need transformation.
import {spawnSync as runNode} from "node:child_process";
if(!process.execArgv.includes("--experimental-transform-types")){
 const child=runNode(process.execPath,["--experimental-transform-types",...process.execArgv,...process.argv.slice(1)],{stdio:"inherit"});
 process.exit(child.status??1);
}
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {registerHooks} from "node:module";
import {createHash} from "node:crypto";
// These synthetic adapters intentionally replace only ERP authentication/policy/settlement.
// Never contacts bKash, Cloudflare, D1 production, or existing ERP customer data.
const stub={
 "auth.server":'export const getStaffSession=async()=>({staffId:1,role:"super_admin"}); export const isSameOrigin=r=>r.headers.get("Origin")===new URL(r.url).origin; export const verifyPassword=async p=>p===["fixture","admin","pass"].join("-");',
 "client-auth.server":'export const getClientSession=async()=>null;',
 "payment-settings-access.server":'export const settingsTabAccess=async()=>({mfs:true});',
 "payment-tenant-policy.server":'export const paymentPortalTenant=()=>"test"; export const readPaymentPolicy=async()=>new Set(); export const permitsFeature=()=>false; export const permitsGateway=()=>false; export const permitsMerchantPortal=async()=>false;',
 "payment-settlement.server":'export const getPaymentSettlementScope=async()=>{throw Error("SANDBOX CALLED BILLING")}; export const merchantReceivesCustomer=async()=>{throw Error("SANDBOX CALLED BILLING")}; export const permitsV2OrdinaryInvoice=async()=>{throw Error("SANDBOX CALLED BILLING")}; export const processIncomingPayment=async()=>{throw Error("SANDBOX CALLED BILLING")};'
};
registerHooks({resolve(spec,ctx,next){
 const match=/^\.\/(.+)$/.exec(spec);
 if(match&&stub[match[1]])return {url:"data:text/javascript,"+encodeURIComponent(stub[match[1]]),shortCircuit:true};
 if(match&&["bkash-v2-token.server","bkash-v2-stage-policy.server","bkash-v2-erp-test-policy.server","bkash-v2-vault.server","payments-suite-policy.server","payment-provider-transport.server"].includes(match[1]))return next(spec+".ts",ctx);
 return next(spec,ctx);
}});
const {getV2Token,minor,postV2,validCachedV2TokenInfo}=await import("../app/lib/bkash-v2-token.server.ts");
const {handleBkashV2Request,verifiedResult}=await import("../app/lib/bkash-v2.server.ts");
const db=new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys=ON; CREATE TABLE customers(id INTEGER PRIMARY KEY,expire_date TEXT); INSERT INTO customers VALUES(1,'2030-01-01'); CREATE TABLE invoices(id INTEGER PRIMARY KEY,status TEXT); INSERT INTO invoices VALUES(1,'unpaid'); CREATE TABLE payments(id INTEGER PRIMARY KEY); CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY);");
const migration=readFileSync(new URL("../migrations/2026-12-20-bkash-tokenized-v2.sql",import.meta.url),"utf8");
db.exec(migration);db.exec(migration);db.exec("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT); CREATE TABLE IF NOT EXISTS erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)");db.exec(readFileSync(new URL("../scripts/fixtures/2026-12-20-bkash-v2-test001-preview.sql",import.meta.url),"utf8"));db.exec(readFileSync(new URL("../migrations/2026-12-20-bkash-v2-credential-controls.sql",import.meta.url),"utf8"));
const DB={prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){return {meta:db.prepare(sql).run(...args)}}}}}},async batch(stmts){db.exec("BEGIN");try{const result=[];for(const stmt of stmts)result.push(await stmt.run());db.exec("COMMIT");return result;}catch(e){db.exec("ROLLBACK");throw e;}}};
const e={DB,BKASH_V2_ENVIRONMENT:"sandbox",BKASH_V2_ENABLED:"true",BKASH_V2_BASE_URL:"https://sandbox.example.test/v2/",BKASH_V2_API_HOST:"sandbox.example.test",BKASH_V2_CHECKOUT_HOSTS:"checkout.sandbox.example.test",BKASH_V2_CALLBACK_ORIGIN:"https://erp.example.test",BKASH_V2_APP_KEY:"mock-app-key",BKASH_V2_APP_SECRET:"mock-secret",BKASH_V2_USERNAME:"mock-user",BKASH_V2_PASSWORD:"mock-password",BKASH_V2_TOKEN_ENCRYPTION_KEY:"a".repeat(64),BKASH_V2_AUTH_STYLE:"raw",BKASH_V2_EVIDENCE:"true"};
let calls={grant:0,refresh:0,create:0,execute:0,query:0,search:0,refund:0,status:0},payment,refundRows=[];
globalThis.fetch=async (url,init)=>{
 assert.equal(init.redirect,"manual");assert.ok(init.signal instanceof AbortSignal);
 const b=JSON.parse(init.body),path=new URL(url).pathname;
 const respond=x=>Response.json(x);
 if(path.endsWith("grant-token")||path.endsWith("refresh-token")){
  const grant=path.endsWith("grant-token");calls[grant?"grant":"refresh"]++;
  if(!grant)assert.equal(b.refresh_token,"mock-refresh-token");
  // Literal CR/LF makes the Sandbox auth response invalid JSON. The provider
  // token is a wrapped bearer value, not a payment proof or retry signal.
  return new Response('{"statusCode":"0000","expires_in":3600,"id_token":"mock-access-\ntoken","refresh_token":"mock-refresh-\r\n token"}',{status:200,headers:{"Content-Type":"application/json"}});
 }
 assert.equal(init.headers.Authorization,"mock-access-token");assert.equal(init.headers["X-App-Key"],"mock-app-key");
 if(path.endsWith("payment/create")){
  calls.create++;
  const signature="mock+signature==",paymentId="PID-"+String(calls.create).padStart(3,"0");
  refundRows=[];
  const cb=status=>b.callbackURL+"?"+new URLSearchParams({paymentID:paymentId,status,signature});
  payment={...b,paymentId,signature,transactionStatus:"Initiated",successCallbackURL:cb("success"),failureCallbackURL:cb("failure"),cancelledCallbackURL:cb("cancel"),bKashURL:"https://checkout.sandbox.example.test/test"};
  return respond(payment);
 }
 if(path.endsWith("payment/execute")){calls.execute++;throw new DOMException("mock timeout","AbortError");}
 if(path.endsWith("query/payment")){calls.query++;return respond({paymentId:payment.paymentId,merchantInvoice:payment.merchantInvoiceNumber,amount:payment.amount,currency:"BDT",intent:"sale",trxId:"TRX-"+String(calls.create).padStart(3,"0"),transactionStatus:"Completed",maxRefundableAmount:payment.amount});}
 if(path.endsWith("search-transaction")){calls.search++;return respond({trxId:"TRX-"+String(calls.create).padStart(3,"0"),amount:payment.amount,currency:"BDT"});}
 if(path.endsWith("refund/payment/transaction")){
  calls.refund++;refundRows.push({refundTrxId:"REF-"+calls.refund,refundAmount:b.amount,refundTransactionStatus:"Completed",completedTime:new Date().toISOString()});
  throw new DOMException("mock timeout","AbortError");
 }
 if(path.endsWith("refund/payment/status")){assert.deepEqual(b,{paymentID:payment.paymentId});calls.status++;return respond({originalTrxId:"TRX-"+String(calls.create).padStart(3,"0"),originalTrxAmount:payment.amount,refundTransactions:refundRows});}
 throw Error("Unexpected path "+path);
};
async function api(op,b={}){const r=await handleBkashV2Request(e,new Request(e.BKASH_V2_CALLBACK_ORIGIN+"/api/payments/bkash-v2/"+op,{method:"POST",headers:{Origin:e.BKASH_V2_CALLBACK_ORIGIN,"Content-Type":"application/json"},body:JSON.stringify(b)}));return {status:r.status,data:await r.json()};}
assert.equal((await api("settings",{enabled:true})).status,200);
const attempts=await Promise.allSettled([getV2Token(e,"test"),getV2Token(e,"test"),getV2Token(e,"test")]);
assert.ok(attempts.every(x=>x.status==="fulfilled"&&x.value==="mock-access-token"));assert.equal(calls.grant,1);
assert.equal(await getV2Token(e,"test"),"mock-access-token");assert.equal(calls.grant,1);
assert.ok(!JSON.stringify(db.prepare("SELECT * FROM bkash_v2_token").all()).includes("mock-access-token"));
const demo=(await api("demo",{amount:"10.00"})).data;
assert.equal((await api("create",{...demo,amount:"9.99"})).status,409);
const created=await api("create",demo);assert.equal(created.status,200,JSON.stringify(created));assert.equal(created.data.status,"initiated");
const replay=await api("create",demo);assert.equal(replay.data.merchantInvoiceNumber,created.data.merchantInvoiceNumber);assert.equal(calls.create,1);
const bad=new URL(payment.successCallbackURL);bad.searchParams.set("signature","bad");
assert.equal((await handleBkashV2Request(e,new Request(bad))).status,403);assert.equal(calls.execute,0);
const returned=await handleBkashV2Request(e,new Request(payment.successCallbackURL)),returnedPage=await returned.text();
// A Sandbox order is started by staff, so the browser goes back to the bKash settings page.
assert.match(returnedPage,/http-equiv="refresh" content="3;url=\/settings\/payments\/bkash-v2"/);assert.match(returnedPage,/href="\/settings\/payments\/bkash-v2"/);
assert.doesNotMatch(returnedPage,/PID-|mock\+signature|paymentID/);
await handleBkashV2Request(e,new Request(payment.successCallbackURL));
assert.equal(calls.execute,1);assert.equal(calls.query,1);
assert.equal(db.prepare("SELECT status FROM bkash_v2_transactions").get().status,"settled");
assert.equal(db.prepare("SELECT paid FROM bkash_v2_sandbox_invoices").get().paid,1);
assert.equal(db.prepare("SELECT status FROM invoices").get().status,"unpaid");
assert.equal(db.prepare("SELECT expire_date FROM customers").get().expire_date,"2030-01-01");assert.equal(db.prepare("SELECT count(*) n FROM payments").get().n,0);
assert.equal((await api("search",{trxID:"TRX-001"})).status,200);assert.equal((await api("search",{trxID:"OTHER"})).status,404);
const order=created.data.merchantInvoiceNumber;
assert.equal((await api("refund",{merchantInvoiceNumber:order,approvalId:"refund-a",amount:"3.00"})).data.status,"completed");
assert.equal((await api("refund",{merchantInvoiceNumber:order,approvalId:"refund-a",amount:"3.00"})).data.status,"completed");assert.equal(calls.refund,1);
assert.equal((await api("refund",{merchantInvoiceNumber:order,approvalId:"refund-b",amount:"8.00"})).status,409);assert.equal(calls.refund,1);
assert.equal((await api("refund",{merchantInvoiceNumber:order,approvalId:"refund-c",amount:"7.00"})).data.status,"completed");assert.equal(calls.refund,2);
assert.throws(()=>verifiedResult({payment_id:"PID-001",merchant_invoice_number:order,amount_minor:1000},{paymentId:"PID-001",merchantInvoice:order,amount:"9.99",currency:"BDT",intent:"sale",transactionStatus:"Completed",trxId:"TRX-001"}));
const nearExpiry=Date.now()+120000;
db.prepare("UPDATE bkash_v2_token SET expires_at_ms=?").run(nearExpiry);
for(let i=0;i<25;i++){
 assert.equal(await getV2Token(e,"test",(source,expiry)=>{assert.equal(source,"cached");assert.equal(expiry,nearExpiry);},"connection"),"mock-access-token");
}
assert.equal(calls.grant,1);assert.equal(calls.refresh,0);
assert.deepEqual(await validCachedV2TokenInfo(e),{expiresAtMs:nearExpiry});
// Simulate the minimum auth interval elapsing without consuming a provider call.
db.prepare("UPDATE bkash_v2_token SET call_newer_ms=call_newer_ms-121000").run();
assert.equal(await getV2Token(e,"test"),"mock-access-token");assert.equal(calls.refresh,1);
db.prepare("UPDATE bkash_v2_token SET expires_at_ms=0").run();
await assert.rejects(()=>getV2Token(e,"test",undefined,"connection"),/TOKEN_BUSY_OR_RATE_LIMIT/);assert.equal(calls.grant+calls.refresh,2);assert.equal(await validCachedV2TokenInfo(e),null);
const logs=(await api("logs")).data;const serialized=JSON.stringify(logs);
for(const secret of ["mock-app-key","mock-secret","mock-user","mock-password","mock-access-token","mock-refresh-token","mock+signature"])assert.ok(!serialized.includes(secret),secret);
assert.ok(logs.some(x=>x.operation==="execute"));assert.ok(logs.some(x=>x.operation==="refundStatus"));
assert.throws(()=>db.prepare("INSERT INTO bkash_v2_transactions(merchant_invoice_number,tenant_id,environment,customer_id,invoice_id,sandbox_invoice,payer_reference,amount_minor,callback_key,status,created_at_ms,updated_at_ms) VALUES('bad','test','sandbox',1,1,'fake','x',100,'bad','creating',1,1)").run());
assert.throws(()=>minor("1e3"));
assert.equal((await handleBkashV2Request({...e,BKASH_V2_ENVIRONMENT:"live"},new Request(e.BKASH_V2_CALLBACK_ORIGIN+"/api/payments/bkash-v2/create",{method:"POST",body:"{}"}))).status,403);
console.log("PASS: idempotent additive migration, atomic token budget/cache/refresh, duplicate checkout, signature rejection, Execute timeout → Query, sandbox invoice only, refund timeout → status, partial/full cap, replay and redacted logs; no provider network or production writes.");
console.log(JSON.stringify(calls));

// S-3 runner: a separate synthetic invoice; no ERP settlement; stable refund ID.
assert.equal((await api("sandbox-evidence-export",{merchantInvoiceNumber:order})).status,403);
assert.equal((await api("sandbox-evidence-start",{amount:"10.00"})).status,503);
assert.equal(calls.grant+calls.refresh,2); // S-3 must not bypass exhausted token budget.
db.prepare("UPDATE bkash_v2_token SET expires_at_ms=?").run(Date.now()+1800000); // synthetic cached-token fixture only
const started=await api("sandbox-evidence-start",{amount:"10.00"});assert.equal(started.status,200,JSON.stringify(started));assert.match(started.data.sandboxInvoice,/^S3-/);
await handleBkashV2Request(e,new Request(payment.successCallbackURL));
const finished=await api("sandbox-evidence-finish",{merchantInvoiceNumber:started.data.merchantInvoiceNumber});assert.equal(finished.status,200,JSON.stringify(finished));assert.equal(finished.data.refundStatus,"completed");
const report=finished.data.report;assert.equal(report.environment,"sandbox");assert.equal(report.merchantInvoiceNumber,started.data.merchantInvoiceNumber);
assert.ok(report.coverage.every(x=>x.recorded));assert.ok(report.evidence.every(x=>JSON.stringify(x).includes("PID-002")||JSON.stringify(x).includes("TRX-002")||JSON.stringify(x).includes(started.data.merchantInvoiceNumber)));
const n=calls.refund;assert.equal((await api("sandbox-evidence-finish",{merchantInvoiceNumber:started.data.merchantInvoiceNumber})).status,200);assert.equal(calls.refund,n);
assert.equal(db.prepare("SELECT status FROM invoices").get().status,"unpaid");assert.equal(db.prepare("SELECT count(*) n FROM payments").get().n,0);
// Token panel: status never carries token values; reset needs RESET + admin password.
{
 const fixturePass=["fixture","admin","pass"].join("-");const store=new Map();e.CACHE={get:async k=>store.get(k)??null,put:async(k,v)=>{store.set(k,v);},delete:async k=>{store.delete(k);}};
 db.exec("CREATE TABLE IF NOT EXISTS staff(id INTEGER PRIMARY KEY,is_active INTEGER);CREATE TABLE IF NOT EXISTS staff_auth(staff_id INTEGER,password_hash TEXT,password_salt TEXT,iterations INTEGER);CREATE TABLE IF NOT EXISTS hrm_staff_account_controls(staff_id INTEGER,login_enabled INTEGER);INSERT OR IGNORE INTO staff VALUES(1,1);INSERT INTO staff_auth VALUES(1,'h','s',1)");
 const st=await api("token-status");assert.equal(st.status,200);assert.ok(!JSON.stringify(st.data).includes("mock-access-token"));
 assert.equal(typeof st.data.tokens.sandbox.accessTokenSaved,"boolean");assert.ok(st.data.otherGateways.some(g=>g.name==="Nagad"&&g.token==="none"));
 assert.equal((await api("token-reset",{environment:"sandbox",confirmation:"no",adminPassword:fixturePass})).status,400);
 const before=JSON.stringify(calls);
 assert.equal((await api("token-reset",{environment:"sandbox",confirmation:"RESET",adminPassword:fixturePass+"x"})).status,401);
 const ok=await api("token-reset",{environment:"sandbox",confirmation:"RESET",adminPassword:fixturePass});
 assert.equal(ok.status,200);assert.equal(ok.data.token.accessTokenSaved,false);assert.equal(JSON.stringify(calls),before,"reset calls no provider API");
 assert.ok(db.prepare("SELECT 1 FROM erp_audit_logs WHERE action='payments.bkash_v2.token_reset'").get(),"reset is audited");
 console.log("PASS token status has no values; reset needs RESET and admin password, makes no provider call, audited");
}
assert.ok(!JSON.stringify(report).includes("mock-access-token"));console.log("PASS S-3 synthetic-only evidence, callback timeout recovery, idempotent refund and scoped JSON");

// Raw controls are escaped, not deleted. All decoded monetary fields retain
// exact values. Only successful Sandbox auth can unfold a bearer token.
const originalFetch=globalThis.fetch;
const malformed='{"statusCode":"0000","id_token":"secret-\nfixture","expires_in":3600}';
try{
 globalThis.fetch=async()=>new Response(malformed,{status:200});
 const fixed=await postV2(e,"test","grant",{},{});assert.equal(fixed.id_token,"secret-fixture");
 assert.equal((await postV2(e,"test","query",{},{})).id_token,"secret-\nfixture");
 const live={...e,BKASH_V2_ENVIRONMENT:"live",BKASH_V2_BASE_URL:"https://live.example.test/v2/",BKASH_V2_API_HOST:"live.example.test",BKASH_V2_CHECKOUT_HOSTS:"checkout.live.example.test",BKASH_V2_EVIDENCE:"false"};
 assert.equal((await postV2(live,"test","grant",{},{})).id_token,"secret-\nfixture");
 // Every C0 control in a text value is recovered losslessly.
 const controls=Array.from({length:32},(_,i)=>String.fromCharCode(i)).join("");
 globalThis.fetch=async()=>new Response('{"statusCode":"0000","statusMessage":"'+controls+'","id_token":"plain-token","expires_in":3600}',{status:200});
 assert.equal((await postV2(e,"test","grant",{},{})).statusMessage,controls);
 globalThis.fetch=async()=>new Response('{"paymentId":"PID-001","merchantInvoice":"'+order+'","amount":"10.00","currency":"BDT","intent":"sale","transactionStatus":"Completed\n","trxId":"TRX-001"}',{status:200});
 const corrupt=await postV2(e,"test","query",{},{});
 assert.equal(corrupt.transactionStatus,"Completed\n");
 assert.throws(()=>verifiedResult({payment_id:"PID-001",merchant_invoice_number:order,amount_minor:1000},corrupt));
 for(const b of ['{"statusCode":"9999","id_token":"secret-\nfixture","expires_in":3600}','{"id_token":"secret-\nfixture","expires_in":3600}','{"statusCode":"0000","id_token":"secret-\nfixture!","expires_in":3600}','{"status\nCode":"0000","id_token":"plain-token"}','{"statusCode":"0000","id_token":"plain-token",\u0000"expires_in":3600}','{"statusCode":"0000","id_token":"plain-token","statusMessage":"bad\n"','<html>maintenance</html>']){
  globalThis.fetch=async()=>new Response(b,{status:200});
  await assert.rejects(()=>postV2(e,"test","grant",{},{}),/V2_INVALID_GATEWAY_JSON|V2_INVALID_TOKEN_FORMAT/);
 }
 globalThis.fetch=async()=>new Response('{"secret-key":"opaque-sensitive-value","password":"fixture-private-password","statusMessage":"invalid\n'+("extra-secret".repeat(30)),{status:200});
 await assert.rejects(()=>postV2(e,"test","grant",{},{}),/V2_INVALID_GATEWAY_JSON/);
 const diagnostic=JSON.parse(db.prepare("SELECT response_json FROM bkash_v2_api_logs ORDER BY id DESC LIMIT 1").get().response_json).malformedResponsePreview;
 assert.equal(diagnostic.sourceChars,200);assert.equal(diagnostic.truncated,true);assert.ok(diagnostic.prefix.includes("[REDACTED]"));assert.ok(diagnostic.prefix.includes("\\u000a"));
 for(const secret of ["secret-key","opaque-sensitive-value","fixture-private-password","extra-secret"])assert.ok(!diagnostic.prefix.includes(secret));
 const evidence=JSON.stringify(db.prepare("SELECT response_json FROM bkash_v2_api_logs").all());assert.ok(evidence.includes("SANDBOX_AUTH_TOKEN_LINEBREAK_NORMALIZED"));assert.ok(evidence.includes("jsonControlsEscaped"));assert.ok(!evidence.includes("secret-fixture"));assert.ok(!evidence.includes("mock-access-token"));
 console.log("PASS C0 JSON string-value recovery, strict malformed structure and payment proof, explicit provider success for unfolded tokens, redacted evidence and original token budget.");
}finally{globalThis.fetch=originalFetch;}
