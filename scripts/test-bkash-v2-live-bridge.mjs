// Canonical QA invokes test entrypoints with plain Node; TS parameter properties need transformation.
import {spawnSync as runNode} from "node:child_process";
if(!process.execArgv.includes("--experimental-transform-types")){
 const child=runNode(process.execPath,["--experimental-transform-types",...process.execArgv,...process.argv.slice(1)],{stdio:"inherit"});
 process.exit(child.status??1);
}
import assert from "node:assert/strict";
import fs from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {registerHooks} from "node:module";
// Reuse the existing verified tariff-renewal synthetic SQL fixture, with native
// TS loading. No production network or customer data.
registerHooks({resolve(spec,ctx,next){
 if(spec==="./auth.server")return {url:"data:text/javascript,export const hasPermission=()=>false;export const getStaffSession=async()=>null;export const isSameOrigin=()=>false;",shortCircuit:true};
 if(spec==="./client-auth.server")return {url:"data:text/javascript,export const getClientSession=async()=>null;",shortCircuit:true};
 if(spec==="./payment-settings-access.server")return {url:"data:text/javascript,export const settingsTabAccess=async()=>({mfs:false});",shortCircuit:true};
 if(spec.startsWith("./")&&!/\.(ts|js|mjs)$/.test(spec))return next(spec+".ts",ctx);
 return next(spec,ctx);
}});
const {processIncomingPayment}=await import("../app/lib/payment-settlement.server.ts");
const {callback,recoverBkashV2,launchCheckout}=await import("../app/lib/bkash-v2.server.ts");
const {digest}=await import("../app/lib/bkash-v2-token.server.ts");
const sql=new DatabaseSync(":memory:");
function statement(query,bindings=[]){
 const prepared=()=>sql.prepare(query);
 return {bind:(...args)=>statement(query,args),first:async()=>prepared().get(...bindings)??null,
  all:async()=>({results:prepared().all(...bindings)}),
  run:async()=>({meta:prepared().run(...bindings)})};
}
const db={prepare:statement,batch:async statements=>{
 sql.exec("BEGIN");try{const results=[];for(const item of statements)results.push(await item.run());sql.exec("COMMIT");return results;}
 catch(error){sql.exec("ROLLBACK");console.error("Fixture transaction rolled back",error.message);throw error;}
}};
sql.exec(`
CREATE TABLE staff(id INTEGER PRIMARY KEY);
CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id,status,archived_at); INSERT INTO pops VALUES(2,1,'active',NULL),(7,NULL,'active',NULL);
CREATE TABLE bw_resellers(id INTEGER PRIMARY KEY,status);
CREATE TABLE packages(id INTEGER PRIMARY KEY,duration_days,mikrotik_router_id);INSERT INTO packages VALUES(1,30,1);
CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id,mikrotik_router_id,archived_at,is_vip,expire_date,updated_at); INSERT INTO customers VALUES(1,1,1,NULL,0,date('now','+6 hours'),NULL);
CREATE TABLE customer_network_devices(customer_id,router_id,status);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id,pop_id,is_active);INSERT INTO erp_mikrotik_routers VALUES(1,1,2,1);
CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,package_id,amount,status,paid_date,archived_at);INSERT INTO invoices VALUES(1,1,1,100,'unpaid',NULL,NULL),(2,1,1,100,'unpaid',NULL,NULL),(3,1,1,100,'unpaid',NULL,NULL);
CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id,customer_id,amount,discount_amount,payment_method,transaction_id UNIQUE,reference,payment_status,approved_at);
CREATE TABLE payment_reference_registry(normalized_reference PRIMARY KEY,source_type,source_id);
CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY,payment_id INTEGER NOT NULL UNIQUE,invoice_id INTEGER NOT NULL,customer_id INTEGER NOT NULL,branch_id INTEGER,pop_id INTEGER,gateway,settlement_mode,status,amount,currency,transaction_id,verification_source,verified_at,approved_at);
CREATE TABLE payment_checkout_attempts(id INTEGER PRIMARY KEY,internal_order_id NOT NULL,merchant_account_id,gateway,invoice_id,customer_id,amount_minor INTEGER,currency,environment,provider_transaction_id,status,verified_at,updated_at);
CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,provider,branch_id,pop_id,environment,status,activation_at_ms,expiry_at_ms);
INSERT INTO payment_merchant_accounts VALUES(1,'BKASH_PAYBILL',1,NULL,'live','verified',0,NULL),(2,'NAGAD_PAYBILL',1,2,'live','verified',0,NULL);
CREATE TABLE payment_gateway_scopes(provider,branch_id,portal,pop_id,enabled);INSERT INTO payment_gateway_scopes VALUES('BKASH_PAYBILL',1,'customer',NULL,1),('NAGAD_PAYBILL',1,'customer',2,1);
CREATE TABLE payment_gateway_extended_scopes(merchant_account_id,tenant_id,portal_type,pop_id,reseller_id,is_enabled);
CREATE TABLE payment_gateway_settlement_modes(gateway,settlement_mode);INSERT INTO payment_gateway_settlement_modes VALUES('bkash','auto'),('nagad','auto');
CREATE TABLE finance_accounts(id INTEGER PRIMARY KEY,account_name,status);INSERT INTO finance_accounts VALUES(1,'bkash','active'),(2,'nagad','active');
CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by);
CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
CREATE TABLE expired_portal_reseller_customers(tenant_id,customer_id,reseller_id);
CREATE TABLE customer_connection_control(customer_id,version,requested_pppoe_username,desired_state,sync_state,last_synced_state,requested_by_staff_id);
`);
for(const name of ["2026-11-30-reseller-wallets","2026-12-02-package-network-tariffs"])sql.exec(fs.readFileSync("migrations/"+name+".sql","utf8"));
sql.exec(`INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
 INSERT INTO reseller_wallets(id,tenant_id,scope,mode,rate_bps,credit_limit_minor,enabled) VALUES(1,'owner_standalone','pop:2','prepaid',1000,0,1),(2,'owner_standalone','pop:7','prepaid',1000,0,1);
 INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(1,'deposit','funding',10000);
 INSERT INTO package_tariff_rates(package_id,scope,monthly_minor,buy_minor,sell_minor) VALUES(1,'global',10000,6000,10000);
 INSERT INTO tariff_merchant_owners VALUES(1,'main'),(2,'local');`);
async function pay(invoice,amount,gateway,merchant,tx){
 const order="order-"+tx;
 sql.prepare("INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,invoice_id,customer_id,amount_minor,currency,environment,provider_transaction_id,status,verified_at) VALUES(?,?,?,?,1,?,'BDT','live',?,'verified',CURRENT_TIMESTAMP)").run(order,merchant,gateway,invoice,Math.round(amount*100),tx);
 const input={gateway,invoiceId:invoice,customerId:1,amount,transactionId:tx,verificationSource:"provider-server-verify:fixture",verifiedByServer:true,currency:"BDT",internalOrderId:order};
 const send=()=>processIncomingPayment({DB:db,PAYMENT_POLICY_MODE:"owner_standalone"},input);
 return {send};
}
(async()=>{
 const expiry=()=>sql.prepare("SELECT expire_date FROM customers WHERE id=1").get().expire_date;
 const expected=n=>sql.prepare("SELECT date('now','+6 hours',?) AS day").get("+"+n+" days").day;
 const a=await pay(1,19.99,"bkash",1,"TX-A1");assert.equal((await a.send()).invoice_status,"partial");assert.equal(expiry(),expected(0));
 const b=await pay(1,80.01,"bkash",1,"TX-A2");assert.equal((await b.send()).invoice_status,"paid");assert.equal(expiry(),expected(30));await assert.rejects(b.send);
 const c=await pay(2,100,"nagad",2,"TX-B1");assert.equal((await c.send()).invoice_status,"paid");assert.equal(expiry(),expected(60));assert.equal(sql.prepare("SELECT sum(amount) n FROM finance_ledger_entries").get().n,100);
 assert.equal(sql.prepare("SELECT sum(delta_minor) n FROM reseller_wallet_entries WHERE wallet_id=1").get().n,8000);
 sql.exec("UPDATE erp_mikrotik_routers SET branch_id=NULL,pop_id=7 WHERE id=1");
 const direct=await pay(3,100,"bkash",1,"TX-D1");await assert.rejects(direct.send);
 sql.exec("INSERT INTO tariff_direct_pop_merchants VALUES(1,7)");
 assert.equal((await direct.send()).invoice_status,"paid");assert.equal(expiry(),expected(90));
 assert.equal(sql.prepare("SELECT sum(delta_minor) n FROM reseller_wallet_entries WHERE wallet_id=2").get().n,4000);
 console.log("PASS verified bKash/Nagad order settlement, cash ledger, partial/full renewal, replay and direct-POP merchant authorization");
 // Directly exercise the new live bridge with the real settlement engine, never
 // with provider credentials or live records.
 sql.exec(fs.readFileSync("migrations/2026-12-20-bkash-tokenized-v2.sql","utf8"));
 sql.exec(`UPDATE erp_mikrotik_routers SET branch_id=1,pop_id=2 WHERE id=1;
 INSERT INTO pops VALUES(3,1,'active',NULL);
 INSERT INTO packages(id,duration_days,mikrotik_router_id) VALUES(2,30,2);
 INSERT INTO erp_mikrotik_routers VALUES(2,1,3,1);
 INSERT INTO customers VALUES(2,2,2,NULL,0,date('now','+6 hours'),NULL);
 INSERT INTO invoices VALUES(4,2,2,100,'unpaid',NULL,NULL);
 INSERT INTO payment_merchant_accounts VALUES(3,'BKASH_TOKENIZED_CHECKOUT',1,NULL,'live','verified',0,NULL);
 INSERT INTO payment_gateway_scopes VALUES('BKASH_TOKENIZED_CHECKOUT',1,'customer',NULL,1);
 UPDATE payment_gateway_settlement_modes SET settlement_mode='manual' WHERE gateway='bkash';
 INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,invoice_id,customer_id,amount_minor,currency,environment,provider_transaction_id,status,verified_at) VALUES('order-v2',3,'bkash',4,2,10000,'BDT','live','TRX-V2','verified',CURRENT_TIMESTAMP);
 INSERT INTO bkash_v2_settings(tenant_id,environment,enabled,auto_settle,merchant_account_id,updated_at_ms) VALUES('owner_standalone','live',1,1,3,0);
 INSERT INTO bkash_v2_transactions(merchant_invoice_number,tenant_id,environment,merchant_account_id,customer_id,invoice_id,payer_reference,amount_minor,callback_key,status,trx_id,created_at_ms,updated_at_ms) VALUES('order-v2','owner_standalone','live',3,2,4,'random',10000,'nonce','verified','TRX-V2',0,0);`);
 const live={DB:db,PAYMENT_POLICY_MODE:"owner_standalone",BKASH_V2_ENVIRONMENT:"live",BKASH_V2_ENABLED:"true",BKASH_V2_MERCHANT_ACCOUNT_ID:"3"};
 const incoming={gateway:"bkash",invoiceId:4,customerId:2,amount:100,transactionId:"TRX-V2",verificationSource:"provider-server-verify:bkash-v2",verifiedByServer:true,currency:"BDT",internalOrderId:"order-v2",checkoutProvider:"BKASH_TOKENIZED_CHECKOUT"};
 await assert.rejects(()=>processIncomingPayment({...live,BKASH_V2_ENVIRONMENT:"sandbox"},incoming));
 await assert.rejects(()=>processIncomingPayment({...live,BKASH_V2_EVIDENCE:"true"},incoming));
 await assert.rejects(()=>processIncomingPayment(live,{...incoming,checkoutProvider:undefined}));
 sql.exec("UPDATE bkash_v2_settings SET auto_settle=0");
 await assert.rejects(()=>processIncomingPayment(live,incoming));
 sql.exec("UPDATE bkash_v2_settings SET auto_settle=1; UPDATE bkash_v2_transactions SET amount_minor=9999");
 await assert.rejects(()=>processIncomingPayment(live,incoming));
 assert.equal(expiry(),expected(90));
 sql.exec("UPDATE bkash_v2_transactions SET amount_minor=10000");
 sql.exec("INSERT INTO tariff_merchant_owners VALUES(3,'main')");
 await assert.rejects(()=>processIncomingPayment(live,incoming),/tariff/);
 sql.exec("DELETE FROM tariff_merchant_owners WHERE merchant_id=3"); // only synthetic fixture
 const v2Expiry=()=>sql.prepare("SELECT expire_date FROM customers WHERE id=2").get().expire_date;
 assert.equal((await processIncomingPayment(live,incoming)).invoice_status,"paid");assert.equal(v2Expiry(),expected(30));
 await assert.rejects(()=>processIncomingPayment(live,incoming));
 assert.equal(v2Expiry(),expected(30));assert.equal(expiry(),expected(90));assert.equal(sql.prepare("SELECT count(*) n FROM payment_settlements WHERE transaction_id='TRX-V2'").get().n,1);
 assert.equal(sql.prepare("SELECT settlement_mode FROM payment_gateway_settlement_modes WHERE gateway='bkash'").get().settlement_mode,"manual");
 // The earlier direct engine fixture committed its payment; mirror the real bridge post-settlement acknowledgement.
 sql.exec("UPDATE bkash_v2_transactions SET status='settled' WHERE merchant_invoice_number='order-v2'");
 // Real callback -> actual engine. Provider HTTPS calls are mocked, not live.
 sql.exec(fs.readFileSync("migrations/2026-12-20-bkash-v2-credential-controls.sql","utf8"));
 sql.exec("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)");
 const runtime={...live,BKASH_V2_BASE_URL:"https://live.example.test/v2/",BKASH_V2_API_HOST:"live.example.test",BKASH_V2_CHECKOUT_HOSTS:"checkout.example.test",BKASH_V2_CALLBACK_ORIGIN:"https://erp.example.test",BKASH_V2_APP_KEY:"fixture-key",BKASH_V2_APP_SECRET:"fixture-secret",BKASH_V2_USERNAME:"fixture-user",BKASH_V2_PASSWORD:"fixture-password",BKASH_V2_TOKEN_ENCRYPTION_KEY:"a".repeat(64),BKASH_V2_AUTH_STYLE:"raw"};
 let executeCalls=0,queryCalls=0,grantCalls=0,remoteCompleted=false,queryDown=false;
 const proof={paymentId:"PID-V2-CB",merchantInvoiceNumber:"order-v2-cb",amount:"100.00",currency:"BDT",intent:"sale",trxId:"TRX-V2-CB",transactionStatus:"Completed"};
 globalThis.fetch=async(url,opt)=>{
  const path=new URL(url).pathname,body=JSON.parse(opt.body);
  if(path.endsWith("/auth/grant-token")){grantCalls++;return Response.json({id_token:"local-fixture-token",expires_in:3600,statusCode:"0000"});}
  if(path.endsWith("/payment/execute")){executeCalls++;return Response.json({...proof,paymentId:body.paymentId,merchantInvoiceNumber:"order-v2-direct",trxId:"TRX-V2-DIRECT"});}
  if(path.endsWith("/query/payment")){queryCalls++;if(queryDown)throw Error("synthetic timeout");return Response.json(remoteCompleted&&body.paymentId===proof.paymentId?proof:{...proof,paymentId:body.paymentId,merchantInvoiceNumber:undefined,transactionStatus:"Initiated",trxId:undefined});}
  throw Error("Unexpected synthetic provider operation");
 };
 const signature="fixture-cb-signature",hash=await digest(signature),nonce="cb-order-nonce";
 sql.exec("INSERT INTO invoices VALUES(5,2,2,100,'unpaid',NULL,NULL),(6,2,2,100,'unpaid',NULL,NULL)");
 const seed=(order,invoice,pid,key)=>{
  sql.prepare("INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,invoice_id,customer_id,amount_minor,currency,environment,status) VALUES(?,3,'bkash',?,2,10000,'BDT','live','draft')").run(order,invoice);
  sql.prepare("INSERT INTO bkash_v2_transactions(merchant_invoice_number,tenant_id,environment,merchant_account_id,customer_id,invoice_id,payer_reference,amount_minor,payment_id,signature_hash,callback_key,status,created_at_ms,updated_at_ms) VALUES(?,'owner_standalone','live',3,2,?,'fixture',10000,?,?,?,'initiated',?,?)").run(order,invoice,pid,hash,key,Date.now(),Date.now());
 };
 const request=(key,pid,status)=>new Request(runtime.BKASH_V2_CALLBACK_ORIGIN+"/api/payments/bkash-v2/callback/"+key+"?"+new URLSearchParams({paymentID:pid,status,signature}));
 seed("order-v2-cb",5,"PID-V2-CB",nonce);
 const failed=await callback(runtime,request(nonce,"PID-V2-CB","failure"),"owner_standalone",nonce);
 assert.match(await failed.text(),/Automatic verification continues/);
 assert.equal(sql.prepare("SELECT status FROM bkash_v2_transactions WHERE merchant_invoice_number='order-v2-cb'").get().status,"initiated");
 assert.equal(sql.prepare("SELECT status FROM invoices WHERE id=5").get().status,"unpaid");
 assert.equal(executeCalls,0);assert.equal(queryCalls,1);
 sql.prepare("UPDATE bkash_v2_transactions SET updated_at_ms=? WHERE merchant_invoice_number='order-v2-cb'").run(Date.now()-61*60000);
 remoteCompleted=true;await recoverBkashV2(runtime);
 assert.equal(sql.prepare("SELECT status FROM invoices WHERE id=5").get().status,"paid");assert.equal(v2Expiry(),expected(60));
 assert.equal(sql.prepare("SELECT status FROM bkash_v2_transactions WHERE merchant_invoice_number='order-v2-cb'").get().status,"settled");
 seed("order-v2-direct",6,"PID-V2-DIRECT","direct-nonce");
 const directResponse=await callback(runtime,request("direct-nonce","PID-V2-DIRECT","success"),"owner_standalone","direct-nonce");
 const directPage=await directResponse.text();
 assert.match(directPage,/<p role="status">Payment verified\.<\/p>/);
 // Live customer orders go back to the Customer Portal, same origin only.
 assert.match(directPage,/http-equiv="refresh" content="3;url=\/client"/);assert.match(directPage,/href="\/client"/);
 assert.equal(directResponse.headers.get("content-type"),"text/html; charset=utf-8");
 assert.match(directResponse.headers.get("content-security-policy"),/default-src 'none'/);
 assert.doesNotMatch(directPage,/paymentID|signature|TR00|trx/i);
 await callback(runtime,request("direct-nonce","PID-V2-DIRECT","success"),"owner_standalone","direct-nonce");
 assert.equal(sql.prepare("SELECT status FROM invoices WHERE id=6").get().status,"paid");assert.equal(v2Expiry(),expected(90));
 assert.equal(executeCalls,1);assert.equal(grantCalls,1);
 assert.equal(sql.prepare("SELECT count(*) n FROM payment_settlements WHERE transaction_id IN ('TRX-V2-CB','TRX-V2-DIRECT') AND status='auto_settled'").get().n,2);
 assert.equal(sql.prepare("SELECT count(*) n FROM bkash_v2_transactions WHERE environment='live' AND status='cancel_review'").get().n,0);
 console.log("PASS Live callback: immediate verified auto settlement, uncertain callback remains unpaid, scheduled Query settles without manual approval, no duplicate Execute, no live Review state");
 console.log("PASS V2 live proof, sandbox deny, legacy provider deny, independent V2 auto switch, mismatch deny, one ledger payment and expiry renewal, replay reject; legacy settlement mode unchanged");

 // Held orders are released only after the hold window and only when bKash
 // answers for that exact payment with a status other than Completed.
 sql.exec("INSERT INTO invoices VALUES(10,2,2,100,'unpaid',NULL,NULL),(11,2,2,100,'unpaid',NULL,NULL)");
 seed("order-v2-abandon",10,"PID-V2-AB","ab-nonce");
 const held=n=>sql.prepare("SELECT status,checkout_url FROM bkash_v2_transactions WHERE merchant_invoice_number=?").get(n);
 const attempt=n=>sql.prepare("SELECT status FROM payment_checkout_attempts WHERE internal_order_id=?").get(n).status;
 await recoverBkashV2(runtime);
 assert.equal(held("order-v2-abandon").status,"initiated","a fresh checkout is never released");
 const cancelled=await callback(runtime,request("ab-nonce","PID-V2-AB","cancel"),"owner_standalone","ab-nonce");
 assert.match(await cancelled.text(),/Automatic verification continues/);
 assert.equal(held("order-v2-abandon").status,"initiated","live cancel keeps the order held for the window");
 sql.prepare("UPDATE bkash_v2_transactions SET updated_at_ms=? WHERE merchant_invoice_number='order-v2-abandon'").run(Date.now()-61*60000);
 queryDown=true;await recoverBkashV2(runtime);queryDown=false;
 assert.equal(held("order-v2-abandon").status,"initiated","an uncertain Query never releases");
 sql.prepare("UPDATE bkash_v2_transactions SET updated_at_ms=? WHERE merchant_invoice_number='order-v2-abandon'").run(Date.now()-61*60000);
 const executeBefore=executeCalls;
 await recoverBkashV2(runtime);
 assert.deepEqual({...held("order-v2-abandon")},{status:"retryable",checkout_url:null});
 assert.equal(attempt("order-v2-abandon"),"cancelled");
 assert.equal(sql.prepare("SELECT status FROM invoices WHERE id=10").get().status,"unpaid");
 // A late success callback for a released order never executes or settles.
 const late=await callback(runtime,request("ab-nonce","PID-V2-AB","success"),"owner_standalone","ab-nonce");
 assert.doesNotMatch(await late.text(),/role="status">Payment verified/);
 assert.equal(executeCalls,executeBefore);assert.equal(held("order-v2-abandon").status,"retryable");
 // The invoice can now take a new checkout.
 seed("order-v2-retry",10,"PID-V2-RETRY","retry-nonce");
 assert.equal(held("order-v2-retry").status,"initiated");
 console.log("PASS Abandoned or cancelled live checkout: held during the window, uncertain Query keeps it, then released once, late success never executes, invoice payable again");
 // Recovery works through a batch per run instead of one order.
 const batch=[];for(let i=0;i<12;i++){const inv=2000+i,order="order-v2-batch-"+i;batch.push(order);
  sql.prepare("INSERT INTO invoices VALUES(?,2,2,100,'unpaid',NULL,NULL)").run(inv);seed(order,inv,"PID-V2-BATCH-"+i,"batch-nonce-"+i);
  sql.prepare("UPDATE bkash_v2_transactions SET status='query_pending',updated_at_ms=? WHERE merchant_invoice_number=?").run(Date.now()-180000-i,order);}
 const queriesBefore=queryCalls;await recoverBkashV2(runtime);
 assert.equal(queryCalls-queriesBefore,10);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM bkash_v2_transactions WHERE merchant_invoice_number LIKE 'order-v2-batch-%' AND status='query_pending'").get().n,12,"query_pending (Execute may have run) is never released");
 console.log("PASS Scheduled recovery checks ten orders per run and never releases an order whose Execute may have run");
 // Nagad online checkout uses the same atomic ledger/renewal engine, but
 // cannot use a PayBill or sandbox proof.
 sql.exec(`INSERT INTO payment_merchant_accounts VALUES(4,'NAGAD_CHECKOUT',1,NULL,'live','verified',0,NULL);
 INSERT INTO payment_gateway_scopes VALUES('NAGAD_CHECKOUT',1,'customer',NULL,1);
 INSERT INTO invoices VALUES(7,2,2,100,'unpaid',NULL,NULL);
 INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,invoice_id,customer_id,amount_minor,currency,environment,provider_transaction_id,status,verified_at) VALUES('nagad-checkout-order',4,'nagad',7,2,10000,'BDT','live','NAGADTEST1','verified',CURRENT_TIMESTAMP);`);
 const nagad={gateway:"nagad",checkoutProvider:"NAGAD_CHECKOUT",invoiceId:7,customerId:2,amount:100,transactionId:"NAGADTEST1",internalOrderId:"nagad-checkout-order",verificationSource:"provider-server-verify:nagad-checkout",verifiedByServer:true,currency:"BDT"};
 const nagadEnv={DB:db,PAYMENT_POLICY_MODE:"owner_standalone"};
 await assert.rejects(()=>processIncomingPayment(nagadEnv,{...nagad,verificationSource:"provider-server-verify:fixture"}));
 await assert.rejects(()=>processIncomingPayment(nagadEnv,{...nagad,checkoutProvider:undefined}));
 await assert.rejects(()=>processIncomingPayment(nagadEnv,{...nagad,amount:99}));
 sql.exec("UPDATE payment_checkout_attempts SET environment='sandbox' WHERE internal_order_id='nagad-checkout-order'");
 await assert.rejects(()=>processIncomingPayment(nagadEnv,nagad));
 sql.exec("UPDATE payment_checkout_attempts SET environment='live' WHERE internal_order_id='nagad-checkout-order'; UPDATE payment_gateway_scopes SET enabled=0 WHERE provider='NAGAD_CHECKOUT'");
 await assert.rejects(()=>processIncomingPayment(nagadEnv,nagad));
 sql.exec("UPDATE payment_gateway_scopes SET enabled=1 WHERE provider='NAGAD_CHECKOUT'");
 assert.equal((await processIncomingPayment(nagadEnv,nagad)).invoice_status,"paid");
 const expiryAfter=sql.prepare("SELECT expire_date FROM customers WHERE id=2").get().expire_date;
 await assert.rejects(()=>processIncomingPayment(nagadEnv,nagad));
 assert.equal(sql.prepare("SELECT expire_date FROM customers WHERE id=2").get().expire_date,expiryAfter);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM payment_settlements WHERE invoice_id=7").get().n,1);
 console.log("PASS Nagad dedicated live proof, sandbox/PayBill/amount/scope denial, one paid invoice and duplicate renewal protection");
 sql.exec("INSERT INTO invoices VALUES(8,2,2,100,'unpaid',NULL,NULL); INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,invoice_id,customer_id,amount_minor,currency,environment,status) VALUES('nagad-in-progress',4,'nagad',8,2,10000,'BDT','live','pending')");
 const beforeCount=sql.prepare("SELECT COUNT(*) n FROM bkash_v2_transactions").get().n;
 const uatInput={clientCode:"SYNTHETIC-UAT",customerId:2,invoiceId:8,merchantId:3,sandboxInvoice:null,amount:10000};
 sql.exec("ALTER TABLE customers ADD COLUMN client_code TEXT; UPDATE customers SET client_code='SYNTHETIC-UAT' WHERE id=2; INSERT INTO invoices VALUES(1008,2,2,100,'unpaid',NULL,NULL),(1009,2,2,500,'unpaid',NULL,NULL)");
 await assert.rejects(()=>launchCheckout(runtime,"owner_standalone",uatInput),/CHECKOUT_UNAVAILABLE_OR_BALANCE_CHANGED/);
 const {checkoutKey}=await import("../app/lib/bkash-v2-live-uat.server.ts");
 sql.exec("INSERT INTO bkash_v2_mode_control VALUES('owner_standalone','live',1,1)");
 sql.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run(checkoutKey("owner_standalone"),"3");
 await assert.rejects(()=>launchCheckout(runtime,"owner_standalone",{...uatInput,customerId:1}),/CHECKOUT_UNAVAILABLE_OR_BALANCE_CHANGED/);
 await assert.rejects(()=>launchCheckout(runtime,"owner_standalone",{...uatInput,amount:9999}),/CHECKOUT_UNAVAILABLE_OR_BALANCE_CHANGED/);
 await assert.rejects(()=>launchCheckout(runtime,"owner_standalone",uatInput),/NAGAD_PAYMENT_ALREADY_PENDING/);
 sql.prepare("UPDATE settings SET value='{}' WHERE key=?").run(checkoutKey("owner_standalone"));
 await assert.rejects(()=>launchCheckout(runtime,"owner_standalone",uatInput),/CHECKOUT_UNAVAILABLE_OR_BALANCE_CHANGED/);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM bkash_v2_transactions").get().n,beforeCount);
 console.log("PASS Nagad pending order blocks bKash live reservation atomically");
 // Full real Nagad adapter -> vault -> scoped attempt -> callback -> settlement,
 // using generated RSA keys and an in-memory provider. No network.
 const {generateKeyPairSync,privateDecrypt,publicEncrypt,constants,sign,verify}=await import("node:crypto");
 const {saveGlobalProfile,checkGlobalProfile,useGlobalMode}=await import("../app/lib/payment-global-profile.server.ts");
 const {encryptMerchant}=await import("../app/lib/payment-merchant-vault.server.ts");
 const {nagadAvailable,startNagad,finishNagad}=await import("../app/lib/nagad-checkout.server.ts");
 const keys=()=>generateKeyPairSync("rsa",{modulusLength:2048});
 const named=keys(),pg=keys(),values={merchantId:"123456789012345",merchantPrivateKey:named.privateKey.export({type:"pkcs8",format:"pem"}),gatewayPublicKey:pg.publicKey.export({type:"spki",format:"pem"})};
 const cipherKey="b".repeat(64),ngEnv={...nagadEnv,PAYMENT_CREDENTIAL_ENCRYPTION_KEY:cipherKey};
 sql.exec(`ALTER TABLE payment_merchant_accounts ADD COLUMN account_name TEXT;
 ALTER TABLE payment_merchant_accounts ADD COLUMN api_base_url TEXT;
 ALTER TABLE payment_merchant_accounts ADD COLUMN encrypted_credentials TEXT;
 ALTER TABLE payment_merchant_accounts ADD COLUMN encryption_iv TEXT;
 ALTER TABLE erp_audit_logs ADD COLUMN id INTEGER;
 INSERT INTO invoices VALUES(9,2,2,100,'unpaid',NULL,NULL);`);
 const box=await encryptMerchant(values,cipherKey,["NAGAD_CHECKOUT",1,null,"live","fixture"]);
 sql.prepare("UPDATE payment_merchant_accounts SET account_name='fixture',encrypted_credentials=?,encryption_iv=? WHERE id=4").run(box.encrypted_credentials,box.encryption_iv);
 let lastOrder="",lastRef="",lastCb="",providerSucceeded=false,verifyCount=0,nagadStatus=null;
 globalThis.fetch=async(url,options)=>{
  assert.equal(options.redirect,"manual");assert.ok(url.startsWith("https://api.mynagad.com/api/dfs/"));
  if(options.method==="POST"){
   const body=JSON.parse(options.body);
   const raw=privateDecrypt({key:pg.privateKey,padding:constants.RSA_PKCS1_PADDING},Buffer.from(body.sensitiveData,"base64"));
   assert.equal(verify("RSA-SHA1",raw,named.publicKey,Buffer.from(body.signature,"base64")),true);
   const plain=JSON.parse(raw);assert.equal(plain.merchantId,values.merchantId);
   if(url.includes("/initialize/")){
    lastOrder=plain.orderId;lastRef="NAGADREF"+lastOrder;
    const reply=Buffer.from(JSON.stringify({paymentReferenceId:lastRef,random:"F".repeat(40),acceptDateTime:body.dateTime}));
    return Response.json({sensitiveData:publicEncrypt({key:named.publicKey,padding:constants.RSA_PKCS1_PADDING},reply).toString("base64"),signature:sign("RSA-SHA1",reply,pg.privateKey).toString("base64")});
   }
   assert.equal(plain.orderId,lastOrder);assert.equal(plain.amount,"100.00");assert.equal(plain.currencyCode,"050");lastCb=body.merchantCallbackURL;return Response.json({callBackUrl:"https://pay.mynagad.com/test-checkout"});
  }
  verifyCount++;return Response.json({merchantId:values.merchantId,orderId:lastOrder,paymentRefId:lastRef,amount:"100.00",status:nagadStatus??(providerSucceeded?"Success":"InProgress"),statusCode:"00_000_00",issuerPaymentRefNo:("NG"+lastOrder).slice(0,20)});
 };
 const profile=await saveGlobalProfile(ngEnv,"owner_standalone",{id:"",provider:"nagad",environment:"live",accountName:"synthetic",desiredEnabled:true,values},1);
 assert.equal(await nagadAvailable(ngEnv,2),false);
 assert.equal((await checkGlobalProfile(ngEnv,"owner_standalone",profile.id,"nagad","live",1,"203.0.113.10")).connection.status,"connected");
 await useGlobalMode(ngEnv,"owner_standalone",profile.id,"nagad","live",1);
 assert.equal(await nagadAvailable(ngEnv,2),true);
 assert.equal(await startNagad(ngEnv,2,9,"203.0.113.10","https://erp.example.test"),"https://pay.mynagad.com/test-checkout");
 await assert.rejects(()=>startNagad(ngEnv,2,9,"203.0.113.10","https://erp.example.test"),/NAGAD_EXISTING_PAYMENT_OR_DUE_CHANGED/);
 const url=new URL(lastCb);url.searchParams.set("order_id",lastOrder);url.searchParams.set("payment_ref_id",lastRef);url.searchParams.set("merchant",values.merchantId);url.searchParams.set("status","Success");
 const callbackNonce=url.pathname.split("/").at(-1);
 await assert.rejects(()=>finishNagad(ngEnv,url,"0".repeat(64)),/NAGAD_CALLBACK_MISMATCH/);
 await assert.rejects(()=>finishNagad(ngEnv,url,callbackNonce),/NAGAD_PAYMENT_NOT_SUCCESS/);
 assert.equal(sql.prepare("SELECT status FROM invoices WHERE id=9").get().status,"unpaid");
 providerSucceeded=true;assert.equal((await finishNagad(ngEnv,url,callbackNonce)).settled,true);
 assert.equal(sql.prepare("SELECT status FROM invoices WHERE id=9").get().status,"paid");
 assert.equal((await finishNagad(ngEnv,url,callbackNonce)).settled,true);
 assert.equal(verifyCount,2);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM payment_settlements WHERE invoice_id=9").get().n,1);
 console.log("PASS Nagad encrypted profile, genuine synthetic signed handshake, portal checkout, callback verification, fake status denial and idempotent settlement");

 // Customer paid but never came back to the callback page: recovery verifies.
 const {recoverNagad}=await import("../app/lib/nagad-checkout.server.ts");
 const nagadAttempt=id=>sql.prepare("SELECT status FROM payment_checkout_attempts WHERE internal_order_id=?").get(id).status;
 const age=id=>sql.prepare("UPDATE payment_checkout_attempts SET updated_at=datetime('now','-10 minutes') WHERE internal_order_id=?").run(id);
 sql.exec("INSERT INTO invoices VALUES(12,2,2,100,'unpaid',NULL,NULL),(13,2,2,100,'unpaid',NULL,NULL)");
 providerSucceeded=false;
 await startNagad(ngEnv,2,12,"203.0.113.10","https://erp.example.test");const paidOrder=lastOrder;
 await recoverNagad(ngEnv);assert.equal(nagadAttempt(paidOrder),"initiated","fresh attempts wait for the customer");
 age(paidOrder);await recoverNagad(ngEnv);
 assert.equal(nagadAttempt(paidOrder),"initiated","not yet paid stays held");
 assert.equal(sql.prepare("SELECT status FROM invoices WHERE id=12").get().status,"unpaid");
 providerSucceeded=true;age(paidOrder);await recoverNagad(ngEnv);
 assert.equal(nagadAttempt(paidOrder),"settled");
 assert.equal(sql.prepare("SELECT status FROM invoices WHERE id=12").get().status,"paid");
 age(paidOrder);await recoverNagad(ngEnv);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM payment_settlements WHERE invoice_id=12").get().n,1);
 // Cancelled at Nagad: recovery releases the invoice for a new payment.
 providerSucceeded=false;
 await startNagad(ngEnv,2,13,"203.0.113.10","https://erp.example.test");const cancelledOrder=lastOrder;
 nagadStatus="Cancelled";age(cancelledOrder);await recoverNagad(ngEnv);nagadStatus=null;
 assert.equal(nagadAttempt(cancelledOrder),"cancelled");
 assert.equal(sql.prepare("SELECT status FROM invoices WHERE id=13").get().status,"unpaid");
 assert.equal(typeof await startNagad(ngEnv,2,13,"203.0.113.10","https://erp.example.test"),"string");
 console.log("PASS Nagad scheduled recovery: settles a paid order without the callback once, keeps unpaid orders held, releases a Cancelled order");




})().catch(e=>{console.error(e);process.exitCode=1;});
