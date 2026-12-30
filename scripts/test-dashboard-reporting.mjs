import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {buildSync} from "esbuild";

const source=buildSync({entryPoints:["app/lib/dashboard-reporting.server.ts"],bundle:true,platform:"node",format:"cjs",write:false}).outputFiles[0].text;
const module={exports:{}};new Function("module","exports","require",source)(module,module.exports,createRequire(import.meta.url));
const {readDashboardReporting}=module.exports;
const date=new Date("2026-12-29T01:00:00.000Z");
const fixture=(tenant="owner_standalone")=>{
 const sql=new DatabaseSync(":memory:");
 sql.exec(`CREATE TABLE staff(id INTEGER PRIMARY KEY,name,role,is_active); INSERT INTO staff VALUES(1,'Fixture owner','super_admin',1),(2,'Scoped administrator','admin',1),(3,'Scoped staff','staff',1),(4,'Legacy scoped administrator','admin',1),(5,'Unassigned staff','staff',1),(6,'Other POP staff','staff',1);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE roles(id,role_name,role_key,is_active); CREATE TABLE staff_role_assignments(staff_id,role_id);
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT); CREATE TABLE tenant_installation_state(tenant_id TEXT);
 CREATE TABLE enterprise_staff_scopes(staff_id,branch_id,pop_id); CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id); CREATE TABLE staff_direct_pop_scopes(staff_id,pop_id);
 INSERT INTO enterprise_staff_scopes VALUES(2,10,21),(3,10,21),(6,10,22); INSERT INTO staff_branch_scopes VALUES(4,10,21);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active,branch_id,pop_id); INSERT INTO erp_mikrotik_routers VALUES(1,1,10,21),(2,1,10,22),(3,0,10,21);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,name,is_active,mikrotik_router_id); INSERT INTO packages VALUES(1,'Basic',1,1),(2,'Basic',1,1),(3,'Retired',0,1);
 CREATE TABLE customer_network_devices(customer_id,router_id,status);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code TEXT,name TEXT,status,billing_status,connection_date,archived_at,package_id,mikrotik_router_id);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,amount,status,archived_at);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,customer_id,invoice_id,amount REAL,advance_amount REAL,discount_amount REAL,payment_method TEXT,payment_status TEXT,payment_date TEXT,transaction_id TEXT,reference TEXT,entry_by INTEGER);
 CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY,payment_id INTEGER UNIQUE,customer_id,invoice_id,status,settlement_mode,currency,amount REAL,gateway,transaction_id,verified_at,verification_source);
 CREATE TABLE erp_audit_logs(entity_type,entity_id,module,actor_staff_id,action);
 CREATE TABLE payment_checkout_attempts(id INTEGER PRIMARY KEY,merchant_account_id,gateway,provider_transaction_id,customer_id,invoice_id,amount_minor,currency,environment,status,verified_at,internal_order_id);
 CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,environment,provider);
 CREATE TABLE bkash_v2_erp_test_customers(tenant_id,customer_id,client_code);
 `);
 sql.prepare("INSERT INTO reseller_wallet_installation VALUES(1,?)").run(tenant);
 sql.prepare("INSERT INTO tenant_installation_state VALUES(?)").run(tenant);
 const c=sql.prepare("INSERT INTO customers VALUES(?,?,?,?,?,?,?,?,?)");
 const add=(id,{code="C"+id,name="Fixture customer",status="active",billing="active",connection="2026-01-01",archived=null,packageId=1,router=1}={})=>c.run(id,code,name,status,billing,connection,archived,packageId,router);
 add(1);add(2,{packageId:2,billing:"free"});add(3,{packageId:3});add(4,{status:"inactive",billing:"pending"});add(5,{status:"blocked"});add(6,{status:"inactive",billing:"inactive"});add(7,{status:"left",billing:"left"});add(8,{archived:"2026-12-01"});add(9,{packageId:null});add(10,{connection:"2026-02-30"});add(11,{connection:"2026-12-30"});add(12,{code:"SYNTH",name:"Unremarkable"});add(13,{name:"Test user",packageId:2});add(14,{code:"NEW-CODE",name:"Fixture recovered customer",packageId:2});add(15,{router:2});add(16,{router:null,packageId:null});add(17,{packageId:999});add(18,{router:3});add(19,{packageId:2});sql.exec("INSERT INTO customer_network_devices VALUES(19,2,'active')");
 sql.prepare("INSERT INTO settings VALUES(?,?)").run("btrc.confirmed-synthetic.v1."+tenant,JSON.stringify([{customer_id:12,client_code:"SYNTH"},{customer_id:14,client_code:"OLD-CODE"}]));
 sql.prepare("INSERT INTO bkash_v2_erp_test_customers VALUES(?,?,?)").run(tenant,13,"C13");
 for(let id=4;id<=13;id++){sql.prepare("INSERT INTO packages VALUES(?,?,1,1)").run(id,"Pkg "+id);add(100+id,{packageId:id});}
 const payment=sql.prepare("INSERT INTO payments VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"),invoice=sql.prepare("INSERT OR IGNORE INTO invoices VALUES(?,?,?,'paid',NULL)");
 const pay=(id,{customer=1,amount=10,advance=0,discount=0,method="cash",status="completed",when="2026-12-29 01:00:00",trx="trx-"+id,reference=null,entry=1}={})=>{invoice.run(id,customer,999);payment.run(id,customer,id,amount,advance,discount,method,status,when,trx,reference,entry);};
 const settled=sql.prepare("INSERT INTO payment_settlements VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
 const proof=(id,{customer=1,amount=10,gateway="bkash",status="auto_settled",mode="auto",source="provider-server-verify:bkash-v2",trx="trx-"+id,verified="2026-12-29 01:00:00"}={})=>settled.run(id,id,customer,id,status,mode,"BDT",amount,gateway,trx,verified,source);
 pay(1,{amount:100,advance:20,discount:50});pay(2,{amount:200,method:"bkash",entry:null});proof(2,{amount:200});
 pay(3,{amount:30,method:"bkash"});proof(3,{amount:30,status:"manual_settled",mode:"manual"});
 pay(4,{amount:40,method:"bkash"});proof(4,{amount:40,trx:"unrelated"});
 pay(5,{amount:55,method:"nagad",entry:null});proof(5,{amount:55,gateway:"nagad",source:"provider-server-verify:nagad-checkout"});
 pay(6,{amount:73,method:"bank_transfer"});pay(7,{amount:10,method:"bank"});pay(8,{amount:25,method:"cheque"});
 pay(9,{amount:10,method:"rocket"});pay(10,{amount:15,method:"upay"});pay(11,{amount:7,method:"manual_send_money"});pay(12,{amount:12,method:"bKash via agent"});pay(13,{amount:2,method:""});
 pay(14,{amount:90,method:"bkash"});proof(14,{amount:90,source:"provider-server-verify:bkash-v2-erp-test"});
 pay(15,{amount:80,method:"upay"});sql.exec("INSERT INTO erp_audit_logs VALUES('payment','15','payments',NULL,'payment.upay_sandbox.auto_settled')");
 pay(16,{amount:90,status:"pending"});pay(17,{amount:90,status:"reversed"});pay(18,{amount:90,status:"refunded"});
 pay(19,{amount:1,when:"2026-12-28 18:00:00"});pay(20,{amount:100,when:"2026-12-28 17:59:59"});pay(21,{amount:2,when:"2026-12-29 17:59:59"});pay(22,{amount:100,when:"2026-12-29 18:00:00"});
 pay(23,{amount:11,customer:15});pay(24,{amount:13,customer:8});pay(25,{amount:17,customer:999});
 pay(26,{customer:13,amount:60,method:"bkash"});proof(26,{customer:13,amount:60,source:"provider-server-verify:authenticated-callback"});
 sql.exec("INSERT INTO payment_merchant_accounts VALUES(1,'live','BKASH_PAYBILL'); INSERT INTO payment_checkout_attempts VALUES(1,1,'bkash','trx-26',13,26,6000,'BDT','live','settled','2026-12-29','PAYBILL-fixture')");
 pay(27,{amount:9,method:"nagad",advance:1});proof(27,{amount:9,gateway:"nagad",source:"provider-server-verify:nagad-checkout"});
 pay(28,{amount:3,method:"nagad",entry:null});proof(28,{amount:3,gateway:"nagad",source:"provider-server-verify:merchant-webhook"});
 const calls=[];
 const prepare=(query,args=[])=>{
  assert.match(query.trim(),/^(SELECT|WITH)\b/i,"reporting must be read-only");
  return {bind:(...values)=>prepare(query,values),first:async()=>{calls.push(query);return sql.prepare(query).get(...args)??null},all:async()=>{calls.push(query);return {results:sql.prepare(query).all(...args)}}};
 };
 const DB={prepare};return {sql,DB,env:{DB,PAYMENT_POLICY_MODE:"owner_standalone"},calls};
};
const actor=(staffId,role,permissions=["dashboard.view","dashboard.finance.view","payments.view","customers.view"])=>({staffId,role,permissions,name:"Fixture",email:"fixture@example.invalid"});
const owner=actor(1,"super_admin",["*"]),scoped=actor(2,"admin",["*"]),staff=actor(3,"staff"),legacy=actor(4,"admin",["*"]);
const f=fixture(),read=(a=owner)=>readDashboardReporting(f.env,a,date);
const result=await read();assert.equal(result.receipts.status,"ready",JSON.stringify(result));assert.equal(result.packages.status,"ready");
const receipts=result.receipts,rows=Object.fromEntries(receipts.rows.map(r=>[r.method,r]));
assert.equal(receipts.date,"2026-12-29");assert.equal(rows.cash.amount,164);assert.equal(rows.bkash.amount,330);assert.equal(rows.bkash.verified_amount,260);assert.equal(rows.bkash.verified_transactions,2);
assert.equal(rows.nagad.amount,68);assert.equal(rows.nagad.verified_amount,55);assert.equal(rows.bank.amount,83);assert.equal(rows.cheque.amount,25);assert.equal(rows.other.amount,32);assert.equal(rows.unknown.amount,14);
assert.equal(receipts.total,716);assert.equal(receipts.transactions,21);assert.equal(rows.cash.verified_amount,0);
// Independently compare the existing Dashboard's exact real receipt projection.
const dashboard=f.sql.prepare(`SELECT SUM(p.amount+COALESCE(p.advance_amount,0)) total,COUNT(*) n FROM payments p LEFT JOIN customers c ON c.id=p.customer_id
 WHERE lower(p.payment_status)='completed' AND date(p.payment_date,'+6 hours')='2026-12-29' AND NOT EXISTS(SELECT 1 FROM payment_settlements s WHERE s.payment_id=p.id AND s.customer_id=p.customer_id AND s.invoice_id=p.invoice_id AND s.verified_at IS NOT NULL AND s.verification_source IN ('provider-server-verify:bkash-v2-erp-test','provider-server-verify:bkash-v2-preview','provider-server-verify:upay-sandbox')) AND NOT EXISTS(SELECT 1 FROM erp_audit_logs a WHERE a.entity_type='payment' AND a.entity_id=CAST(p.id AS TEXT) AND a.module='payments' AND a.actor_staff_id IS NULL AND a.action='payment.upay_sandbox.auto_settled')`).get();
assert.equal(receipts.total,dashboard.total);assert.equal(receipts.transactions,dashboard.n);
const packages=result.packages;assert.equal(packages.total,21);assert.equal(packages.unverifiedActivation,2);assert.equal(packages.rows.filter(r=>r.kind==="package").length,8);
assert.equal(packages.rows.find(r=>r.kind==="remaining_packages").connections,4);assert.equal(packages.rows.find(r=>r.kind==="unassigned").connections,2);assert.equal(packages.rows.find(r=>r.kind==="unavailable_package").connections,2);
assert.equal(packages.rows.filter(r=>r.name==="Basic").length,2,"duplicate names remain distinct package IDs");assert.equal(packages.rows.reduce((n,r)=>n+r.connections,0),packages.total);assert.equal(packages.rows.reduce((n,r)=>n+r.shareBps,0),10000);
assert.ok(!JSON.stringify(result).includes("Fixture customer"));assert.ok(!JSON.stringify(result).includes("SYNTH"));assert.ok(!JSON.stringify(result).includes("trx-"));
console.log("PASS exact Dhaka receipt totals/methods, canonical verified provider subset, Sandbox exclusion, actual current package denominator and bounded percentage allocation");

for(const a of [scoped,staff]){const r=await read(a);assert.equal(r.receipts.status,"ready");assert.equal(r.receipts.total,675);assert.equal(r.packages.status,"ready");assert.equal(r.packages.total,17);assert.equal(r.packages.unverifiedActivation,2);}
for(const a of [legacy,actor(5,"staff")]){const r=await read(a);assert.equal(r.receipts.status,"ready");assert.equal(r.receipts.total,0);assert.equal(r.packages.status,"ready");assert.equal(r.packages.total,0);}
const other=await read(actor(6,"staff"));assert.equal(other.receipts.status,"ready");assert.equal(other.receipts.total,11);assert.equal(other.packages.status,"ready");assert.equal(other.packages.total,1);
const noFinance=await read(actor(3,"staff",["dashboard.view","customers.view","payments.view"]));assert.equal(noFinance.receipts,null);assert.equal(noFinance.packages.status,"ready");
const noCustomers=await read(actor(3,"staff",["dashboard.view","dashboard.finance.view","payments.view"]));assert.equal(noCustomers.receipts.status,"ready");assert.equal(noCustomers.packages,null);
assert.deepEqual(await read(actor(3,"staff",["payments.view","customers.view"])),{receipts:null,packages:null});
const policy={"staff:3":{"widget.collections":{level:0,on:false},"widget.clients":{level:0,on:false}}};
// These control records must use the current canonical scope signature.
for(const v of Object.values(policy["staff:3"]))Object.assign(v,{by:1,at:"2026-12-29",delegated:false,assignment:JSON.stringify([{branch_id:10,pop_id:21}])});
f.sql.prepare("INSERT INTO settings VALUES(?,?)").run("access.cascade.v1.owner_standalone",JSON.stringify(policy));
assert.deepEqual(await read(staff),{receipts:null,packages:null});
f.sql.exec("DELETE FROM settings WHERE key='access.cascade.v1.owner_standalone'");
console.log("PASS persisted Branch/POP restrictions even for admin wildcard, legacy-only denied global, independent data privileges and OFF widgets");

f.sql.prepare("UPDATE settings SET value=? WHERE key=?").run("malformed","btrc.confirmed-synthetic.v1.owner_standalone");
const bad=await read();assert.equal(bad.packages.status,"unavailable");assert.equal(bad.receipts.status,"ready");
f.sql.exec("DELETE FROM settings WHERE key='btrc.confirmed-synthetic.v1.owner_standalone'");
f.sql.exec("INSERT INTO payments VALUES(100,1,1,'broken',0,0,'cash','completed','2026-12-29 01:00:00','invalid',NULL,1)");
const corrupt=await read();assert.equal(corrupt.receipts.status,"unavailable");assert.equal(corrupt.packages.status,"ready");
f.sql.exec("DELETE FROM payments WHERE id=100; DROP TABLE payment_settlements");assert.equal((await read()).receipts.status,"unavailable");
f.sql.exec("UPDATE reseller_wallet_installation SET tenant_id='wrong'");assert.deepEqual(await read(),{receipts:null,packages:null});
console.log("PASS malformed source is unavailable, not a false zero; installation mismatch denied and unrelated card stays available");

const isolated=fixture("tenant-a"),registrySql=new DatabaseSync(":memory:");registrySql.exec(readFileSync("apps/control-plane/schema.sql","utf8"));
registrySql.exec("INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES('tenant-a','Fixture A','active'),('tenant-b','Fixture B','active'); INSERT INTO saas_licenses(tenant_id,term,starts_at_ms) VALUES('tenant-a','lifetime',0),('tenant-b','lifetime',0)");
const registryPrepare=(query,args=[])=>({bind:(...values)=>registryPrepare(query,values),all:async()=>({results:registrySql.prepare(query).all(...args)}),first:async()=>registrySql.prepare(query).get(...args)??null});
const managed={DB:isolated.DB,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"tenant-a",PAYMENT_POLICY_DB:{prepare:registryPrepare}};
assert.deepEqual(await readDashboardReporting(managed,owner,date),{receipts:null,packages:null});
for(const module of ["dashboard","clients","billing","payments"])registrySql.prepare("INSERT INTO saas_module_grants(tenant_id,module_key,enabled) VALUES(?,?,1)").run("tenant-a",module);
const managedResult=await readDashboardReporting(managed,owner,date);assert.equal(managedResult.receipts.status,"ready",JSON.stringify(managedResult));assert.equal(managedResult.packages.status,"ready");
registrySql.exec("UPDATE saas_module_grants SET enabled=0 WHERE tenant_id='tenant-a' AND module_key='clients'");assert.equal((await readDashboardReporting(managed,owner,date)).packages,null);
assert.deepEqual(await readDashboardReporting({...managed,PAYMENT_POLICY_TENANT_ID:"tenant-b"},owner,date),{receipts:null,packages:null});
console.log("PASS managed installation identity and actual module grants, foreign tenant and OFF denial");
