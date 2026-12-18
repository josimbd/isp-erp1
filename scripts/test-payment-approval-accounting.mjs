#!/usr/bin/env node
// Actual approval/reassignment route SQL and shared accounting helper, with
// synthetic staff sessions and in-memory SQLite only. No external calls.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {resolve,dirname} from "node:path";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

let active;
const modules=new Map();
class SettlementError extends Error {constructor(message,status=409){super(message);this.status=status;}}
function load(file){
  file=resolve(file);
  if(modules.has(file))return modules.get(file);
  const exports={};modules.set(file,exports);
  const code=ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  Function("exports","require",code)(exports,specifier=>{
    if(specifier.endsWith("/auth.server"))return {
      getStaffSession:async()=>active.actor,
      hasPermission:(_session,permission)=>!active.deniedPermissions.has(permission),
      isSameOrigin:()=>active.sameOrigin,
    };
    if(specifier.endsWith("/payment-settlement.server"))return {
      getPaymentSettlementScope:async(_db,customerId)=>({allowed:!active.deniedCustomers.has(customerId)}),
      SettlementError,
      PaymentSettlementEngine:{executeFinalSettlement:async()=>{throw new Error("Assigned receipts must be tested through the canonical engine suite");}},
    };
    if(!specifier.startsWith("."))throw new Error("Unexpected test dependency: "+specifier);
    return load(resolve(dirname(file),specifier+".ts"));
  });
  return exports;
}
const approval=load("app/routes/api.payment-approvals.tsx");
const reassignment=load("app/routes/api.payment-reassignment-approvals.tsx");
const auditMigration=readFileSync("migrations/0012_rbac_payment_approvals.sql","utf8");
const auditSchema=auditMigration.slice(auditMigration.indexOf("CREATE TABLE IF NOT EXISTS erp_audit_logs ("),auditMigration.indexOf("CREATE INDEX IF NOT EXISTS idx_erp_audit_actor_time"));
assert.match(auditSchema,/action TEXT NOT NULL/);
const matching=readFileSync("migrations/0029_customer_payment_matching.sql","utf8");
const matchingSchema=matching.slice(matching.indexOf("CREATE TABLE IF NOT EXISTS payment_reference_registry ("),matching.indexOf("INSERT OR IGNORE INTO permissions"));
globalThis.fetch=()=>{throw new Error("No network calls permitted in accounting fixtures");};

function fixture({applied=true,caches=true,advance=true}={}){
  const sql=new DatabaseSync(":memory:");
  sql.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT NOT NULL,is_active INTEGER NOT NULL DEFAULT 1);
    INSERT INTO staff(id,role) VALUES(1,'admin'),(2,'admin'),(3,'super_admin');
    CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,archived_at TEXT);
    INSERT INTO customers VALUES(1,'First fixture',NULL),(2,'Second fixture',NULL);
    CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER NOT NULL,amount REAL NOT NULL,status TEXT,paid_date TEXT,archived_at TEXT
      ${caches?",paid_amount REAL NOT NULL DEFAULT 0,due_amount REAL NOT NULL DEFAULT 0":""});
    INSERT INTO invoices(id,customer_id,amount,status) VALUES(1,1,525,'unpaid'),(2,2,525,'unpaid');
    CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER NOT NULL,customer_id INTEGER NOT NULL,amount REAL NOT NULL,
      ${advance?"advance_amount REAL NOT NULL DEFAULT 0,":""}discount_amount REAL NOT NULL DEFAULT 0,payment_method TEXT NOT NULL,
      transaction_id TEXT UNIQUE,reference TEXT,notes TEXT,payment_status TEXT NOT NULL,payment_date TEXT,
      entry_by INTEGER,received_by INTEGER,approved_by INTEGER,approved_at TEXT,entered_customer_code TEXT,payer_name TEXT,payer_phone TEXT
      ${applied?",applied_amount REAL":""});
    CREATE TABLE finance_accounts(id INTEGER PRIMARY KEY,account_name TEXT NOT NULL,status TEXT NOT NULL);
    INSERT INTO finance_accounts VALUES(1,'cash','active'),(2,'bkash','active');
    CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,account_id INTEGER NOT NULL,direction TEXT NOT NULL,
      amount REAL NOT NULL,currency TEXT NOT NULL,entry_type TEXT NOT NULL,reference_type TEXT NOT NULL,reference_id TEXT NOT NULL,
      description TEXT,created_by INTEGER);
    ${auditSchema}
    ${matchingSchema}
  `);
  sql.exec(readFileSync("migrations/2026-12-11-daily-collection-admin-approval.sql","utf8"));
  if(caches)sql.exec("UPDATE invoices SET due_amount=amount");
  const f={sql,actor:{staffId:2,role:"admin"},deniedPermissions:new Set(),deniedCustomers:new Set(),sameOrigin:true,beforeBatch:null,maxBindings:0,maxSqlBytes:0};
  function statement(query,bindings=[]){
    assert.ok(bindings.length<=100,"D1 maximum100 bound parameters per statement");
    const bytes=Buffer.byteLength(query,"utf8");
    assert.ok(bytes<=100_000,"D1 maximum100,000 SQL bytes per statement");
    f.maxBindings=Math.max(f.maxBindings,bindings.length);f.maxSqlBytes=Math.max(f.maxSqlBytes,bytes);
    return {
      bind:(...args)=>statement(query,args),
      first:async field=>{const row=sql.prepare(query).get(...bindings);return field?row?.[field]??null:row??null;},
      all:async()=>({results:sql.prepare(query).all(...bindings)}),
      run:async()=>({meta:sql.prepare(query).run(...bindings)}),
    };
  }
  f.env={DB:{prepare:statement,batch:async statements=>{
    if(f.beforeBatch){const hook=f.beforeBatch;f.beforeBatch=null;hook();}
    sql.exec("BEGIN IMMEDIATE");
    try{const result=[];for(const statement of statements)result.push(await statement.run());sql.exec("COMMIT");return result;}
    catch(error){sql.exec("ROLLBACK");throw error;}
  }}};
  f.payment=(amount,{id,invoice=1,customer=invoice,discount=0,advance:extra=0,status="pending",method="cash",entry=1,receiver=1}={})=>{
    const inserted=sql.prepare("INSERT INTO payments(id,invoice_id,customer_id,amount"+(advance?",advance_amount":"")+",discount_amount,payment_method,transaction_id,payment_status,entry_by,received_by,entered_customer_code,payer_phone) VALUES(?,?,?,?"+(advance?",?":"")+",?,?,?,?,?,?,?,?)")
      .run(id??null,invoice,customer,amount,...(advance?[extra]:[]),discount,method,crypto.randomUUID(),status,entry,receiver,"LEGACY-"+customer,"01700000001");
    return Number(inserted.lastInsertRowid);
  };
  f.ledger=(paymentId,amount,{account=1,currency="BDT"}={})=>sql.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id) VALUES(?,'in',?,?,'customer_payment','payment',?)").run(account,amount,currency,String(paymentId));
  f.request=(paymentId,amount)=>Number(sql.prepare("INSERT INTO payment_reassignment_requests(request_number,payment_id,source_customer_id,source_invoice_id,target_customer_id,target_invoice_id,amount,reason,requested_by) VALUES(?,?,1,1,2,2,?,'Synthetic reassignment',1)").run(crypto.randomUUID(),paymentId,amount).lastInsertRowid);
  f.invoice=id=>({...sql.prepare("SELECT amount,status,paid_amount,due_amount,paid_date FROM invoices WHERE id=?").get(id)});
  f.cash=()=>sql.prepare("SELECT COALESCE(SUM(CASE WHEN direction='out' THEN -amount ELSE amount END),0) total FROM finance_ledger_entries").get().total;
  f.snapshot=()=>Object.fromEntries(["payments","invoices","payment_reassignment_requests","finance_ledger_entries","erp_audit_logs","payment_reference_registry"].map(table=>[table,sql.prepare("SELECT * FROM "+table+" ORDER BY id").all().map(row=>({...row}))]));
  f.post=async(route,payload)=>{
    active=f;
    const response=await route.action({context:{cloudflare:{env:f.env}},request:new Request("https://fixture.invalid/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)})});
    return {status:response.status,...await response.json()};
  };
  f.approve=(id,extra={})=>f.post(approval,{payment_id:id,decision:"approve",...extra});
  f.bulk=(ids,extra={})=>f.post(approval,{payment_ids:ids,decision:"approve",...extra});
  f.move=(id,extra={})=>f.post(reassignment,{request_id:id,decision:"approve",...extra});
  return f;
}

let cases=0;
async function check(name,run){await run();cases++;console.log("PASS "+name);}
await check("out-of-scope, nonexistent and maker-denied approvals cannot alter a missing-cache schema",async()=>{
  for(const kind of ["scope","missing","maker","bulk_scope"]){
    const f=fixture({caches:false,advance:false}),id=f.payment(120);
    const before=f.snapshot(),schema=f.sql.prepare("PRAGMA table_info(invoices)").all();
    if(kind==="scope"||kind==="bulk_scope")f.deniedCustomers.add(1);
    if(kind==="maker"){f.actor.staffId=1;f.actor.role="manager";f.sql.exec("UPDATE staff SET role='manager' WHERE id=1");}
    const result=kind==="bulk_scope"?await f.bulk([id]):await f.approve(kind==="missing"?999:id);
    assert.equal(result.status,kind==="missing"?404:403,result.error);
    assert.deepEqual(f.sql.prepare("PRAGMA table_info(invoices)").all(),schema,"Denied identity/scope must not invoke schema preparation");
    assert.deepEqual(f.snapshot(),before);f.sql.close();
  }
});
await check("both reassignment customer scopes and identities are checked before missing-cache schema writes",async()=>{
  for(const kind of ["source_scope","target_scope","source_changed","target_identity"]){
    const f=fixture({caches:false,advance:false}),payment=f.payment(500,{discount:25,status:"completed"});
    f.ledger(payment,500);f.sql.exec("UPDATE invoices SET status='paid' WHERE id=1");const request=f.request(payment,500);
    if(kind==="source_scope")f.deniedCustomers.add(1);
    if(kind==="target_scope")f.deniedCustomers.add(2);
    if(kind==="source_changed")f.sql.exec("UPDATE payments SET payment_status='reversed' WHERE id=1");
    if(kind==="target_identity")f.sql.exec("UPDATE invoices SET customer_id=1 WHERE id=2");
    const before=f.snapshot(),schema=f.sql.prepare("PRAGMA table_info(invoices)").all(),result=await f.move(request);
    assert.equal(result.status,kind.endsWith("scope")?403:409,result.error);
    assert.deepEqual(f.sql.prepare("PRAGMA table_info(invoices)").all(),schema,"Reassignment must authorize both existing owners before schema preparation");
    assert.deepEqual(f.snapshot(),before);f.sql.close();
  }
});
await check("single, bulk and fresh-schema approvals project cash and optional applied amount",async()=>{
  for(const options of [{},{applied:false},{caches:false},{applied:false,advance:false}]){
    const f=fixture(options),id=f.payment(120);
    const result=await f.approve(id);assert.equal(result.status,200,result.error);
    assert.deepEqual(f.invoice(1),{amount:525,status:"partial",paid_amount:120,due_amount:405,paid_date:null});assert.equal(f.cash(),120);
    if(options.applied!==false)assert.equal(f.sql.prepare("SELECT applied_amount FROM payments WHERE id=?").get(id).applied_amount,120);
    const before=f.snapshot();assert.equal((await f.approve(id)).status,409);assert.deepEqual(f.snapshot(),before);
    f.sql.close();
  }
});
await check("cash, discounts and advances use separate persisted totals",async()=>{
  const f=fixture(),id=f.payment(500,{discount:25,advance:125});
  assert.equal((await f.bulk([id])).status,200);
  assert.equal(f.invoice(1).status,"paid");assert.equal(f.invoice(1).paid_amount,500);assert.equal(f.invoice(1).due_amount,0);assert.equal(f.cash(),625);
  assert.equal(f.sql.prepare("SELECT applied_amount FROM payments WHERE id=?").get(id).applied_amount,500);
  const advance=f.payment(0,{advance:12.5});assert.equal((await f.approve(advance)).status,200);assert.equal(f.cash(),637.5);assert.equal(f.invoice(1).paid_amount,500);
  f.sql.close();
  const cents=fixture(),fraction=cents.payment(.1,{advance:.2});assert.equal((await cents.approve(fraction)).status,200);assert.equal(cents.cash(),.3);cents.sql.close();
});
await check("documented opening receipt remains counted once",async()=>{
  const f=fixture(),old=f.payment(120,{status:"completed"});f.ledger(old,120);f.sql.exec("UPDATE invoices SET paid_amount=120,due_amount=405,status='partial' WHERE id=1");
  const next=f.payment(380);assert.equal((await f.approve(next)).status,200);assert.equal(f.invoice(1).paid_amount,500);assert.equal(f.invoice(1).due_amount,25);assert.equal(f.cash(),500);
  assert.equal(f.sql.prepare("SELECT applied_amount FROM payments WHERE id=?").get(old).applied_amount,null,"No historical applied_amount backfill");f.sql.close();
});
await check("unexplained opening, bad pending precision, cross-customer allocations and over-reservation refuse atomically",async()=>{
  for(const change of [
    f=>f.sql.exec("UPDATE invoices SET paid_amount=120 WHERE id=1"),
    f=>f.sql.exec("UPDATE invoices SET status='paid' WHERE id=1"),
    f=>f.sql.exec("UPDATE payments SET amount=120.001 WHERE id=1"),
    f=>f.payment(1,{customer:2,status:"completed"}),
    f=>f.payment(500),
  ]){
    const f=fixture(),id=f.payment(120);change(f);const before=f.snapshot();
    assert.equal((await f.approve(id)).status,409);assert.deepEqual(f.snapshot(),before);f.sql.close();
  }
});
await check("single approval refuses a concurrent cash, method, invoice or opening-cache edit",async()=>{
  for(const change of [
    "UPDATE payments SET amount=400 WHERE id=1",
    "UPDATE payments SET payment_method='bkash' WHERE id=1",
    "UPDATE payments SET invoice_id=2,customer_id=2 WHERE id=1",
    "UPDATE invoices SET paid_amount=20 WHERE id=1",
  ]){
    const f=fixture(),id=f.payment(120);let raced;
    f.beforeBatch=()=>{f.sql.exec(change);raced=f.snapshot();};
    const result=await f.approve(id);assert.equal(result.status,409,result.error);assert.deepEqual(f.snapshot(),raced);assert.equal(f.cash(),0);f.sql.close();
  }
});
await check("same-actor concurrent approval cannot rewrite caches or append audit/ledger",async()=>{
  const f=fixture(),id=f.payment(120);let raced;
  f.beforeBatch=()=>{f.sql.exec("UPDATE payments SET payment_status='completed',approved_by=2 WHERE id=1; UPDATE invoices SET paid_amount=120,due_amount=405,status='partial',paid_date='historical-marker' WHERE id=1");f.ledger(id,120);raced=f.snapshot();};
  assert.equal((await f.approve(id)).status,409);assert.deepEqual(f.snapshot(),raced);f.sql.close();
});
await check("100 selected payments stay within D1 binding/query limits and commit all together",async()=>{
  const f=fixture(),ids=Array.from({length:100},()=>f.payment(1));
  const result=await f.bulk(ids);assert.equal(result.status,200,result.error);
  assert.equal(f.invoice(1).paid_amount,100);assert.equal(f.invoice(1).due_amount,425);assert.equal(f.cash(),100);
  assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM payments WHERE payment_status='completed'").get().n,100);
  assert.equal(f.maxBindings,100);assert.ok(f.maxSqlBytes<=100_000);
  console.log("  D1 bounds: "+f.maxBindings+" binds; "+f.maxSqlBytes+" UTF-8 SQL bytes maximum.");f.sql.close();
});
await check("100-payment bulk race refuses every row when one financial snapshot changes",async()=>{
  const f=fixture(),ids=Array.from({length:100},()=>f.payment(1));let raced;
  f.beforeBatch=()=>{f.sql.exec("UPDATE payments SET amount=2 WHERE id=50");raced=f.snapshot();};
  assert.equal((await f.bulk(ids)).status,409);assert.deepEqual(f.snapshot(),raced);assert.equal(f.cash(),0);
  assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM payments WHERE payment_status='pending'").get().n,100);f.sql.close();
});
await check("one discrepant invoice refuses a multi-invoice bulk approval without partial completion",async()=>{
  const f=fixture(),ids=[f.payment(120),f.payment(120,{invoice:2})];f.sql.exec("UPDATE invoices SET paid_amount=1 WHERE id=2");const before=f.snapshot();
  assert.equal((await f.bulk(ids)).status,409);assert.deepEqual(f.snapshot(),before);f.sql.close();
});
await check("maker, permission, scope, origin and rejection behavior is preserved",async()=>{
  const f=fixture(),id=f.payment(120),before=f.snapshot();
  f.actor.staffId=1;f.actor.role="manager";f.sql.exec("UPDATE staff SET role='manager' WHERE id=1");
  assert.equal((await f.approve(id)).status,403);f.actor.staffId=2;f.actor.role="admin";
  f.deniedPermissions.add("payments.approve");assert.equal((await f.approve(id)).status,403);f.deniedPermissions.clear();
  f.deniedCustomers.add(1);assert.equal((await f.approve(id)).status,403);f.deniedCustomers.clear();
  f.sameOrigin=false;assert.equal((await f.approve(id)).status,403);f.sameOrigin=true;assert.deepEqual(f.snapshot(),before);
  assert.equal((await f.approve(id,{decision:"reject"})).status,200);assert.equal(f.cash(),0);assert.equal(f.invoice(1).paid_amount,0);assert.equal(f.invoice(1).due_amount,525);f.sql.close();
});

await check("Admin and Super Admin may approve exact own ordinary collections; audit and cleanup are atomic",async()=>{
  for(const [actor,role,bulk] of [[1,"admin",false],[3,"super_admin",true]]){
    const f=fixture();f.actor={staffId:actor,role};
    const ids=[f.payment(120,{entry:actor,receiver:actor})];
    if(bulk)ids.push(f.payment(50,{entry:1,receiver:actor}),f.payment(25,{entry:actor,receiver:2}),f.payment(10,{entry:1,receiver:2}));
    const result=bulk?await f.bulk(ids):await f.approve(ids[0]);assert.equal(result.status,200,result.error);
    assert.equal(f.cash(),bulk?205:120);
    assert.equal(f.invoice(1).paid_amount,bulk?205:120);
    assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM daily_collection_review_context").get().n,0);
    assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM erp_audit_logs WHERE json_extract(after_json,'$.self_approval')=1").get().n,bulk?3:1);
    assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM payments WHERE approved_by=? AND payment_status='completed'").get(actor).n,ids.length);
    const before=f.snapshot();assert.equal((await f.bulk(ids)).status,409);assert.deepEqual(f.snapshot(),before);f.sql.close();
  }
});
await check("manager/staff self-review and Admin self-rejection remain denied; others still review within scope",async()=>{
  for(const role of ["manager","billing_staff","admin"]){
    const f=fixture();f.actor={staffId:1,role};f.sql.prepare("UPDATE staff SET role=? WHERE id=1").run(role);
    const id=f.payment(120,{entry:1,receiver:1}),other=f.payment(30,{entry:2,receiver:2}),before=f.snapshot();
    if(role==="admin")assert.equal((await f.approve(id,{decision:"reject"})).status,403);
    else {assert.equal((await f.approve(id)).status,403);assert.equal((await f.bulk([id,other])).status,403);}
    assert.deepEqual(f.snapshot(),before);assert.equal((await f.approve(other)).status,200);
    assert.equal(f.cash(),30);f.sql.close();
  }
});
await check("database denies direct self-approval without exact context; role change and audit failure roll back",async()=>{
  for(const race of ["role","audit"]){
    const f=fixture();f.actor={staffId:1,role:"admin"};const id=f.payment(120,{entry:1,receiver:1});
    assert.throws(()=>f.sql.exec("UPDATE payments SET payment_status='completed',approved_by=1 WHERE id=1"),/Independent payment review required/);
    f.beforeBatch=()=>{if(race==="role")f.sql.exec("UPDATE staff SET role='manager' WHERE id=1");else f.sql.exec("CREATE TRIGGER fixture_audit_failure BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(ABORT,'fixture audit refusal'); END");};
    const before=f.snapshot();assert.equal((await f.approve(id)).status,500);assert.deepEqual(f.snapshot(),before);
    assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM daily_collection_review_context").get().n,0);
    assert.equal(f.cash(),0);f.sql.close();
  }
});
function transferable(options){
  const f=fixture(options),id=f.payment(500,{discount:25,advance:options?.advance===false?0:100,status:"completed"});
  const cash=options?.advance===false?500:600;f.ledger(id,cash);
  f.sql.exec("UPDATE invoices SET paid_amount=500,due_amount=0,status='paid',paid_date='2026-01-01' WHERE id=1");
  if(options?.applied!==false)f.sql.prepare("UPDATE payments SET applied_amount=500 WHERE id=?").run(id);
  f.paymentId=id;f.requestId=f.request(id,500);f.receiptCash=cash;return f;
}
await check("reassignment projects source and target after reversal, without counting advance as invoice cash",async()=>{
  for(const options of [{},{applied:false},{applied:false,advance:false}]){
    const f=transferable(options),result=await f.move(f.requestId);assert.equal(result.status,200,result.error);
    assert.deepEqual(f.invoice(1),{amount:525,status:"unpaid",paid_amount:0,due_amount:525,paid_date:null});
    assert.equal(f.invoice(2).paid_amount,500);assert.equal(f.invoice(2).due_amount,0);assert.equal(f.invoice(2).status,"paid");assert.equal(f.cash(),f.receiptCash);
    const replacement=f.sql.prepare("SELECT * FROM payments WHERE transaction_id=?").get(result.new_payment_id);
    assert.equal(replacement.amount,500);assert.equal(replacement.entered_customer_code,"LEGACY-1");assert.equal(replacement.payer_phone,"01700000001");
    if(options.applied!==false){assert.equal(replacement.applied_amount,500);assert.equal(f.sql.prepare("SELECT applied_amount FROM payments WHERE id=?").get(f.paymentId).applied_amount,500);}
    assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM finance_ledger_entries").get().n,3);
    const before=f.snapshot();assert.equal((await f.move(f.requestId)).status,409);assert.deepEqual(f.snapshot(),before);f.sql.close();
  }
});
await check("concurrent no-op reassignment cannot reproject either invoice or post a second receipt",async()=>{
  for(const change of [
    "UPDATE invoices SET amount=100 WHERE id=2",
    "UPDATE payment_reassignment_requests SET status='approved',reviewed_by=2 WHERE id=1",
    "UPDATE payment_reassignment_requests SET amount=400 WHERE id=1",
    "UPDATE payments SET payment_status='reversed' WHERE id=1",
    "UPDATE finance_ledger_entries SET amount=599 WHERE id=1",
    "UPDATE invoices SET paid_amount=1 WHERE id=2",
  ]){
    const f=transferable();let raced;
    f.beforeBatch=()=>{f.sql.exec(change);raced=f.snapshot();};
    const result=await f.move(f.requestId);assert.equal(result.status,409,result.error);assert.deepEqual(f.snapshot(),raced);f.sql.close();
  }
});
await check("reassignment rejects undocumented source/target balances and mismatched original cash ledger",async()=>{
  for(const change of [
    "UPDATE invoices SET paid_amount=525 WHERE id=1",
    "UPDATE invoices SET paid_amount=120 WHERE id=2",
    "UPDATE finance_ledger_entries SET amount=500 WHERE id=1",
    "INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id) VALUES(1,'in',600,'BDT','customer_payment','payment','1')",
  ]){
    const f=transferable();f.sql.exec(change);const before=f.snapshot();
    assert.equal((await f.move(f.requestId)).status,409);assert.deepEqual(f.snapshot(),before);f.sql.close();
  }
});
await check("reassignment ledger failure rolls back request, reversal, replacement, audit and both invoice totals",async()=>{
  const f=transferable();f.sql.exec("CREATE TRIGGER fixture_ledger_failure BEFORE INSERT ON finance_ledger_entries WHEN NEW.entry_type='payment_reassignment_settlement' BEGIN SELECT RAISE(ABORT,'synthetic ledger refusal'); END");
  const before=f.snapshot();assert.equal((await f.move(f.requestId)).status,500);assert.deepEqual(f.snapshot(),before);f.sql.close();
});
await check("independent reassignment reviewer remains required",async()=>{
  const f=transferable(),before=f.snapshot();f.actor.staffId=1;assert.equal((await f.move(f.requestId)).status,403);f.actor.staffId=2;
  f.deniedPermissions.add("payments.reassign.approve");assert.equal((await f.move(f.requestId)).status,403);f.deniedPermissions.clear();assert.deepEqual(f.snapshot(),before);
  assert.equal((await f.move(f.requestId,{decision:"reject"})).status,200);assert.equal(f.sql.prepare("SELECT payment_status FROM payments WHERE id=?").get(f.paymentId).payment_status,"completed");assert.equal(f.cash(),600);f.sql.close();
});
console.log("PASS "+cases+" actual-route accounting scenarios; exact mutation fences, all-or-none100-selection approval, schema capabilities, financial races and reversal projections verified locally.");
