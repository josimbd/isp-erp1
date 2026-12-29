// Real route, authorization, list guards and D1-style transactions against synthetic data.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

const {outputFiles} = await build({stdin:{contents:`
  export {action} from "./app/routes/api.payment-cancel.tsx";
  export {receiptCancellationOptions} from "./app/lib/receive-cancel.server.ts";
  export {invoiceCustomerDue,profileInvoices} from "./app/lib/invoice-editor.server.ts";
`,resolveDir:process.cwd()},bundle:true,format:"esm",platform:"node",write:false});
const {action,receiptCancellationOptions,invoiceCustomerDue,profileInvoices} =
  await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].contents).toString("base64"));
const role = {staffId:3,role:"manager",permissions:["payments.view","customers.view","billing.view","payments.approve","payments.refund"]};
const token = "f".repeat(64);
function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,role TEXT,is_active INTEGER);
    CREATE TABLE hrm_staff_account_controls(staff_id,login_enabled,revoked_after_ms);
    CREATE TABLE roles(id INTEGER PRIMARY KEY,is_active INTEGER);
    CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT);
    CREATE TABLE staff_role_assignments(staff_id,role_id);
    CREATE TABLE role_permissions(role_id,permission_id,allowed);
    CREATE TABLE hrm_staff_permission_overrides(staff_id,permission_id,allowed);
    CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
    CREATE TABLE enterprise_staff_scopes(staff_id,branch_id,pop_id);
    CREATE TABLE customers(id INTEGER PRIMARY KEY,name,client_code,username,package_id,monthly_bill,status,mikrotik_router_id);
    CREATE TABLE packages(id INTEGER PRIMARY KEY,name,mikrotik_router_id,price,mikrotik_profile_name,is_active);
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active,branch_id,pop_id);
    CREATE TABLE customer_network_devices(customer_id,router_id,status);
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE payment_transfer_requests(status,approved_by,requested_by,created_at);
    CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,amount REAL,status,paid_date,due_date,issue_date,billing_period,
      invoice_number,package_id,notes,billing_run_id,created_at,payment_method,advance_applied,paid_amount,due_amount,discount);
    CREATE TABLE payments(id INTEGER PRIMARY KEY,customer_id,invoice_id,transaction_id,reference,amount REAL,discount_amount REAL,
      advance_amount REAL,payment_status,payment_method,approved_at,entry_by,approved_by,received_by,payment_date);
    CREATE TABLE payment_change_history(payment_id INTEGER NOT NULL REFERENCES payments(id),field_name TEXT NOT NULL,old_value,new_value,changed_by);
    CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id TEXT,before_json,after_json);
    CREATE TABLE payment_settlements(payment_id,invoice_id);
    CREATE TABLE invoice_tariff_settlements(payment_id,invoice_id);
    CREATE TABLE accounting_vouchers(source_entry);
    CREATE TABLE collector_cash_handovers(payment_id);
    CREATE TABLE wallet_unused_returns(invoice_id);
    CREATE TABLE branch_pop_ledger_entries(invoice_id);
    CREATE TABLE client_pgw_payments(invoice_id);
    CREATE TABLE gateway_transactions(invoice_id);
    CREATE TABLE unmatched_payments(assigned_invoice_id);
    CREATE TABLE payment_reassignment_requests(payment_id,status,source_invoice_id,target_invoice_id);
    CREATE TABLE payment_checkout_attempts(invoice_id,status);
    CREATE TABLE tenant_installation_state(tenant_id);
    CREATE TABLE branches(id INTEGER PRIMARY KEY);
    CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id);
    INSERT INTO branches VALUES(5);
    INSERT INTO pops VALUES(6,5);
    INSERT INTO staff VALUES(1,'Entry','','staff',1),(2,'Approval','','admin',1),(3,'Reviewer','','manager',1);
    INSERT INTO roles VALUES(1,1);
    INSERT INTO staff_role_assignments VALUES(3,1);
    INSERT INTO staff_branch_scopes VALUES(3,5,6);
    INSERT INTO enterprise_staff_scopes VALUES(3,5,6);
    INSERT INTO customers VALUES(1,'Fixture','TEST','fixture',1,500,'active',4);
    INSERT INTO erp_mikrotik_routers VALUES(4,1,5,6);
    INSERT INTO invoices(id,customer_id,amount,status,paid_date,due_date,invoice_number,issue_date)
      VALUES(7,1,500,'paid','2026-11-23','2099-12-01','BILL-7','2026-11-01');
    INSERT INTO payments VALUES(11,1,7,'tx-11','ref-11',480.75,19.25,0,'completed','cash','2026-11-23',1,2,1,'2026-11-22');
    INSERT INTO erp_audit_logs VALUES(1,'payment.created','payments','payment','tx-11',NULL,'{}'),
      (2,'payment.completed','payments','payment','11',NULL,'{}');
  `);
  // Use the shipped ledger constraints, account-owner triggers and insufficient-cash check.
  for (const file of ["0013_finance_ledger_delete_approvals.sql","0016_branch_pop_finance_ownership.sql"]) {
    const sql = readFileSync("migrations/"+file,"utf8").replace(/INSERT OR IGNORE INTO (?:permissions|role_permissions)[^;]+;/g,"");
    sqlite.exec(sql);
  }
  sqlite.exec(`
    INSERT INTO finance_accounts(id,account_name,branch_id,pop_id) VALUES(9,'Cash',5,6);
    INSERT INTO finance_ledger_entries(id,account_id,direction,amount,entry_type,reference_type,reference_id,created_by)
      VALUES(16,9,'in',480.75,'customer_payment','payment','11',2);
  `);
  role.permissions.forEach((key,i)=>{
    sqlite.prepare("INSERT INTO permissions VALUES(?,?)").run(i+1,key);
    sqlite.prepare("INSERT INTO role_permissions VALUES(1,?,1)").run(i+1);
  });
  function prepare(sql, args=[]) {
    return {
      bind(...args){assert.ok(args.length<=100);return prepare(sql,args);},
      async first(){return sqlite.prepare(sql).get(...args)??null;},
      async all(){return {results:sqlite.prepare(sql).all(...args)};},
      async run(){return {meta:sqlite.prepare(sql).run(...args)};}
    };
  }
  const DB = {prepare,before:null,async batch(statements){
    if(this.before)this.before();
    sqlite.exec("BEGIN");
    try {
      const results=[];
      for (const query of statements) results.push(await query.run());
      sqlite.exec("COMMIT");
      return results;
    } catch(error){sqlite.exec("ROLLBACK");throw error;}
  }};
  const env={DB,PAYMENT_POLICY_MODE:"owner_standalone",CACHE:{async get(key){
    return key==="auth:session:"+token?JSON.stringify({staffId:3,createdAt:Date.now()-500}):null;
  }}};
  return {env,sqlite,DB,all:sql=>sqlite.prepare(sql).all().map(row=>({...row}))};
}
function installedFixture() {
  const f=fixture();
  f.sqlite.exec(`
    ALTER TABLE payments ADD COLUMN applied_amount REAL;
    CREATE TABLE customer_advance_ledger(reference_type,reference_id);
    UPDATE invoices SET paid_amount=500,due_amount=0,discount=0,advance_applied=0;
  `);
  f.sqlite.exec(readFileSync("scripts/fixtures/daily-collection-reversal.sql","utf8"));
  return f;
}
const shown = {id:11,invoice_id:7,amount:480.75,discount_amount:19.25,payment_status:"completed"};
const options = f=>receiptCancellationOptions(f.env,role,1,null,null,[shown]);
async function body(f) {
  const expected_snapshot=(await options(f))[11];
  assert.match(expected_snapshot,/^[a-f0-9]{64}$/);
  return {customer_id:1,invoice_id:7,payment_id:11,expected_snapshot,confirm:true,reason:"  Duplicate entry  "};
}
async function submit(f, input, origin="https://example.invalid"){
  const request = new Request("https://example.invalid/api/payments/cancel",{method:"POST",headers:{
    "Content-Type":"application/json",Authorization:"Bearer "+token,Origin:origin},body:JSON.stringify(input)});
  const response=await action({request,context:{cloudflare:{env:f.env}}});
  assert.match(response.headers.get("Cache-Control"),/no-store/);
  return response.status;
}
{
  const f=fixture(),input=await body(f);
  assert.equal(await invoiceCustomerDue(f.DB,role,1),0);
  assert.deepEqual(await receiptCancellationOptions(f.env,role,1,null,null,[{...shown,amount:500}]),{});
  assert.deepEqual(await receiptCancellationOptions(f.env,role,1,"2099-01-01",null,[shown]),{});
  assert.equal(await submit(f,input,"https://other.invalid"),403);
  for(const invalid of [{reason:"   "},{reason:"a".repeat(501)},{confirm:false},{payment_id:"11"},{customer_id:0}])
    assert.equal(await submit(f,{...input,...invalid}),400);
  for(const invalid of [{invoice_id:99},{customer_id:2},{expected_snapshot:"0".repeat(64)}])
    assert.equal(await submit(f,{...input,...invalid}),409);
  assert.equal(await submit(f,input),200);
  assert.equal(await submit(f,input),409);
  assert.deepEqual(f.all("SELECT amount,discount_amount,payment_status,approved_by,reference FROM payments"),
    [{amount:480.75,discount_amount:19.25,payment_status:"reversed",approved_by:2,reference:"ref-11"}]);
  assert.deepEqual(f.all("SELECT status,paid_date,paid_amount,due_amount FROM invoices"),[{status:"unpaid",paid_date:null,paid_amount:0,due_amount:500}]);
  assert.deepEqual(f.all("SELECT amount,direction,account_id,branch_id,pop_id FROM finance_ledger_entries ORDER BY id"),
    ["in","out"].map(direction=>({amount:480.75,direction,account_id:9,branch_id:5,pop_id:6})));
  const log=f.all("SELECT * FROM erp_audit_logs WHERE action='payment.receipt.cancelled'");
  assert.equal(log.length,1);assert.equal(log[0].actor_staff_id,3);
  assert.equal(JSON.parse(log[0].after_json).reason,"Duplicate entry");
  assert.equal(JSON.parse(log[0].before_json).amount,480.75);
  assert.equal(f.all("SELECT * FROM payment_change_history").length,1);
  assert.equal(await invoiceCustomerDue(f.DB,role,1),500);
  const next=await profileInvoices(f.DB,role,1), bill=next.invoices[0];
  assert.equal(bill.due,500);assert.equal(bill.reserved_balance,500);assert.equal(bill.completed_amount,0);
  assert.equal(bill.financial_editable,true);
  assert.deepEqual(await options(f),{});
}
{
  const f=fixture();
  f.sqlite.exec("UPDATE invoices SET amount=550; INSERT INTO payments VALUES(12,1,7,'tx-12',NULL,45,5,0,'completed','cash','2026-11-24',1,2,1,'2026-11-23')");
  assert.equal(await submit(f,await body(f)),200);
  assert.equal(f.all("SELECT status FROM invoices")[0].status,"partial");
  assert.equal(await invoiceCustomerDue(f.DB,role,1),500);
}
{
  const f=fixture(),input=await body(f);
  f.sqlite.exec("UPDATE role_permissions SET allowed=0 WHERE permission_id=5");
  assert.equal(await submit(f,input),403);
  f.sqlite.exec("UPDATE staff SET role='admin' WHERE id=3; UPDATE finance_accounts SET branch_id=NULL,pop_id=NULL; UPDATE finance_ledger_entries SET branch_id=NULL,pop_id=NULL");
  // Changing a title does not grant global access while a POP assignment remains.
  assert.equal(await submit(f,input),403);
  f.sqlite.exec("DELETE FROM staff_branch_scopes WHERE staff_id=3; DELETE FROM enterprise_staff_scopes WHERE staff_id=3");
  const adminOptions=await receiptCancellationOptions(f.env,{...role,role:"admin",permissions:["*"]},1,null,null,[shown]);
  assert.equal(await submit(f,{...input,expected_snapshot:adminOptions[11]}),200);
}
{
  const f=fixture();f.sqlite.exec("UPDATE invoices SET due_date='2000-01-01',amount=700,status='partial',paid_date=NULL");
  assert.equal(await submit(f,await body(f)),200);
  assert.equal(f.all("SELECT status FROM invoices")[0].status,"overdue");
  assert.equal(await invoiceCustomerDue(f.DB,role,1),700);
}
for (const sql of [
  "UPDATE payments SET entry_by=3","UPDATE payments SET received_by=3","UPDATE payments SET payment_method='bank'",
  "UPDATE payments SET advance_amount=5","UPDATE invoices SET archived_at='2026-01-01'","UPDATE customers SET archived_at='2026-01-01'",
  "UPDATE invoices SET amount=600","UPDATE invoices SET advance_applied=10","UPDATE invoices SET paid_amount=500",
  "UPDATE payments SET payment_status='pending'","UPDATE staff SET role='accounts' WHERE id=3","UPDATE roles SET is_active=0",
  "UPDATE enterprise_staff_scopes SET pop_id=77","UPDATE staff_branch_scopes SET branch_id=77",
  "UPDATE role_permissions SET allowed=0 WHERE permission_id=5","INSERT INTO hrm_staff_permission_overrides VALUES(3,5,0)",
  "INSERT INTO hrm_staff_account_controls VALUES(3,0,0)","INSERT INTO settings VALUES('staff_list_layout_v1:clients','{}')",
  "UPDATE erp_audit_logs SET action='payment.unknown'","UPDATE finance_ledger_entries SET amount=470",
  "INSERT INTO payment_settlements VALUES(11,7)","INSERT INTO invoice_tariff_settlements VALUES(11,7)",
  "INSERT INTO wallet_unused_returns VALUES(7)","INSERT INTO payment_reassignment_requests VALUES(11,'pending',7,8)",
  "INSERT INTO payment_checkout_attempts VALUES(7,'verified')","INSERT INTO accounting_vouchers VALUES(16)",
  "INSERT INTO collector_cash_handovers VALUES(11)","INSERT INTO branch_pop_ledger_entries VALUES(7)",
  "INSERT INTO gateway_transactions VALUES(7)","INSERT INTO client_pgw_payments VALUES(7)","INSERT INTO unmatched_payments VALUES(7)",
  "UPDATE erp_mikrotik_routers SET pop_id=8; UPDATE enterprise_staff_scopes SET pop_id=8",
  "INSERT INTO payments VALUES(12,1,7,'tx-12',NULL,0,0,20,'pending','cash',NULL,1,NULL,1,'2026-11-24')"
]) {
  const f=fixture(),input=await body(f);
  f.DB.before=()=>f.sqlite.exec(sql);
  assert.equal(await submit(f,input),409,sql);
  assert.equal(f.all("SELECT * FROM finance_ledger_entries").length,1,sql);
  assert.equal(f.all("SELECT * FROM payment_change_history").length,0,sql);
  assert.equal(f.all("SELECT * FROM erp_audit_logs").length,2,sql);
}
for(const sql of [
  "CREATE TRIGGER fail_audit BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(ABORT,'test'); END",
  "INSERT INTO finance_ledger_entries(account_id,direction,amount,entry_type,reference_type,reference_id) VALUES(9,'out',1,'transfer','test','other')"
]) {
  const f=fixture(),input=await body(f);f.sqlite.exec(sql);
  assert.equal(await submit(f,input),503);
  assert.equal(f.all("SELECT * FROM payments")[0].payment_status,"completed");
  assert.equal(f.all("SELECT * FROM invoices")[0].status,"paid");
  assert.equal(f.all("SELECT * FROM payment_change_history").length,0);
}
{
  const f=fixture(),input=await body(f);
  f.env.PAYMENT_POLICY_MODE="central_managed"; f.env.PAYMENT_POLICY_TENANT_ID="fixture"; f.env.PAYMENT_POLICY_DB={};
  f.sqlite.exec("INSERT INTO tenant_installation_state VALUES('other')");
  assert.notEqual(await submit(f,input),200);
  assert.equal(f.all("SELECT * FROM payments")[0].payment_status,"completed");
}

// The installed trigger owns posting and recomputation. A second debit would
// violate the original unique key and roll the entire batch back.
for(const [amount,partial] of [[500,false],[550,true]]) {
  const f=installedFixture();
  if(partial) f.sqlite.exec(`
    UPDATE invoices SET amount=550,paid_amount=550;
    INSERT INTO payments(id,customer_id,invoice_id,amount,discount_amount,applied_amount,advance_amount,payment_status)
      VALUES(12,1,7,45,5,45,0,'completed');
    UPDATE payments SET applied_amount=amount;
  `);
  const input=await body(f);
  assert.equal(await submit(f,input),200);
  assert.equal(await submit(f,input),409);
  assert.deepEqual(f.all("SELECT payment_id,actor_id,reason FROM daily_collection_reversals"),[{payment_id:11,actor_id:3,reason:"Duplicate entry"}]);
  assert.deepEqual(f.all("SELECT status,paid_date,amount,paid_amount,due_amount FROM invoices"),
    [{status:partial?"partial":"unpaid",paid_date:null,amount,paid_amount:partial?50:0,due_amount:500}]);
  assert.deepEqual(f.all("SELECT amount,direction,account_id,branch_id,pop_id FROM finance_ledger_entries ORDER BY id"),
    ["in","out"].map(direction=>({amount:480.75,direction,account_id:9,branch_id:5,pop_id:6})));
  assert.equal(f.all("SELECT * FROM payment_change_history").length,1);
  const audit=f.all("SELECT action,before_json,after_json FROM erp_audit_logs WHERE actor_staff_id=3 ORDER BY rowid");
  assert.deepEqual(audit.map(x=>x.action),["payment.reversed","payment.receipt.cancelled"]);
  assert.equal(JSON.parse(audit[1].after_json).due_amount,500);
  assert.equal(JSON.parse(audit[1].before_json).paid_amount,amount);
  assert.equal(JSON.parse(audit[1].before_json).branch_id,5);
  assert.equal(JSON.parse(audit[1].before_json).pop_id,6);
  assert.equal(await invoiceCustomerDue(f.DB,role,1),500);
}
{
  const f=installedFixture();
  f.sqlite.exec("UPDATE invoices SET amount=700,status='partial',paid_amount=500,due_amount=200,paid_date=NULL,due_date='2000-01-01'");
  assert.equal(await submit(f,await body(f)),200);
  assert.deepEqual(f.all("SELECT status,paid_amount,due_amount FROM invoices"),[{status:"overdue",paid_amount:0,due_amount:700}]);
}
{
  const f=installedFixture();
  f.sqlite.exec("UPDATE invoices SET paid_amount=0,due_amount=0");
  assert.equal(await submit(f,await body(f)),200);
  assert.deepEqual(f.all("SELECT paid_amount,due_amount FROM invoices"),[{paid_amount:0,due_amount:500}]);
}
{
  const f=fixture();
  f.sqlite.exec("ALTER TABLE invoices DROP COLUMN paid_amount; ALTER TABLE invoices DROP COLUMN due_amount;");
  assert.equal(await submit(f,await body(f)),200);
  assert.equal(await invoiceCustomerDue(f.DB,role,1),500);
}
for(const sql of [
  "DROP TRIGGER daily_collection_reverse_posted",
  "DROP TABLE daily_collection_reversals",
  "DROP TABLE customer_advance_ledger",
  "UPDATE invoices SET paid_amount=499,due_amount=1",
  "UPDATE invoices SET paid_amount=500,due_amount=1",
  "UPDATE payments SET applied_amount=400",
  "INSERT INTO customer_advance_ledger VALUES('payment','11')",
]) {
  const f=installedFixture(),input=await body(f);
  f.sqlite.exec(sql);
  assert.deepEqual(await options(f),{},sql);
  assert.equal(await submit(f,input),409,sql);
  assert.equal(f.all("SELECT * FROM payments")[0].payment_status,"completed");
}
for(const [sql,status] of [
  ["DROP TRIGGER daily_collection_reverse_posted",409],
  ["UPDATE invoices SET paid_amount=0,due_amount=0",409],
  ["UPDATE payments SET applied_amount=480.75",409],
  ["UPDATE staff_branch_scopes SET pop_id=7",409],
  ["INSERT INTO customer_advance_ledger VALUES('payment','11')",409],
  ["DROP TRIGGER daily_collection_reverse_posted; CREATE TRIGGER daily_collection_reverse_posted AFTER INSERT ON daily_collection_reversals BEGIN UPDATE payments SET payment_status='reversed'; END",503],
  ["CREATE TRIGGER fail_audit BEFORE INSERT ON erp_audit_logs WHEN NEW.action='payment.receipt.cancelled' BEGIN SELECT RAISE(ABORT,'test'); END",503],
]) {
  const f=installedFixture(),input=await body(f);
  f.DB.before=()=>f.sqlite.exec(sql);
  assert.equal(await submit(f,input),status,sql);
  assert.equal(f.all("SELECT * FROM payments")[0].payment_status,"completed");
  assert.equal(f.all("SELECT * FROM invoices")[0].status,"paid");
  assert.equal(f.all("SELECT * FROM finance_ledger_entries").length,1);
  assert.equal(f.all("SELECT * FROM erp_audit_logs").length,2);
  assert.equal(f.all("SELECT * FROM payment_change_history").length,0);
  assert.equal(f.all("SELECT * FROM daily_collection_reversals").length,0);
}
console.log("PASS Receive Cancel: installed Daily Collection trigger and fresh installs, matching Branch/POP cash reversal, full and partial paid/due restoration, manual receipt scope, linked-payment locks, missing trigger, rollback, stale snapshots and replay.");
