import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {buildSync} from "esbuild";

const require=createRequire(import.meta.url);
const {outputFiles}=buildSync({
  stdin:{contents:'export * from "./app/lib/dashboard-history-filter.server.ts"; export { sandboxPaymentSql } from "./app/lib/provider-payment-history.server.ts";',resolveDir:process.cwd()},
  bundle:true,write:false,platform:"node",format:"cjs",packages:"external"
});
const resolved={exports:{}};
new Function("module","exports","require",outputFiles[0].text)(resolved,resolved.exports,require);
const {parseDashboardHistoryFilter:parse,readDashboardHistoryScope:scope,readDashboardReceiptPeriod:receiptPeriod,sandboxPaymentSql}=resolved.exports;
const now=new Date("2026-12-30T19:00:00Z");
const period=(s,cap=366)=>parse(new URLSearchParams(s),now,cap);
assert.deepEqual(period(""),{from:"2026-12-31",to:"2026-12-31",days:1,branchId:null});
assert.deepEqual(period("from=2024-02-29&to=2024-03-01&branch=2"),{from:"2024-02-29",to:"2024-03-01",days:2,branchId:2});
assert.equal(period("from=2026-12-01&to=2026-12-31",31).days,31);
for(const query of ["from=2026-12-01","to=2026-12-01","from=&to=","from=2026-02-29&to=2026-03-01","from=2026-13-01&to=2026-13-02","from=2026-12-02&to=2026-12-01","from=2026-12-31&to=2027-01-01","from=2026-12-01T00:00:00&to=2026-12-02","from=2026-12-01&from=2026-12-02&to=2026-12-03","branch=0","branch=-1","branch=1.0","branch=01","branch=1&branch=2","branch=9007199254740992","branch=1%20OR%201"]){
  assert.throws(()=>period(query),e=>e instanceof Response&&e.status===400,query);
}
assert.throws(()=>period("from=2026-12-01&to=2026-12-31",30),e=>e.status===422);
assert.throws(()=>period("",367),/Invalid history range limit/);
const sql=new DatabaseSync(":memory:");
sql.exec(`
  CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,role TEXT,is_active INTEGER);
  CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE roles(id,role_name,role_key,is_active); CREATE TABLE staff_role_assignments(staff_id,role_id); CREATE TABLE tenant_installation_state(tenant_id TEXT);
  CREATE TABLE branches(id INTEGER PRIMARY KEY,name TEXT);
  CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER);
  CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  ${readFileSync("migrations/2026-12-02-direct-pop-scopes.sql","utf8")}
  CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id INTEGER,mikrotik_router_id INTEGER,archived_at TEXT);
  CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
  CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
  CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
  CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
  CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
  CREATE TABLE payments(id INTEGER PRIMARY KEY,customer_id INTEGER,invoice_id INTEGER,amount REAL,advance_amount REAL,payment_date TEXT,payment_status TEXT);
  CREATE TABLE payment_settlements(payment_id INTEGER,invoice_id INTEGER,customer_id INTEGER,verified_at TEXT,verification_source TEXT);
  CREATE TABLE erp_audit_logs(entity_type TEXT,entity_id TEXT,module TEXT,actor_staff_id INTEGER,action TEXT);
  INSERT INTO staff VALUES(1,'Scoped admin','admin',1),(2,'South','staff',1),(3,'Owner','super_admin',1),(4,'POP','staff',1),(5,'Unassigned','staff',1);
  INSERT INTO branches VALUES(1,'North'),(2,'South'),(3,'Foreign'),(4,'Empty');
  INSERT INTO pops VALUES(11,1),(12,1),(21,2),(41,NULL);
  INSERT INTO staff_branch_scopes VALUES(1,1,11),(2,2,NULL);
  INSERT INTO staff_direct_pop_scopes(staff_id,pop_id) VALUES(4,41);
  INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone'); INSERT INTO tenant_installation_state VALUES('owner_standalone');
  INSERT INTO erp_mikrotik_routers VALUES(1,1,11,1),(2,1,12,1),(3,2,21,1),(4,NULL,41,1),(5,3,NULL,1),(6,4,NULL,0);
  INSERT INTO mikrotik_managed_routers VALUES(1,'owner_standalone'),(5,'other-installation');
  INSERT INTO customers VALUES(1,NULL,1,NULL),(2,NULL,2,NULL),(3,NULL,3,NULL),(4,NULL,4,NULL),(5,NULL,5,NULL),(6,NULL,1,NULL),(7,NULL,6,NULL),(8,NULL,1,'archived');
  INSERT INTO customer_network_devices VALUES(6,3,'active');
  INSERT INTO payments VALUES
   (1,1,1,100,10,'2026-12-30 17:59:59','completed'),
   (2,1,1,200,0,'2026-12-30 18:00:00','completed'),
   (3,1,1,900,0,'2026-12-30 18:00:00','completed'),
   (4,2,2,300,0,'2026-12-30 18:00:00','completed'),
   (5,3,3,400,0,'2026-12-30 18:00:00','completed'),
   (6,4,4,500,0,'2026-12-30 18:00:00','completed'),
   (7,5,5,600,0,'2026-12-30 18:00:00','completed'),
   (8,6,6,700,0,'2026-12-30 18:00:00','completed'),
   (9,1,1,800,0,'2026-12-30 18:00:00','pending');
  INSERT INTO payment_settlements VALUES(3,1,1,'2026-12-30','provider-server-verify:bkash-v2-erp-test');
`);
const db={prepare(query){const stmt=sql.prepare(query);let args=[];return {
  bind(...values){args=values;return this},
  async first(){return stmt.get(...args)??null},
  async all(){return {results:stmt.all(...args)}}
}}};
const actor=(staffId,role="staff")=>({staffId,role});
const sum=(selection,range=period(""))=>sql.prepare(`SELECT coalesce(sum(p.amount+coalesce(p.advance_amount,0)),0) AS total
  FROM payments p LEFT JOIN customers c ON c.id=p.customer_id
  WHERE lower(p.payment_status)='completed' AND NOT ${sandboxPaymentSql("p")}
    AND date(p.payment_date,'+6 hours') BETWEEN date(?) AND date(?) AND ${selection.customerSql}`
).get(range.from,range.to,...selection.bindings).total;
const north=await scope(db,actor(1,"admin"),1);
assert.deepEqual(north.branches.map(row=>row.id),[1]);
assert.equal(sum(north),200);
assert.equal(sum(north,period("from=2026-12-30&to=2026-12-30")),110);
await assert.rejects(scope(db,actor(1,"admin"),2),e=>e.status===403);
await assert.rejects(scope(db,actor(1),4),e=>e.status===403);
const south=await scope(db,actor(2),2);
assert.deepEqual(south.branches.map(row=>row.id),[2]);assert.equal(sum(south),400);
const direct=await scope(db,actor(4),null);assert.deepEqual(direct.branches,[]);assert.equal(sum(direct),500);
await assert.rejects(scope(db,actor(4),1),e=>e.status===403);
const unassigned=await scope(db,actor(5),null);assert.deepEqual(unassigned.branches,[]);assert.equal(sum(unassigned),0);
sql.exec("INSERT INTO staff_branch_scopes VALUES(5,3,NULL)");
const foreign=await scope(db,actor(5),null);
assert.deepEqual(foreign.branches,[]);assert.equal(sum(foreign),0);
const allMapped=await scope(db,actor(3,"super_admin"),null);
assert.equal(sum(allMapped),1400,"All means current verified mapped population, not ambiguous or foreign clients");
const admin=await scope(db,actor(3,"super_admin"),1);
assert.deepEqual(admin.branches.map(row=>row.id),[1,2]);assert.equal(sum(admin),500);
await assert.rejects(scope(db,actor(3,"super_admin"),3),e=>e.status===403);
await assert.rejects(scope(db,actor(3,"super_admin"),4),e=>e.status===403);
const env={DB:db,PAYMENT_POLICY_MODE:"owner_standalone"};
const current={staffId:3,role:"super_admin",permissions:["*"],name:"Fixture owner",email:"fixture@example.invalid"};
const selected=await receiptPeriod(env,current,new URLSearchParams("branch=1"),now);
assert.equal(selected?.status,"ready",JSON.stringify(selected));assert.equal(selected.total,500);
assert.equal((await receiptPeriod(env,current,new URLSearchParams("from=2026-12-30&to=2026-12-30&branch=1"),now)).total,110);
assert.equal((await receiptPeriod(env,current,new URLSearchParams("branch=3"),now)).status,"invalid");
assert.equal((await receiptPeriod(env,current,new URLSearchParams("from=2026-01-01&to=2026-12-31"),now)).status,"invalid");
assert.equal(await receiptPeriod(env,{...current,permissions:["dashboard.view"]},new URLSearchParams(),now),null);

sql.exec("INSERT INTO staff_branch_scopes VALUES(3,1,11)");
assert.equal(sum(admin),200,"A previously global actor must be narrowed by fresh assignment in the receipt query");
sql.exec("DROP VIEW enterprise_staff_scopes; CREATE VIEW enterprise_staff_scopes AS SELECT rowid AS id,staff_id,branch_id,pop_id FROM staff_branch_scopes WHERE staff_id<>2");
await assert.rejects(scope(db,actor(2,"admin"),null),e=>e.status===403,"Raw/canonical scope drift denies the report");
await assert.rejects(scope(db,actor(0),null),e=>e.status===401);
await assert.rejects(scope(db,actor(1),-1),e=>e.status===400);
sql.close();
console.log("PASS dashboard history calendar, strict request parsing, current branch scope intersection, direct POP, scoped admin, stale scope, sandbox receipt and Dhaka boundary fixtures");
