import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {runInNewContext} from "node:vm";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

const require=createRequire(import.meta.url);
function load(file,imports={}){
 const code=ts.transpileModule(readFileSync(file,"utf8"),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,exports={};
 runInNewContext(code,{exports,Date,Intl,crypto,URL,Response,require:k=>imports[k]??require(k)});return exports;
}
const discount=load("app/lib/billing-discount.ts");
const eligibility=load("app/lib/billing-eligibility.ts");
const billing=load("app/lib/monthly-billing.server.ts",{"./billing-discount":discount,"./billing-proration.server":load("app/lib/billing-proration.server.ts"),"./billing-eligibility":eligibility,"./customer-branch-scope.server":load("app/lib/customer-branch-scope.server.ts")});

const sql=new DatabaseSync(":memory:");
sql.exec(`
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT); INSERT INTO reseller_wallet_installation VALUES(1,'fixture');
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,status,archived_at,monthly_bill REAL,billing_day,connection_date,package_id,billing_start_month,email,phone,billing_status TEXT DEFAULT 'active',client_type TEXT);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,invoice_number,customer_id,package_id,amount,status,issue_date,due_date,paid_date,notes,billing_period,billing_run_id,archived_at,UNIQUE(customer_id,billing_period));
 CREATE TABLE package_configuration_details(package_id INTEGER PRIMARY KEY,vat_percent REAL NOT NULL DEFAULT 0,assignment_mode TEXT NOT NULL DEFAULT 'manual');
 CREATE TABLE invoice_notification_queue(invoice_id,channel);
 CREATE TABLE invoice_generation_runs(run_id,billing_period,due_date,initiated_by,initiated_by_name,initiated_by_email,source,invoice_count,total_amount,sms_requested,email_requested);
 CREATE TABLE monthly_billing_settings(id,enabled,billing_day,billing_hour,billing_minute,due_day,notify_sms,notify_email,generation_mode,fixed_billing_day,invoice_due_day);
 INSERT INTO monthly_billing_settings VALUES(1,1,1,0,0,10,1,0,'monthly_fixed_date',1,10);
 INSERT INTO settings(key,value) VALUES('sms_module_enabled','1');
`);
for(const file of ["2026-12-22-customer-staff-identity","2026-12-27-permanent-monthly-discount","2026-12-29-vat-preset-review","2027-01-01-billing-engine"])
 sql.exec(readFileSync("migrations/"+file+".sql","utf8"));
// Replaying the default must never turn the option on.
sql.exec("UPDATE settings SET value='1' WHERE key='billing.free_zero_invoice'");
sql.exec(readFileSync("migrations/2027-01-01-billing-engine.sql","utf8").split("\n").filter(line=>line.startsWith("INSERT")).join("\n"));
assert.equal(sql.prepare("SELECT value FROM settings WHERE key='billing.free_zero_invoice'").get().value,"1");
sql.exec("UPDATE settings SET value='0' WHERE key='billing.free_zero_invoice'");

// Packages: 1 = 5% excluded, 2 = 5% included, 3 = No VAT (exempt, 0%).
sql.exec(`INSERT INTO package_configuration_details(package_id,vat_percent,assignment_mode,vat_mode,vat_exempt) VALUES
 (1,5,'manual','excluded',0),(2,5,'manual','included',0),(3,0,'manual','excluded',1)`);
const customer=(id,pkg,bill,status="active",type="Regular",vat=1)=>{
 sql.prepare("INSERT INTO customers(id,status,monthly_bill,billing_day,connection_date,package_id,phone,billing_status,client_type) VALUES(?,'active',?,1,'2024-01-01',?,'fixture-contact',?,?)").run(id,bill,pkg,status,type);
 sql.prepare("INSERT INTO customer_release_fields(customer_id,tenant_id,vat_enabled) VALUES(?,'fixture',?)").run(id,vat);
};
customer(1,1,1000);customer(2,2,1050);customer(3,3,800);customer(4,1,1000,"active","Regular",0);
customer(5,1,700,"free","Regular");customer(6,1,500,"active","Free");customer(7,1,900,"left","Regular");

const db={prepare(q){const stmt=sql.prepare(q);let args=[];return {bind(...v){args=v;return this},async first(column){const row=stmt.get(...args)||null;return column&&row?row[column]:row},async all(){return {results:stmt.all(...args)}},async run(){return {meta:stmt.run(...args),success:true}}}},async batch(items){sql.exec("BEGIN");try{const rows=[];for(const s of items)rows.push(await s.run());sql.exec("COMMIT");return rows}catch(e){sql.exec("ROLLBACK");throw e}}};
const input=period=>({period,dueDate:period+"-10",initiatedBy:null,initiatedByName:"Fixture",initiatedByEmail:"",source:"scheduled",notifySms:true,notifyEmail:false,generationMode:"monthly_fixed_date",fixedBillingDay:1,dueDay:10,asOfDate:period+"-01"});
const invoice=(id,period)=>sql.prepare("SELECT amount,base_amount,net_amount,vat_amount,vat_rate,vat_mode,status,billing_run_id FROM invoices WHERE customer_id=? AND billing_period=?").get(id,period);

// Free records stay off by default.
let run=await billing.generateMonthlyInvoices(db,input("2027-01"));
assert.equal(run.created,4);assert.equal(run.freeCreated,0);
assert.equal(sql.prepare("SELECT count(*) n FROM invoices WHERE customer_id IN (5,6,7)").get().n,0);

// VAT modes: excluded adds VAT, included splits it, No VAT issues 0 VAT, a client without Apply VAT pays no VAT.
assert.deepEqual({...invoice(1,"2027-01")},{amount:1050,base_amount:1000,net_amount:1000,vat_amount:50,vat_rate:5,vat_mode:"excluded",status:"unpaid",billing_run_id:run.runId});
assert.deepEqual([invoice(2,"2027-01").amount,invoice(2,"2027-01").net_amount,invoice(2,"2027-01").vat_amount,invoice(2,"2027-01").vat_mode],[1050,1000,50,"included"]);
assert.deepEqual([invoice(3,"2027-01").amount,invoice(3,"2027-01").net_amount,invoice(3,"2027-01").vat_amount],[800,800,0]);
assert.deepEqual([invoice(4,"2027-01").amount,invoice(4,"2027-01").vat_amount],[1000,0]);

// With the option on, Free clients get one paid ৳0 record per period that is not billed or announced.
sql.exec("UPDATE settings SET value='1' WHERE key='billing.free_zero_invoice'");
run=await billing.generateMonthlyInvoices(db,input("2027-02"));
assert.equal(run.created,4);assert.equal(run.freeCreated,2);
for(const id of [5,6]){
 const row=invoice(id,"2027-02");
 assert.equal(row.amount,0);assert.equal(row.vat_amount,0);assert.equal(row.status,"paid");assert.equal(row.billing_run_id,run.runId+":free");
}
assert.equal(invoice(7,"2027-02"),undefined,"Left clients stay unbilled");
assert.equal(sql.prepare("SELECT invoice_count FROM invoice_generation_runs WHERE run_id=?").get(run.runId).invoice_count,4);
assert.equal(sql.prepare("SELECT count(*) n FROM invoice_notification_queue q JOIN invoices i ON i.id=q.invoice_id WHERE i.amount=0").get().n,0);
assert.equal(run.totalAmount,1050+1050+800+1000);
run=await billing.generateMonthlyInvoices(db,input("2027-02"));
assert.equal(run.created+run.freeCreated,0,"Re-running a period never duplicates records");
// Activation catch-up runs never add free records.
run=await billing.generateMonthlyInvoices(db,{...input("2027-03"),activationCatchUp:true});
assert.equal(sql.prepare("SELECT count(*) n FROM invoices WHERE billing_period='2027-03'").get().n,0);

// Package VAT mode parsing and the 0% preview for exempt packages.
assert.equal(discount.packageVatMode("none"),"none");
assert.equal(discount.packageVatMode("included"),"included");
assert.throws(()=>discount.packageVatMode("zero"));
assert.equal(await discount.packageVatExemptReady(db),true);
assert.deepEqual({...discount.invoiceVatPaisa(80000,null)},{net:80000,vat:0,total:80000});
assert.throws(()=>sql.exec("UPDATE package_configuration_details SET vat_exempt=2 WHERE package_id=3"));

// Promise-to-pay shortcuts respect the staff grace limit.
const {renderToStaticMarkup}=require("react-dom/server");
const {createElement}=require("react");
const grace=load("app/components/GracePeriodInput.tsx");
const html=renderToStaticMarkup(createElement(grace.GracePeriodInput,{date:"",today:"2027-01-01",bn:false,allowance:{maxDays:3,maxCount:null,used:0,maxDate:"2027-01-03"}}));
for(const days of [1,3,7])assert.match(html,new RegExp('data-menu-key="grace-promise-'+days+'"'));
assert.match(html,/<button[^>]*disabled=""[^>]*data-menu-key="grace-promise-7"|<button[^>]*data-menu-key="grace-promise-7"[^>]*disabled=""/);
assert.doesNotMatch(html,/data-menu-key="grace-promise-3"[^>]*disabled/);
const exhausted=renderToStaticMarkup(createElement(grace.GracePeriodInput,{date:"",today:"2027-01-01",bn:true,allowance:{maxDays:null,maxCount:1,used:1,maxDate:null}}));
assert.equal((exhausted.match(/cbs-promise-chip"[^>]*disabled=""/g)||[]).length,3);
assert.match(exhausted,/পেমেন্টের প্রতিশ্রুতি/);

console.log("PASS billing engine: VAT included/excluded/none, Free ৳0 records, promise-to-pay limits");
