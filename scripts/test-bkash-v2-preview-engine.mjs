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
CREATE TABLE branches(id INTEGER PRIMARY KEY); INSERT INTO branches VALUES(1); CREATE TABLE packages(id INTEGER PRIMARY KEY,duration_days,mikrotik_router_id);INSERT INTO packages VALUES(1,30,1);
CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id,mikrotik_router_id,archived_at,is_vip,expire_date,updated_at,client_code TEXT,branch_id INTEGER); 
CREATE TABLE customer_network_devices(customer_id,router_id,status);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id,pop_id,is_active);INSERT INTO erp_mikrotik_routers VALUES(1,1,2,1);
CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,package_id,amount,status,paid_date,archived_at);
CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id,customer_id,amount,discount_amount,payment_method,transaction_id UNIQUE,reference,payment_status,approved_at);
CREATE TABLE payment_reference_registry(normalized_reference PRIMARY KEY,source_type,source_id);
CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY,payment_id INTEGER NOT NULL UNIQUE,invoice_id INTEGER NOT NULL,customer_id INTEGER NOT NULL,branch_id INTEGER,pop_id INTEGER,gateway,settlement_mode,status,amount,currency,transaction_id,verification_source,verified_at,approved_at);
CREATE TABLE payment_checkout_attempts(id INTEGER PRIMARY KEY,internal_order_id,merchant_account_id,gateway,invoice_id,customer_id,amount_minor INTEGER,currency,environment,provider_transaction_id,status,verified_at,updated_at);
CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,provider,branch_id,pop_id,environment,status,activation_at_ms,expiry_at_ms);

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

sql.exec(fs.readFileSync("migrations/2026-12-20-bkash-tokenized-v2.sql","utf8"));
sql.exec(fs.readFileSync("scripts/fixtures/2026-12-20-bkash-v2-test001-preview.sql","utf8"));
const stageId="f".repeat(64);
sql.exec(`INSERT INTO customers VALUES(1,1,NULL,NULL,0,date('now','+6 hours'),NULL,'TEST-001',1);
 INSERT INTO invoices VALUES(1,1,1,10,'unpaid',NULL,NULL),(2,1,1,10,'unpaid',NULL,NULL);
 INSERT INTO payment_merchant_accounts VALUES(3,'BKASH_TOKENIZED_CHECKOUT',1,NULL,'sandbox','verified',0,NULL);
 INSERT INTO payment_gateway_scopes VALUES('BKASH_TOKENIZED_CHECKOUT',1,'customer',NULL,1);
 INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,invoice_id,customer_id,amount_minor,currency,environment,provider_transaction_id,status,verified_at) VALUES('order-preview',3,'bkash',1,1,1000,'BDT','sandbox','TRX-PREVIEW','verified',CURRENT_TIMESTAMP);
 INSERT INTO bkash_v2_stage_control VALUES('${stageId}',1,3,1,1,1,0);
 INSERT INTO bkash_v2_transactions(merchant_invoice_number,tenant_id,environment,sandbox_invoice,payer_reference,amount_minor,callback_key,status,trx_id,created_at_ms,updated_at_ms) VALUES('order-preview','v2-preview-test001','sandbox','ERP-1','random',1000,'nonce','verified','TRX-PREVIEW',0,0);
 INSERT INTO bkash_v2_stage_orders VALUES('order-preview','${stageId}',1,1,3,0);`);
const e={DB:db,PAYMENT_POLICY_MODE:"owner_standalone",BKASH_V2_ENVIRONMENT:"sandbox",BKASH_V2_ENABLED:"true",BKASH_V2_STAGE_ONLY:"true",BKASH_V2_STAGE_ID:stageId};
const payment={checkoutProvider:"BKASH_TOKENIZED_CHECKOUT",stagingSandbox:true,gateway:"bkash",invoiceId:1,customerId:1,amount:10,transactionId:"TRX-PREVIEW",verificationSource:"provider-server-verify:bkash-v2-preview",verifiedByServer:true,currency:"BDT",internalOrderId:"order-preview"};
await assert.rejects(()=>processIncomingPayment({...e,BKASH_V2_STAGE_ID:"a".repeat(64)},payment));
await assert.rejects(()=>processIncomingPayment({...e,BKASH_V2_ENVIRONMENT:"live"},payment));
await assert.rejects(()=>processIncomingPayment(e,{...payment,invoiceId:2}));
await assert.rejects(()=>processIncomingPayment(e,{...payment,stagingSandbox:undefined}));
sql.exec("INSERT INTO customers VALUES(2,1,NULL,NULL,0,NULL,NULL,'REAL-DO-NOT-TOUCH',1)");
await assert.rejects(()=>processIncomingPayment(e,payment));
assert.equal(sql.prepare("SELECT status FROM invoices WHERE id=1").get().status,"unpaid");
sql.exec("DELETE FROM customers WHERE id=2"); // temporary fixture only
const p=await processIncomingPayment(e,payment);
assert.equal(p.invoice_status,"paid");assert.equal(p.renewal.state,"PREVIEW_NO_NETWORK");
assert.equal(sql.prepare("SELECT status FROM invoices WHERE id=2").get().status,"unpaid");
assert.equal(sql.prepare("SELECT count(*) n FROM payments").get().n,1);
assert.equal(sql.prepare("SELECT count(*) n FROM finance_ledger_entries").get().n,1);
assert.equal(sql.prepare("SELECT expire_date FROM customers WHERE id=1").get().expire_date,sql.prepare("SELECT date('now','+6 hours','+30 days') d").get().d);
await assert.rejects(()=>processIncomingPayment(e,payment));assert.equal(sql.prepare("SELECT count(*) n FROM payments").get().n,1);
console.log("PASS TEST-001 actual settlement engine: preview marker, live and non-test denial, exact invoice, Paid, payment/receipt ledger, expiry, no router queue, duplicate rejection");
