import assert from "node:assert/strict";
import fs from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {registerHooks} from "node:module";
// Reuse the existing verified tariff-renewal synthetic SQL fixture, with native
// TS loading. No production network or customer data.
registerHooks({resolve(spec,ctx,next){
 if(spec==="./auth.server")return {url:"data:text/javascript,export const hasPermission=()=>false;",shortCircuit:true};
 if(spec.startsWith("./")&&!/\.(ts|js|mjs)$/.test(spec))return next(spec+".ts",ctx);
 return next(spec,ctx);
}});
const {processIncomingPayment}=await import("../app/lib/payment-settlement.server.ts");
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
CREATE TABLE payment_checkout_attempts(id INTEGER PRIMARY KEY,internal_order_id,merchant_account_id,gateway,invoice_id,customer_id,amount_minor INTEGER,currency,environment,provider_transaction_id,status,verified_at,updated_at);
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
 const live={DB:db,PAYMENT_POLICY_MODE:"owner_standalone",BKASH_V2_ENVIRONMENT:"live",BKASH_V2_ENABLED:"true",BKASH_V2_LIVE_APPROVED:"explicit-v2",BKASH_V2_MERCHANT_ACCOUNT_ID:"3"};
 const incoming={gateway:"bkash",invoiceId:4,customerId:2,amount:100,transactionId:"TRX-V2",verificationSource:"provider-server-verify:bkash-v2",verifiedByServer:true,currency:"BDT",internalOrderId:"order-v2",checkoutProvider:"BKASH_TOKENIZED_CHECKOUT"};
 await assert.rejects(()=>processIncomingPayment({...live,BKASH_V2_ENVIRONMENT:"sandbox"},incoming));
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
 console.log("PASS V2 live proof, sandbox deny, legacy provider deny, independent V2 auto switch, mismatch deny, one ledger payment and expiry renewal, replay reject; legacy settlement mode unchanged");

})().catch(e=>{console.error(e);process.exitCode=1;});
