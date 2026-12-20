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
 "auth.server":'export const getStaffSession=async()=>({staffId:1}); export const isSameOrigin=r=>r.headers.get("Origin")===new URL(r.url).origin;',
 "client-auth.server":'export const getClientSession=async()=>null;',
 "payment-settings-access.server":'export const settingsTabAccess=async()=>({mfs:true});',
 "payment-tenant-policy.server":'export const paymentPortalTenant=()=>"test"; export const readPaymentPolicy=async()=>new Set(); export const permitsFeature=()=>false; export const permitsGateway=()=>false; export const permitsMerchantPortal=async()=>false;',
 "payment-settlement.server":'export const getPaymentSettlementScope=async()=>{throw Error("SANDBOX CALLED BILLING")}; export const merchantReceivesCustomer=async()=>{throw Error("SANDBOX CALLED BILLING")}; export const permitsV2OrdinaryInvoice=async()=>{throw Error("SANDBOX CALLED BILLING")}; export const processIncomingPayment=async()=>{throw Error("SANDBOX CALLED BILLING")};'
};
registerHooks({resolve(spec,ctx,next){
 const match=/^\.\/(.+)$/.exec(spec);
 if(match&&stub[match[1]])return {url:"data:text/javascript,"+encodeURIComponent(stub[match[1]]),shortCircuit:true};
 if(match&&["bkash-v2-token.server","bkash-v2-stage-policy.server","bkash-v2-erp-test-policy.server","bkash-v2-vault.server","payments-suite-policy.server"].includes(match[1]))return next(spec+".ts",ctx);
 return next(spec,ctx);
}});
const {getV2Token,minor}=await import("../app/lib/bkash-v2-token.server.ts");
const {handleBkashV2Request,verifiedResult}=await import("../app/lib/bkash-v2.server.ts");
const db=new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys=ON; CREATE TABLE customers(id INTEGER PRIMARY KEY,expire_date TEXT); INSERT INTO customers VALUES(1,'2030-01-01'); CREATE TABLE invoices(id INTEGER PRIMARY KEY,status TEXT); INSERT INTO invoices VALUES(1,'unpaid'); CREATE TABLE payments(id INTEGER PRIMARY KEY); CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY);");
const migration=readFileSync(new URL("../migrations/2026-12-20-bkash-tokenized-v2.sql",import.meta.url),"utf8");
db.exec(migration);db.exec(migration);db.exec(readFileSync(new URL("../scripts/fixtures/2026-12-20-bkash-v2-test001-preview.sql",import.meta.url),"utf8"));db.exec(readFileSync(new URL("../migrations/2026-12-20-bkash-v2-credential-controls.sql",import.meta.url),"utf8"));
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
  return respond({id_token:"mock-access-token",refresh_token:"mock-refresh-token",expires_in:3600,statusCode:"0000"});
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
 if(path.endsWith("refund/payment/status")){calls.status++;return respond({originalTrxId:"TRX-"+String(calls.create).padStart(3,"0"),originalTrxAmount:payment.amount,refundTransactions:refundRows});}
 throw Error("Unexpected path "+path);
};
async function api(op,b={}){const r=await handleBkashV2Request(e,new Request(e.BKASH_V2_CALLBACK_ORIGIN+"/api/payments/bkash-v2/"+op,{method:"POST",headers:{Origin:e.BKASH_V2_CALLBACK_ORIGIN,"Content-Type":"application/json"},body:JSON.stringify(b)}));return {status:r.status,data:await r.json()};}
assert.equal((await api("settings",{enabled:true})).status,200);
const attempts=await Promise.allSettled([getV2Token(e,"test"),getV2Token(e,"test"),getV2Token(e,"test")]);
assert.ok(attempts.some(x=>x.status==="fulfilled"));assert.equal(calls.grant,1);
assert.equal(await getV2Token(e,"test"),"mock-access-token");assert.equal(calls.grant,1);
assert.ok(!JSON.stringify(db.prepare("SELECT * FROM bkash_v2_token").all()).includes("mock-access-token"));
const demo=(await api("demo",{amount:"10.00"})).data;
assert.equal((await api("create",{...demo,amount:"9.99"})).status,409);
const created=await api("create",demo);assert.equal(created.status,200,JSON.stringify(created));assert.equal(created.data.status,"initiated");
const replay=await api("create",demo);assert.equal(replay.data.merchantInvoiceNumber,created.data.merchantInvoiceNumber);assert.equal(calls.create,1);
const bad=new URL(payment.successCallbackURL);bad.searchParams.set("signature","bad");
assert.equal((await handleBkashV2Request(e,new Request(bad))).status,403);assert.equal(calls.execute,0);
await handleBkashV2Request(e,new Request(payment.successCallbackURL));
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
db.prepare("UPDATE bkash_v2_token SET expires_at_ms=?").run(Date.now()+120000);
assert.equal(await getV2Token(e,"test"),"mock-access-token");assert.equal(calls.refresh,1);
db.prepare("UPDATE bkash_v2_token SET expires_at_ms=0").run();
await assert.rejects(()=>getV2Token(e,"test"),/TOKEN_BUSY_OR_RATE_LIMIT/);assert.equal(calls.grant+calls.refresh,2);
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
assert.ok(!JSON.stringify(report).includes("mock-access-token"));console.log("PASS S-3 synthetic-only evidence, callback timeout recovery, idempotent refund and scoped JSON");
