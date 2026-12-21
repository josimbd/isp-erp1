import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
const compile=(path,imports={})=>{const js=ts.transpileModule(readFileSync(new URL("../"+path,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;const exports={};new Function("exports","require",js)(exports,id=>{assert.ok(id in imports,id);return imports[id];});return exports;};
let settlements=0,lookups=0,queue=null;
const settings={webhook_enabled:1,webhook_mode:"manual",webhook_secret_cipher:"fixture",webhook_secret_iv:"fixture"};
const claim={trx_id:"TEST-1234",merchant_id:7,customer_code:"TEST-1",customer_id:1,invoice_id:2,amount_minor:100};
const secret="synthetic-not-real-secret-for-testing";
const DB={prepare(sql){return {bind(...args){return {async first(){
 if(sql.includes("FROM payment_suite_webhook_queue"))return queue;
 if(sql.includes("FROM invoices")||sql.includes("FROM payment_merchant_accounts"))return {ok:1};
 throw Error("Unexpected query "+sql);
},async run(){if(sql.startsWith("INSERT INTO payment_suite_webhook_queue")){if(queue)return {meta:{changes:0}};queue={...claim,status:"pending"};return {meta:{changes:1}};}
 if(sql.startsWith("UPDATE payment_suite_webhook_queue")){queue.status=args[0];queue.detail=args[1];}
 else assert.match(sql,/INSERT INTO erp_audit_logs/);
 return {meta:{changes:1}};
}};}};}};
const gateway={cfg:()=>({mode:"live"}),gateway:async()=>{lookups++;return {trxID:claim.trx_id,transactionStatus:"Completed",amount:"1.00",currency:"BDT"};},minor:x=>Math.round(Number(x)*100),providerOK:()=>true};
const webhook=compile("app/lib/payments-suite-webhook.server.ts",{
 "./payment-tenant-policy.server":{paymentPortalTenant:()=>"tenant-a",readPaymentPolicy:async()=>({}),permitsGateway:()=>true,permitsFeature:()=>true},
 "./auth.server":{digestHex:async()=>"",safeSecretEqual:(a,b)=>a===b},
 "./payment-settlement.server":{processIncomingPayment:async()=>{settlements++;throw Error("Must not settle");},resolvePaybillCustomerCode:async()=>({matched:true,customerId:1,customerCode:"TEST-1"}),getSettlementMode:async()=>"auto",getPaymentSettlementScope:async()=>({branch_id:1,pop_id:null})},
 "./payments-suite-policy.server":{suiteSettings:async()=>settings,suiteChannelAllowed:async()=>true,minorAmount:x=>Math.round(Number(x)*100)},
 "./payments-suite-control.server":{openSecret:async()=>secret,jsonHeaders:{"Cache-Control":"no-store"}},
 "./bkash-v2-vault.server":{profileEnv:async()=>({}),configuredProfiles:async()=>({live:{configured:true}})},
 "./bkash-v2-token.server":gateway,
 "./payment-provider-transport.server":compile("app/lib/payment-provider-transport.server.ts")
});
const env={DB};
const body=JSON.stringify({TrxID:claim.trx_id,merchantId:7,customerCode:claim.customer_code,invoiceId:2,amount:"1.00",currency:"BDT"});
const t=String(Math.floor(Date.now()/1000)),enc=new TextEncoder(),key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
const sig=Buffer.from(await crypto.subtle.sign("HMAC",key,enc.encode(t+"."+body))).toString("hex");
const delivery=(signed=true)=>new Request("https://test.invalid/api/webhooks/bkash-merchant",{method:"POST",headers:signed?{"x-jupiter-timestamp":t,"x-jupiter-signature":sig}:{},body});
assert.equal((await webhook.merchantWebhook(env,delivery(false))).status,401);
assert.equal(queue,null);
assert.equal((await webhook.merchantWebhook(env,delivery())).status,202);
assert.equal(queue.status,"pending");
assert.equal(lookups,0);
assert.match(await webhook.approveWebhook(env,"tenant-a","TEST-1234",1),/merchant\/reference proof still required/);
assert.equal(queue.status,"review");
assert.equal(lookups,1);
assert.equal(settlements,0);
assert.equal((await webhook.merchantWebhook(env,delivery())).status,202);
settings.webhook_mode="auto";
assert.equal((await webhook.merchantWebhook(env,delivery())).status,404);
assert.equal(settlements,0);
let captured=null;
const route=compile("app/routes/api.payments.provider-profile.ts",{"./settings-payments":{paymentSettingsAction:async (a,form)=>{captured=form;return Response.json({success:true});}},"../lib/auth.server":{isSameOrigin:r=>r.headers.get("Origin")===new URL(r.url).origin}});
const request=(origin,op,values)=>route.action({request:new Request("https://test.invalid/api/payments/provider-profile/"+op,{method:"POST",headers:{"content-type":"application/json",Origin:origin},body:JSON.stringify(values)}),params:{op}});
assert.equal((await request("https://other.invalid","profile-save",{provider:"nagad"})).status,403);
assert.equal((await request("https://test.invalid","profile-save",{provider:"bkash"})).status,400);
assert.equal((await request("https://test.invalid","profile-save",{provider:"nagad",environment:"sandbox",branch_id:"99",intent:"scope",api_password:"a\nb"})).status,200);
assert.equal(captured.get("intent"),"merchant");assert.equal(captured.get("branch_id"),"");assert.equal(captured.get("api_password"),"a\nb");
console.log("PASS signed webhook review, deduplication, fail-closed auto settlement, scoped JSON profile save and CSRF; no external provider or billing writes");
