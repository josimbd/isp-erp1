import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const fixtures=process.env.BW_ACCOUNTING_MIGRATIONS||path.join(root,'migrations');
const db=new DatabaseSync(':memory:');
db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE staff(id INTEGER PRIMARY KEY); INSERT INTO staff VALUES(1),(2);
 CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT); INSERT INTO roles VALUES(1,'admin'),(2,'super_admin'),(3,'accounts');
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
 CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER,PRIMARY KEY(role_id,permission_id));
 CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,direction TEXT,amount REAL,currency TEXT,created_at TEXT);
 CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
 CREATE TABLE bw_providers(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,company TEXT,contact_person TEXT,phone TEXT,email TEXT,bandwidth_mbps REAL NOT NULL,cost_per_mbps REAL NOT NULL,monthly_cost REAL NOT NULL,contract_start TEXT,contract_end TEXT,status TEXT DEFAULT 'active',notes TEXT,created_at TEXT DEFAULT(datetime('now')));`);
for(const name of ['2026-11-30-accounting-journal.sql','2026-12-04-accounting-immutable-corrections.sql'])db.exec(fs.readFileSync(path.join(fixtures,name),'utf8'));
const sql=fs.readFileSync(path.join(root,'migrations','2026-12-22-bandwidth-buy.sql'),'utf8');
db.exec(sql);db.exec(sql); // additive and repeatable without altering history
const run=(sql,...args)=>db.prepare(sql).run(...args),one=(sql,...args)=>db.prepare(sql).get(...args);
run("INSERT INTO bw_catalog_categories(id,tenant_id,name) VALUES('c','A','Service'),('c-other','B','Other')");
assert.throws(()=>run("INSERT INTO bw_catalog_items(id,tenant_id,code,name,category_id,unit,vat_bps) VALUES('foreign','A','code','X','c-other','Mbps',0)"));
run("INSERT INTO bw_catalog_items(id,tenant_id,code,name,category_id,unit,vat_bps) VALUES('i','A','01','IIG','c','Mbps',0)");
run("INSERT INTO bw_catalog_categories(id,tenant_id,name,parent_id) VALUES('child','A','Child','c')");assert.throws(()=>run("UPDATE bw_catalog_categories SET parent_id='child' WHERE id='c'"));
db.exec("BEGIN; INSERT INTO bw_providers(name,company,bandwidth_mbps,cost_per_mbps,monthly_cost) VALUES('Fixture ISP','Fixture',0,0,0); INSERT INTO bw_provider_profiles(tenant_id,provider_id) VALUES('A',last_insert_rowid()); COMMIT;");
const provider=one("SELECT provider_id id FROM bw_provider_profiles WHERE tenant_id='A'").id;
assert.equal(one('SELECT name FROM bw_providers WHERE id=?',provider).name,'Fixture ISP');
function draft(id,ref,value){run(`INSERT INTO bw_buy_bills(id,tenant_id,provider_id,provider_name,bill_no,period,issued_on,due_on,net_minor,vat_minor,created_by) VALUES(?,'A',?,'Fixture ISP',?,'2026-01','2026-01-01','2026-01-30',?,0,1)`,id,provider,ref,value);run("INSERT INTO bw_buy_lines(tenant_id,bill_id,line_no,item_id,item_name,unit,quantity_milli,rate_minor,vat_bps,base_minor,vat_minor) VALUES('A',?,1,'i','IIG','Mbps',1000,?,0,?,0)",id,value,value);}
function atomic(fn){db.exec('BEGIN');try{fn();db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}}
function post(id,value){atomic(()=>{run("INSERT INTO bw_buy_mutations VALUES('A',?,'bill.post',?,'fixture',1,2,CURRENT_TIMESTAMP)",'post-'+id,id);run("INSERT INTO accounting_vouchers(tenant_id,reference,posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,actor_id) VALUES('A',?,'2026-01-02','vendor_invoice','Fixture ISP',?,0,0,2)",'bw-buy:'+id,value);run("UPDATE bw_buy_bills SET status='posted',voucher_id=(SELECT id FROM accounting_vouchers WHERE reference=?),approved_by=2,revision=2 WHERE id=?",'bw-buy:'+id,id);});return one('SELECT voucher_id FROM bw_buy_bills WHERE id=?',id).voucher_id;}
function pay(id,ref,voucher,value,discount=0){run("INSERT INTO accounting_vouchers(tenant_id,reference,posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,vendor_invoice,actor_id) VALUES('A',?,'2026-01-03','vendor_payment','Fixture ISP',?,0,0,?,1)",'bw-pay:'+ref,value,voucher);run("INSERT INTO bw_buy_payments(tenant_id,bill_id,request_id,voucher_id,paid_minor,discount_minor,method,paid_by,received_by,reference,notes) VALUES('A',?,?,(SELECT id FROM accounting_vouchers WHERE reference=?),?,?,'bank','Fixture payer','Fixture receiver',?,'')",id,ref,'bw-pay:'+ref,value,discount,ref);}
draft('one','B-1',10000);const v=post('one',10000);
assert.throws(()=>post('one',10000));assert.equal(one("SELECT count(*) n FROM accounting_vouchers WHERE reference='bw-buy:one'").n,1);
assert.throws(()=>run("UPDATE bw_buy_bills SET notes='changed' WHERE id='one'"));assert.throws(()=>run("DELETE FROM bw_buy_lines WHERE bill_id='one'"));
atomic(()=>pay('one','p1',v,2500));
assert.throws(()=>atomic(()=>pay('one','over',v,7501)));
assert.equal(one("SELECT count(*) n FROM accounting_vouchers WHERE reference='bw-pay:over'").n,0);
assert.throws(()=>run("INSERT INTO accounting_journal_reversals(tenant_id,reference,original_voucher_id,posted_on,reason,actor_id) VALUES('A','bad-R',?,'2026-01-03','No correction after payment',1)",v));
atomic(()=>pay('one','p2',v,7500));assert.equal(one('SELECT sum(paid_minor) n FROM bw_buy_payments WHERE bill_id=\'one\'').n,10000);
assert.throws(()=>atomic(()=>pay('one','p2',v,7500)));
assert.throws(()=>run("INSERT INTO bw_buy_bills(id,tenant_id,provider_id,provider_name,bill_no,period,issued_on,due_on,net_minor,vat_minor,created_by) VALUES('cross','B',?,'Fixture ISP','CROSS','2026-01','2026-01-01','2026-01-30',100,0,1)",provider));
draft('two','B-2',20000);const v2=post('two',20000);
atomic(()=>{run("INSERT INTO accounting_journal_reversals(tenant_id,reference,original_voucher_id,posted_on,reason,actor_id) VALUES('A','bw-dis:d1:R',?,'2026-01-03','Vendor agreed discount',1)",v2);run("INSERT INTO accounting_vouchers(tenant_id,reference,posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,actor_id) VALUES('A','bw-dis:d1:C','2026-01-03','vendor_invoice','Fixture ISP',18000,0,0,1)");const c=one("SELECT id FROM accounting_vouchers WHERE reference='bw-dis:d1:C'").id;run("INSERT INTO accounting_journal_corrections(tenant_id,reference,original_voucher_id,replacement_voucher_id,evidence_entry,reason,actor_id) VALUES('A','bw-dis:d1',?,?,NULL,'Vendor agreed discount',1)",v2,c);pay('two','d1',c,18000,2000);});
assert.equal(one("SELECT sum(paid_minor) p,sum(discount_minor) d FROM bw_buy_payments WHERE bill_id='two'").p,18000);
assert.equal(one("SELECT sum(paid_minor) p,sum(discount_minor) d FROM bw_buy_payments WHERE bill_id='two'").d,2000);
assert.equal(one("SELECT sum(amount_minor) n FROM accounting_postings").n,0);
assert.equal(one("SELECT sum(amount_minor) n FROM accounting_postings WHERE account='payable'").n,0);
assert.equal(one("SELECT sum(amount_minor) n FROM accounting_postings WHERE account='cash'").n,-28000);
assert.equal(one("SELECT sum(amount_minor) n FROM accounting_postings WHERE account='expense'").n,28000);
assert.throws(()=>run("DELETE FROM bw_buy_payments WHERE request_id='p1'"));
console.log('Bandwidth Buy: synthetic real-accounting migrations, tenant FK, category cycle, draft/post, duplicate/overpay, partial/full, immutable records, first-payment discount correction and balanced postings PASS.');
