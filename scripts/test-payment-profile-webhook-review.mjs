import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
const compile=(path,imports={})=>{const js=ts.transpileModule(readFileSync(new URL("../"+path,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;const exports={};new Function("exports","require",js)(exports,id=>{assert.ok(id in imports,id);return imports[id];});return exports;};
let settlements=0,lookups=0,queue=null,allowSettlement=false;
const settings={webhook_enabled:1,webhook_mode:"manual",webhook_secret_cipher:"fixture",webhook_secret_iv:"fixture"};
const claim={trx_id:"TEST-1234",merchant_id:7,customer_code:"TEST-1",customer_id:1,invoice_id:2,amount_minor:100};
const secret="synthetic-not-real-secret-for-testing";
const DB={prepare(sql){return {bind(...args){return {async first(){
 if(sql.includes("FROM payment_suite_webhook_queue"))return queue;
 if(sql.includes("FROM payment_reference_registry"))return null;
 if(sql.includes("FROM invoices")||sql.includes("FROM payment_merchant_accounts"))return {ok:1};
 throw Error("Unexpected query "+sql);
},async all(){if(sql.includes("FROM invoices"))return {results:[{id:2}]};throw Error(sql);},async run(){if(sql.startsWith("INSERT INTO payment_suite_webhook_queue")){if(queue)return {meta:{changes:0}};queue={trx_id:args[2],merchant_id:args[3],customer_id:args[4],invoice_id:args[5],amount_minor:args[6],customer_code:args[7],status:args[8],detail:args[9]};return {meta:{changes:1}};}
 if(sql.startsWith("UPDATE payment_suite_webhook_queue SET customer_id")){queue.customer_id=args[0];queue.invoice_id=args[1];queue.status="settled";queue.detail=args[2];}
 else if(sql.startsWith("UPDATE payment_suite_webhook_queue")){queue.status=args[0];queue.detail=args[1];}
 else if(sql.startsWith("INSERT INTO payment_checkout_attempts")){}
 else assert.match(sql,/INSERT INTO erp_audit_logs/);
 return {meta:{changes:1}};
}};}};}};
const gateway={cfg:()=>({mode:"live"}),gateway:async(_env,_tenant,_api,body)=>{lookups++;return {trxID:body.trxId,transactionStatus:"Completed",amount:"1.00",currency:"BDT"};},minor:x=>Math.round(Number(x)*100),providerOK:()=>true};
const webhook=compile("app/lib/payments-suite-webhook.server.ts",{
 "./payment-tenant-policy.server":{paymentPortalTenant:()=>"tenant-a",readPaymentPolicy:async()=>({}),permitsGateway:()=>true,permitsFeature:()=>true},
 "./auth.server":{digestHex:async()=>"",safeSecretEqual:(a,b)=>a===b},
 "./payment-settlement.server":{processIncomingPayment:async()=>{settlements++;if(!allowSettlement)throw Error("Must not settle");},resolvePaybillCustomerCode:async(_db,code)=>code.toUpperCase()==="TEST-1"?{matched:true,customerId:1,customerCode:"TEST-1"}:{matched:false},getSettlementMode:async()=>"auto",getPaymentSettlementScope:async()=>({branch_id:1,pop_id:null})},
 "./payments-suite-policy.server":{suiteSettings:async()=>settings,suiteChannelAllowed:async()=>true,minorAmount:x=>Math.round(Number(x)*100)},
 "./payments-suite-control.server":{openSecret:async()=>secret,jsonHeaders:{"Cache-Control":"no-store"}},
 "./payment-integration-keys.server":{webhookIntegrationSecret:async(_e,_t,id)=>id==="valid-token"?secret:null},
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
// Missing / wrong references are retained with zero unassigned IDs; never
// fabricate a customer, and a Search-only approval still cannot post money.
async function signedClaim(values,context=env){
 const raw=JSON.stringify(values),signature=Buffer.from(await crypto.subtle.sign("HMAC",key,enc.encode(t+"."+raw))).toString("hex");
 return webhook.merchantWebhook(context,new Request("https://test.invalid/api/webhooks/bkash-merchant",{method:"POST",headers:{"x-jupiter-timestamp":t,"x-jupiter-signature":signature},body:raw}));
}
settings.webhook_mode="manual";
const base={TrxID:"TEST-9876",merchantId:7,amount:"1.00",currency:"BDT"};
for(const reference of ["","WRONG"]){
 queue=null;
 assert.equal((await signedClaim({...base,Reference:reference})).status,202);
 assert.equal(queue.status,"review");assert.equal(queue.customer_id,0);assert.equal(queue.invoice_id,0);
 assert.equal(queue.customer_code,reference);
 assert.match(await webhook.approveWebhook(env,"tenant-a",base.TrxID,1),/select Customer Code/);
 assert.match(await webhook.approveWebhook(env,"tenant-a",base.TrxID,1,{code:"TEST-1",invoice:2}),/merchant\/reference proof still required/);
 assert.equal(settlements,0);
}
queue=null;settings.webhook_mode="auto";
const verifier=verified=>({DB,PAYMENT_SUITE_MERCHANT_VERIFIER:{fetch:async req=>Response.json({...await req.json(),verified,transactionStatus:"Completed"})}});
assert.equal((await signedClaim({...base,Reference:"TEST-1"},verifier(false))).status,202);
assert.equal(queue.status,"review");assert.equal(settlements,0);
queue=null;allowSettlement=true;
assert.equal((await signedClaim({...base,Reference:"TEST-1"},verifier(true))).status,200);
assert.equal(queue.status,"settled");assert.equal(settlements,1);
assert.equal((await signedClaim({...base,Reference:"TEST-1"},verifier(true))).status,200);
assert.equal(settlements,1);
queue=null;
assert.equal((await signedClaim(base,verifier(true))).status,202);
assert.equal(queue.status,"review");assert.equal(settlements,1);
assert.match(await webhook.approveWebhook(verifier(true),"tenant-a",base.TrxID,1,{code:"TEST-1",invoice:2}),/completed/);
assert.equal(queue.status,"settled");assert.equal(settlements,2);
// An alternative signing token, even with a correct HMAC, cannot bypass
// the verified provider requirement or legacy fallback on a revoked key.
settings.webhook_mode="manual";queue=null;
const tokenClaim=keyId=>new Request("https://test.invalid/api/webhooks/bkash-merchant",{method:"POST",headers:{"x-jupiter-timestamp":t,"x-jupiter-signature":sig,"x-jupiter-key-id":keyId},body});
assert.equal((await webhook.merchantWebhook(env,tokenClaim("revoked"))).status,401);
assert.equal(queue,null);
assert.equal((await webhook.merchantWebhook(env,tokenClaim("valid-token"))).status,202);
assert.equal(queue.status,"pending");assert.equal(settlements,2);
let captured=null,commercialChecks=0;
const route=compile("app/routes/api.payments.provider-profile.ts",{"../lib/nagad-sandbox.server":{nagadSandboxAction:()=>assert.fail("Profile requests must stay out of the sandbox checkout")},"./settings-payments":{action:async a=>{captured=a.profileForm;return Response.json({success:true});}},"../lib/auth.server":{isSameOrigin:r=>r.headers.get("Origin")===new URL(r.url).origin},"../lib/joslink-commercial-provisioning.server":{requireJoslinkNewGlobalMerchant:async(e,r,provider,environment)=>{commercialChecks++;assert.equal(e.JOSLINK_COMMERCIAL_PROVISIONING,"true");assert.equal(provider,"nagad");assert.equal(environment,"sandbox");return new Response(null,{status:403});}}});
const request=(origin,op,values,runtime=env)=>route.action({context:{cloudflare:{env:runtime}},request:new Request("https://test.invalid/api/payments/provider-profile/"+op,{method:"POST",headers:{"content-type":"application/json",Origin:origin},body:JSON.stringify(values)}),params:{op}});
assert.equal((await request("https://other.invalid","profile-save",{provider:"nagad"})).status,403);
assert.equal((await request("https://test.invalid","profile-save",{provider:"bkash"})).status,400);
assert.equal((await request("https://test.invalid","profile-save",{provider:"nagad",environment:"sandbox",branch_id:"99",intent:"scope",api_password:"a\nb"})).status,200);
assert.equal(commercialChecks,0);const prior=captured;
assert.equal((await request("https://test.invalid","profile-save",{provider:"nagad",environment:"sandbox"},{...env,JOSLINK_COMMERCIAL_PROVISIONING:"true"})).status,403);
assert.equal(commercialChecks,1);assert.equal(captured,prior,"Denied commercial entitlement never reaches existing payment writer");
assert.equal(captured.get("intent"),"merchant");assert.equal(captured.get("branch_id"),"");assert.equal(captured.get("api_password"),"a\nb");
console.log("PASS signed webhook review, deduplication, fail-closed auto settlement, scoped JSON profile save and CSRF; no external provider or billing writes");
