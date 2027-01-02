import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
import worker from "../apps/control-plane/worker.mjs";
import * as subscriptionTerms from "../apps/control-plane/subscription-terms.mjs";

// Entirely local fixtures. Real merchant vault, callback authentication and
// commercial SQL; legacy settlement entrypoints deliberately must not execute.
const load=(file,imports={})=>{
 const module={exports:{}};
 const js=ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 new Function("exports","module","require",js)(module.exports,module,k=>{if(!Object.hasOwn(imports,k))throw Error("Unexpected import "+k);return imports[k]});
 return module.exports;
};
const deny=()=>{throw Error("Commercial payment fell through to ISP engine")};
const policy=load("app/lib/payment-tenant-policy.server.ts");
const verifier=load("app/lib/payment-provider-verification.server.ts");
const vault=load("app/lib/payment-merchant-vault.server.ts");
// Keep the strict isolated compiler aligned with settlement's real policy dependencies.
const transport=load("app/lib/payment-provider-transport.server.ts");
const token=load("app/lib/bkash-v2-token.server.ts",{"./payment-provider-transport.server.ts":transport});
const erpTestPolicy=load("app/lib/bkash-v2-erp-test-policy.server.ts",{"./bkash-v2-token.server":token,"./payment-tenant-policy.server":policy});
const stagePolicy=load("app/lib/bkash-v2-stage-policy.server.ts",{"./bkash-v2-token.server":token});
const engine=load("app/lib/payment-settlement.server.ts",{"./bkash-v2-erp-test-policy.server":erpTestPolicy,"./bkash-v2-stage-policy.server":stagePolicy,"./payment-tenant-policy.server":policy,"./auth.server":{hasPermission:deny},"./customer-connection.server":{linkedCustomerRouter:deny},"./payment-settlement.constants":load("app/lib/payment-settlement.constants.ts")});
const limited={...engine,resolvePaybillOutstandingInvoices:deny,resolvePaybillCustomerCode:deny,getPaymentSettlementScope:deny};
const adapter=load("app/lib/saas-paybill.server.ts",{"./payment-settlement.server":limited,"../../apps/control-plane/subscription-terms.mjs":subscriptionTerms});
const common={"../lib/payment-tenant-policy.server":policy,"../lib/payment-merchant-vault.server":vault,"../lib/payment-settlement.server":limited,"../lib/saas-paybill.server":adapter};
const query=load("app/routes/api.paybill-query.ts",common);
const failureSignals=[];
const callback=load("app/routes/api.paybill-payment.ts",{...common,"../lib/overview-failures.server":{noteOverviewFailure:async(_env,source)=>{failureSignals.push(source)}},"../lib/payment-provider-verification.server":verifier,"../lib/payment-unmatched-provider.server":{saveVerifiedUnmatchedPaybill:deny,settleMatchedProviderPayment:deny}});
const control=new DatabaseSync(":memory:"),issuerDb=new DatabaseSync(":memory:");
control.exec(readFileSync("apps/control-plane/schema.sql","utf8"));
issuerDb.exec(`
 PRAGMA foreign_keys=ON;
 CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,provider TEXT,branch_id INTEGER,pop_id INTEGER,environment TEXT,status TEXT,activation_at_ms INTEGER,expiry_at_ms INTEGER,account_name TEXT,encrypted_credentials TEXT,encryption_iv TEXT);
 CREATE TABLE payment_gateway_scopes(provider TEXT,branch_id INTEGER,enabled INTEGER);
 CREATE TABLE payment_gateway_extended_scopes(merchant_account_id INTEGER,is_enabled INTEGER);
 CREATE TABLE payment_reference_registry(normalized_reference TEXT);
 CREATE TABLE payments(transaction_id TEXT,reference TEXT);
 CREATE TABLE unmatched_payments(transaction_reference TEXT);
 CREATE TABLE payment_checkout_attempts(provider_transaction_id TEXT);
 CREATE TABLE payment_gateway_settlement_modes(gateway TEXT,settlement_mode TEXT);
 INSERT INTO payment_gateway_settlement_modes VALUES('bkash','auto'),('nagad','auto');
 INSERT INTO payments VALUES('EXISTING-ISP','existing-isp');
 INSERT INTO payment_reference_registry VALUES('existing-registry');
`);
issuerDb.exec(readFileSync("migrations/2026-11-29-saas-paybill-receipt-outbox.sql","utf8"));
let interrupt=false;
function wrap(sqlite){
 class Stmt{
  constructor(sql,args=[]){this.sql=sql;this.args=args}
  bind(...a){return new Stmt(this.sql,a)}
  all(){return {results:sqlite.prepare(this.sql).all(...this.args)}}
  first(){return sqlite.prepare(this.sql).get(...this.args)||null}
  run(){
   if(sqlite===control&&interrupt&&this.sql.startsWith("INSERT INTO saas_payment_receipts")){interrupt=false;throw Error("fixture interrupted commit")}
   return {meta:sqlite.prepare(this.sql).run(...this.args)};
  }
 }
 return {prepare:s=>new Stmt(s),batch:async ss=>{sqlite.exec("BEGIN");try{const result=ss.map(s=>s.run());sqlite.exec("COMMIT");return result}catch(e){sqlite.exec("ROLLBACK");throw e}}};
}
const controlDb=wrap(control),db=wrap(issuerDb),now=Date.now(),future=Date.UTC(new Date().getUTCFullYear()+1,0,31);
control.exec(`
 INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES('issuer','Fixture issuer','active'),('tenant-a','A','active'),('tenant-b','B','active');
 INSERT INTO saas_services(tenant_id,service_id,name_en,name_bn,enabled) VALUES('issuer','service','<Service>','Service',1);
 INSERT INTO saas_service_plans(tenant_id,service_id,plan_id,name_en,name_bn,billing_cycle,currency,price_minor,enabled) VALUES('issuer','service','plan','Plan','Plan','monthly','BDT',20000,1);
 INSERT INTO saas_client_businesses(tenant_id,business_id,display_name,slug) VALUES('tenant-a','business-a','<Private A>','business-a'),('tenant-b','business-b','Private B','business-b');
 INSERT INTO saas_client_memberships(tenant_id,email,enabled) VALUES('tenant-a','a@example.test',1),('tenant-b','b@example.test',1);
 INSERT INTO saas_paybill_gateways(issuer_tenant_id,provider,merchant_account_id,biller_label,verification_contract,enabled) VALUES('issuer','bkash',1,'Fixture biller','approved_authenticated_callback',1),('issuer','nagad',2,'Fixture biller','approved_authenticated_callback',1);
`);
for(const a of ["a","b"]){
 control.prepare("INSERT INTO saas_subscriptions(tenant_id,subscription_id,business_id,catalog_tenant_id,service_id,plan_id,status,valid_until_ms) VALUES(?,?,?,?,?,?,?,?)").run("tenant-"+a,"sub-"+a,"business-"+a,"issuer","service","plan","active",future);
 control.prepare("INSERT INTO saas_invoices(tenant_id,invoice_id,subscription_id,amount_minor,currency,billing_cycle,period_start_ms,period_end_ms,due_at_ms) VALUES(?,?,?,?,?,?,?,?,?)").run("tenant-"+a,"invoice-"+a,"sub-"+a,20000,"BDT","monthly",future,adapter.commercialRenewalEnd(future,"monthly"),now);
}
const encryptionKey="a".repeat(64),credentials={};
for(const [provider,id] of [["bkash",1],["nagad",2]]){
 const upper=provider.toUpperCase()+"_PAYBILL";
 const secret={apiKey:"fixture-key-"+provider,authorizationToken:"fixture-auth-"+provider,creditShortCode:"fixture-code-"+provider,verificationMode:"callback"};
 credentials[provider]=secret;
 const box=await vault.encryptMerchant(secret,encryptionKey,[upper,id,null,"live","Fixture "+provider]);
 issuerDb.prepare("INSERT INTO payment_merchant_accounts VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(id,upper,id,null,"live","verified",now-10000,null,"Fixture "+provider,box.encrypted_credentials,box.encryption_iv);
}
const origin="https://subscriptions.example.test",gatewayOrigin="https://gateway.example.test";
const portal={CONTROL_DB:controlDb,MASTER_ORIGIN:"https://master.example.test",MASTER_ACCESS_AUD:"fixture-master",MASTER_EMAIL_ALLOWLIST:"admin@example.test",PLATFORM_CATALOG_TENANT_ID:"issuer",SAAS_CLIENT_ORIGIN:origin,SAAS_CLIENT_ACCESS_AUD:"fixture-client",SAAS_PAYBILL_MODE:"explicit-merchant-v1"};
const env={DB:db,SAAS_COMMERCE_DB:controlDb,SAAS_CATALOG_TENANT_ID:"issuer",SAAS_PAYBILL_MODE:"explicit-merchant-v1",SAAS_PAYBILL_BKASH_MERCHANT_ID:"1",SAAS_PAYBILL_NAGAD_MERCHANT_ID:"2",PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_CREDENTIAL_ENCRYPTION_KEY:encryptionKey,PAYBILL_QUERY_ORIGIN:gatewayOrigin,PAYBILL_QUERY_ENVIRONMENT:"live",PAYBILL_QUERY_AUTH_CONTRACT:"exact-header-and-api-key-v1",PAYBILL_PAYMENT_ORIGIN:gatewayOrigin,PAYBILL_PAYMENT_ENVIRONMENT:"live",PAYBILL_PAYMENT_AUTH_CONTRACT:"exact-header-v1",PAYBILL_PAYMENT_VERIFICATION_MODE:"callback"};
const client=(who,path="/client",options={},e=portal)=>worker.fetch(new Request(origin+path,options),e,{access:{aud:"fixture-client",getIdentity:async()=>({email:who+"@example.test"})}});
const pay=(who,invoice,provider,e=portal)=>client(who,"/client",{method:"POST",headers:{Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({intent:"pay",invoice_id:invoice,provider,amount_minor:"1"})},e);
assert.equal((await pay("a","invoice-a","bkash",{...portal,SAAS_PAYBILL_MODE:"off"})).status,503);
assert.equal((await pay("a","invoice-b","bkash")).status,409);
assert.equal((await pay("a","invoice-a","bkash")).status,303);
assert.equal((await pay("a","invoice-a","bkash")).status,303);
assert.equal((await pay("a","invoice-a","nagad")).status,409);
assert.equal((await pay("b","invoice-b","nagad")).status,303);
const order=a=>control.prepare("SELECT * FROM saas_paybill_orders WHERE tenant_id=?").get("tenant-"+a);
assert.equal(order("a").amount_minor,20000);
assert.equal(control.prepare("SELECT COUNT(*) n FROM saas_paybill_orders").get().n,2);
assert.ok((await (await client("a")).text()).includes(order("a").order_code));
assert.ok(!(await (await client("b")).text()).includes(order("a").order_code));
const context={cloudflare:{env,ctx:{waitUntil(){}}},commercialPaybillOnly:true};
const lookup=(provider,code,secret=credentials[provider])=>query.loader({request:new Request(gatewayOrigin+"/api/"+provider+"-billquery?"+new URLSearchParams({apiKey:secret.apiKey,clientcode:code}),{headers:{Authorization:secret.authorizationToken}}),context,params:{}});
const notify=(provider,code,tx,overrides={},headers={})=>callback.action({request:new Request(gatewayOrigin+"/api/"+provider+"-billpayment",{method:"POST",headers:{"Content-Type":"application/json",Authorization:credentials[provider].authorizationToken,apiKey:credentials[provider].apiKey,...headers},body:JSON.stringify({dateTime:"fixture",channel:"fixture",debitMSISDN:"fixture",creditOrganizationName:"fixture",creditShortCode:credentials[provider].creditShortCode,transaction_id:tx,transaction_status:"Completed",transactionType:"PayBill",amount:"200.00",currency:"BDT",client_code:code,...(provider==="nagad"?{transaction_reference:"fixture",remarks:"fixture"}:{}),...overrides})}),context,params:{}});
const a=order("a").order_code,b=order("b").order_code;
assert.equal((await lookup("bkash",a,{...credentials.bkash,apiKey:"wrong"})).status,401);
assert.equal((await lookup("nagad",a)).status,404);
const bill=await (await lookup("bkash",a)).json();
assert.equal(bill.BillAmount,"200.00");assert.equal(bill.ConsumerCode,a);assert.equal(bill.PartialPayment,"No");
assert.equal((await notify("bkash",a,"FIXTURE-A",{amount:"199.00"})).status,409);
assert.equal((await notify("bkash",a,"FIXTURE-A",{}, {Authorization:"wrong"})).status,401);
assert.deepEqual(failureSignals,[]);
assert.equal((await notify("bkash",a,"EXISTING-ISP")).status,409);
assert.equal((await notify("bkash",a,"EXISTING-REGISTRY")).status,409);
assert.equal((await notify("bkash",b,"FIXTURE-A")).status,409);
control.exec("UPDATE saas_paybill_gateways SET verification_contract='inquiry' WHERE provider='bkash'");
assert.equal((await notify("bkash",a,"FIXTURE-A")).status,403);
control.exec("UPDATE saas_paybill_gateways SET verification_contract='approved_authenticated_callback' WHERE provider='bkash'");
interrupt=true;
assert.equal((await notify("bkash",a,"FIXTURE-A")).status,503);
assert.deepEqual(failureSignals,["paybill"]);
assert.equal(issuerDb.prepare("SELECT count(*) n FROM saas_verified_paybill_outbox").get().n,1);
assert.equal(control.prepare("SELECT status FROM saas_invoices WHERE invoice_id='invoice-a'").get().status,"unpaid");
assert.throws(()=>issuerDb.exec("INSERT INTO payments VALUES('fixture-a','new')"));
assert.throws(()=>issuerDb.exec("INSERT INTO payment_reference_registry VALUES('fixture-a')"));
assert.equal((await notify("bkash",a,"FIXTURE-A")).status,200);
const receipt=control.prepare("SELECT * FROM saas_payment_receipts WHERE invoice_id='invoice-a'").get();
assert.equal(receipt.valid_until_ms,adapter.commercialRenewalEnd(future,"monthly"));
assert.equal(control.prepare("SELECT valid_until_ms FROM saas_subscriptions WHERE subscription_id='sub-a'").get().valid_until_ms,receipt.valid_until_ms);
assert.equal(control.prepare("SELECT status FROM saas_invoices WHERE invoice_id='invoice-a'").get().status,"paid");
assert.equal((await notify("bkash",a,"FIXTURE-A")).status,200);
assert.equal((await notify("bkash",a,"FIXTURE-OTHER")).status,409);
assert.equal((await notify("nagad",b,"FIXTURE-A")).status,409);
assert.equal((await notify("nagad",b,"FIXTURE-B")).status,200);
assert.equal(control.prepare("SELECT count(*) n FROM saas_payment_receipts").get().n,2);
assert.equal(issuerDb.prepare("SELECT count(*) n FROM payments").get().n,1);
assert.equal(control.prepare("SELECT count(*) n FROM saas_control_audit WHERE action='saas.invoice.settled'").get().n,2);
const receiptPath="/client/receipt?id="+receipt.receipt_id;
const printed=await client("a",receiptPath);
assert.equal(printed.status,200);
const html=await printed.text();assert.ok(html.includes("Payment receipt")&&html.includes("@media print")&&html.includes("&lt;Private A&gt;")&&!html.includes("<Private A>"));
assert.equal((await client("b",receiptPath)).status,404);
assert.throws(()=>control.exec("UPDATE saas_payment_receipts SET amount_minor=1"));
assert.equal(adapter.commercialRenewalEnd(Date.UTC(2028,0,31),"monthly"),Date.UTC(2028,1,29));
assert.equal(adapter.commercialRenewalEnd(Date.UTC(2028,1,29),"yearly"),Date.UTC(2029,1,28));
console.log("PASS commercial PayBill order, real encrypted merchant authentication, bKash/Nagad callbacks, exact amount, two-DB retry, cross-ledger replay guards, tenant-isolated printable receipt and calendar renewal (synthetic only)");
