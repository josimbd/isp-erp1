#!/usr/bin/env node
// The staff finance permission split keeps current access: roles and individual
// grants that saw a field before receive its new permission; denials stay denied.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const target='migrations/2027-01-01-staff-finance-scope.sql';
const db=new DatabaseSync(':memory:');
for(const file of ['schema.sql',...readdirSync('migrations').filter(f=>f.endsWith('.sql')).sort().map(f=>'migrations/'+f)]){
  if(file===target)continue;
  try{db.exec(readFileSync(file,'utf8'));}catch{/* Older migrations that need live-only tables are outside this check. */}
}
for(const t of ['permissions','roles','role_permissions','staff','hrm_staff_permission_overrides'])
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t),'Missing table '+t);
const permission=key=>db.prepare('SELECT id FROM permissions WHERE permission_key=?').get(key)?.id??
  Number(db.prepare('INSERT INTO permissions(permission_key,module,action) VALUES(?,?,?)').run(key,key.split('.')[0],'fixture').lastInsertRowid);
const role=key=>Number(db.prepare('INSERT INTO roles(role_key,role_name) VALUES(?,?)').run(key,key).lastInsertRowid);
const grant=(r,key,allowed=1)=>db.prepare('INSERT OR REPLACE INTO role_permissions(role_id,permission_id,allowed) VALUES(?,?,?)').run(r,permission(key),allowed);
const keys=r=>db.prepare('SELECT p.permission_key k FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.role_id=? AND rp.allowed=1 ORDER BY k').all(r).map(x=>x.k);
const cashier=role('fixture_cashier'),ledger=role('fixture_ledger'),denied=role('fixture_denied'),plain=role('fixture_plain');
grant(cashier,'customers.view');grant(cashier,'billing.view');grant(cashier,'payments.settlement.settings');
grant(ledger,'payments.branch_ledger.view');grant(ledger,'branches.view');
grant(denied,'payments.settlement.settings',0);grant(denied,'customers.view',0);
grant(plain,'tickets.view');
const staff=id=>db.prepare("INSERT INTO staff(id,name,email,role,is_active) VALUES(?,?,?,?,1)").run(id,'S'+id,'s'+id+'@example.invalid','manager');
staff(1);staff(2);
db.prepare('INSERT INTO hrm_staff_permission_overrides(staff_id,permission_id,allowed,changed_by) VALUES(2,?,1,1)').run(permission('customers.view'));
db.prepare('INSERT INTO hrm_staff_permission_overrides(staff_id,permission_id,allowed,changed_by) VALUES(2,?,0,1)').run(permission('billing.view'));

db.exec(readFileSync(target,'utf8'));
const views=['payments.wallet.bills.view','payments.wallet.commission.view','payments.wallet.credit.view','payments.wallet.history.view','payments.wallet.mode.view','payments.wallet.view'];
const actions=['payments.wallet.recharge','payments.wallet.return','payments.wallet.return.approve','payments.wallet.terms'];
for(const k of ['customers.type.view','billing.summary.view',...views,...actions])assert.ok(keys(cashier).includes(k),'cashier keeps '+k);
for(const k of ['branches.type.view',...views])assert.ok(keys(ledger).includes(k),'ledger keeps '+k);
for(const k of [...actions,'customers.type.view','billing.summary.view'])assert.ok(!keys(ledger).includes(k),'ledger gains no '+k);
assert.deepEqual(db.prepare('SELECT count(*) n FROM role_permissions WHERE role_id=?').get(denied).n,2,'denied role gains nothing');
assert.deepEqual(keys(plain),['tickets.view'],'unrelated role unchanged');
const overrides=db.prepare('SELECT p.permission_key k,o.allowed a FROM hrm_staff_permission_overrides o JOIN permissions p ON p.id=o.permission_id WHERE o.staff_id=2 ORDER BY k').all().map(x=>x.k+':'+x.a);
assert.deepEqual(overrides,['billing.view:0','customers.type.view:1','customers.view:1'],'individual grants follow, denials do not');
console.log('PASS current roles and individual grants keep Client Type, totals and wallet access; denials and unrelated roles unchanged');

grant(cashier,'customers.type.view',0);
db.exec(readFileSync(target,'utf8'));
assert.ok(!keys(cashier).includes('customers.type.view'),'rerun keeps a later revocation');
assert.equal(db.prepare("SELECT count(*) n FROM role_permissions rp JOIN roles r ON r.id=rp.role_id WHERE r.role_key='client_billing_operator'").get().n,2,'seed role not duplicated');
console.log('PASS rerun keeps revocations and the seeded billing operator role');
