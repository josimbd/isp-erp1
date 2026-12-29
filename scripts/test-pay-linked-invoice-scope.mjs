// Regression guard for PR #470: a Pay-linked customer must see their own
// outstanding invoices even when the general collection list is truncated.
// Static wiring and fixture SQLite only; this never touches production data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import vm from "node:vm";
import { stripTypeScriptTypes,createRequire } from "node:module";
const {fixtureCascade}=createRequire(import.meta.url)("./fixtures/cascade-route-fixture.cjs");
const s = readFileSync("app/routes/daily-collection.tsx", "utf8");
assert.match(s, /const initialCustomerId=Number\(url\.searchParams\.get\("customer_id"\)\)/);
assert.match(s, /Number\.isSafeInteger\(initialCustomerId\)&&initialCustomerId>0/);
assert.match(s, /if\(initialCustomer\)\s*\{/);
assert.match(s, /WHERE i\.customer_id=\? AND i\.archived_at IS NULL AND c\.archived_at IS NULL/);
assert.match(s, /const scopeArgs=adminScope\?\[\]:\[session\.staffId\]/);
assert.match(s, /COALESCE\(i\.billing_period,substr\(i\.issue_date,1,7\)\)=\?[^]*?\$\{adminScope\?"":" AND "\+staffCustomerScopeSql\}[^]*?\.bind\(initialCustomerId,\.\.\.\(entryPeriod\?\[entryPeriod\]:\[\]\),\.\.\.scopeArgs\)\.all\(\)/, "Bind customer first, the optional invoice month second, and the authenticated staff scope last");
assert.ok(s.includes("invoices:customerInvoices"), "Linked customer receives only the customer-specific invoice query");
assert.match(s, /<QuickCollectDialog key=/);
assert.match(s, /data-collection-row-receive=""/);
assert.doesNotMatch(s, /<BillReceiveButton|className="receive-form"|navigate\("\/billing\/collections\?customer_id=/);
console.log("Pay-linked customer invoice scope checks passed");

const db=new DatabaseSync(":memory:");
db.exec(`
 CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code,name,phone,username,monthly_bill,expire_date,billing_status,present_address,address,box_id,package_id,archived_at);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,name);
 CREATE TABLE config_options(id INTEGER PRIMARY KEY,name,parent_id);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,invoice_number,customer_id,amount,status,package_id,billing_period,archived_at,due_date,issue_date TEXT DEFAULT (datetime('now')));
 CREATE TABLE payments(id INTEGER PRIMARY KEY, invoice_id, amount, discount_amount, payment_status);
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name,is_active);
 INSERT INTO staff VALUES(1,'Cashier',1);
 INSERT INTO customers(id,name,client_code) VALUES(1,'First account','ONE'),(2,'Second account','TWO'),(3,'Third account','THREE');
 INSERT INTO customers(id,name,client_code,archived_at) VALUES(4,'Archived account','FOUR','2026-01-01');
 WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<501)
 INSERT INTO invoices(id,invoice_number,customer_id,amount,status,due_date,issue_date) SELECT i,'OTHER-'||i,1,20,'unpaid','2020-01-01','2020-01-01' FROM n;
 INSERT INTO invoices(id,invoice_number,customer_id,amount,status,due_date,issue_date) VALUES(502,'ONLY-SECOND',2,100,'partial','2026-01-01','2025-12-15');
 INSERT INTO payments VALUES(1,502,40,5,'completed'),(2,502,5,0,'pending');
`);
function statement(sql,bindings=[]){
 const query=db.prepare(sql);
 return {bind:(...args)=>statement(sql,args),first:async()=>query.get(...bindings),all:async()=>({results:query.all(...bindings)})};
}

const staff={role:"admin",staffId:1,name:"Cashier", permissions:["payments.view"]};
const scopeSource=readFileSync("app/lib/customer-branch-scope.server.ts","utf8").replace("export const ","const ");
const routeSlice=s.match(/^const PAGE_SIZES = [^]*?^export async function loader\([^\n]+\{\r?\n[^]*?^}\r?$/m)?.[0];
assert.ok(routeSlice,"Extract the actual Daily Collection loader without its TSX view");
const directorySource=readFileSync("app/lib/payment-staff.server.ts","utf8").replaceAll("export ","");
const code=stripTypeScriptTypes(scopeSource+"\n"+directorySource+"\n"+routeSlice.replace("export async function loader","async function loader"));
const loader=vm.runInNewContext(code+"\nloader;",{Request,Response,URL,Intl,Date,console,vatSchemaReady:(await import("../app/lib/billing-discount.ts")).vatSchemaReady,
  cascade:(env,actor)=>fixtureCascade(env,actor,actor.role==="admin"?[]:db.prepare("SELECT branch_id,pop_id FROM enterprise_staff_scopes WHERE staff_id=?").all(actor.staffId)),getStaffSession:async()=>staff,hasPermission:(session,permission)=>session.permissions.includes(permission)});
const ledger=query=>loader({request:new Request('https://erp.test/billing/collections?'+query),context:{cloudflare:{env:{DB:{prepare:statement}}}}});

// Run real scoped SQL against a historical paid invoice, a newer paid
// invoice, and an out-of-POP customer in the same invoice month.
db.exec(`
 ALTER TABLE customers ADD COLUMN mikrotik_router_id;
 ALTER TABLE packages ADD COLUMN mikrotik_router_id;
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active,branch_id,pop_id);
 CREATE TABLE customer_network_devices(customer_id,router_id,status);
 CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
  ${process.getBuiltinModule('fs').readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
 INSERT INTO erp_mikrotik_routers VALUES(11,1,50,51),(12,1,50,52);
 INSERT INTO staff_branch_scopes VALUES(1,50,51);
 UPDATE customers SET mikrotik_router_id=CASE id WHEN 2 THEN 11 ELSE 12 END;
 INSERT INTO invoices(id,invoice_number,customer_id,amount,status,billing_period,due_date,issue_date) VALUES
  (503,'HISTORICAL-PAID',2,100,'paid',NULL,'2025-11-01','2025-10-22'),
  (504,'LATEST-PAID',2,100,'paid','2026-01','2026-01-31','2026-01-22'),
  (505,'OUTSIDE-POP',1,100,'paid','2025-10','2025-10-31','2025-10-22'),
  (506,'ARCHIVED-INVOICE',2,100,'paid','2025-10','2025-10-31','2025-10-22');
 UPDATE invoices SET archived_at='2025-10-31' WHERE id=506;
`);
const invoiceIds=result=>Array.from(result.invoices,invoice=>invoice.id);
for(const role of ['admin','staff']){
 staff.role=role;
 assert.deepEqual(invoiceIds(await ledger('customer_id=2&billing_period=2025-10')),[503],role+' historical month with issue-date fallback');
 const selected=await ledger('customer_id=2&billing_period=2026-01&collection_request=3');
 assert.deepEqual(invoiceIds(selected),[504],role+' explicit invoice month');
 assert.equal(selected.entry_period,'2026-01');
 assert.equal(selected.entry_request,'3');
 assert.equal((await ledger('customer_id=2&billing_period=2026-01&collection_request=invalid')).entry_request,null);
 assert.deepEqual(invoiceIds(await ledger('customer_id=2')),[502,504],role+' no month returns outstanding and latest paid');
 assert.deepEqual(invoiceIds(await ledger('customer_id=2&billing_period=2025-09')),[],role+' no fallback to another month');
 await assert.rejects(ledger('customer_id=2&billing_period=2025-13'),error=>error.status===400);
}
assert.equal(staff.role,'staff');
await assert.rejects(ledger('customer_id=1&billing_period=2025-10'),error=>error.status===404,'Same branch, different POP fails closed');
staff.role='admin';
assert.deepEqual(invoiceIds(await ledger('customer_id=1&billing_period=2025-10')),[505],'Admin may access explicitly selected customer across POPs');
staff.permissions=[];
await assert.rejects(ledger('customer_id=2&billing_period=2025-10'),error=>error.status===403,'Payment view permission enforced before scoped lookup');
db.close();
console.log("PASS exact historical/monthless invoice scope on fixture SQLite for admin and staff, denies wrong POP and missing permission");
