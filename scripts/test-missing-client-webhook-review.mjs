// Local SQLite only. No provider credentials, endpoints, live database or router.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
const source=(name,exports,require)=>{
 const input=readFileSync(new URL(name,import.meta.url),'utf8');
 runInNewContext(ts.transpileModule(input,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,require,Response});
};
const scope={};
source('../app/lib/customer-branch-scope.server.ts',scope,()=>{throw new Error('Unexpected scope dependency');});
const review={};
source('../app/lib/missing-client-webhook-review.server.ts',review,name=>{
 if(name==='./customer-branch-scope.server')return scope;
 if(name==='./auth.server')return {hasPermission:(a,p)=>a.permissions.includes(p)||a.permissions.includes('*')};
 throw new Error('Unexpected dependency '+name);
});
const {proposeMissingClientReview:propose,decideMissingClientReview:decide,VERIFIED_WEBHOOK_RECEIPT}=review;
const tenant='jupiter-fixture',target={receiptId:1,customerId:1,invoiceId:10};
const actor=(staffId,role='accounts',permissions=['payments.unmatched.assign','payments.unmatched.view','billing.collect'])=>({role,permissions,staffId});
const rejects=(promise,status)=>assert.rejects(promise,e=>e instanceof Response&&e.status===status);
const reason='Matched against independently verified provider receipt';
function database(){
 const raw=new DatabaseSync(':memory:');
 raw.exec(`
 CREATE TABLE staff(id INTEGER PRIMARY KEY);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,archived_at TEXT,package_id INTEGER,mikrotik_router_id INTEGER,expire_date TEXT);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT,archived_at TEXT);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,provider TEXT,environment TEXT,status TEXT,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY);
 CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY);
 CREATE TABLE router_commands(id INTEGER PRIMARY KEY);
 INSERT INTO staff VALUES(1),(2),(3),(4);
 INSERT INTO customers VALUES(1,NULL,1,1,'2026-12-20'),(2,NULL,1,2,'2026-12-21'),(3,NULL,1,3,'2026-12-21');
 INSERT INTO invoices VALUES(10,1,600,'unpaid',NULL),(20,2,600,'unpaid',NULL),(30,3,600,'unpaid',NULL);
 INSERT INTO erp_mikrotik_routers VALUES(1,7,71,1),(2,8,81,1),(3,7,72,1);
 INSERT INTO enterprise_staff_scopes VALUES(1,7,71),(2,7,71),(3,8,81),(4,7,72);
 INSERT INTO payment_merchant_accounts VALUES(91,'FIXTURE_WEBHOOK','live','verified',7,71);
 `);
 const migration=(f)=>readFileSync(new URL('../migrations/'+f,import.meta.url),'utf8');
 const dd=migration('0029_customer_payment_matching.sql');
 const audit=migration('0012_rbac_payment_approvals.sql');
 raw.exec(dd.slice(dd.indexOf('CREATE TABLE IF NOT EXISTS payment_reference_registry'),dd.indexOf('CREATE TABLE IF NOT EXISTS payment_reassignment_requests')));
 raw.exec(audit.slice(audit.indexOf('CREATE TABLE IF NOT EXISTS erp_audit_logs ('),audit.indexOf('INSERT OR IGNORE INTO roles')));
 raw.exec(`
  INSERT INTO unmatched_payments(id,receipt_number,entered_customer_code,amount,payment_method,transaction_reference)
  VALUES(1,'fixture-receipt','','500','bkash','FIXTURE-TX-1');
  INSERT INTO payment_reference_registry(normalized_reference,source_type,source_id)
  VALUES('fixture-tx-1','unmatched_payment','fixture-receipt');
 `);
 const db={prepare(sql){return {bind(...params){return {async first(){return raw.prepare(sql).get(...params)??null;}};}};}};
 function attest(overrides={},staffId=null){
  raw.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(? ,?,'payments','unmatched_payment','fixture-receipt',?)`)
   .run(staffId,VERIFIED_WEBHOOK_RECEIPT,JSON.stringify({tenantId:tenant,independentlyVerified:true,currency:'BDT',reference:'FIXTURE-TX-1',
    gateway:'bkash',amountMinor:50000,merchantAccountId:91,provider:'FIXTURE_WEBHOOK',...overrides}));
 }
 const unchanged=()=>{
  for(const table of ['payments','payment_settlements','finance_ledger_entries','router_commands'])assert.equal(raw.prepare('SELECT count(*) AS n FROM '+table).get().n,0);
  assert.equal(raw.prepare('SELECT status FROM invoices WHERE id=10').get().status,'unpaid');
  assert.equal(raw.prepare('SELECT expire_date FROM customers WHERE id=1').get().expire_date,'2026-12-20');
  assert.equal(raw.prepare('SELECT status FROM unmatched_payments WHERE id=1').get().status,'unmatched');
  assert.equal(raw.prepare('SELECT source_type FROM payment_reference_registry').get().source_type,'unmatched_payment');
 };
 return {db,raw,attest,unchanged};
}
test('independent staff can accept a proposal; nothing is paid or renewed',async()=>{
 const x=database();x.attest();
 const a=await propose(x.db,tenant,actor(1),target,reason);
 assert.equal(a.status,'pending_review');assert.equal(a.posted,false);
 await rejects(propose(x.db,tenant,actor(2),target,reason),409);
 await rejects(decide(x.db,tenant,actor(1),a.reviewId,'approve',reason),403);
 await rejects(decide(x.db,tenant,actor(3),a.reviewId,'approve',reason),409);
 const b=await decide(x.db,tenant,actor(2),a.reviewId,'approve',reason);
 assert.equal(b.status,'review_approved');assert.equal(b.posted,false);
 await rejects(decide(x.db,tenant,actor(2),a.reviewId,'approve',reason),409);
 await rejects(propose(x.db,tenant,actor(1),target,reason),409);
 assert.equal(x.raw.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action LIKE 'payment.unmatched.review.%'").get().n,2);
 x.unchanged();
});
test('missing, typed, ambiguous, cross-tenant or amount-mismatched evidence cannot enter review',async()=>{
 for(const f of [null,[{},1],[{tenantId:'other-tenant'}],[{amountMinor:50001}],[{independentlyVerified:false}],
  [{reference:'OTHER-TRANSACTION'}],[{provider:'OTHER_GATEWAY'}],[{gateway:'nagad'}],[{currency:'USD'}]]){
   const x=database();if(f)x.attest(...f);
   await rejects(propose(x.db,tenant,actor(1),target,reason),409);x.unchanged();
 }
 const x=database();x.attest();x.attest();
 await rejects(propose(x.db,tenant,actor(1),target,reason),409);x.unchanged();
});
test('tenant, merchant Branch/POP, staff scopes and invoice ownership fail closed',async()=>{
 const x=database();x.attest();
 await rejects(propose(x.db,tenant,actor(1,'accounts',[]),target,reason),403);
 await rejects(propose(x.db,'other-tenant',actor(1),target,reason),409);
 await rejects(propose(x.db,tenant,actor(3),target,reason),409);
 await rejects(propose(x.db,tenant,actor(4),target,reason),409);
 await rejects(propose(x.db,tenant,actor(3,'admin'),{...target,customerId:2,invoiceId:20},reason),409);
 await rejects(propose(x.db,tenant,actor(4,'admin'),{...target,customerId:3,invoiceId:30},reason),409);
 await rejects(propose(x.db,tenant,actor(1),{...target,invoiceId:20},reason),409);
 x.unchanged();
});
test('rejection can be corrected, but a stale or moved reference cannot be accepted',async()=>{
 const x=database();x.attest();
 const a=await propose(x.db,tenant,actor(1),target,reason);
 assert.equal((await decide(x.db,tenant,actor(2),a.reviewId,'reject','Need stronger invoice evidence')).status,'review_rejected');
 const b=await propose(x.db,tenant,actor(1),target,reason);
 assert.notEqual(a.reviewId,b.reviewId);
 x.raw.exec("UPDATE invoices SET amount=400 WHERE id=10");
 await rejects(decide(x.db,tenant,actor(2),b.reviewId,'approve',reason),409);
 x.raw.exec("UPDATE invoices SET amount=600 WHERE id=10; UPDATE payment_reference_registry SET source_type='payment'");
 await rejects(decide(x.db,tenant,actor(2),b.reviewId,'approve',reason),409);
 x.raw.exec("UPDATE payment_reference_registry SET source_type='unmatched_payment'");
 x.unchanged();
});
