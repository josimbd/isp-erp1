const assert=require("node:assert/strict");
const fs=require("node:fs");
const ts=require("typescript");
const {DatabaseSync}=require("node:sqlite");

function load(name){
 if(name.endsWith("?raw"))return {default:fs.readFileSync("app/lib/"+name.slice(0,-4),"utf8")};
 const source=fs.readFileSync("app/lib/"+name.replace(/\.ts$/,"")+".ts","utf8");
 const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const exports={};
 Function("exports","require",code)(exports,path=>path==="./auth.server"?{digestHex:require("./fixtures/cascade-route-fixture.cjs").auth.digestHex}:path==="./customer-connection.server"?{linkedCustomerRouter:async()=>({router_id:1,branch_id:1,pop_id:2})}:load(path.replace(/^\.\//,"")));
 return exports;
}
const sql=new DatabaseSync(":memory:");
function statement(query,bindings=[]){
 const prepared=()=>sql.prepare(query);
 return {bind:(...args)=>statement(query,args),first:async()=>prepared().get(...bindings)??null,
  all:async()=>({results:prepared().all(...bindings)}),
  run:()=>({meta:prepared().run(...bindings)})};
}
const db={prepare:statement,batch:async statements=>{
 sql.exec("BEGIN");try{const results=[];for(const item of statements)results.push(item.run());sql.exec("COMMIT");return results;}
 catch(error){sql.exec("ROLLBACK");console.error("Fixture transaction rolled back",error.message);throw error;}
}};
sql.exec(`
CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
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

CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,provider,branch_id,pop_id,environment,status,activation_at_ms,expiry_at_ms);
INSERT INTO payment_merchant_accounts VALUES(1,'BKASH_PAYBILL',1,NULL,'live','verified',0,NULL),(2,'NAGAD_PAYBILL',1,2,'live','verified',0,NULL);
CREATE TABLE payment_gateway_scopes(provider,branch_id,portal,pop_id,enabled);INSERT INTO payment_gateway_scopes VALUES('BKASH_PAYBILL',1,'customer',NULL,1),('NAGAD_PAYBILL',1,'customer',2,1);
CREATE TABLE payment_gateway_extended_scopes(merchant_account_id,tenant_id,portal_type,pop_id,reseller_id,is_enabled);
CREATE TABLE payment_gateway_settlement_modes(gateway,settlement_mode);INSERT INTO payment_gateway_settlement_modes VALUES('bkash','auto'),('nagad','auto');
CREATE TABLE finance_accounts(id INTEGER PRIMARY KEY,account_name,status);INSERT INTO finance_accounts VALUES(1,'bkash','active'),(2,'nagad','active');
CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by);
CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
CREATE TABLE expired_portal_reseller_customers(tenant_id,customer_id,reseller_id);
CREATE TABLE customer_connection_control(customer_id,version,requested_pppoe_username,desired_state,sync_state,last_synced_state,requested_by_staff_id,requested_at,last_error,retry_count,next_retry_at);
CREATE TABLE customer_connection_control_audit(customer_id,version,action,actor_staff_id,desired_state);
CREATE TABLE customer_mikrotik_service_desired(customer_id,manual_override,desired_enabled,requested_by_staff_id);
CREATE TABLE customer_mikrotik_service_state(customer_id,service_enabled,router_id,pppoe_username);
CREATE TABLE mikrotik_router_agent_tokens(router_id,is_active);
CREATE TABLE mikrotik_agent_commands(router_id,customer_id,operation,force_password,status);
ALTER TABLE erp_mikrotik_routers ADD COLUMN connection_mode TEXT DEFAULT 'router_agent';
ALTER TABLE customers ADD COLUMN name TEXT DEFAULT 'Fixture Customer';
ALTER TABLE customers ADD COLUMN client_code TEXT DEFAULT 'FIXTURE-1';
ALTER TABLE customers ADD COLUMN username TEXT DEFAULT 'fixture-pppoe';
ALTER TABLE customers ADD COLUMN status TEXT DEFAULT 'active';
ALTER TABLE customers ADD COLUMN billing_status TEXT DEFAULT 'active';
ALTER TABLE customers ADD COLUMN protocol_type TEXT DEFAULT 'pppoe';
ALTER TABLE invoices ADD COLUMN invoice_number TEXT DEFAULT 'fixture-invoice';
ALTER TABLE invoices ADD COLUMN billing_period TEXT;
ALTER TABLE invoices ADD COLUMN due_date TEXT;
UPDATE invoices SET due_date=date('now','+6 hours','+1 day'),billing_period=CASE id WHEN 1 THEN '2026-12' WHEN 2 THEN '2027-01' ELSE '2027-02' END;
INSERT INTO customer_connection_control VALUES(1,1,'fixture-pppoe','off','synced','off',NULL,NULL,NULL,0,NULL);
INSERT INTO customer_connection_control_audit VALUES(1,1,'requested',NULL,'off');
INSERT INTO customer_mikrotik_service_desired VALUES(1,0,1,NULL);
INSERT INTO customer_mikrotik_service_state VALUES(1,0,1,'fixture-pppoe');
INSERT INTO mikrotik_router_agent_tokens VALUES(1,1);

`);
for(const name of ["2026-11-30-reseller-wallets","2026-12-02-package-network-tariffs","0140_payment_checkout_attempts","2026-12-17-bkash-paybill-v14","2026-12-17-bkash-paybill-v14-review"])sql.exec(fs.readFileSync("migrations/"+name+".sql","utf8"));
sql.exec(`INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
 INSERT INTO reseller_wallets(id,tenant_id,scope,mode,rate_bps,credit_limit_minor,enabled) VALUES(1,'owner_standalone','pop:2','prepaid',1000,0,1),(2,'owner_standalone','pop:7','prepaid',1000,0,1);
 INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(1,'deposit','funding',10000);
 INSERT INTO package_tariff_rates(package_id,scope,monthly_minor,buy_minor,sell_minor) VALUES(1,'global',10000,6000,10000);
 INSERT INTO tariff_merchant_owners VALUES(1,'main'),(2,'local');`);

const api=load("bkash-paybill-v14.server");
const env={DB:db,PAYMENT_POLICY_MODE:"owner_standalone",BKASH_V14_INGRESS:"explicit-v1",BKASH_V14_ENVIRONMENT:"live",
 BKASH_V14_MERCHANT_ACCOUNT_ID:"1",BKASH_V14_ORIGINS:'["https://root.example","https://erp.example"]',BKASH_V14_VAULT_KEY:"34".repeat(32)};
const creds={username:"fixture",password:"fixture-pass",keyValue:"fixture-key"};
const auth={UserName:creds.username,Password:creds.password,keyValue:creds.keyValue};
// Owner choice 2027-01-02: PayBill shows the total due and one payment settles
// every open bill, oldest first (3 open bills of 100 each => 300).
const pay={...auth,CustomerNo:"FIXTURE-1",BillMonth:"122026",Amount:"300.00",TrxId:"FIXTURE-PAY-1"};
const count=table=>sql.prepare("SELECT count(*) n FROM "+table).get().n;
const call=async(op,data,origin="https://root.example")=>api.handleBkashPaybillV14(env,new Request(origin+"/api/"+op,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)}));
const code=async r=>(await r.json()).ErrorCode;
(async()=>{
 await api.saveBkashV14Profile(env,"owner_standalone",1,creds);
 // A second customer of the same installation must never be touched.
 sql.exec("INSERT INTO customers(id,package_id,mikrotik_router_id,archived_at,is_vip,expire_date,client_code,username) VALUES(2,1,1,NULL,0,date('now','+6 hours'),'FIXTURE-2','fixture-two'); INSERT INTO invoices(id,customer_id,package_id,amount,status,billing_period,due_date) VALUES(9,2,1,100,'unpaid','2026-12',date('now','+6 hours','+1 day'))");
 // Josim's flow, step 1: the app shows the name and the total due.
 const q=await(await call("queryBill",{...auth,CustomerNo:"FIXTURE-1"})).json();
 assert.deepEqual([q.ErrorCode,q.ConsumerName,q.BillAmount,q.BillMonth],["200","Fixture Customer","300.00","122026"]);
 // Part payment, over-payment and a later month are refused before anything is written.
 assert.equal(await code(await call("payBill",{...pay,Amount:"100.00"})),"439");
 assert.equal(await code(await call("payBill",{...pay,Amount:"400.00"})),"439");
 assert.equal(await code(await call("payBill",{...pay,BillMonth:"012027"})),"404");
 assert.equal(count("payments"),0);assert.equal(count("payment_checkout_attempts"),0);
 // No proof yet: the payment waits for review, nothing posts.
 assert.equal((await call("payBill",pay)).status,503);
 assert.equal((await call("payBill",pay,"https://erp.example")).status,503);
 assert.equal(count("bkash_paybill_v14_review"),1);
 assert.equal(count("payments"),0);assert.equal(count("mikrotik_agent_commands"),0);
 env.BKASH_V14_VERIFIER={fetch:async req=>Response.json({...await req.json(),verified:true,transactionStatus:"Completed",creditShortCode:"FIXTURE"})};
 // All or nothing: if any one bill cannot post, no bill is paid.
 sql.exec("INSERT INTO payment_reference_registry VALUES('fixture-pay-0-p3','payment','blocker')");
 assert.equal((await call("payBill",{...pay,TrxId:"FIXTURE-PAY-0"})).status,503);
 assert.equal(count("payments"),0);assert.equal(count("finance_ledger_entries"),0);
 assert.equal(sql.prepare("SELECT count(*) n FROM invoices WHERE status='paid'").get().n,0);
 sql.exec("DELETE FROM payment_reference_registry");
 // Step 2: PIN entered, bKash calls payBill twice at once from both hosts.
 const posts=await Promise.all([call("payBill",pay),call("payBill",pay,"https://erp.example")]);
 for(const post of posts){const v=await post.json();assert.deepEqual([v.ErrorCode,v.TrxId,v.TotalAmount],["200","FIXTURE-PAY-1","300.00"]);}
 const verified=await(await call("searchTransaction",{...auth,TrxId:pay.TrxId},"https://erp.example")).json();
 assert.deepEqual([verified.ErrorCode,verified.TotalAmount],["200","300.00"]);
 // Step 3: every bill of this customer is paid, oldest first, exactly once.
 assert.deepEqual(sql.prepare("SELECT invoice_id,amount,reference FROM payments ORDER BY id").all().map(x=>({...x})),
  [{invoice_id:1,amount:100,reference:"FIXTURE-PAY-1"},{invoice_id:2,amount:100,reference:"FIXTURE-PAY-1-P2"},{invoice_id:3,amount:100,reference:"FIXTURE-PAY-1-P3"}]);
 assert.equal(count("payment_reference_registry"),3);
 assert.equal(sql.prepare("SELECT count(*) n FROM payment_reference_registry WHERE normalized_reference='fixture-pay-1'").get().n,1);
 assert.equal(count("finance_ledger_entries"),3);
 assert.equal(sql.prepare("SELECT sum(amount) s FROM finance_ledger_entries").get().s,300);
 assert.equal(sql.prepare("SELECT count(*) n FROM invoices WHERE customer_id=1 AND status='paid'").get().n,3);
 assert.equal(sql.prepare("SELECT status FROM invoices WHERE id=9").get().status,"unpaid");
 // Same rule as paying each bill alone: each paid bill adds its package period.
 assert.equal(sql.prepare("SELECT expire_date FROM customers WHERE id=1").get().expire_date,
  sql.prepare("SELECT date('now','+6 hours','+90 days') d").get().d);
 assert.equal(sql.prepare("SELECT expire_date FROM customers WHERE id=2").get().expire_date,sql.prepare("SELECT date('now','+6 hours') d").get().d);
 // Reconnection is queued once, after the last bill, with no stray skip records.
 assert.deepEqual({...sql.prepare("SELECT desired_state,sync_state,version FROM customer_connection_control WHERE customer_id=1").get()},
  {desired_state:"on",sync_state:"pending",version:2});
 assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_agent_commands WHERE status='pending'").get().n,1);
 assert.equal(sql.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='SKIPPED_MANUAL_BLOCK'").get().n,0);
 assert.equal((await api.bkashV14ReviewQueue(env,"owner_standalone")).length,1,"only the rolled-back FIXTURE-PAY-0 waits");
 // A replay of the same TrxId posts nothing new; nothing is left to pay.
 assert.equal(await code(await call("payBill",pay)),"200");
 assert.equal(count("payments"),3);
 assert.equal(await code(await call("queryBill",{...auth,CustomerNo:"FIXTURE-1"})),"436");
 // One open bill still uses the unchanged single-bill path. A previous human
 // OFF blocks any router command, even after verified money posts.
 sql.exec("INSERT INTO invoices(id,customer_id,package_id,amount,status,billing_period,due_date) VALUES(4,1,1,100,'unpaid','2027-03',date('now','+6 hours','+1 day'))");
 sql.exec("UPDATE customer_connection_control SET desired_state='off',sync_state='synced',version=3 WHERE customer_id=1; INSERT INTO customer_connection_control_audit VALUES(1,3,'requested',1,'off'); DELETE FROM mikrotik_agent_commands");
 const manual=await call("payBill",{...pay,TrxId:"FIXTURE-PAY-2",BillMonth:"032027",Amount:"100.00"});
 assert.equal(await code(manual),"200");
 assert.equal(sql.prepare("SELECT reference FROM payments WHERE invoice_id=4").get().reference,"FIXTURE-PAY-2");
 assert.equal(count("mikrotik_agent_commands"),0);
 assert.equal(sql.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='SKIPPED_MANUAL_BLOCK'").get().n,1);
 // The multi-bill entry point only takes 2-12 distinct ordinary bKash bills of one customer.
 const engine=load("payment-settlement.server");
 const part=(invoiceId,extra={})=>({gateway:"bkash",invoiceId,customerId:1,amount:1,transactionId:"GUARD-"+invoiceId,verificationSource:"provider-server-verify:inquiry",verifiedByServer:true,currency:"BDT",internalOrderId:"GUARD-ORDER-"+invoiceId,...extra});
 for(const parts of [[part(1)],[part(1),part(1)],[part(1),part(2,{customerId:2})],[part(1),part(2,{gateway:"nagad"})],[part(1),part(2,{checkoutProvider:"BKASH_TOKENIZED_CHECKOUT"})],Array.from({length:13},(_,i)=>part(i+1))])
  await assert.rejects(engine.processIncomingPaymentParts(env,parts),/ordinary PayBill parts only/);
 console.log("PASS v1.4 total due: all open bills oldest first in one batch, all-or-nothing, concurrent replay, one TrxId, ledger, other customer untouched, single-bill path and guarded PPPoE queue (synthetic provider proof)");
})().catch(e=>{console.error(e);process.exitCode=1;});
