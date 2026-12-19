import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {
 postVendorPurchasePayable, postVendorPurchasePayment, readVendorPurchaseFinance, vendorPurchaseLinkStatement
} from "../app/lib/inventory-vendor-finance.server.ts";

const sql=new DatabaseSync(":memory:");
sql.exec(`CREATE TABLE inventory_items(id INTEGER PRIMARY KEY,name TEXT,category TEXT,unit TEXT,unit_price REAL);
 INSERT INTO inventory_items VALUES(1,'Fixture ONU','Device','Unit',10);
 CREATE TABLE staff(id INTEGER PRIMARY KEY); INSERT INTO staff VALUES(1),(2);
 CREATE TABLE customers(id INTEGER PRIMARY KEY);
 CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT);
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT,module TEXT,action TEXT,description TEXT);
 CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER);
 CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
 CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,direction TEXT,amount REAL,currency TEXT,entry_type TEXT,reference_type TEXT,reference_id TEXT,created_at TEXT,
   UNIQUE(reference_type,reference_id,direction));`);
const migrate=name=>sql.exec(readFileSync("migrations/"+name,"utf8"));
for(const path of ["2026-11-10-jos-inventory-foundation.sql","2026-11-10-jos-inventory-branch-rbac.sql",
 "2026-11-30-inventory-pos.sql","2026-11-30-accounting-journal.sql","2026-12-04-accounting-immutable-corrections.sql",
 "enterprise/0001_inv_setup.sql"])migrate(path);
const n=(s,...values)=>sql.prepare(s).get(...values).n;
const vendor="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",other="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ref="11111111-1111-4111-8111-111111111111",ref2="22222222-2222-4222-8222-222222222222";
const ref3="33333333-3333-4333-8333-333333333333",payRef="Receipt-2026_A:12.7";
sql.exec(`INSERT INTO jos_inventory_branches(id,name,code,active) VALUES(1,'A','a',1),(2,'B','b',1);
 INSERT INTO inv_settings(tenant_id,business_name,currency_symbol,timezone,enable_pos_profile,revision)
 VALUES('red','Red','X','UTC',0,1),('blue','Blue','X','UTC',0,1);
 INSERT INTO inv_vendors(id,tenant_id,name,phone,email,status)
 VALUES('${vendor}','red','Vendor','','',1),('${other}','blue','Vendor','','',1);
 INSERT INTO inventory_pos_documents(tenant_id,branch_id,ref,kind,counterparty,actor_id,digest)
 VALUES('red',1,'legacy','purchase','Vendor',1,'legacy');`);
migrate("enterprise/0008_inv_vendor_purchase_links.sql");
migrate("enterprise/0008_inv_vendor_purchase_links.sql");
assert.equal(n("SELECT count(*) n FROM inv_vendor_purchase_links"),0);

function statement(query,bindings=[]){return {
 bind(...args){return statement(query,args)},
 run(){const prepared=sql.prepare(query); if(/(?:^SELECT|^WITH RECURSIVE.* \) SELECT)/s.test(query))return {success:true,results:prepared.all(...bindings),meta:{changes:0}}; const result=prepared.run(...bindings);return {success:true,meta:{changes:Number(result.changes)}}},
 all(){return {success:true,results:sql.prepare(query).all(...bindings)}},
 first(){return sql.prepare(query).get(...bindings)??null}
};}
const db={prepare:statement,async batch(statements){sql.exec("BEGIN");try{
  const results=statements.map(s=>s.run());sql.exec("COMMIT");return results;
 }catch(error){sql.exec("ROLLBACK");throw error;}}};
function record(purchaseRef,vendorId,linkBranch=1,tenant="red"){
 return db.batch([
  db.prepare(`INSERT INTO inventory_pos_documents(tenant_id,branch_id,ref,kind,counterparty,actor_id,digest,issued_at)
   VALUES(?,1,?,'purchase','Vendor',1,'new','2026-12-18 09:00:00')`).bind(tenant,purchaseRef),
  db.prepare(`INSERT INTO inventory_pos_lines(document_id,line_no,item_id,item_name,quantity_milli,unit_price_minor,line_minor)
   VALUES((SELECT id FROM inventory_pos_documents WHERE tenant_id=? AND ref=?),1,1,'Fixture ONU',1000,1000,1000)`).bind(tenant,purchaseRef),
  vendorPurchaseLinkStatement(db,{tenant,vendorId,purchaseRef,branch:linkBranch})]);
}
await assert.rejects(record(ref,other),/invalid vendor purchase link/);
await assert.rejects(record(ref,vendor,2),/invalid vendor purchase link/);
assert.equal(n("SELECT count(*) n FROM inventory_pos_documents"),1);
assert.equal(n("SELECT count(*) n FROM jos_inventory_stock_ledger"),0);
await record(ref,vendor);
const purchaseId=n("SELECT id n FROM inventory_pos_documents WHERE ref=?",ref);
assert.equal(n("SELECT count(*) n FROM accounting_vouchers"),0,"purchase should not auto-post");
assert.deepEqual((await readVendorPurchaseFinance(db,"blue",vendor)).entries,[]);
assert.deepEqual((await readVendorPurchaseFinance(db,"red",other)).entries,[]);
assert.equal((await readVendorPurchaseFinance(db,"red",vendor)).entries[0].financeStatus,"not_posted");

const input={tenant:"red",actor:1,purchaseId,postedOn:"2026-12-19"};
await assert.rejects(postVendorPurchasePayable(db,{...input,tenant:"blue"}),{status:404});
await assert.rejects(postVendorPurchasePayable(db,{...input,postedOn:"2026-12-17"}),{status:409});
await assert.rejects(postVendorPurchasePayment(db,{...input,amountMinor:1,requestRef:payRef}),{status:409});
const payable=await postVendorPurchasePayable(db,input);
assert.equal(payable.created,true);
assert.deepEqual(await postVendorPurchasePayable(db,input),{created:false,voucherId:payable.voucherId});
await assert.rejects(postVendorPurchasePayable(db,{...input,actor:2}),{status:409});
await assert.rejects(postVendorPurchasePayment(db,{...input,amountMinor:1001,requestRef:payRef}),{status:409});
await assert.rejects(postVendorPurchasePayment(db,{...input,amountMinor:400,requestRef:"invalid ref"}),{status:400});
const pay=await postVendorPurchasePayment(db,{...input,amountMinor:400,requestRef:payRef});
assert.equal(pay.created,true);
assert.deepEqual(await postVendorPurchasePayment(db,{...input,amountMinor:400,requestRef:payRef.toLowerCase()}),{created:false,voucherId:pay.voucherId});
await assert.rejects(postVendorPurchasePayment(db,{...input,amountMinor:500,requestRef:payRef}),{status:409});
let row=(await readVendorPurchaseFinance(db,"red",vendor)).entries[0];
assert.equal(row.paidMinor,400);assert.equal(row.dueMinor,600);assert.equal(row.financeStatus,"outstanding");
await postVendorPurchasePayment(db,{...input,amountMinor:600,requestRef:ref2});
row=(await readVendorPurchaseFinance(db,"red",vendor)).entries[0];
assert.equal(row.dueMinor,0);assert.equal(row.financeStatus,"paid");
assert.equal(n("SELECT count(*) n FROM accounting_vouchers"),3);

sql.prepare(`INSERT INTO accounting_journal_reversals(tenant_id,reference,original_voucher_id,posted_on,reason,actor_id)
 VALUES('red','reverse-payment',?,'2026-12-19','Fixture reversal',1)`).run(pay.voucherId);
row=(await readVendorPurchaseFinance(db,"red",vendor)).entries[0];
assert.equal(row.paidMinor,600);assert.equal(row.dueMinor,400);

await record(ref2,vendor);
const second=n("SELECT id n FROM inventory_pos_documents WHERE ref=?",ref2);
const original=await postVendorPurchasePayable(db,{...input,purchaseId:second});
sql.exec(`BEGIN;
 INSERT INTO accounting_journal_reversals(tenant_id,reference,original_voucher_id,posted_on,reason,actor_id)
 VALUES('red','correction:R',${original.voucherId},'2026-12-19','Correct fixture',1);
 INSERT INTO accounting_vouchers(tenant_id,reference,posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,actor_id)
 VALUES('red','correction:C','2026-12-19','vendor_invoice','Vendor',700,0,0,1);
 INSERT INTO accounting_journal_corrections(tenant_id,reference,original_voucher_id,replacement_voucher_id,reason,actor_id)
 VALUES('red','correction',${original.voucherId},last_insert_rowid(),'Correct fixture',1);
 COMMIT;`);
row=(await readVendorPurchaseFinance(db,"red",vendor)).entries[0];
assert.equal(row.purchaseId,second);assert.equal(row.totalMinor,1000);
assert.notEqual(row.voucherId,original.voucherId);assert.equal(row.dueMinor,700);
const correctedId=row.voucherId;
await assert.rejects(postVendorPurchasePayment(db,{...input,purchaseId:second,amountMinor:1,requestRef:payRef}),{status:409});
assert.equal((await readVendorPurchaseFinance(db,"red",vendor)).entries[0].dueMinor,700);
sql.prepare(`INSERT INTO accounting_journal_reversals(tenant_id,reference,original_voucher_id,posted_on,reason,actor_id)
 VALUES('red','cancel-correction',?,'2026-12-19','Fixture cancellation',1)`).run(correctedId);
row=(await readVendorPurchaseFinance(db,"red",vendor)).entries[0];
assert.deepEqual([row.voucherId,row.paidMinor,row.dueMinor,row.financeStatus],[null,null,null,"reversed"]);
await assert.rejects(postVendorPurchasePayment(db,{...input,purchaseId:second,amountMinor:1,requestRef:ref3}),{status:409});
for(let i=0;i<100;i++)await record("55555555-5555-4555-8555-"+String(i).padStart(12,"0"),vendor);
const all=await readVendorPurchaseFinance(db,"red",vendor);
assert.equal(all.entries.length,100);
assert.deepEqual({...all.totals},{purchaseMinor:102000,paidMinor:600,dueMinor:400,unpostedCount:100,reversedCount:1});
assert.throws(()=>sql.exec("DELETE FROM inv_vendor_purchase_links"),/immutable/);
assert.equal(n("SELECT sum(amount_minor) n FROM accounting_postings"),0);
sql.close();
console.log("Vendor finance: atomic receipt, no backfill, tenant/branch isolation, payable/payment replay, overpayment guard, corrections/reversals and balanced accounting PASS");
