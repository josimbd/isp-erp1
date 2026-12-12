import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
function load(file,imports={}){
 const code=ts.transpileModule(readFileSync(file,"utf8"),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,exports={};
 runInNewContext(code,{exports,Date,Intl,crypto,URL,Response,require:k=>imports[k]});return exports;
}
const policy=load("app/lib/billing-proration.server.ts");
const eligibility=load("app/lib/billing-eligibility.ts");
const scope=load("app/lib/customer-branch-scope.server.ts");
const billing=load("app/lib/monthly-billing.server.ts",{"./billing-proration.server":policy,"./billing-eligibility":eligibility,"./customer-branch-scope.server":scope});
const sql=new DatabaseSync(":memory:");
sql.exec("CREATE TABLE settings(key PRIMARY KEY,value); INSERT INTO settings VALUES('billing.prorate_activation_cycle','1'); CREATE TABLE customers(id INTEGER PRIMARY KEY,status,archived_at,monthly_bill REAL,billing_day,connection_date,package_id,billing_start_month,email,phone,billing_status TEXT DEFAULT 'active',client_type TEXT); CREATE TABLE invoices(id INTEGER PRIMARY KEY,invoice_number,customer_id,package_id,amount,status,issue_date,due_date,notes,billing_period,billing_run_id,UNIQUE(customer_id,billing_period)); CREATE TABLE invoice_notification_queue(invoice_id,channel); CREATE TABLE invoice_generation_runs(run_id,billing_period,due_date,initiated_by,initiated_by_name,initiated_by_email,source,invoice_count,total_amount,sms_requested,email_requested); CREATE TABLE monthly_billing_settings(id,enabled,billing_day,billing_hour,billing_minute,due_day,notify_sms,notify_email,generation_mode,fixed_billing_day,invoice_due_day); INSERT INTO monthly_billing_settings VALUES(1,1,1,0,0,10,0,0,'monthly_fixed_date',31,10);");
for(const [id,start] of [[1,"2024-02-14"],[2,"2020-01-01"],[3,"2024-04-01"],[4,null]])sql.prepare("INSERT INTO customers(id,status,monthly_bill,billing_day,connection_date) VALUES(?,'active',290,31,?)").run(id,start);
for(const [id,status,type] of [[5,"Pending","Regular"],[6,"active","Free"],[7,"active"," Personal "],[8,"Inactive","Regular"]]){
 sql.prepare("INSERT INTO customers(id,status,monthly_bill,billing_day,connection_date,billing_status,client_type) VALUES(?,'active',290,31,'2024-02-14',?,?)").run(id,status,type);
}
const db={prepare(q){const stmt=sql.prepare(q);let args=[];return {bind(...v){args=v;return this},async first(){return stmt.get(...args)||null},async run(){return {meta:stmt.run(...args)}}}},async batch(items){sql.exec("BEGIN");try{const rows=[];for(const s of items)rows.push(await s.run());sql.exec("COMMIT");return rows}catch(e){sql.exec("ROLLBACK");throw e}}};
// January 31 through February 28 inclusive has 29 service days in a leap year.
await billing.runScheduledMonthlyBilling(db,new Date("2024-02-19T18:00:00Z"));
assert.deepEqual({...sql.prepare("SELECT customer_id,amount,issue_date,due_date,billing_period FROM invoices").get()},{customer_id:1,amount:150,issue_date:"2024-02-14",due_date:"2024-03-10",billing_period:"2024-01"});
await billing.runScheduledMonthlyBilling(db,new Date("2024-02-19T18:00:00Z"));assert.equal(sql.prepare("SELECT count(*) n FROM invoices").get().n,1);
await billing.runScheduledMonthlyBilling(db,new Date("2024-02-28T18:00:00Z"));assert.equal(sql.prepare("SELECT count(*) n FROM invoices WHERE billing_period='2024-02'").get().n,3);
assert.equal(sql.prepare("SELECT count(*) n FROM invoices WHERE customer_id=3").get().n,0);
sql.exec("UPDATE monthly_billing_settings SET generation_mode='client_billing_date'; UPDATE customers SET billing_day=15 WHERE id=3; UPDATE customers SET connection_date='2024-04-01' WHERE id=3");
await billing.runScheduledMonthlyBilling(db,new Date("2024-04-02T18:00:00Z"));assert.equal(sql.prepare("SELECT amount FROM invoices WHERE customer_id=3 AND billing_period='2024-03'").get().amount,130.97);
sql.exec("UPDATE settings SET value='0';UPDATE monthly_billing_settings SET generation_mode='monthly_fixed_date';");
assert.equal(await billing.runScheduledMonthlyBilling(db,new Date("2024-04-03T18:00:00Z")),null);

// Exercise the preview, manual run and schedule API with the same branch assignments.
sql.exec(`
 ALTER TABLE customers ADD COLUMN mikrotik_router_id INTEGER;
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json);
 ALTER TABLE monthly_billing_settings ADD COLUMN updated_by INTEGER;
 ALTER TABLE monthly_billing_settings ADD COLUMN updated_by_name TEXT;
 ALTER TABLE monthly_billing_settings ADD COLUMN updated_at TEXT;
 INSERT INTO erp_mikrotik_routers VALUES(1,10,1,1),(2,20,2,1);
 INSERT INTO enterprise_staff_scopes VALUES(7,10,1);
 UPDATE customers SET mikrotik_router_id=CASE WHEN id=1 THEN 1 ELSE 2 END;
`);
let actor={staffId:7,role:"staff",name:"Fixture",email:"fixture@example.test"};
const calendar=load("app/lib/invoice-generation-calendar.ts");
const routes={
 "../lib/commercial-license.server":{requireLicensedAction:async()=>null},
 "../lib/auth.server":{getStaffSession:async()=>actor,hasPermission:()=>true,isSameOrigin:()=>true},
 "../lib/billing-proration.server":policy,"../lib/billing-eligibility":eligibility,"../lib/monthly-billing.server":billing,
 "../lib/customer-branch-scope.server":scope,"../lib/invoice-generation-calendar":calendar,
 "../lib/billing-calendar":load("app/lib/billing-calendar.ts"),
 "../lib/package-network.server":load("app/lib/package-network.server.ts"),
 "../lib/installation-identity.server":{installationTenant:async()=>"fixture"},
};
const context={cloudflare:{env:{DB:db}}};
const preview=load("app/routes/billing-run.tsx",routes).loader;
const manualRun=load("app/routes/api.billing-runs.tsx",routes).action;
const settingsAction=load("app/routes/api.monthly-billing-settings.tsx",routes).action;
const readPreview=()=>preview({context,request:new Request("https://fixture.test/billing-run?period=2024-06")});
const submit=(handler,body)=>handler({context,request:new Request("https://fixture.test",{
 method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)
})});
assert.equal((await readPreview()).preview.eligible,1);
const runBody={period:"2024-06",due_date:"2024-06-30"};
assert.equal((await (await submit(manualRun,runBody)).json()).created,1);
assert.equal((await submit(manualRun,runBody)).status,200);
assert.deepEqual(sql.prepare("SELECT customer_id FROM invoices WHERE billing_period='2024-06'").all().map(row=>row.customer_id),[1]);
actor={...actor,role:"admin"};
const assigned=await readPreview();
assert.equal(assigned.preview.eligible,0);
assert.equal(assigned.preview.already_billed,1);
assert.equal(assigned.fixedIssueDate,"2024-06-30");
assert.equal(assigned.canManageSchedule,false);
const schedule={enabled:true,billing_day:1,due_day:10,billing_hour:0,billing_minute:0,
 generation_mode:"monthly_fixed_date",notify_email:false,notify_sms:false};
assert.equal((await submit(settingsAction,schedule)).status,403);
assert.equal((await submit(settingsAction,{...schedule,prorate_activation:true})).status,403);
actor={...actor,role:"staff",staffId:8};
assert.equal((await readPreview()).preview.eligible,0);
assert.equal((await (await submit(manualRun,runBody)).json()).created,0);
actor={...actor,role:"admin"};
const global=await readPreview();
assert.equal(global.canManageSchedule,true);
assert.equal(global.preview.eligible,3);
assert.equal((await (await submit(manualRun,runBody)).json()).created,3);
assert.equal((await submit(settingsAction,{...schedule,prorate_activation:true})).status,200);
const batch=db.batch;
db.batch=ops=>{
 sql.prepare("INSERT INTO enterprise_staff_scopes VALUES(?,20,2)").run(actor.staffId);
 return batch(ops);
};
assert.equal((await submit(settingsAction,{...schedule,enabled:false,prorate_activation:false})).status,409);
assert.equal(sql.prepare("SELECT enabled FROM monthly_billing_settings").get().enabled,1);
assert.equal(sql.prepare("SELECT value FROM settings WHERE key='billing.prorate_activation_cycle'").get().value,"1");
assert.equal(sql.prepare("SELECT count(*) AS n FROM erp_audit_logs").get().n,1);
assert.equal(sql.prepare("SELECT count(*) AS n FROM invoices WHERE customer_id IN (5,6,7,8)").get().n,0);
console.log("PASS branch-scoped billing previews, manual runs and installation-wide schedule authorization.");
console.log("PASS activation proration, leap and short months, customer-specific dates, late activation catch-up, disabled policy and idempotent invoicing.");
