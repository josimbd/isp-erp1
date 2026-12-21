import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
const require=createRequire(import.meta.url);
const ts=require('typescript');
function load(file){
 const mod={exports:{}};
 new Function('require','exports','module',ts.transpileModule(readFileSync(new URL('../app/lib/'+file+'.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(path=>load(path.slice(2)),mod.exports,mod);
 return mod.exports;
}
const {readProviderPaymentHistory:history,providerHistoryCsv:csv,paymentSourceSql}=load('provider-payment-history.server');
function fixture(){
 const sql=new DatabaseSync(':memory:');
 sql.exec(`
 CREATE TABLE customers(id,archived_at,box_id,client_code,name,username,phone,assigned_to,package_id,mikrotik_router_id);
 CREATE TABLE invoices(id,customer_id,billing_period,issue_date,archived_at);
 CREATE TABLE payments(id,customer_id,invoice_id,payment_date,payment_method,reference,transaction_id,amount,payment_status,approved_at,payer_phone,created_at,received_by,approved_by,entry_by);
 CREATE TABLE payment_settlements(payment_id,customer_id,invoice_id,gateway,transaction_id,verified_at,amount,verification_source,status,sender_number,updated_at,pop_id,branch_id);
 CREATE TABLE payment_checkout_attempts(internal_order_id,gateway,provider_transaction_id,customer_id,invoice_id,amount_minor,currency,environment,status,verified_at,merchant_account_id);
 CREATE TABLE payment_merchant_accounts(id,environment,provider);
 CREATE TABLE config_options(id,category,parent_id);
 CREATE TABLE staff(id,name);
 CREATE TABLE pops(id,name,branch_id);
 CREATE TABLE packages(id,mikrotik_router_id);
 CREATE TABLE erp_mikrotik_routers(id,is_active,branch_id,pop_id);
 CREATE TABLE enterprise_staff_scopes(staff_id,branch_id,pop_id);
 CREATE TABLE customer_network_devices(customer_id,router_id,status);
 CREATE TABLE expired_portal_reseller_customers(tenant_id,customer_id,reseller_id);
 CREATE TABLE reseller_wallet_installation(singleton,tenant_id);
 CREATE TABLE bw_resellers(id,name);
 CREATE TABLE unmatched_payments(id,assigned_invoice_id,assigned_customer_id,payment_date,payment_method,transaction_reference,receipt_number,entered_customer_code,amount,status,payer_phone,created_at,updated_at,created_by);
 CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id);
 CREATE TABLE payment_reference_registry(normalized_reference,source_type,source_id);
 INSERT INTO customers VALUES (1,NULL,NULL,'C-1','=Client','usr1','0555','Alice; Alex',NULL,3),(2,NULL,NULL,'C-2','Other Branch','usr2','0666','Bob',NULL,5);
 INSERT INTO invoices VALUES(4,1,'2026-12','2026-12-01',NULL),(9,2,'2026-12','2026-12-01',NULL);
 INSERT INTO staff VALUES(12,'Alice'),(13,'Bob'),(14,'Alex'),(15,'Alex');
 INSERT INTO erp_mikrotik_routers VALUES(3,1,15,17),(5,1,16,18);
 INSERT INTO enterprise_staff_scopes VALUES(7,15,17),(8,16,18);
 INSERT INTO pops VALUES(17,'POP one',15),(18,'POP two',16);
 INSERT INTO reseller_wallet_installation VALUES(1,'enabled-tenant');
 INSERT INTO expired_portal_reseller_customers VALUES('enabled-tenant',1,21),('different',1,22);
 INSERT INTO bw_resellers VALUES(21,'Own Reseller'),(22,'Other Tenant Reseller');
 INSERT INTO payment_merchant_accounts VALUES (1,'live','BKASH_PAYBILL');
 INSERT INTO erp_audit_logs VALUES (NULL,'payment.unmatched.provider_verified','payments','unmatched_payment','U-1');
 INSERT INTO unmatched_payments VALUES (50,NULL,NULL,'2026-12-03','nagad','U-TX','U-1','MISSING',40,'unmatched','01911223344','2026-12-03 08:00','2026-12-03 08:00',NULL);`);
 const p=sql.prepare("INSERT INTO payments VALUES (?,?,?,'2026-12-02','bkash',?, ?,100,'completed','2026-12-03','01712345678','2026-12-02 08:00',77,78,79)");
 const s=sql.prepare("INSERT INTO payment_settlements VALUES (?,?,?,'bkash',?,'2026-12-02',100,?,'auto_settled',NULL,'2026-12-02 08:30',?,?)");
 const o=sql.prepare("INSERT INTO payment_checkout_attempts VALUES (?,'bkash',?,?,?,10000,'BDT','live','settled','2026-12-02',1)");
 for(let id=1;id<=15;id++){
  const c=id===15?2:1, invoice=c===1?4:9, tx='TX-'+id;
  p.run(id,c,invoice,'RC-'+id,tx);
  s.run(id,c,invoice,tx,'provider-server-verify:'+(id<=2?'authenticated-callback':'inquiry'),c===1?17:18,c===1?15:16);
  if(id!==2)o.run((id===3?'CHECKOUT-':'PAYBILL-')+id,tx,c,invoice);
 }
 const db={prepare(text){return {bind(...values){return {all:async()=>({results:sql.prepare(text).all(...values)}),first:async()=>sql.prepare(text).get(...values)}} , all:async()=>({results:sql.prepare(text).all()})}}};
 const read=(params='',over={})=>history(db,{tab:'paybill',url:new URL('https://test.invalid/?'+params),actorId:7,admin:false,allowUnmatched:false,from:'2026-12-01',to:'2026-12-31',status:'',method:'',q:'',username:'',zone:'',paymentId:null,filterCustomerId:null,month:null,receivedBy:[],approvedBy:[],entryBy:[],...over});
 return {sql,read};
}
test('canonical evidence labels Paybill without moving historic rows or their review entry point',async()=>{
 const {read}=fixture();
 const p=await read(),w=await read('',{tab:'webhook'});
 assert.equal(p.total,12); assert.deepEqual(w.rows.map(r=>[r.id,r.channel]),[[2,'unknown'],[1,'paybill']]);
 assert.equal(p.rows.find(r=>r.id===3)?.channel,'unknown');
 assert.equal(w.rows.find(r=>r.id===1)?.channel,'paybill');
 assert.equal((await read('channel=webhook',{tab:'webhook'})).total,0);
 assert.equal((await read('page=2&limit=10')).rows.length,2);
 assert.equal((await read('page=2&limit=10')).stats.amount,1200);
});
test('filters intersect real Branch/POP and distinct assignment evidence; CSV stays masked',async()=>{
 const {read,sql}=fixture();
 const filtered=await read('reseller=21&responsible_staff=12&pop=17&payment_from=bkash&provider_export=csv',{receivedBy:['77','99'],q:'RC-'});
 assert.equal(filtered.total,12); assert.equal(filtered.rows.length,12);
 const dump=csv(filtered.rows);assert.match(dump,/••••5678/);assert.doesNotMatch(dump,/01712345678|Other Branch|Other Tenant/);assert.match(dump,/'=Client/);
 assert.equal((await read('pop=18')).total,0);assert.equal((await read('reseller=22')).total,0);
 assert.equal((await read('responsible_staff=14')).total,0);assert.equal((await read('responsible_staff=77')).total,0);
 assert.deepEqual((await read()).options.resellers.map(x=>x.name),['Own Reseller']);
 assert.equal((await read('',{actorId:8})).rows[0].id,15);
 assert.equal((await read('',{admin:true,allowUnmatched:true})).rows.find(x=>x.kind==='unmatched').status,'unmatched');
 sql.exec("DELETE FROM erp_audit_logs; UPDATE unmatched_payments SET assigned_customer_id=1 WHERE id=50");
 const legacy=(await read('',{admin:true,allowUnmatched:true})).rows.find(x=>x.kind==='unmatched');
 assert.equal(legacy.channel,'unknown');
 assert.equal(legacy.entered_customer_code,'MISSING');
 assert.equal((await read('',{tab:'webhook',admin:true,allowUnmatched:true})).rows.some(x=>x.kind==='unmatched'),false);
 assert.equal((await read('',{admin:true,allowUnmatched:false})).rows.some(x=>x.kind==='unmatched'),false);
 assert.equal(sql.prepare('SELECT count(*) n FROM payments').get().n,15);
 await assert.rejects(read('pop=17&pop=18'),error=>error.status===400);
});

test('duplicate history evidence does not hide a receipt that still needs review',async()=>{
 const {read,sql}=fixture();
 sql.exec(`UPDATE unmatched_payments SET assigned_customer_id=1,assigned_invoice_id=4,transaction_reference='TX-4',payment_method='bkash' WHERE id=50;
 INSERT INTO payment_reference_registry VALUES('tx-4','payment','TX-4');`);
 const show=()=>read('',{admin:true,allowUnmatched:true});
 assert.equal((await show()).rows.find(x=>x.kind==='unmatched')?.id,50);
 sql.exec("UPDATE unmatched_payments SET status='resolved' WHERE id=50");
 assert.equal((await show()).rows.some(x=>x.kind==='unmatched'),false);
});

test('evidence-backed payment source classification and channel filter',async()=>{
 const {sql,read}=fixture();
 const classify=id=>sql.prepare(`SELECT ${paymentSourceSql(true)} AS source FROM payments p JOIN payment_settlements s ON s.payment_id=p.id WHERE p.id=?`).get(id).source;
 assert.equal(classify(1),'bkash_paybill');
 assert.equal(classify(3),'unknown');
 sql.exec("UPDATE payment_settlements SET verification_source='provider-server-verify:bkash-v2' WHERE payment_id=4; UPDATE payment_settlements SET gateway='nagad',verification_source='provider-server-verify:nagad-checkout' WHERE payment_id=5; UPDATE payment_settlements SET verification_source='provider-server-verify:merchant-webhook' WHERE payment_id=6; UPDATE payment_settlements SET verification_source='provider-server-verify:bkash-v2-erp-test' WHERE payment_id=7;");
 assert.equal(classify(4),'bkash_pgw');assert.equal(classify(5),'nagad_pgw');assert.equal(classify(6),'merchant_webhook');assert.equal(classify(7),'sandbox');
 const filtered=await read('source=merchant_webhook',{tab:'webhook'});
 assert.equal(filtered.total,1);assert.equal(filtered.rows[0].id,6);assert.equal(filtered.rows[0].payment_source,'merchant_webhook');
 const scoped=await read('source=merchant_webhook',{tab:'webhook',actorId:8});assert.equal(scoped.total,0);
 sql.exec("UPDATE payment_settlements SET verified_at=NULL WHERE payment_id=8; UPDATE payments SET payment_method='cash' WHERE id=8");
 assert.equal(classify(8),'cash_manual');
 sql.exec("UPDATE payment_merchant_accounts SET provider='NAGAD_PAYBILL' WHERE id=1; UPDATE payment_checkout_attempts SET gateway='nagad' WHERE provider_transaction_id='TX-9'; UPDATE payment_settlements SET gateway='nagad' WHERE payment_id=9;");
 assert.equal(classify(9),'nagad_paybill');
});

test("tenant-scoped Requested direct webhook rows appear only for authorized review",async()=>{
 const {sql,read}=fixture();
 sql.exec(`CREATE TABLE payment_suite_webhook_queue(tenant_id TEXT,trx_ref TEXT,trx_id TEXT,merchant_id INTEGER,customer_id INTEGER,invoice_id INTEGER,amount_minor INTEGER,customer_code TEXT,status TEXT,detail TEXT,created_ms INTEGER,updated_ms INTEGER);
 INSERT INTO payment_suite_webhook_queue VALUES('owner','trx1','TRX1',1,0,0,10000,'MISSING','review','review',1796256000000,1796256000000),('foreign','trx2','TRX2',1,0,0,10000,'MISSING','pending','review',1796256000000,1796256000000),('owner','trx3','TRX3',1,1,4,10000,'C-1','settled','done',1796256000000,1796256000000);`);
 const options={tab:"webhook",admin:true,allowUnmatched:true,webhookTenant:"owner"};
 const rows=(await read("source=merchant_webhook",options)).rows;
 assert.equal(rows.length,1);assert.equal(rows[0].kind,"webhook");assert.equal(rows[0].transaction_reference,"TRX1");assert.equal(rows[0].payment_status,"pending");assert.equal(rows[0].amount,100);
 assert.equal((await read("source=merchant_webhook",{...options,webhookTenant:undefined})).total,0);
 assert.equal((await read("source=merchant_webhook",{...options,admin:false})).total,0);
 assert.equal((await read("source=merchant_webhook",{...options,tab:"paybill"})).total,0);
});
