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
const pay={...auth,CustomerNo:"FIXTURE-1",BillMonth:"122026",Amount:"100.00",TrxId:"FIXTURE-PAY-1"};
const call=async(op,data,origin="https://root.example")=>api.handleBkashPaybillV14(env,new Request(origin+"/api/"+op,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)}));
(async()=>{
 await api.saveBkashV14Profile(env,"owner_standalone",1,creds);
 assert.equal((await call("payBill",pay)).status,503);
 assert.equal((await call("payBill",pay,"https://erp.example")).status,503);
 assert.equal(sql.prepare("SELECT count(*) n FROM bkash_paybill_v14_review").get().n,1);
 assert.equal(sql.prepare("SELECT count(*) n FROM payment_checkout_attempts").get().n,0);
 assert.equal(sql.prepare("SELECT count(*) n FROM payments").get().n,0);
 assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_agent_commands").get().n,0);
 env.BKASH_V14_VERIFIER={fetch:async req=>Response.json({...await req.json(),verified:true,transactionStatus:"Completed",creditShortCode:"FIXTURE"})};
 const posts=await Promise.all([call("payBill",pay),call("payBill",pay,"https://erp.example")]);
 assert.equal((await posts[0].json()).ErrorCode,"200");
 assert.equal((await posts[1].json()).ErrorCode,"200");
 const verified=await call("searchTransaction",{...auth,TrxId:pay.TrxId},"https://erp.example");
 assert.equal((await verified.json()).ErrorCode,"200");
 assert.equal(sql.prepare("SELECT count(*) n FROM payments").get().n,1);
 assert.equal(sql.prepare("SELECT count(*) n FROM payment_reference_registry").get().n,1);
 assert.equal(sql.prepare("SELECT count(*) n FROM finance_ledger_entries").get().n,1);
 assert.equal(sql.prepare("SELECT status FROM invoices WHERE id=1").get().status,"paid");
 assert.equal(sql.prepare("SELECT expire_date FROM customers WHERE id=1").get().expire_date,
  sql.prepare("SELECT date('now','+6 hours','+30 days') d").get().d);
 assert.deepEqual({...sql.prepare("SELECT desired_state,sync_state,version FROM customer_connection_control WHERE customer_id=1").get()},
  {desired_state:"on",sync_state:"pending",version:2});
 assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_agent_commands WHERE status='pending'").get().n,1);
 assert.equal((await api.bkashV14ReviewQueue(env,"owner_standalone")).length,0);
 // A previous human OFF blocks any router command, even after verified money posts.
 sql.exec("UPDATE customer_connection_control SET desired_state='off',sync_state='synced',version=3; INSERT INTO customer_connection_control_audit VALUES(1,3,'requested',1,'off'); DELETE FROM mikrotik_agent_commands");
 const manual=await call("payBill",{...pay,TrxId:"FIXTURE-PAY-2",BillMonth:"012027"});
 assert.equal((await manual.json()).ErrorCode,"200");
 assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_agent_commands").get().n,0);
 assert.equal(sql.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='SKIPPED_MANUAL_BLOCK'").get().n,1);
 console.log("PASS v1.4 Worker handler to real SQLite posting, concurrent replay, ledger and guarded PPPoE queue (synthetic provider proof)");
})().catch(e=>{console.error(e);process.exitCode=1;});
