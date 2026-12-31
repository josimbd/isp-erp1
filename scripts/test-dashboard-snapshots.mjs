import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {buildSync,transformSync} from "esbuild";
const require=createRequire(import.meta.url);
const {outputFiles}=buildSync({stdin:{contents:'export * from "./app/lib/dashboard-snapshots.server.ts";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"cjs",packages:"external"});
const mod={exports:{}};
new Function("module","exports","require",outputFiles[0].text)(mod,mod.exports,require);
const {readCustomerStatusSnapshot:status,readBillingPeriodSnapshot:billing}=mod.exports;
const sql=new DatabaseSync(":memory:");
sql.exec(`
 CREATE TABLE staff(id INTEGER PRIMARY KEY);
 CREATE TABLE pops(id INTEGER PRIMARY KEY);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 ${readFileSync("migrations/2026-12-02-direct-pop-scopes.sql","utf8")}
 CREATE TABLE customers(id INTEGER PRIMARY KEY,status TEXT,billing_status TEXT,protocol_type TEXT,is_vip INTEGER,expire_date TEXT,created_at TEXT,archived_at TEXT,package_id INTEGER,mikrotik_router_id INTEGER);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
 CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT,billing_period TEXT,issue_date TEXT,created_at TEXT,archived_at TEXT);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,customer_id INTEGER,invoice_id INTEGER,amount REAL,advance_amount REAL,discount_amount REAL,payment_status TEXT);
 CREATE TABLE payment_settlements(payment_id INTEGER,invoice_id INTEGER,customer_id INTEGER,verified_at TEXT,verification_source TEXT);
 CREATE TABLE erp_audit_logs(entity_type TEXT,entity_id TEXT,module TEXT,actor_staff_id INTEGER,action TEXT);
 INSERT INTO staff VALUES(1),(2),(3),(4),(5);
 INSERT INTO pops VALUES(11),(12),(21),(41);
 INSERT INTO staff_branch_scopes VALUES(1,1,11),(2,2,NULL);
 INSERT INTO staff_direct_pop_scopes(staff_id,pop_id) VALUES(4,41);
 INSERT INTO reseller_wallet_installation VALUES(1,'fixture-installation');
 INSERT INTO erp_mikrotik_routers VALUES(1,1,11,1),(2,1,12,1),(3,2,21,1),(4,NULL,41,1),(5,3,NULL,1);
 INSERT INTO mikrotik_managed_routers VALUES(1,'fixture-installation'),(5,'foreign-installation');
 INSERT INTO customers VALUES
 (1,'active','active','pppoe',0,'2026-12-10','2026-11-30 18:00:00',NULL,NULL,1),
 (2,'active','free','pppoe',0,'2026-01-01','2026-12-01 00:00:00',NULL,NULL,1),
 (3,'inactive','pending','pppoe',0,'2026-01-01','2026-12-02',NULL,NULL,1),
 (4,'blocked','active','pppoe',0,'2026-01-01','2025-01-01',NULL,NULL,1),
 (5,'inactive','active','pppoe',0,'2026-01-01',NULL,NULL,NULL,1),
 (6,'left','active','pppoe',0,'2026-01-01','2025-02-01',NULL,NULL,1),
 (7,'active','personal','pppoe',0,'2026-01-01','2025-01-01',NULL,NULL,1),
 (8,'active','active','pppoe',1,'2026-01-01','2026-12-03',NULL,NULL,1),
 (9,'active','active','pppoe',0,'2026-02-30','invalid',NULL,NULL,1),
 (10,'active','active','hotspot',0,'2026-01-01','2025-01-01',NULL,NULL,1),
 (11,'active','active','pppoe',0,'2026-12-30','2026-12-31',NULL,NULL,1),
 (12,'active','active','unknown',0,'2026-01-01','2025-01-01',NULL,NULL,1),
 (13,'active','active','pppoe',0,'2026-01-01','2026-12-03',NULL,NULL,2),
 (14,'active','active','pppoe',0,'2026-01-01','2026-12-03',NULL,NULL,3),
 (15,'active','active','pppoe',0,'2026-01-01','2026-12-03',NULL,NULL,4),
 (16,'active','active','pppoe',0,'2026-01-01','2026-12-03',NULL,NULL,5),
 (17,'active','active','pppoe',0,'2026-01-01','2026-12-03',NULL,NULL,1),
 (18,'active','active','pppoe',0,'2026-01-01','2026-12-03','archived',NULL,1),
 (19,'active','active','pppoe',0,'2026-01-01','2026-12-03',NULL,NULL,NULL);
 INSERT INTO customer_network_devices VALUES(17,3,'active');
 INSERT INTO invoices VALUES
 (1,1,100,'partial','2026-12','2026-12-01','2026-12-01',NULL),
 (2,2,50,'paid','2026-12','2026-12-01','2026-12-01',NULL),
 (3,1,100,'paid','2026-12','2026-12-01','2026-12-01',NULL),
 (4,1,40,'paid','2026-11','2026-11-01','2026-11-01',NULL),
 (5,1,100,'paid','2026-10','2026-10-01','2026-10-01',NULL),
 (6,1,100.001,'unpaid','2026-09','2026-09-01','2026-09-01',NULL),
 (7,14,600,'unpaid','2026-12','2026-12-01','2026-12-01',NULL),
 (8,16,700,'unpaid','2026-12','2026-12-01','2026-12-01',NULL),
 (9,1,999,'cancelled','2026-12','2026-12-01','2026-12-01',NULL),
 (10,1,999,'unpaid','2026-12','2026-12-01','2026-12-01','archived'),
 (11,3,10,'unpaid','','2026-12-01','2026-12-01',NULL);
 INSERT INTO payments VALUES
 (1,1,1,60,40,10,'completed'),
 (2,2,2,50,0,0,'completed'),
 (3,1,3,100,0,0,'completed'),
 (4,1,1,30,0,0,'completed'),
 (5,1,1,50,0,0,'pending'),
 (6,1,1,50,0,0,'reversed'),
 (7,2,1,100,0,0,'completed'),
 (8,1,5,120,0,0,'completed');
 INSERT INTO payment_settlements VALUES(3,3,1,'2026-12-01','provider-server-verify:bkash-v2-erp-test');
 INSERT INTO erp_audit_logs VALUES('payment','4','payments',NULL,'payment.upay_sandbox.auto_settled');
`);
const db={prepare(query){const stmt=sql.prepare(query);let args=[];return {
 bind(...values){args=values;return this},
 async first(){return stmt.get(...args)??null},
 async all(){return {results:stmt.all(...args)}}
}}};
const now=new Date("2026-12-30T10:00:00Z"), actor=(staffId,role="staff")=>({staffId,role});
const must=async promise=>{const value=await promise;assert.equal(value.available,true,JSON.stringify(value));return value.data};
const north=await must(status(db,actor(1,"admin"),now));
assert.equal(north.total,12);
assert.deepEqual(north.categories.map(x=>[x.key,x.count]),[["pending",1],["active",6],["blocked",1],["inactive",1],["left",1],["free",1],["unknown",1]]);
assert.equal(north.categories.find(x=>x.key==="active").percent,50);
assert.deepEqual(north.expiry,{eligible:3,expired:1,notExpired:1,unknownDate:1,unknownEligibility:1,vipExempt:1});
assert.deepEqual(north.newThisMonth,{month:"2026-12",count:4,unknownDate:3});
assert.equal((await must(status(db,actor(4),now))).total,1);
assert.equal((await must(status(db,actor(5),now))).total,0);
assert.equal((await must(status(db,actor(3,"super_admin"),now))).total,17,"Unscoped local owner retains unassigned/current customer rows, excludes archived and foreign");
const dec=await must(billing(db,actor(1,"admin"),"2026-12",now));
assert.deepEqual(dec,{period:"2026-12",invoiceCount:4,billedMinor:26000,collectedMinor:11000,dueMinor:14000,discountMinor:1000,dueClients:2,unreconciledInvoices:0,percentReason:null,collectedPercent:42.31});
const nov=await must(billing(db,actor(1),"2026-11",now));assert.equal(nov.dueMinor,0);assert.equal(nov.collectedMinor,0);assert.equal(nov.collectedPercent,null);assert.equal(nov.percentReason,"unreconciled_invoice");
const oct=await must(billing(db,actor(1),"2026-10",now));assert.equal(oct.collectedMinor,12000);assert.equal(oct.collectedPercent,null);
assert.deepEqual(await billing(db,actor(1),"2026-09",now),{available:false,reason:"invalid_data"});
assert.deepEqual(await billing(db,actor(1),"2026-13",now),{available:false,reason:"invalid_period"});
assert.deepEqual(await billing(db,actor(1),"2027-01",now),{available:false,reason:"invalid_period"});
const empty=await must(billing(db,actor(5),"2026-12",now));assert.equal(empty.invoiceCount,0);assert.equal(empty.collectedPercent,null);assert.equal(empty.percentReason,"no_bill_amount");
const global=await must(billing(db,actor(3,"super_admin"),"2026-12",now));assert.equal(global.billedMinor,86000,"Explicit foreign managed router invoices not exposed even to unscoped local owner");
sql.exec("INSERT INTO staff_branch_scopes VALUES(3,1,11)");
assert.equal((await must(billing(db,actor(3,"super_admin"),"2026-12",now))).billedMinor,26000);
sql.exec("DROP VIEW enterprise_staff_scopes; CREATE VIEW enterprise_staff_scopes AS SELECT rowid AS id,staff_id,branch_id,pop_id FROM staff_branch_scopes WHERE staff_id<>2");
assert.deepEqual(await status(db,actor(2,"admin"),now),{available:false,reason:"scope_or_schema_unavailable"});
sql.exec("DELETE FROM reseller_wallet_installation");
assert.deepEqual(await status(db,actor(1),now),{available:false,reason:"scope_or_schema_unavailable"});
// Render the exact production chart components against the scoped D1 results.
// Semantic colors are stable across localization; a missing reconciliation
// renders an amount list with honest legend swatches, not a fabricated ring.
const dashboardSource=readFileSync("app/routes/_index.tsx","utf8");
const moneyStart=dashboardSource.indexOf("const money="),moneyEnd=dashboardSource.indexOf("\n",moneyStart);
const viewStart=dashboardSource.indexOf("const dashboardBn:"),viewEnd=dashboardSource.indexOf("const receiptMethodLabels=");
assert.ok(moneyStart>=0&&viewStart>=0&&viewEnd>viewStart);
const viewCode=transformSync(dashboardSource.slice(moneyStart,moneyEnd)+"\n"+dashboardSource.slice(viewStart,viewEnd)+"\nmodule.exports={DetailedStatusSnapshot,MonetaryBillingSnapshot,dashboardBn};",{loader:"tsx",jsx:"automatic",format:"cjs",target:"node22"}).code;
const view={exports:{}};new Function("module","exports","require",viewCode)(view,view.exports,require);
const React=require("react"),{renderToStaticMarkup}=require("react-dom/server"),{DetailedStatusSnapshot,MonetaryBillingSnapshot,dashboardBn}=view.exports;
for(const lang of ["en","bn"]){
 const tr=label=>lang==="bn"?dashboardBn[label]??label:label,countLabel=n=>new Intl.NumberFormat(lang==="bn"?"bn-BD":"en-BD").format(n);
 const html=renderToStaticMarkup(React.createElement(DetailedStatusSnapshot,{data:north,tr,countLabel}));
 assert.match(html,/conic-gradient/);assert.ok(html.includes(countLabel(north.total)));
 assert.deepEqual(Array.from(html.matchAll(/data-snapshot-tone="([^"]+)"/g),m=>m[1]),["attention","positive","negative","neutral","left","free","unknown"]);
 for(const tone of ["attention","positive","negative","neutral","left","free","unknown"]){assert.ok(html.includes(`var(--dash-tone-${tone})`),lang+" chart/swatches "+tone);}
 const summary=renderToStaticMarkup(React.createElement(MonetaryBillingSnapshot,{data:dec,tr,countLabel}));
 assert.match(summary,/conic-gradient/);assert.match(summary,/42\.31%/);assert.deepEqual(Array.from(summary.matchAll(/data-snapshot-tone="([^"]+)"/g),m=>m[1]),["positive","negative","discount"]);
 for(const tone of ["positive","negative","discount"])assert.ok(summary.includes(`accent-color:var(--dash-tone-${tone})`),lang+" progress "+tone);
 const fallback=renderToStaticMarkup(React.createElement(MonetaryBillingSnapshot,{data:nov,tr,countLabel}));assert.doesNotMatch(fallback,/conic-gradient|<progress/);for(const tone of ["positive","negative","discount"])assert.ok(fallback.includes(`background:var(--dash-tone-${tone})`),lang+" fallback legend "+tone);
}
console.log("PASS actual Dashboard SSR status/billing semantic legends and progress, EN/BN scoped D1 amounts, unreconciled no ring");
sql.close();
console.log("PASS canonical six-status partition, overlap-safe expiry/new, Dhaka dates, scoped admin/direct POP, foreign/unknown, issued period paisa and sandbox/advance/discount/legacy paid, unreconciled percentage and due-client cohort");
