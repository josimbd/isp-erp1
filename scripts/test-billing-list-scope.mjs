// Execute the real billing-list loader SQL against isolated SQLite. Only the
// authenticated session/SMS configuration boundaries are stubbed; no production
// D1, payment operation or customer record is touched by this regression.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

let principal = null;
let authOutage = false;
let smsReads = 0;
const { pageColumnsFor } = await import('../app/lib/ui-fields.server.ts');
const context = vm.createContext({ Response, Request, URL, Date, Intl, console, pageColumnsFor });
const {fixtureCascade}=createRequire(import.meta.url)('./fixtures/cascade-route-fixture.cjs');
context.cascade=(env,actor)=>fixtureCascade(env,actor,sqlite.prepare("SELECT branch_id,pop_id FROM enterprise_staff_scopes WHERE staff_id=? ORDER BY branch_id,pop_id").all(actor.staffId));
const scopeSource = fs.readFileSync('app/lib/customer-branch-scope.server.ts', 'utf8');
vm.runInContext(scopeSource.replace('export const', 'const') + '\nglobalThis.STAFF_CUSTOMER_SCOPE_SQL=STAFF_CUSTOMER_SCOPE_SQL;', context);
context.getStaffSession = async () => {
  if (authOutage) throw new Error('Fixture private session-store outage');
  return principal;
};
// Load the real column projection as well as the route. Layout persistence and
// concurrent edits remain covered by test-staff-list-layout.
context.tableSettings=async()=>null;context.mergeTable=async(db,list,layout)=>layout;context.readListLayout=async()=>({revision:0,items:[]});
const listLayoutModule=await import('../app/lib/list-layout.ts');
context.columnNames=listLayoutModule.columnNames;
context.normalizeRosterLayout=listLayoutModule.normalizeRosterLayout;
context.VERIFIED_CUSTOMER_ONU_SQL=(await import('../app/lib/verified-customer-onu.server.ts')).VERIFIED_CUSTOMER_ONU_SQL;
const {directoryStatusFilters,directoryStatusOptions}=await import('../app/lib/billing-status.ts');
context.directoryStatusFilters=directoryStatusFilters;
const filterOptions=directoryStatusOptions([{value:" ACTIVE ",label:"Running"},{value:"on-hold",label:"On hold"},{value:"LEFT",label:"Left"}]);
assert.deepEqual(filterOptions.map(x=>x.value).sort(),["active","free","inactive","on-hold","pending","personal"]);
assert.equal(filterOptions.find(x=>x.value==="active").label,"Running");
assert.equal(filterOptions.find(x=>x.value==="pending").label,"Pending");
context.billingChoicesSql=(await import('../app/lib/configuration-options.ts')).billingChoicesSql;
context.hasPermission = (session, key) => session?.permissions.some(p => p === '*' || p === key);
context.manageLists='settings.list_layout.manage';
Object.assign(context,await import('../app/lib/ledger-network.ts'));
const extraReader=fs.readFileSync('app/lib/ledger-network.server.ts','utf8').replace(/^import .*;$/gm,'');
vm.runInContext(stripTypeScriptTypes(extraReader,{mode:'strip'}).replace('export async function fillLedgerNetwork','async function fillLedgerNetwork')+'\nglobalThis.fillLedgerNetwork=fillLedgerNetwork;',context);
const layoutSource=fs.readFileSync('app/lib/list-layout.server.ts','utf8');
const projectionSource=layoutSource.slice(layoutSource.indexOf('const actionRights'),layoutSource.indexOf('export async function saveList'));
vm.runInContext(stripTypeScriptTypes(projectionSource,{mode:'strip'}).replace('export async function listForStaff','async function listForStaff')+'\nglobalThis.listForStaff=listForStaff;',context);
const pendingReader=fs.readFileSync('app/lib/pending-collections.server.ts','utf8').replace(/^import .*;$/gm,'');
vm.runInContext(stripTypeScriptTypes(pendingReader,{mode:'strip'}).replace('export async function loadPendingCollections','async function loadPendingCollections')+'\nglobalThis.loadPendingCollections=loadPendingCollections;',context);
const historyCalls=[];
let historySamples=new Map();
context.loadClientConnectionHistory=async(db,ids,scope)=>{
  assert.equal(db,env.DB,'History uses the same authenticated tenant D1 binding as the scoped loader');
  historyCalls.push({ids:Array.from(ids),scope:{...scope}});
  return new Map(ids.map(id=>[id,historySamples.get(id)||{state:'unknown',lastConnectedAt:null,lastDisconnectedAt:null}]));
};
let networkReads=0,networkSamples=new Map();
context.loadClientNetworkObservations=async(db,ids)=>{networkReads++;return {observations:new Map(ids.map(id=>[id,networkSamples.get(id)||{live_pppoe_ip:null,ip_state:'waiting',download_bps:null,upload_bps:null,rate_sampled_at:null,rate_history:[]}]))};};
context.saleScope=async()=>null;
context.getSmsConfig = async () => { smsReads++; return { apiUrl: 'https://sms.example.invalid/' }; };
// The own-channel lookup is covered by test-email-tenant-brand.mjs; here only the bindings decide.
context.invoiceEmailReady = async env => Boolean(env.RESEND_API_KEY?.trim() && env.INVOICE_FROM_EMAIL?.trim());
Object.assign(context,await import('../app/lib/billing-discount.ts'));
context.staffIdentitySchema=(await import('../app/lib/customer-staff-identity-schema.server.ts')).staffIdentitySchema;
context.releaseFieldSql=(await import('../app/lib/customer-release-fields.ts')).releaseFieldSql;
const discountReader=fs.readFileSync('app/lib/permanent-discount.server.ts','utf8').replace(/^import .*;$/gm,'');
vm.runInContext(stripTypeScriptTypes(discountReader,{mode:'strip'}).replace(/export /g,'')+'\nglobalThis.fillDiscountIndicators=fillDiscountIndicators;',context);
const source = fs.readFileSync('app/routes/billing-list.tsx', 'utf8');
const loaderSource = source.slice(source.indexOf('const PAGE_SIZES'), source.indexOf('\nconst money='));
vm.runInContext(stripTypeScriptTypes(loaderSource, { mode: 'strip' }).replace('export async function', 'async function') + '\nglobalThis.loader=loader;', context);

const sqlite = new DatabaseSync(':memory:');
sqlite.exec(`
  CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code TEXT,username TEXT,name TEXT,phone TEXT,mobile_number TEXT,address TEXT,email TEXT,fiber_code TEXT,device_serial TEXT,status TEXT,billing_status TEXT,server_name TEXT,protocol_type TEXT,connection_type TEXT,client_type TEXT,client_profile TEXT,is_vip INTEGER,assigned_to INTEGER,expire_date TEXT,monthly_bill REAL,package_id INTEGER,box_id INTEGER,mikrotik_router_id INTEGER,archived_at TEXT,created_at TEXT);
  CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,speed_mbps INTEGER,is_active INTEGER,mikrotik_router_id INTEGER);
  CREATE TABLE config_options(id INTEGER PRIMARY KEY,name TEXT,parent_id INTEGER,category TEXT,status TEXT,code TEXT,description TEXT);
  CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
  CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
  CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  ${process.getBuiltinModule('fs').readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
  CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT,archived_at TEXT,billing_period TEXT,issue_date TEXT,due_date TEXT);
  CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT,payment_date TEXT);
  CREATE TABLE customer_connection_state(customer_id INTEGER PRIMARY KEY,connection_status TEXT,last_online_at TEXT,last_checked_at TEXT,offline_since TEXT,online_since TEXT,status_source TEXT);
  CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER);
  CREATE TABLE customer_bulk_audit(id INTEGER PRIMARY KEY,actor_name TEXT,action TEXT,summary TEXT,affected_count INTEGER,created_at TEXT,target_ids_json TEXT);
  INSERT INTO erp_mikrotik_routers VALUES(10,1,100,1),(11,1,101,1),(20,2,200,1),(30,1,100,0);
  INSERT INTO staff VALUES(1,'Admin',1),(100,'North POP reader',1),(101,'North branch reader',1),(110,'North POP employee',1),(111,'Other North POP employee',1),(200,'South employee',1),(900,'Unassigned employee',1);
  INSERT INTO staff_branch_scopes VALUES(100,1,100),(101,1,NULL),(110,1,100),(111,1,101),(200,2,200);
`);
const timestamp = new Date().toISOString();
const period = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit' }).format(new Date());
for (const label of ['Active','Inactive','Pending','Left','Free','Personal']) sqlite.prepare("INSERT INTO config_options(name,category,status,code) VALUES(?,'billing-status','active',?)").run(label,label.toLowerCase());
const ledger = new Map();
for (let id = 1; id <= 14; id++) {
  for(const [category,prefix] of [['protocol-type','protocol'],['connection-type','connection'],['client-type','type']]) sqlite.prepare("INSERT INTO config_options(id,name,category,status) VALUES(?,?,?,'active')").run(5000+id*10+['protocol','connection','type'].indexOf(prefix),prefix+'-'+id,category);
  const router = ({ 1: 10, 2: 20, 4: 11, 6: 10, 7: 10, 8: 30, 12: 10, 13: 0, 14: 10 })[id] ?? null;
  const packageRouter = [3, 10].includes(id) ? 10 : id === 13 ? 0 : null;
  sqlite.prepare('INSERT INTO packages VALUES(?,?,100,1,?)').run(id, `Package ${id}`, packageRouter);
  for (const [offset, category, parent] of [[1000, 'zone', null], [2000, 'sub-zone', 1000 + id], [3000, 'box', 2000 + id]]) {
    sqlite.prepare("INSERT INTO config_options(id,name,parent_id,category,status,code) VALUES(?,?,?,?,'active',NULL)").run(offset + id, `${category} ${id}`, parent, category);
  }
  sqlite.prepare(`INSERT INTO customers VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, `C${id}`, `client${id}`, `Client ${id}`, '01700000000', '01800000000', 'Fixture', `c${id}@example.invalid`, `F${id}`, `D${id}`,
    id === 14 ? 'expired' : 'active', 'active', `server-${id}`, `protocol-${id}`, `connection-${id}`, `type-${id}`, 'Home', 0, 110,
    `${period}-28`, 1000 + id, id, 3000 + id, router, id === 6 ? '2026-01-01' : null, timestamp
  );
  const invoiceStatus = id === 3 ? 'paid' : id === 9 ? 'partial' : id === 14 ? 'overdue' : 'unpaid';
  const received = id === 3 ? 1100 + id : 100 + id;
  const discount = id === 3 ? 0 : 10;
  sqlite.prepare('INSERT INTO invoices(id,customer_id,amount,status,archived_at,billing_period,issue_date) VALUES(?,?,?,?,NULL,?,?)').run(id, id, 1000 + id, invoiceStatus, period, `${period}-01`);
  sqlite.prepare("INSERT INTO payments VALUES(?,?,?,?,?,'completed',?)").run(id, id, id, received, discount, `${period}-02`);
  sqlite.prepare("INSERT INTO customer_connection_state VALUES(?,'online',?,?,NULL,?,'agent')").run(id, timestamp, timestamp, timestamp);
  ledger.set(id, { received, due: invoiceStatus === 'paid' ? 0 : 1000 + id - received - discount, generated: 1000 + id, monthly: id === 14 ? 0 : 1000 + id });
}
sqlite.exec(`
  INSERT INTO customer_network_devices VALUES(7,20,'active'),(9,10,'active'),(10,20,'active'),(11,10,'active'),(11,20,'active'),(12,20,'retired'),(13,10,'active');
  INSERT INTO packages VALUES(99,'Unused package',100,1,NULL);
  INSERT INTO config_options(id,name,parent_id,category,status,code) VALUES(999,'Unused zone',NULL,'zone','active',NULL);
`);
// Older debt must still count; pending payments and archived invoices must not.
sqlite.exec("ALTER TABLE customers ADD COLUMN customer_photo_key TEXT");
sqlite.exec("UPDATE customers SET customer_photo_key='customers/fixture/portrait-private' WHERE id=1; UPDATE customers SET customer_photo_key='invalid-portrait-private' WHERE id=3");
sqlite.prepare("INSERT INTO invoices(id,customer_id,amount,status,archived_at,billing_period,issue_date) VALUES(100,1,500,'unpaid',NULL,'2000-01','2000-01-01')").run();
sqlite.prepare("INSERT INTO payments VALUES(100,100,1,50,5,'completed','2000-01-02')").run();
sqlite.prepare("INSERT INTO payments VALUES(101,1,1,5000,0,'pending',?)").run(`${period}-02`);
sqlite.prepare("INSERT INTO invoices(id,customer_id,amount,status,archived_at,billing_period,issue_date) VALUES(101,1,9000,'unpaid','2026-01-01',?,?)").run(period, `${period}-01`);
// Legacy orphan transactions stay visible to admins only; never a scoped user.
sqlite.prepare("INSERT INTO payments VALUES(102,NULL,999,7000,0,'completed',?)").run(`${period}-02`);
ledger.get(1).due += 445;

const auditTargets = ['[1,3]', '[2]', '[1,2]', '[4]', '[5]', '[6]', '[7]', '[]', 'not json', '{"id":1}', '[null]', '["1"]', '[1,999]', '[1,9,12,13,14]', '[1.0]', 'null', '1'];
auditTargets.forEach((targets, index) => sqlite.prepare("INSERT INTO customer_bulk_audit VALUES(?,'Fixture actor','set-status',?,1,?,?)").run(index + 1, `Audit ${index + 1}`, timestamp, targets));

let reads = 0;
let failure = '';
const executed = [];
function statement(sql, args = []) {
  return {
    bind(...values) { return statement(sql, values); },
    async first() { return execute(sql, args, true); },
    async all() { return { results: execute(sql, args, false) }; },
  };
}
function execute(sql, args, first) {
  assert.match(sql.trim(), /^(SELECT|WITH)\b/, 'Billing loader must remain read-only');
  reads++; executed.push(sql);
  if (failure && sql.includes(failure)) throw new Error('Fixture scoped read failure');
  const query = sqlite.prepare(sql);
  return first ? query.get(...args) ?? null : query.all(...args);
}
const env = { DB: { prepare: statement } };
const call = (query = '') => context.loader({ context: { cloudflare: { env } }, request: new Request(`https://erp.example.invalid/billing/list${query}`) });
// billing.summary.view is granted wherever billing.view was (2027-01-01-staff-finance-scope.sql).
const keepAccess = permissions => permissions.includes('billing.view') ? [...permissions, 'billing.summary.view'] : permissions;
const actor = (id, permissions = ['billing.view'], role = 'manager') => ({ staffId: id, name: 'Fixture', email: 'fixture@example.invalid', role, permissions: keepAccess(permissions) });
const plain = value => JSON.parse(JSON.stringify(value));
const sortedIds = rows => Array.from(rows, row => row.id).sort((a, b) => a - b);
const expectedSummary = ids => ({
  paid_clients: ids.includes(3) ? 1 : 0,
  unpaid_clients: ids.filter(id => id !== 3).length,
  received: ids.reduce((sum, id) => sum + ledger.get(id).received, 0),
  advance: ids.includes(3) ? 100 : 0,
  due: ids.reduce((sum, id) => sum + ledger.get(id).due, 0),
  generated: ids.reduce((sum, id) => sum + ledger.get(id).generated, 0),
  monthly: ids.reduce((sum, id) => sum + ledger.get(id).monthly, 0),
});
sqlite.exec("ALTER TABLE payments ADD COLUMN advance_amount REAL NOT NULL DEFAULT 0; ALTER TABLE payments ADD COLUMN payment_method TEXT; ALTER TABLE payments ADD COLUMN approved_at TEXT; UPDATE payments SET amount=amount-100,advance_amount=100 WHERE id=3");
sqlite.exec("UPDATE payments SET payment_method=CASE WHEN id=3 THEN 'bkash' WHEN id=9 THEN 'nagad' WHEN id=12 THEN 'bank_transfer' ELSE 'cash' END,approved_at=CASE WHEN payment_status='completed' THEN payment_date ELSE NULL END; UPDATE payments SET payment_method='bkash' WHERE id=101");
const north = [1, 3, 9, 12, 13, 14];
for (const [staffId, ids, staffIds, auditIds] of [[100, north, [100, 110], [1, 14]], [101, [...north, 4].sort((a, b) => a - b), [100, 101, 110, 111], [1, 4, 14]], [200, [2], [200], [2]], [900, [], [], []]]) {
  principal = actor(staffId);
  const beforeHistory=historyCalls.length;
  const data = await call('?limit=all');
  assert.equal(historyCalls.length-beforeHistory,ids.length?1:0,'Only a nonempty already-scoped page requests connection history');
  if(ids.length){assert.deepEqual(historyCalls.at(-1).ids.slice().sort((a,b)=>a-b),ids);assert.deepEqual(historyCalls.at(-1).scope,{staffId,allBranches:false},'Wildcard capability never grants all-branch history scope');}
  assert.deepEqual(sortedIds(data.rows), ids, 'Row scope includes package/device fallbacks and rejects archived, inactive, unassigned and conflicting mappings');
  assert.equal(data.rows.find(row=>row.id===3)?.advance ?? 0,ids.includes(3)?100:0);
  assert.equal(data.total, ids.length, 'Pagination/count follows exactly the row scope');
  assert.deepEqual(plain(data.summary), expectedSummary(ids), 'Financial cards keep calculations within the same customer scope');
  assert.deepEqual(sortedIds(data.staff), staffIds, 'Assignment menu uses Branch/POP staff scope');
  assert.deepEqual(sortedIds(data.auditRows), auditIds, 'Audit summaries require every numeric target to remain in scope');
  for (const [key, offset] of [['zones', 1000], ['subs', 2000], ['boxes', 3000], ['packages', 0]]) {
    assert.deepEqual(sortedIds(data[key]), ids.map(id => id + offset), `${key} menu cannot reveal foreign or unused inventory`);
  }
  for (const [key, prefix] of [['servers', 'server'], ['protocols', 'protocol'], ['connections', 'connection'], ['clients', 'type']]) {
    assert.deepEqual(Array.from(data[key], row => row.value).sort(), ids.map(id => `${prefix}-${id}`).sort(), `${key} values must originate from authorized customers`);
  }
  assert.deepEqual(Array.from(data.billings,r=>r.value).sort(), ['active','free','inactive','left','pending','personal'], 'All six enabled tenant billing statuses including Pending are available');
  assert.equal(data.smsConfigured, false);
  assert.equal(data.canPay, false);
  assert.equal(data.canBulk, false);
  for (const row of data.rows) {
    assert.equal(row.due, ledger.get(row.id).due, 'Discount/payment due calculation unchanged');
    assert.equal(row.received, ledger.get(row.id).received + (row.id === 1 ? 50 : 0), 'Lifetime received calculation unchanged');
  }
}
assert.equal(smsReads, 0, 'Read-only billing staff cannot access notification credentials');
principal = actor(100, ['*']);
assert.deepEqual(sortedIds((await call()).rows), north, 'Wildcard permissions do not bypass Branch/POP restrictions');
principal = actor(100);
for (const query of ['?q=Client%202', '?server=server-2', '?zone=1002', '?sub_zone=2002', '?box=3002', '?package=2', '?customer_status=active&q=%27%20OR%201%3D1--']) {
  const data = await call(query);
  assert.equal(data.total, 0, 'Foreign filters and SQL-looking input cannot expand scope');
  assert.equal(data.rows.length, 0);
  assert.deepEqual(plain(data.summary), expectedSummary(north), 'Cards remain the scoped overall summary');
}
const paid = await call('?payment_status=paid&sort=username&dir=asc&page=999');
assert.deepEqual(sortedIds(paid.rows), [3]); assert.equal(paid.page, 1);
assert.deepEqual(sortedIds((await call('?payment_status=due')).rows), north.filter(id => id !== 3));
assert.deepEqual(sortedIds((await call('?payment_status=partial')).rows), [9]);
assert.deepEqual(sortedIds((await call('?connection_status=online')).rows), north);

// V4 period values follow invoice billing month, include only completed receipts,
// preserve older debt separately, and never expose pending entries as paid.
sqlite.exec("SAVEPOINT ledger_sort_sample");
try{
 const values=[1200,630,100,500,1500,20,900,75,700,1000,500,2200,10];
 for(const [i,fee] of values.entries())sqlite.prepare("INSERT INTO customers(id,name,client_code,phone,status,billing_status,assigned_to,package_id,box_id,mikrotik_router_id,monthly_bill,created_at) SELECT ?,?,?,phone,status,billing_status,assigned_to,package_id,box_id,mikrotik_router_id,?,created_at FROM customers WHERE id=1").run(15000+i,"Fixture Grid Sort "+i,"GRID-"+i,fee);
 for(const [i,fee] of values.entries())sqlite.prepare("INSERT INTO invoices(id,customer_id,amount,status,billing_period,issue_date) VALUES(?,?,?,'unpaid',?,?)").run(15000+i,15000+i,fee,period,period+"-01");
 for(const dir of ["asc","desc"]){const q="?q=Fixture%20Grid%20Sort&sort=monthly&dir="+dir+"&limit=10&page=";const a=await call(q+"1"),b=await call(q+"2");assert.equal(a.total,values.length);assert.deepEqual([...a.rows,...b.rows].map(c=>c.monthly_bill),[...values].sort((x,y)=>dir==="asc"?x-y:y-x),"Numeric monthly bill order spans pages, with repeated values");}
}finally{sqlite.exec("ROLLBACK TO ledger_sort_sample; RELEASE ledger_sort_sample")}
const periodView=await call();
assert.equal(periodView.limit,50,"Unconfigured Billing defaults to 50 server-paginated records");
context.tableSettings=async()=>({pageSize:100});
assert.equal((await call()).limit,100,"Preserve published page-size preference");
context.tableSettings=async()=>null;
for(const [sort,field] of [["monthly","monthly_bill"],["amount","period_amount"],["received","period_received"],["due","period_due"]]){
 for(const dir of ["asc","desc"]){
  const ranked=await call("?sort="+sort+"&dir="+dir+"&limit=10");
  const values=Array.from(ranked.rows,x=>x[field]);assert.deepEqual(values,[...values].sort((a,b)=>dir==="asc"?a-b:b-a));
  assert.deepEqual(sortedIds(ranked.rows),north,"Sorting must keep the same Branch/POP scope");
 }
}
assert.equal(periodView.periodSummary.total_bills,north.length);
assert.equal(periodView.periodSummary.paid_clients,1);
assert.equal(periodView.periodSummary.partial_clients,1);
assert.equal(periodView.periodSummary.due_clients,north.length-1);
assert.equal(periodView.rows.find(row=>row.id===1).due-periodView.rows.find(row=>row.id===1).period_due,445);
assert.equal(periodView.rows.find(row=>row.id===3).period_payment_status,'paid');
assert.equal(periodView.rows.find(row=>row.id===9).period_payment_status,'partial');
assert.equal(periodView.rows.find(row=>row.id===1).period_receipt_payment_id,undefined,'Receipt identifiers require payment view permission');
assert.deepEqual(sortedIds((await call('?payment_method=bkash')).rows),[3],'Pending bKash entry does not match the completed-method filter');
assert.deepEqual(sortedIds((await call('?payment_method=bank')).rows),[12],'Bank includes the supported bank_transfer ledger value');
const oldPeriod=await call('?period=2000-01&payment_status=due');
assert.deepEqual(sortedIds(oldPeriod.rows),[1]);assert.equal(oldPeriod.periodSummary.total_bills,1);assert.equal(oldPeriod.periodSummary.due,445);assert.equal(oldPeriod.periodSummary.collected,50);
const noBills=await call('?period=2099-12');assert.equal(noBills.periodSummary.total_bills,0);assert.equal(noBills.rows.length,0,'No billed customers in a month without invoices');
principal=actor(100,['billing.view','payments.view']);
const withReceipt=await call();assert.equal(withReceipt.rows.find(row=>row.id===3).period_receipt_payment_id,3);
assert.ok(periodView.rows.every(row=>!("pending_collection_count" in row)));
assert.equal(withReceipt.rows.find(row=>row.id===1).pending_collection_count,1);
assert.equal((await call('?period=2000-01')).rows.find(row=>row.id===1).pending_collection_count,0);
sqlite.exec("UPDATE payments SET payment_status='rejected' WHERE id=101");
assert.equal((await call()).rows.find(row=>row.id===1).pending_collection_count,0);
sqlite.exec("UPDATE payments SET payment_status='pending' WHERE id=101");
const originalDate=sqlite.prepare('SELECT payment_date FROM payments WHERE id=3').get().payment_date;
sqlite.prepare("UPDATE payments SET payment_date='2099-01-02' WHERE id=3").run();
assert.equal((await call()).periodSummary.collected,periodView.periodSummary.collected,'A payment received later remains attached to the selected invoice month');
sqlite.prepare('UPDATE payments SET payment_date=? WHERE id=3').run(originalDate);
const normalLayout=context.readListLayout;
context.readListLayout=async()=>({revision:1,items:[{id:'c14',place:'column',permission:'finance.secret',resourcePermission:''}]});
const hiddenDue=await call();assert.ok(hiddenDue.rows.every(row=>!('pending_collection_count' in row)));assert.ok(hiddenDue.rows.every(row=>!('period_due' in row)&&!('period_payment_status' in row)));assert.ok(!('due' in hiddenDue.periodSummary));
context.readListLayout=normalLayout;principal=actor(100);
const invalidBefore=reads;await assert.rejects(call('?period=2026-13'),error=>error.status===400);assert.equal(reads,invalidBefore);
sqlite.prepare("INSERT INTO invoices(id,customer_id,amount,status,archived_at,billing_period,issue_date) VALUES(777,3,500,'unpaid',NULL,?,?)").run(period,`${period}-05`);
const mixed=await call();
assert.equal(mixed.periodSummary.total_bills,north.length+1);assert.equal(mixed.periodSummary.billed_clients,north.length,'Invoice count and customer denominator are distinct');
assert.equal(mixed.rows.find(row=>row.id===3).period_payment_status,'partial','Paid and unpaid invoices in one month form a partially paid client');
assert.deepEqual(sortedIds((await call('?payment_status=partial')).rows),[3,9]);
assert.deepEqual(sortedIds((await call('?payment_status=unpaid')).rows),north.filter(id=>![3,9].includes(id)));
assert.deepEqual(sortedIds((await call('?payment_status=due')).rows),north,'Legacy Due retains every outstanding balance including partial clients');
assert.equal(mixed.periodSummary.paid_clients+mixed.periodSummary.unpaid_clients+mixed.periodSummary.partial_clients,mixed.periodSummary.billed_clients,'Visible status categories partition billed clients');
sqlite.exec('DELETE FROM invoices WHERE id=777');
// Existing zero-balance invoices are billed, even if their stored status has
// not yet changed to paid. Only an absent invoice may be called No invoice.
sqlite.exec(`INSERT INTO invoices(id,customer_id,amount,status,archived_at,billing_period,issue_date) VALUES(901,1,0,'unpaid',NULL,'2099-11','2099-11-01'),
 (902,3,500,'unpaid',NULL,'2099-11','2099-11-01'),(903,9,500,'unpaid',NULL,'2099-11','2099-11-01');
 INSERT INTO payments(id,invoice_id,customer_id,amount,discount_amount,payment_status,payment_date,advance_amount)
 VALUES(902,902,3,450,50,'completed','2099-11-02',0),(903,903,9,500,0,'pending','2099-11-02',0);`);
const edgeMonth=await call('?period=2099-11');
assert.equal(edgeMonth.periodSummary.total_clients,north.length);assert.equal(edgeMonth.periodSummary.total_bills,3);
assert.equal(edgeMonth.periodSummary.billed_clients,3);assert.equal(edgeMonth.periodSummary.no_invoice_clients,north.length-3);
assert.equal(edgeMonth.periodSummary.paid_clients,2);assert.equal(edgeMonth.periodSummary.unpaid_clients,1);
assert.equal(edgeMonth.rows.find(row=>row.id===1).period_payment_status,'paid','Existing zero-amount invoice is not missing');
assert.equal(edgeMonth.rows.find(row=>row.id===3).period_payment_status,'paid','Completed amount plus discount settles the invoice without inventing a receipt');
assert.equal(edgeMonth.rows.find(row=>row.id===9).period_payment_status,'unpaid','Pending amount does not settle the invoice');
assert.deepEqual(sortedIds((await call('?period=2099-11&payment_status=paid')).rows),[1,3]);
assert.deepEqual(sortedIds((await call('?period=2099-11&payment_status=billed')).rows),[1,3,9]);
assert.deepEqual(sortedIds((await call('?period=2099-11&payment_status=no-invoice')).rows),[],'No invoice is an informational summary, not a Billing List row');
assert.deepEqual(sortedIds(edgeMonth.rows),[1,3,9]);
assert.equal(edgeMonth.periodSummary.paid_clients+edgeMonth.periodSummary.unpaid_clients+edgeMonth.periodSummary.partial_clients+edgeMonth.periodSummary.no_invoice_clients,north.length);
sqlite.exec('DELETE FROM payments WHERE id IN (902,903); DELETE FROM invoices WHERE id IN (901,902,903);');
console.log('PASS V4 Billing month: invoice-period balances/receipts, real status counts, completed-method filters, later settlement, receipt authorization and column alias redaction.');

// Denied fields cannot reappear in legacy totals, month aliases, options, or
// filter/sort results. Exercise the real listForStaff row redaction too.
principal=actor(100);
const denyField=(id,key='permission')=>async()=>({revision:1,items:listLayoutModule.initialItems('billing').map(item=>item.id===id?{...item,[key]:'payments.view'}:item)});
{
 const nameId='c'+listLayoutModule.columnNames.billing.indexOf('Customer Name');
 principal=actor(100,['billing.view','customers.view']);
 const visible=await call('?limit=all');
 assert.deepEqual(sortedIds(visible.rows.filter(row=>Number(row.has_profile_photo)===1)),[1],'Only valid same-scope photo pointers project a flag');
 assert.ok(!JSON.stringify(visible.rows).includes('portrait-private'));
 for(const hide of [{permission:'fixture.denied'},{enabled:false}]){
  context.readListLayout=async()=>({revision:1,items:listLayoutModule.initialItems('billing').map(item=>item.id===nameId?{...item,...hide}:item)});
  const before=executed.length,hidden=await call('?limit=all');
  assert.ok(hidden.rows.every(r=>!r.has_profile_photo),'Hidden identity must not expose the photo flag');
  assert.ok(executed.slice(before).every(q=>!q.includes('customer_photo_key')),'Hidden identity must not look up the photo key');
 }
 context.readListLayout=normalLayout;principal=actor(100);
}

for(const [id,key,rowKeys,summaryKeys,monthKeys] of [
  ['c14','permission',['due','period_due','list_payment_status','period_payment_status'],['due','paid_clients','unpaid_clients'],['due','paid_clients','unpaid_clients','partial_clients','due_clients','no_invoice_clients']],
  ['c12','resourcePermission',['received','period_received','list_payment_status','period_payment_status'],['received','paid_clients','unpaid_clients'],['collected','paid_clients','unpaid_clients','partial_clients','due_clients','no_invoice_clients']],
  ['c11','permission',['monthly_bill','period_amount','period_invoice_count'],['generated','monthly'],[]],
  ['c15','resourcePermission',['advance'],['advance'],[]],
  ['c16','permission',['last_payment','period_last_payment','period_payment_method','period_receipt_payment_id'],[],[]],
]){
  context.readListLayout=denyField(id,key);
  const denied=await call();
  assert.ok(!denied.listView.items.some(item=>item.id===id),'Denied field is excluded from rendered layout');
  for(const field of rowKeys)assert.ok(denied.rows.every(row=>!(field in row)),id+' does not return row alias '+field);
  for(const field of summaryKeys)assert.ok(!(field in denied.summary),id+' does not return legacy summary '+field);
  for(const field of monthKeys)assert.ok(!(field in denied.periodSummary),id+' does not return month summary '+field);
  if(id==='c14'||id==='c12'){
    const readsBefore=reads;
    await assert.rejects(call('?payment_status=due'),error=>error.status===403);
    assert.equal(reads,readsBefore,'Denied payment status cannot be inferred through filters');
  }
  if(id==='c14')await assert.rejects(call('?sort=due'),error=>error.status===403,'Denied due amounts cannot be ranked');
  if(id==='c16')await assert.rejects(call('?payment_method=cash'),error=>error.status===403);
}
context.readListLayout=denyField('c17');
const serverReads=executed.length,hiddenServer=await call();
assert.deepEqual(Array.from(hiddenServer.servers),[]);
assert.equal(hiddenServer.canFilterServer,false);
assert.ok(hiddenServer.rows.every(row=>!('server_name' in row)));
assert.ok(executed.slice(serverReads).every(sql=>!sql.includes('SELECT DISTINCT c.server_name')),'Denied Server options are not fetched');
await assert.rejects(call('?server=server-1'),error=>error.status===403);
context.readListLayout=denyField('c18','resourcePermission');
const beforeHiddenHistory=historyCalls.length;
const hiddenConnection=await call();
assert.equal(historyCalls.length,beforeHiddenHistory,'Denied M.Status never requests lifetime history');
assert.equal(hiddenConnection.canFilterConnection,false);
for(const field of ['connection_status','observed_connection_status','last_checked_at','last_online_at','online_since','offline_since','connection_history','status_source','live_traffic'])assert.ok(hiddenConnection.rows.every(row=>!(field in row)),'Denied M.Status does not return '+field);
for(const state of ['online','offline','unknown'])await assert.rejects(call('?connection_status='+state),error=>error.status===403);
context.readListLayout=normalLayout;
const restored=await call();
assert.deepEqual(plain(restored.summary),expectedSummary(north),'Allowed financial totals are unchanged');
assert.equal(restored.servers.length,north.length);assert.equal(restored.canFilterServer,true);assert.equal(restored.canFilterConnection,true);
console.log('PASS Billing field permissions: real row projection, financial aliases and legacy summaries, server options, and blind filter/sort rejection.');

// History is only an enrichment of the already authorized row IDs and remains
// tied to the same actor, tenant D1 binding and source column as observed status.
const neverHistory={state:'never',lastConnectedAt:null,lastDisconnectedAt:null};
const verifiedSessionStart=new Date(Date.now()-11_050_000).toISOString();
const connectedHistory={state:'connected',lastConnectedAt:'2026-01-01T01:00:00Z',lastDisconnectedAt:'2026-01-01T02:00:00Z',currentSessionStartedAt:verifiedSessionStart};
historySamples=new Map([[1,neverHistory],[3,connectedHistory],[2,{state:'connected',lastConnectedAt:'foreign-customer-proof',lastDisconnectedAt:null}]]);
const withHistory=await call('?limit=all');
assert.deepEqual(plain(withHistory.rows.find(row=>row.id===1).connection_history),neverHistory);
assert.deepEqual(plain(withHistory.rows.find(row=>row.id===3).connection_history),connectedHistory);
assert.equal(withHistory.rows.find(row=>row.id===3).online_since,verifiedSessionStart,'Status-only permission receives the verified current start from the scoped helper');
assert.equal(withHistory.rows.find(row=>row.id===1).online_since,null,'A missing current-session start never falls back to first-observed cache time');
assert.deepEqual(historyCalls.at(-1).ids.slice().sort((a,b)=>a-b),north);
assert.deepEqual(historyCalls.at(-1).scope,{staffId:100,allBranches:false});
assert.doesNotMatch(JSON.stringify(withHistory.rows),/foreign-customer-proof/,'A foreign history record cannot enter a scoped roster');
for(const key of ['permission','resourcePermission']){
 context.readListLayout=denyField('c18',key);
 const before=historyCalls.length,denied=await call();
 assert.equal(historyCalls.length,before,'Denied '+key+' prevents the history read');
 assert.ok(denied.rows.every(row=>!('connection_history' in row)),'Denied source field never serializes connection history');
}
context.readListLayout=normalLayout;historySamples=new Map();
console.log('PASS Billing history projection: same tenant binding, scoped page IDs/actor, positive or empty evidence and source permission redaction.');


// The existing scoped observation batch is the sole Remote IP source. Neither a
// stale sample nor a saved allocation may masquerade as the current remote IP.
principal=actor(100,['billing.view','customers.view','network.nms.view']);
networkSamples=new Map([[1,{live_pppoe_ip:'192.0.2.1',ip_state:'live',allocated_ip:'198.51.100.1',download_bps:123,upload_bps:45,rate_sampled_at:timestamp,rate_history:[]}],
 [3,{live_pppoe_ip:'192.0.2.3',ip_state:'stale',allocated_ip:'198.51.100.3'}],
 [9,{live_pppoe_ip:null,ip_state:'waiting',allocated_ip:'198.51.100.9'}]]);
const liveIpData=await call();
assert.equal(liveIpData.rows.find(row=>row.id===1).live_traffic.live_pppoe_ip,'192.0.2.1');
assert.equal(liveIpData.rows.find(row=>row.id===3).live_traffic.live_pppoe_ip,null);
assert.equal(liveIpData.rows.find(row=>row.id===9).live_traffic.live_pppoe_ip,null);
assert.ok(!JSON.stringify(liveIpData.rows).includes('198.51.100.'),'Allocated IP never enters the response');
for(const field of ['c17','c18']){
 context.readListLayout=denyField(field);const beforeNetworkReads=networkReads;
 const deniedIp=await call();assert.equal(networkReads,beforeNetworkReads,'Denied '+field+' does not load network samples');
 assert.ok(deniedIp.rows.every(row=>!('live_traffic' in row)));
}
context.readListLayout=denyField('c8');
const packageDenied=await call();
assert.deepEqual(Object.keys(packageDenied.rows.find(row=>row.id===1).live_traffic).sort(),['ip_state','live_pppoe_ip'],'Package permission does not expose hidden traffic fields or suppress permitted Remote IP');
context.readListLayout=normalLayout;networkSamples=new Map();principal=actor(100);
console.log('PASS Billing Remote IP projection: existing scoped batch, fresh live address only, no allocations, source-field permissions and traffic redaction.');

const originalConnection=sqlite.prepare('SELECT connection_status,last_checked_at FROM customer_connection_state WHERE customer_id=1').get();
for(const [status,lastChecked,expected] of [
  ['online',new Date(Date.now()-60_000).toISOString(),'online'],
  ['offline',new Date(Date.now()-60_000).toISOString(),'offline'],
  ['online',new Date(Date.now()-360_000).toISOString(),'unknown'],
  ['online',new Date(Date.now()+86_400_000).toISOString(),'unknown'],
  ['offline','invalid-timestamp','unknown'],
  ['online',null,'unknown'],
  ['invalid',new Date(Date.now()-60_000).toISOString(),'unknown'],
]){
  sqlite.prepare('UPDATE customer_connection_state SET connection_status=?,last_checked_at=? WHERE customer_id=1').run(status,lastChecked);
  const snapshot=await call();assert.equal(snapshot.rows.find(row=>row.id===1).connection_status,expected);
  for(const state of ['online','offline'])assert.equal(snapshot.periodSummary[state+'_clients'],(await call('?connection_status='+state)).total,'Scoped observation count matches filtered directory');
  for(const filter of ['online','offline','unknown'])assert.equal((await call('?connection_status='+filter)).rows.some(row=>row.id===1),filter===expected,'Rendered state and '+filter+' filter agree for '+String(lastChecked));
}
sqlite.prepare('UPDATE customer_connection_state SET connection_status=?,last_checked_at=? WHERE customer_id=1').run(originalConnection.connection_status,originalConnection.last_checked_at);
console.log('PASS Billing observation window: valid fresh Online/Offline only; stale, future, missing, and invalid observations match Unknown filters.');

// Search only verified NMS identities visible through the original network fields.
// Optional schema absence removes the NMS match, never the ordinary scoped search.
const networkLayout=()=>({revision:0,items:listLayoutModule.initialItems('billing')});
context.readListLayout=async()=>networkLayout();
principal=actor(100,['billing.view','customers.view','network.nms.view']);
const absentNms=await call('?q=Client+1');assert.ok(sortedIds(absentNms.rows).includes(1));assert.equal(absentNms.networkSearchAvailable,false);
assert.equal((await call('?q=SearchOnlyNorthOLT')).total,0);
sqlite.exec(`
  CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name TEXT,branch_id INTEGER,pop_id INTEGER,status TEXT);
  CREATE TABLE nms_olt_onus(id INTEGER PRIMARY KEY,olt_device_id INTEGER,pon_port_key TEXT,onu_key TEXT,serial_number TEXT,learned_mac TEXT);
  CREATE TABLE nms_onu_pppoe_mappings(onu_id INTEGER PRIMARY KEY,customer_id INTEGER,pppoe_username TEXT,confidence TEXT,caller_id_mac TEXT);
  CREATE TABLE network_device_router_links(device_id INTEGER,router_id INTEGER,removed_at TEXT);
  CREATE TABLE network_ingest_device_map(device_id INTEGER,router_id INTEGER);
  CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);
  INSERT INTO network_devices VALUES(10,'SearchOnlyNorthOLT',1,100,'active'),(20,'SearchOnlyForeignOLT',2,200,'active');
  INSERT INTO nms_olt_onus VALUES(101,10,'PON-1','ONU-ONE','ONT-SEARCH-ONE','AA:BB:CC:00:00:01'),(103,10,'PON-1','ONU-THREE','ONT-SEARCH-THREE','AA:BB:CC:00:00:03'),(102,20,'PON-2','ONU-FOREIGN','ONT-SEARCH-FOREIGN','AA:BB:CC:00:00:02');
  INSERT INTO nms_onu_pppoe_mappings VALUES(101,1,'client1','manual',NULL),(103,3,'client3','auto_mac','aa-bb-cc-00-00-03'),(102,2,'client2','manual',NULL);
  INSERT INTO network_device_router_links VALUES(10,10,NULL);
`);
sqlite.exec("ALTER TABLE nms_olt_onus ADD COLUMN rx_power_dbm REAL;ALTER TABLE nms_olt_onus ADD COLUMN tx_power_dbm REAL;ALTER TABLE nms_olt_onus ADD COLUMN last_seen_at TEXT;");
sqlite.exec("UPDATE nms_olt_onus SET rx_power_dbm=-19.25,tx_power_dbm=2.15,last_seen_at=datetime('now')");
principal=actor(100,["billing.view","customers.view","network.nms.view","network.olt.view"]);
let opticalList=await call("?ledger_info=opticalRx");assert.ok(opticalList.ledgerNetwork.includes("opticalRx"));assert.deepEqual({...opticalList.rows.find(r=>r.id===1).ledgerNetworkValues},{opticalRx:-19.25});assert.ok(!opticalList.rows.some(r=>r.id===2));
opticalList=await call("?ledger_info=pon,olt,opticalTx");assert.deepEqual({...opticalList.rows.find(r=>r.id===1).ledgerNetworkValues},{olt:"SearchOnlyNorthOLT",pon:"PON-1",opticalTx:2.15});
sqlite.exec("UPDATE nms_olt_onus SET last_seen_at=datetime('now','-6 minutes') WHERE id=101");
assert.equal((await call("?ledger_info=opticalTx")).rows.find(r=>r.id===1).ledgerNetworkValues,undefined);
principal=actor(100,["billing.view","customers.view","network.nms.view"]);const noLaser=await call("?ledger_info=opticalTx,olt");assert.ok(!noLaser.ledgerNetwork.includes("opticalTx")&&noLaser.rows.every(r=>!r.ledgerNetworkValues));
console.log("PASS selected RX/TX, PON and OLT values only; stale, unauthorized and foreign-scope observations excluded");
for(const [term,ids] of [['SearchOnlyNorthOLT',[1,3]],['ONU-ONE',[1]],['ONT-SEARCH-THREE',[3]],['AA-BB-CC-00-00-01',[1]],['aabbcc000003',[3]],['SearchOnlyForeignOLT',[]],['ONU-FOREIGN',[]]])assert.deepEqual(sortedIds((await call('?q='+encodeURIComponent(term))).rows),ids,'Verified network lookup '+term);
for(const permissions of [['billing.view'],['billing.view','network.nms.view']]){
  principal=actor(100,permissions);const before=executed.length;
  assert.equal((await call('?q=ONT-SEARCH-ONE')).total,0);
  assert.ok(executed.slice(before).every(sql=>!sql.includes('nms_onu_pppoe_mappings')),'No metadata probe or match without both customer and network permission');
}
principal=actor(100,['billing.view','customers.view','network.nms.view']);
sqlite.exec("UPDATE nms_onu_pppoe_mappings SET pppoe_username='stale-identity' WHERE onu_id=101");assert.equal((await call('?q=ONT-SEARCH-ONE')).total,0);sqlite.exec("UPDATE nms_onu_pppoe_mappings SET pppoe_username='client1' WHERE onu_id=101");
sqlite.exec("UPDATE nms_olt_onus SET olt_device_id=20 WHERE id=101");assert.equal((await call('?q=ONT-SEARCH-ONE')).total,0);sqlite.exec("UPDATE nms_olt_onus SET olt_device_id=10 WHERE id=101");
sqlite.exec("INSERT INTO nms_onu_pppoe_mappings VALUES(104,1,'client1','manual',NULL)");assert.equal((await call('?q=ONT-SEARCH-ONE')).total,0,'Multiple eligible mappings fail closed');sqlite.exec('DELETE FROM nms_onu_pppoe_mappings WHERE onu_id=104');
sqlite.exec("UPDATE network_device_router_links SET removed_at='2026-01-01'");assert.equal((await call('?q=ONT-SEARCH-THREE')).total,0,'Automatic MAC mapping needs an active router/OLT link');assert.deepEqual(sortedIds((await call('?q=ONT-SEARCH-ONE')).rows),[1],'Explicit manual mapping retains its approved behavior');sqlite.exec('UPDATE network_device_router_links SET removed_at=NULL');
sqlite.exec("INSERT INTO nms_olt_onus(id,olt_device_id,pon_port_key,onu_key,serial_number,learned_mac) VALUES(105,20,'PON-2','DUPLICATE','OTHER-SERIAL','AA:BB:CC:00:00:03')");assert.equal((await call('?q=ONT-SEARCH-THREE')).total,0,'Ambiguous automatic MAC identity is not searched');sqlite.exec('DELETE FROM nms_olt_onus WHERE id=105');
context.readListLayout=async()=>{const layout=networkLayout();layout.items.find(item=>item.id==='c17').permission='network.secret';return layout;};assert.equal((await call('?q=ONT-SEARCH-ONE')).total,0,'Source column permission also gates blind searches');
context.readListLayout=async()=>{const layout=networkLayout();layout.items.find(item=>item.id==='c18').enabled=false;return layout;};const hiddenPresence=await call();assert.equal(hiddenPresence.canFilterConnection,false);assert.ok(!('online_clients' in hiddenPresence.periodSummary)&&!('offline_clients' in hiddenPresence.periodSummary));await assert.rejects(call('?connection_status=online'),e=>e.status===403);assert.equal((await call('?q=ONT-SEARCH-ONE')).total,0,'Disabled network field cannot introduce a secondary search');
context.readListLayout=async()=>networkLayout();sqlite.exec('ALTER TABLE nms_olt_onus RENAME COLUMN serial_number TO unavailable_serial');assert.equal((await call('?q=ONT-SEARCH-ONE')).total,0,'Older optional schema falls back to ordinary search');sqlite.exec('ALTER TABLE nms_olt_onus RENAME COLUMN unavailable_serial TO serial_number');
context.readListLayout=normalLayout;principal=actor(100);
console.log('PASS Billing NMS search: scoped verified customer/router/OLT/MAC identities, mapping ambiguity, permission/field gates, and absent or older schema fallback.');



const allUnarchived = [...ledger.keys()].filter(id => id !== 6);
for (const role of ['admin', 'super_admin']) {
  principal = actor(1, ['*'], role);
  const data = await call('?limit=all');
  assert.deepEqual(sortedIds(data.rows), allUnarchived, 'Admin preserves visibility of unmapped or conflicting legacy customers');
  assert.deepEqual(historyCalls.at(-1).scope,{staffId:1,allBranches:true},'Only an admin role grants all-branch history reads');
  assert.deepEqual(historyCalls.at(-1).ids.slice().sort((a,b)=>a-b),allUnarchived);
  assert.equal(data.summary.received, [...ledger.values()].reduce((sum, row) => sum + row.received, 0) + 7000, 'Admin historical financial summary preserves archived/orphan records');
  assert.equal(data.auditRows.length, auditTargets.length, 'Admin keeps legacy audit history visible without changing it');
  assert.equal(data.packages.length, 15); assert.equal(data.zones.length, 15); assert.equal(data.staff.length, 7);
  const pageTwo = await call('?limit=10&page=2');
  assert.equal(pageTwo.rows.length, 3); assert.equal(pageTwo.total, 13); assert.equal(pageTwo.pages, 2);
}
// Render the real route with its real scoped loader data. Searching must submit
// this list's GET form and retain active filters, without carrying an old page.
principal=actor(100);
const params=new URLSearchParams({q:'Client 1',limit:'25',server:'server-1',payment_status:'due',sort:'username',dir:'desc',page:'3'});
let pageData=await call('?'+params);
const require=createRequire(import.meta.url),pageExports={};
const durationLibrary=await import('../app/lib/connection-duration.ts');
const displayFormat=await import('../app/lib/display-format.ts');
const durationComponents={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/components/connection-duration.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{
  exports:durationComponents,Date,
  require(name){
    if(name==='react'||name==='react/jsx-runtime')return require(name);
    if(name.endsWith('/connection-duration'))return durationLibrary;
    throw Error('Unexpected duration rendering dependency: '+name);
  },
});
const connectionComponents={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/components/customer-connection-control.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{
  exports:connectionComponents,require(name){
    if(name==='react'||name==='react/jsx-runtime')return require(name);
    if(name.endsWith('/use-ui-language'))return {useUiLanguage:()=>({t:value=>value})};
    if(name==='./connection-duration')return durationComponents;
    if(name.endsWith('.css'))return {};
    throw Error('Unexpected connection rendering dependency: '+name);
  },
});
let renderActualGroups=false;
const brandComponents={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/components/BrandIcon.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{
  exports:brandComponents,
  require(name){
    if(name==='react'||name==='react/jsx-runtime'||name==='react-dom')return require(name);
    if(name.endsWith('/use-ui-language'))return {useUiLanguage:()=>({t:value=>value,language:'en'})};
    if(name.endsWith('.css'))return {};
    throw Error('Unexpected brand renderer dependency: '+name);
  },
});
const networkComponents={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/components/ClientNetworkDetails.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{
  exports:networkComponents,URL,Date,
  require(name){
    if(name==='react'||name==='react/jsx-runtime'||name==='react-dom')return require(name);
    if(name==='./ListColumns')return {restoreDisclosureFocus:()=>{}};
    if(name.endsWith('/use-ui-language'))return {useUiLanguage:()=>({t:value=>value,language:'en'})};
    throw Error('Unexpected network renderer dependency: '+name);
  },
});
let configuring = false;
const listComponents={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/components/ListColumns.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{
  exports:listComponents,console,
  require(name){
    if(name==='react'||name==='react/jsx-runtime'||name==='react-dom')return require(name);
    if(name.endsWith('/StudioWorkspace'))return {useLocalSettingsControls:()=>configuring};
    if(name==='react-router')return {Link:({to,children,...props})=>React.createElement('a',{...props,href:to},children)};
    if(name.endsWith('/list-layout'))return listLayoutModule;
    if(name.endsWith('/use-ui-language'))return {useUiLanguage:()=>({t:value=>value,language:'en'})};
    if(name.endsWith('/ClientNetworkDetails'))return networkComponents;
    if(name.endsWith('/BrandIcon'))return brandComponents;
    if(name.endsWith('/CustomerBillsPanel'))return {CustomerBillsPanel:()=>null};
    if(name.endsWith('/CustomerBillingSettings'))return {CustomerBillingSettings:({triggerProps,children,label,expiry})=>React.createElement('button',{...triggerProps,type:'button','aria-haspopup':'dialog'},children||label||expiry)};
    if(name.endsWith('/customer-updates'))return {subscribeCustomerUpdates:()=>()=>{}};
    if(name.endsWith('/staff-auto-sync'))return {AutoSyncContext:React.createContext(null)};
    if(name.endsWith('/StaffLedgerCells'))return {StaffLedgerCells:()=>null,StaffLedgerProvider:({children})=>children,RosterPhoto:({name,className})=>React.createElement("span",{className},name)};
    if(name.endsWith('/StaffSummaryCards'))return {StaffSummaryCards:({children})=>children};
    if(name.endsWith('/StaffListTools'))return {StaffListTools:()=>null};
    if(name.endsWith('/ReferenceDesign'))return {ReferenceIcon:()=>null};
    if(name.endsWith('/ConfiguredBillingStatus'))return {ConfiguredBillingStatus:()=>null};
    if(name.endsWith('/BillingStatusAction'))return {};
    if(name.endsWith('/BillReceiveButton')||name.endsWith('.css'))return {};
    throw Error('Unexpected action renderer dependency: '+name);
  },
});
const appearanceTokens=await import("../app/lib/erp-appearance.ts");
const billingReferenceComponents={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/components/BillingReferenceListFrame.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{
 exports:billingReferenceComponents,
 require(name){if(name.endsWith('/erp-appearance'))return appearanceTokens;if(name==='react'||name==='react/jsx-runtime')return require(name);if(name==='react-router')return {Link:({to,children,...props})=>React.createElement('a',{...props,href:to},children)};throw Error('Unexpected Billing frame dependency: '+name);}
});
assert.ok(renderToStaticMarkup(React.createElement(billingReferenceComponents.BillingReferenceAddClient,{allowed:true,label:'Add Client'})).includes('href="/customers/new"'),'Authorized customer creation link retains the genuine customer route');
assert.equal(renderToStaticMarkup(React.createElement(billingReferenceComponents.BillingReferenceAddClient,{allowed:false,label:'Add Client'})),'','Unauthorized staff never sees Add Client action');
vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{
  exports:pageExports,URLSearchParams,Date,Intl,console,
  require(name){
    if(name==='react'||name==='react/jsx-runtime')return require(name);
    if(name.endsWith('/StudioWorkspace'))return {useLocalSettingsControls:()=>configuring};
    if(name==='react-router')return {useLoaderData:()=>pageData,useSearchParams:()=>[params],useRevalidator:()=>({state:'idle'}),useNavigation:()=>({state:'idle'}),Form:props=>React.createElement('form',props),Link:({to,children,...props})=>React.createElement('a',{...props,href:to},children)};
    if(name.endsWith('use-ui-language'))return {useUiLanguage:()=>({t:value=>value})};
    if(name.endsWith('/list-layout'))return {bulkActions:{},columnNames:{billing:[]}};
    if(name.endsWith('/ListColumns'))return {...listComponents,ListColumns:props=>renderActualGroups?React.createElement(listComponents.ListColumns,props):null,ListCells:({children})=>children,GroupedListCells:props=>renderActualGroups?React.createElement(listComponents.GroupedListCells,props):props.children};
    if(name.endsWith('/connection-duration'))return durationComponents;
    if(name.endsWith('/ClientNetworkDetails'))return {...networkComponents,ClientNetworkDetails:({mode})=>React.createElement('button',{'data-network-mode':mode},mode),ClientTrafficSparkline:()=>null};
    if(name.endsWith('/BrandIcon'))return brandComponents;
    if(name.endsWith('/CustomerBillingSettings'))return {CustomerBillingSettings:({triggerProps,children,label,expiry})=>React.createElement('button',{...triggerProps,type:'button','aria-haspopup':'dialog'},children||label||expiry)};
    if(name.endsWith('/StaffLedgerCells'))return {StaffLedgerCells:()=>null,StaffLedgerProvider:({children})=>children,RosterPhoto:({name,className})=>React.createElement("span",{className},name)};
    if(name.endsWith('/StaffSummaryCards'))return {StaffSummaryCards:({children})=>children};
    if(name.endsWith('/StaffListTools'))return {StaffListTools:()=>null};
    if(name.endsWith('/use-staff-list-refresh'))return {useStaffListRefresh:()=>{}};
    if(name.endsWith('/ReferenceDesign'))return {ReferenceIcon:()=>null};
    if(name.endsWith('/ConfiguredBillingStatus'))return {ConfiguredBillingStatus:()=>null};
    if(name.endsWith('/BillingStatusAction'))return {BillingStatusAction:()=>null};
    if(name.endsWith('/customer-connection-control'))return {...connectionComponents,CustomerConnectionControl:props=>React.createElement('span',{'data-observed-control':props.observedStatus||'unknown','data-control-presentation':props.presentation},React.createElement(connectionComponents.CustomerConnectionControl,props)),CustomerConnectionBulkControl:()=>null};
    if(name.endsWith('/billing-status'))return {directoryStatusFilters,directoryStatusOptions};
    if(name.endsWith('/display-format'))return displayFormat;
    if(name.startsWith('../lib/')||name.endsWith('.css'))return {};
    if(name.endsWith('/BillingReferenceListFrame'))return billingReferenceComponents;
    if(name.endsWith('/UnifiedSearchBar'))return require('./unified-search-fixture.cjs');
    throw Error('Unexpected billing view dependency: '+name);
  },
  fetch:()=>{throw Error('Rendering/search GET must not call a mutation API');},
});
const pageHtml=renderToStaticMarkup(React.createElement(pageExports.default));
const searchForms=Array.from(pageHtml.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g),match=>match[0]).filter(form=>/type="search"/.test(form));
assert.equal(searchForms.length,1);
const searchForm=searchForms[0];
assert.match(searchForm,/<form[^>]*method="get"/);assert.match(searchForm,/<form[^>]*action="\/billing\/list"/);
assert.equal((searchForm.match(/name="q"/g)||[]).length,1);
assert.equal((searchForm.match(/<button[^>]*type="submit"/g)||[]).length,1,'Billing search has exactly one native local submit');
const submitted=new URLSearchParams();
for(const [input] of searchForm.matchAll(/<input\b[^>]*>/g)) {
  const name=input.match(/\bname="([^"]*)"/)?.[1],value=input.match(/\bvalue="([^"]*)"/)?.[1]??'';
  if(name)submitted.append(name,value);
}
for(const key of ['q','limit','server','payment_status','sort','dir'])assert.equal(submitted.get(key),params.get(key),'Search preserves '+key);
assert.equal(submitted.has('page'),false,'A new search starts from the first page');
submitted.set('q','client1');
const searched=await call('?'+submitted);
assert.deepEqual(sortedIds(searched.rows),[1]);assert.equal(searched.page,1);assert.equal(searched.limit,25);
console.log('PASS actual Billing List GET search: one local submit, query/filter/page-size retention, page reset, scoped loader round trip.');

// Render the actual header and shared action/disclosure components. V4 groups
// controls for saved layouts too, without dropping commands, grants or styles.
const beforeHeaderData=pageData;
const headerView={revision:0,canManage:true,items:listLayoutModule.initialItems('billing')};
const renderHeader=(view=headerView,generate=true)=>{
  pageData={...beforeHeaderData,listView:view,canSell:generate,canGenerate:generate};
  return renderToStaticMarkup(React.createElement(pageExports.default)).match(/<header class="bl-topbar[\s\S]*?<\/header>/)[0];
};
const operationalHeader = renderHeader();
assert.doesNotMatch(operationalHeader, /data-menu-key="billing-(?:action-)?settings"/,
  'Operational billing hides the two list configuration links');
configuring = true;
const defaultHeader=renderHeader();
assert.equal((defaultHeader.match(/class="list-menu roster-page-more"/g)||[]).length,1,'One default overflow menu');
assert.equal((defaultHeader.match(/data-menu-key="billing-refresh"/g)||[]).length,1,'Refresh remains one real action');
assert.equal((defaultHeader.match(/data-menu-key="billing-excel"/g)||[]).length,1);
assert.equal((defaultHeader.match(/data-menu-key="billing-csv"/g)||[]).length,1);
assert.match(defaultHeader,/data-menu-key="billing-generate-bill"/);
assert.match(defaultHeader,/data-menu-key="billing-new-sale"[^>]+href="\/inventory\/pos\?new=sale"/);
assert.doesNotMatch(defaultHeader,/Create Invoice/);
assert.doesNotMatch(defaultHeader,/data-menu-key="billing-import"/,'Unsupported invoice import is absent');
const exportMenu=defaultHeader.match(/<details class="list-menu roster-page-export"[\s\S]*?<\/details>/)[0];
assert.match(exportMenu,/data-menu-key="billing-excel"/);assert.match(exportMenu,/data-menu-key="billing-csv"/);
assert.doesNotMatch(exportMenu,/billing-refresh|billing-settings/);
const moreMenu=defaultHeader.match(/<details class="list-menu roster-page-more"[\s\S]*?<\/details>/)[0];
assert.ok(!moreMenu.includes('data-menu-key="billing-refresh"'),'Default Refresh is visible beside the month without a duplicate');
for(const key of ['billing-print','billing-grace-settings','billing-settings','billing-action-settings'])assert.ok(moreMenu.includes('data-menu-key="'+key+'"'),key+' remains available inside overflow');
assert.doesNotMatch(defaultHeader,/data-menu-key="billing-customize"|>Tools<\/summary>/,'No separate legacy Tools or customization gear in default header');
const restrictedHeader=renderHeader({...headerView,canManage:false,items:headerView.items.filter(item=>!['excel','csv','refresh','grace-settings'].includes(item.id))},false);
assert.doesNotMatch(restrictedHeader,/billing-export|billing-excel|billing-csv|billing-refresh|billing-grace-settings|billing-settings|billing-action-settings|billing-generate-bill|billing-new-sale|billing-import/,'Denied actions and configuration links are not recreated');
const savedHeader=renderHeader({...headerView,revision:7,items:headerView.items.map(item=>item.id==='refresh'?{...item,label:'Saved refresh',text:'#123456',background:'#fedcba'}:item)});
assert.equal((savedHeader.match(/class="list-menu roster-page-more"/g)||[]).length,1,'Saved layouts use the same single V4 overflow');
assert.equal((savedHeader.match(/class="list-menu roster-page-export"/g)||[]).length,1,'Saved layouts use the same actual export choices');
assert.match(savedHeader,/data-menu-key="billing-refresh"[^>]*color:#123456;background:#fedcba[^>]*>Saved refresh<\/button>/);
assert.doesNotMatch(savedHeader,/data-menu-key="billing-customize"|>Tools<\/summary>/,'A saved revision cannot bring back the legacy Tools/gear arrangement');
assert.match(savedHeader,/data-menu-key="billing-settings"/,'Customization remains reachable inside overflow');
configuring = false;
pageData=beforeHeaderData;
console.log('PASS actual Billing header: primary actions, real export formats, one overflow for fresh and saved layouts, retained permissions/commands/labels/colors.');

pageData={...noBills,listView:headerView,rows:noBills.rows.filter(row=>row.id===1)};
const noInvoiceHtml=renderToStaticMarkup(React.createElement(pageExports.default));
assert.match(noInvoiceHtml,/All <b>0<\/b>/);
assert.match(noInvoiceHtml,/data-menu-key="billing-billed-month"[^>]*>Billed this month <b>0<\/b>/);
assert.match(noInvoiceHtml,/data-menu-key="billing-no-invoice"[^>]*>No Invoice <b>6<\/b>/);
assert.doesNotMatch(noInvoiceHtml,/data-client-id=/,"No rows when there are no bills");
pageData={...periodView,listView:headerView,rows:periodView.rows.filter(row=>row.id===1).map(row=>({...row,period_payment_status:"no-invoice",period_invoice_count:0}))};
const billedHtml=renderToStaticMarkup(React.createElement(pageExports.default));
assert.match(billedHtml,/<small class="bl-package-charge" data-list-col="c11" title="Monthly package charge" aria-label="Monthly package charge: ৳ 1,001">Package: ৳ 1,001<\/small>/,'Configured charge stays distinct and accessible without repeating a long label in every row');
pageData={...pageData,listView:{...headerView,items:headerView.items.filter(item=>item.id!=='c11')}};
assert.doesNotMatch(renderToStaticMarkup(React.createElement(pageExports.default)),/<small class="bl-package-charge"/,'A denied Monthly Bill field cannot reappear under the payment group');
pageData={...pageData,canFilterPayment:false};
assert.doesNotMatch(renderToStaticMarkup(React.createElement(pageExports.default)),/data-menu-key="billing-(?:billed-month|no-invoice)"/,'Invoice status counts retain their payment-field gate');
pageData=beforeHeaderData;
console.log('PASS Billing invoice coverage labels: all customers versus billed/missing invoices, explicit selected month and separately permission-guarded package charge.');

// Presence is an observed network state, separate from the account's active
// billing setting. Stale/future samples and denied source fields fail closed.
const originalPageData=pageData;
const presenceFields=[{id:'c17',place:'column',label:'Server'},{id:'c18',place:'column',label:'M.Status / Last Seen'}];
const presenceHtml=(row={},items=presenceFields,allowed=true)=>{
  pageData={...originalPageData,canNetworkDetails:allowed,listView:{...originalPageData.listView,items},rows:[{...originalPageData.rows[0],connection_status:'online',online_since:null,last_checked_at:new Date().toISOString(),billing_status:'active',expire_date:'2099-01-01',live_traffic:{live_pppoe_ip:'192.0.2.1',ip_state:'live'},...row}]};
  return renderToStaticMarkup(React.createElement(pageExports.default));
};
const onlineHtml=presenceHtml();
assert.doesNotMatch(onlineHtml,/<span class="roster-presence-dot/);
// BEGIN owner-freeze: billing-online-control-test
assert.match(onlineHtml,/<span class="connection-actual-status connection-status-badge connection-status-line" data-connection-status="online"[^>]*><span aria-hidden="true">●<\/span><span>Online<\/span><\/span>/);
assert.equal((onlineHtml.match(/data-connection-status="online"/g)||[]).length,1,'Actual Online appears once below the shared control');
assert.match(onlineHtml,/data-control-presentation="list"/,'The Billing row opts into the same clean pill as Client List');
// END owner-freeze: billing-online-control-test
const knownOnlineHtml=presenceHtml({online_since:verifiedSessionStart,offline_since:new Date(Date.now()-3_600_000).toISOString(),connection_history:connectedHistory});
assert.match(knownOnlineHtml,/data-connection-status="online"[^>]*aria-label="Online uptime: 00\.03\.04\.\d{2} \(DD\.HH\.MM\.SS\)"[^>]*><span aria-hidden="true">●<\/span><span>00\.03\.04\.\d{2}<\/span>/,'The known current-session start renders an online clock, not the old disconnect or historical login');
assert.equal((knownOnlineHtml.match(/data-connection-status="online"/g)||[]).length,1,'Known online uptime also has one display');
assert.match(presenceHtml({online_since:null,connection_history:connectedHistory}),/data-connection-status="online"[^>]*><span aria-hidden="true">●<\/span><span>Online<\/span>/,'Historical connections never replace a missing current-session start');
assert.match(onlineHtml,/data-observed-control="online"/);assert.doesNotMatch(onlineHtml,/data-observed-duration=|bl-control-duration/);
assert.equal((onlineHtml.match(/data-network-mode="optical"/g)||[]).length,1,'Optical detail trigger is rendered once');
assert.match(onlineHtml,/<div data-list-col="c17"><div data-list-col="c18"><div class="bl-live-rates">/,'Traffic under Package retains both original source-field visibility hooks');
assert.match(onlineHtml,/<span class="bl-expiry is-future">2099-01-01/);
assert.match(onlineHtml,/<span class="bl-pppoe">PPP: <span class="client-remote-username" data-remote-columns="c17 c18"><span class="client-remote-fallback">client1<\/span><span data-list-col="c17"><span data-list-col="c18"><a class="client-remote-ip-link" data-menu-key="client-remote-ip" data-ip-state="live" href="http:\/\/192\.0\.2\.1\/" target="_blank" rel="noopener noreferrer"[^>]*>client1<\/a>/,'PPPoE username opens the fresh Remote IP with both original source visibility hooks');
assert.doesNotMatch(onlineHtml,/class="bl-remote-ip"|>192\.0\.2\.1</,'No separate IP field or raw IP label remains');
assert.match(onlineHtml,/<\/span><button[^>]*aria-label="Copy PPPoE username"/,'Copy stays a separate action outside the remote IP anchor');
const staleIpHtml=presenceHtml({live_traffic:{live_pppoe_ip:'192.0.2.199',ip_state:'stale',allocated_ip:'198.51.100.199'}});
assert.doesNotMatch(staleIpHtml,/192\.0\.2\.199|198\.51\.100\.199|data-menu-key="client-remote-ip"/,'Stale and allocated addresses never replace a live remote IP');
assert.match(staleIpHtml,/data-ip-state="stale"[^>]*>client1<\/span>/,'Unavailable Remote IP retains the plain PPPoE username');
const endedAt=new Date(Date.now()-3600000).toISOString();
const offlineHtml=presenceHtml({connection_status:'offline',expire_date:'2000-01-01',offline_since:endedAt,connection_history:{state:'connected',lastConnectedAt:new Date(Date.now()-7200000).toISOString(),lastDisconnectedAt:endedAt}});
assert.doesNotMatch(offlineHtml,/<span class="roster-presence-dot/);
// BEGIN owner-freeze: billing-offline-badge-test
assert.match(offlineHtml,/<span class="connection-actual-status connection-status-badge connection-status-line" data-connection-status="offline"[^>]*><span aria-hidden="true">●<\/span><span>00\.01\.00\.\d{2}<\/span><\/span>/);
assert.equal((offlineHtml.match(/data-connection-status="offline"/g)||[]).length,1,'Known offline duration appears once below the shared control');
// END owner-freeze: billing-offline-badge-test
assert.match(offlineHtml,/data-observed-control="offline"/);assert.doesNotMatch(offlineHtml,/data-observed-duration=|bl-control-duration/);
assert.match(offlineHtml,/<span class="bl-expiry is-expired">2000-01-01 · Expired/);
for(const last_checked_at of ['',new Date(Date.now()-360_000).toISOString(),new Date(Date.now()+60_000).toISOString()]){
  const unknownHtml=presenceHtml({last_checked_at});
// BEGIN owner-freeze: billing-unknown-badge-test
  assert.match(unknownHtml,/<span class="connection-actual-status connection-status-badge connection-status-line" data-connection-status="unknown"[^>]*><span aria-hidden="true">○<\/span><span>Unknown<\/span><\/span>/);
  assert.equal((unknownHtml.match(/data-connection-status="unknown"/g)||[]).length,1);
// END owner-freeze: billing-unknown-badge-test
  assert.doesNotMatch(unknownHtml,/<span class="roster-presence-dot online"/);
  assert.match(unknownHtml,/data-observed-control="unknown"/);assert.doesNotMatch(unknownHtml,/data-observed-duration=|bl-control-duration/);
}
const neverHtml=presenceHtml({connection_status:'offline',offline_since:endedAt,connection_history:neverHistory});
assert.match(neverHtml,/data-connection-status="never"[^>]*><span aria-hidden="true">○<\/span><span>Never<\/span>/);
assert.equal((neverHtml.match(/data-connection-status="never"/g)||[]).length,1);
assert.doesNotMatch(neverHtml,/Offline duration:|data-observed-duration=/,'A default offline timestamp cannot create a timer without connection proof');
const redactedPresenceHtml=presenceHtml({},presenceFields.filter(field=>field.id!=='c18'));
// BEGIN owner-freeze: billing-observed-privacy-test
assert.doesNotMatch(redactedPresenceHtml,/<(?:span|small) class="(?:roster-presence-dot|connection-actual-status connection-status-badge)/,'Denied M.Status prevents duplicated state disclosure');
// END owner-freeze: billing-observed-privacy-test
assert.doesNotMatch(redactedPresenceHtml,/data-network-mode=/,'Denied M.Status also prevents moved network triggers');
assert.doesNotMatch(redactedPresenceHtml,/data-menu-key="client-remote-ip"/,'Denied M.Status suppresses the duplicate Remote IP presentation');
assert.match(redactedPresenceHtml,/<span class="bl-pppoe">PPP: client1<\/span>/,'Denied network fields preserve the permitted plain PPPoE username');
assert.doesNotMatch(presenceHtml({},presenceFields.filter(field=>field.id!=='c17')),/data-network-mode=/,'Denied Server prevents moved network triggers');
assert.doesNotMatch(presenceHtml({},presenceFields.filter(field=>field.id!=='c17')),/data-menu-key="client-remote-ip"/,'Denied Server also suppresses Remote IP');
assert.doesNotMatch(presenceHtml({},presenceFields,false),/data-network-mode=/,'NMS permission remains required for optical and traffic details');
assert.doesNotMatch(presenceHtml({},presenceFields,false),/data-menu-key="client-remote-ip"/,'NMS permission remains required for Remote IP');
const brandedHtml=presenceHtml({mobile_number:'01712345678',period_payment_method:'bkash',period_last_payment:'2026-11-01'});
assert.match(brandedHtml,/<a class="bl-whatsapp"[^>]*href="https:\/\/wa\.me\/8801712345678"[^>]*aria-label="Open WhatsApp"><svg[^>]*data-brand="whatsapp"/,'Real WhatsApp logo remains on the existing normalized contact link');
assert.match(brandedHtml,/data-payment-method="bkash"><svg[^>]*data-brand="bkash"/,'Recorded bKash method renders the shared logo badge');
assert.doesNotMatch(presenceHtml({period_payment_method:null}),/data-payment-method=/,'Missing payment methods never acquire a fabricated brand');
pageData=originalPageData;
console.log('PASS Billing presence/expiry rendering: fresh observed state, stale/future unknown, denied-field guards, single optical trigger, and semantic expiry pills.');

// Render the actual shared grouping against the real scoped loader's rows.
// A passing flat-cell mock must not hide a missing/reordered roster column.
const savedRenderingActor=principal,savedRenderingLayout=context.readListLayout;
context.readListLayout=async()=>listLayoutModule.normalizeRosterLayout('billing',{revision:7,items:listLayoutModule.initialItems('billing')});
principal=actor(1,['*'],'admin');pageData=await call('?limit=100');renderActualGroups=true;
const groupedHtml=renderToStaticMarkup(React.createElement(pageExports.default));
const rosterHtml=groupedHtml.match(/<table id="billing-list-table"[\s\S]*?<\/table>/)[0];
const rosterHead=rosterHtml.match(/<thead>[\s\S]*?<\/thead>/)[0];
assert.equal((rosterHead.match(/<th\b/g)||[]).length,16,'Authorized Billing roster includes the existing groups and seven projected invoice fields');
assert.deepEqual([...rosterHead.matchAll(/data-roster-group="([^"]+)"/g)].map(match=>match[1]),['identity','contact','package','payment','network','control','status','actions']);
assert.ok(rosterHead.includes('Package')&&rosterHead.includes('Invoice Month')&&rosterHead.includes('Paid Amount'));
const groupedRows=rosterHtml.match(/<tbody>([\s\S]*?)<\/tbody>/)[1].match(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)||[];
assert.equal(groupedRows.length,pageData.rows.length);
for(const row of groupedRows){
 assert.equal((row.match(/<td\b/g)||[]).length,16,'Each authorized row has its grouped fields and the same projected invoice fields as the header');
 const controlCell=row.match(/<td\b[^>]*data-roster-group="control"[\s\S]*?<\/td>/)?.[0];
 const statusCell=row.match(/<td\b[^>]*data-roster-group="status"[\s\S]*?<\/td>/)?.[0];
 assert.ok(controlCell,'The single observation belongs to the control column');
 assert.equal((controlCell.match(/data-connection-status=/g)||[]).length,1);
 assert.equal((row.match(/data-connection-status=/g)||[]).length,1,'One status/timer for the whole Billing row');
 assert.doesNotMatch(statusCell||'',/connection-status-line|Last Seen|Offline duration/,'Payment action has no duplicate observed status');
 assert.doesNotMatch(row,/data-control-details=|bl-control-duration/,'No separate duration disclosure duplicates the under-pill status');
 assert.deepEqual([...row.matchAll(/data-roster-action="([^"]+)"/g)].map(match=>match[1]),['profile','extend-date','message','package-scheduler','status-scheduler','history','laser','edit']);
}
renderActualGroups=false;pageData=originalPageData;principal=savedRenderingActor;context.readListLayout=savedRenderingLayout;
console.log('PASS actual Billing grouping: invoice fields and original controls, real loader rows, exact shared Action menu, and one under-pill observation without duplicate markup.');

// Both current Left classifications are excluded from the ordinary roster for
// every role, without deleting any invoice or payment history.
principal=actor(1,['*'],'admin');
const beforeLeft=await call('?limit=100');
const previousInvoices=sqlite.prepare('SELECT COUNT(*) n FROM invoices').get().n;
const previousPayments=sqlite.prepare('SELECT COUNT(*) n FROM payments').get().n;
try {
  sqlite.exec("UPDATE customers SET status='left' WHERE id=1; UPDATE customers SET billing_status='left' WHERE id=3");
  for(const who of [actor(1,['*'],'admin'),actor(100)]){
    principal=who;
    const list=await call('?limit=100');
    assert.ok(!list.rows.some(row=>[1,3].includes(row.id)));
    assert.equal((await call('?q=C1&limit=100')).rows.some(row=>row.id===1),false);
    assert.equal((await call('?billing_status=left')).rows.length,0);
    if(who.role==='admin')assert.equal(Number(list.periodSummary.total_clients),Number(beforeLeft.periodSummary.total_clients)-2);
  }
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM invoices').get().n,previousInvoices);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM payments').get().n,previousPayments);
} finally { sqlite.exec("UPDATE customers SET status='active' WHERE id=1; UPDATE customers SET billing_status='active' WHERE id=3"); }
console.log('PASS ordinary Billing excludes both Left classifications, without changing financial records');

// Cover legacy URLs, inconsistent account flags, debt and actual period cards.
{
 const scopedIds=[1,3,9,12,13,14],saved=sqlite.prepare("SELECT id,status,billing_status,client_type FROM customers WHERE id IN (1,2,3,9,12,13,14)").all();
 const set=sqlite.prepare("UPDATE customers SET billing_status=? WHERE id=?");
 const values=["pending","active","free","personal","inactive","left"];
 try{
  principal=actor(100);
  scopedIds.forEach((id,i)=>set.run(values[i],id));
  for(const value of values){
   set.run(value,2);
   const expected=value==="active"?[3]:[];
   for(const key of ["billing_status","status","client_view","customer_status"]) {
    const view=await call("?"+key+"="+value+"&limit=all");
    assert.deepEqual(sortedIds(view.rows),expected,key+" applies eligibility before "+value);
    assert.equal(view.total,expected.length);
    assert.equal(view.periodSummary.total_clients,1);
   }
  }
  set.run(" EXPIRED ",1);set.run("Due",9);set.run(" ACTIVE ",3);
  assert.deepEqual(sortedIds((await call("?limit=all")).rows),[1,3,9]);
  assert.deepEqual(sortedIds((await call("?billing_status=expired")).rows),[1]);
  assert.deepEqual(sortedIds((await call("?billing_status=due")).rows),[9]);
  assert.deepEqual(sortedIds((await call("?payment_status=due")).rows),[1,9]);
  for(const who of [actor(100),actor(1,['*'],'admin')]){
   principal=who;
   for(const value of [...values.filter(v=>v!=="active"),"unclassified","",null]){
    set.run(value,1);
    const view=await call("?q=client1&limit=all");
    assert.ok(!view.rows.some(row=>row.id===1));
   }
   set.run("active",1);
   for(const key of ["status","client_type"]){
    const change=sqlite.prepare("UPDATE customers SET "+key+"=? WHERE id=1");
    for(const value of key==="status"?["inactive","pending","free","left"]:["free","personal"]){
     change.run(" "+value.toUpperCase()+" ");
     assert.ok(!(await call("?limit=all")).rows.some(row=>row.id===1));
    }
    change.run(saved.find(row=>row.id===1)[key]);
   }
  }
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM invoices').get().n,previousInvoices);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM payments').get().n,previousPayments);
 }finally{for(const row of saved)sqlite.prepare("UPDATE customers SET status=?,billing_status=?,client_type=? WHERE id=?").run(row.status,row.billing_status,row.client_type,row.id);}
}
console.log("PASS Billing membership, old bookmarks, payment filters, inactive accounts, cards and unchanged payment history");

const before = reads;
principal = null; await assert.rejects(call(), error => error.status === 401); assert.equal(reads, before);
principal = actor(100, []); await assert.rejects(call(), error => error.status === 403); assert.equal(reads, before, 'Reject unauthorized callers before any database access');
// A second authentication lookup may fail after the Worker gate succeeded.
// Treat infrastructure failure as retryable 503; do not redirect to login.
principal = actor(100);
authOutage = true;
await assert.rejects(call(), error => error.status === 503);
assert.equal(reads, before, 'Transient auth outage must not run billing/customer reads');
authOutage = false;
// The adjacent Client List loader uses the same fail-closed status contract.
const clientSource = fs.readFileSync('app/routes/customers._index.tsx', 'utf8');
assert.ok(clientSource.includes('getStaffSession(env, request, false, {throwOnError:true})'));
assert.ok(clientSource.includes('Session verification temporarily unavailable'));
principal = actor(100); failure = 'visible_billing_customers';
const failedBefore = executed.length;
await assert.rejects(call(), /Fixture scoped read failure/);
const failureReads = executed.slice(failedBefore);
assert.equal(failureReads.shift(), "SELECT count(*) AS n FROM pragma_table_info('invoices') WHERE name IN ('base_amount','discount_amount','net_amount','vat_amount','vat_rate','net_tariff_verified','permanent_discount_pending')", 'Only the exact pre-migration metadata check may precede scoped reads');
assert.ok(failureReads.length > 0 && failureReads.every(sql => sql.includes('visible_billing_customers')), 'Scope failures must never retry an unscoped fallback');
sqlite.close();
console.log('PASS billing-list loader: Branch/POP rows, pagination, financial cards, options, wildcard role boundaries, all-target audit scope and fail-closed reads; admin totals preserved.');
