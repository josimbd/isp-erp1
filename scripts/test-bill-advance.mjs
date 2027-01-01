// Run actual receive and approval actions with independent staff against an isolated ledger.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {DatabaseSync} from "node:sqlite";
import vm from "node:vm";
import {buildSync} from "esbuild";

const receiptModule={exports:{}};
const bundle=buildSync({entryPoints:["src/core/idempotency.ts"],write:false,bundle:true,platform:"node",format:"cjs"});
new Function("module",bundle.outputFiles[0].text)(receiptModule);

const db=new DatabaseSync(":memory:");
db.exec(`
  CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code,archived_at,mikrotik_router_id,package_id);
  CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id);
  CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active,branch_id,pop_id);
  CREATE TABLE customer_network_devices(customer_id,router_id,status);
  CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
  CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id);
  INSERT INTO pops VALUES(63,NULL),(64,NULL);
  ${readFileSync("migrations/2026-12-02-direct-pop-scopes.sql","utf8")}
  CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,amount,status,archived_at,paid_date);
  CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER NOT NULL,customer_id,amount,advance_amount REAL NOT NULL DEFAULT 0,discount_amount,payment_method,
    transaction_id UNIQUE,reference,notes,payment_status,payment_date,entry_by,received_by,entered_customer_code,payer_name,payer_phone,approved_by,approved_at);
  CREATE TABLE erp_audit_logs(actor_staff_id,action TEXT NOT NULL,module,entity_type,entity_id,after_json);
  CREATE TABLE finance_accounts(id INTEGER PRIMARY KEY,account_name,status);
  CREATE TABLE finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by);
  CREATE TABLE staff(id INTEGER PRIMARY KEY,name,role,is_active);
  CREATE TABLE payment_settlements(payment_id INTEGER PRIMARY KEY,status);
  INSERT INTO staff VALUES(1,'Collector','admin',1),(2,'Approver','admin',1);
  INSERT INTO customers(id,client_code,archived_at) VALUES(1,'TEST',NULL);
  INSERT INTO invoices VALUES(1,1,525,'unpaid',NULL,NULL);
  INSERT INTO finance_accounts VALUES(1,'cash','active');
`);
// Use the canonical matching tables and indexes, without reapplying legacy ALTERs or old triggers.
const matchingMigration=readFileSync("migrations/0029_customer_payment_matching.sql","utf8");
const matchingStart=matchingMigration.indexOf("CREATE TABLE IF NOT EXISTS payment_reference_registry (");
const matchingEnd=matchingMigration.indexOf("CREATE TABLE IF NOT EXISTS payment_reassignment_requests (");
assert.ok(matchingStart>=0&&matchingEnd>matchingStart,"Canonical matching schema must exist");
db.exec(matchingMigration.slice(matchingStart,matchingEnd));
function statement(sql,args=[]){
  const query=db.prepare(sql);
  return {bind:(...values)=>statement(sql,values),first:()=>query.get(...args),all:()=>({results:query.all(...args)}),run:()=>({meta:query.run(...args)})};
}
let beforeBatch;
db.exec(readFileSync("migrations/2026-12-22-worker-reliability.sql","utf8"));
const env={PAYMENT_POLICY_MODE:"owner_standalone",DB:{prepare:statement,batch:async statements=>{
  if(beforeBatch){const change=beforeBatch;beforeBatch=undefined;change();}
  db.exec("BEGIN");
  try {const rows=statements.map(s=>s.run());db.exec("COMMIT");return rows;}
  catch(error){db.exec("ROLLBACK");throw error;}
}}};
let staffId, deniedPermission, deniedCustomer, actorRole="admin";
const metadataSource=readFileSync("app/lib/payment-referenced-months.ts","utf8").replaceAll("export ","");
const normalizeReferencedMonths=vm.runInNewContext(stripTypeScriptTypes(metadataSource)+"\nnormalizeReferencedMonths");
const scopeSource=readFileSync("app/lib/customer-branch-scope.server.ts","utf8").replace("export const ","const ");
const STAFF_CUSTOMER_SCOPE_SQL=vm.runInNewContext(stripTypeScriptTypes(scopeSource)+"\nSTAFF_CUSTOMER_SCOPE_SQL");
const directorySource=readFileSync("app/lib/payment-staff.server.ts","utf8").replaceAll("export ","");
const PAYMENT_STAFF_SCOPE_SQL=vm.runInNewContext(stripTypeScriptTypes(directorySource)+"\nPAYMENT_STAFF_SCOPE_SQL");
const reviewScopeModule={exports:{}};
new Function("module",buildSync({entryPoints:["app/lib/payment-review-scope.server.ts"],write:false,bundle:true,platform:"node",format:"cjs"}).outputFiles[0].text)(reviewScopeModule);
const reviewScope=reviewScopeModule.exports;
function route(path){
  const source=readFileSync(path,"utf8").replace(/^import .*;\s*$/gm,"").replaceAll("export async function","async function");
  const context=vm.createContext({paymentReceipt:receiptModule.exports.paymentReceipt,Response,Request,crypto,Intl,Date,console,requireLicensedAction:async()=>null,
    normalizeReferencedMonths,STAFF_CUSTOMER_SCOPE_SQL,PAYMENT_STAFF_SCOPE_SQL,getStaffSession:()=>({role:actorRole,staffId}),isSameOrigin:()=>true,hasPermission:(_actor,permission)=>permission!==deniedPermission,...reviewScope,paymentReviewAllowed:(db,customerId,actor)=>customerId!==deniedCustomer&&reviewScope.paymentReviewAllowed(db,customerId,actor)});
  return vm.runInContext(stripTypeScriptTypes(source)+"\naction",context);
}
const receive=route("app/routes/api.payments.tsx"),approve=route("app/routes/api.payment-approvals.tsx");
async function post(action,actor,payload){
  staffId=actor;
  const response=await action({request:new Request("https://fixture.invalid/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)}),context:{cloudflare:{env}}});
  return {status:response.status,...await response.json()};
}
const pay=(amount,extra={})=>post(receive,1,{linked_customer_id:1,invoice_id:1,customer_code:"TEST",amount,payment_method:"cash",...extra});
const decide=(id,decision="approve")=>post(approve,2,{payment_ids:[id],decision,...(decision==="reject"?{reason:"  Entered by mistake  "}:{})});
const state=()=>db.prepare("SELECT status FROM invoices WHERE id=1").get().status;
const cash=()=>db.prepare("SELECT COALESCE(SUM(amount),0) total FROM finance_ledger_entries").get().total;
const split=p=>[p.applied,p.advance,p.due];
const firstCollection=await pay(300,{event_id:"mobile-receipt-01"});
assert.deepEqual(split(firstCollection),[300,0,225]);
assert.deepEqual(await pay(300,{event_id:"mobile-receipt-01"}),firstCollection);
assert.equal((await pay(301,{event_id:"mobile-receipt-01"})).status,409);
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM payments").get().n,1);
assert.equal(state(),"unpaid");
assert.equal((await decide(1)).success,true);
assert.equal(state(),"partial");assert.equal(cash(),300);
assert.deepEqual(split(await pay(250.75)),[225,25.75,0]);
assert.equal(cash(),300);
const counts=()=>Object.fromEntries(["payments","payment_reference_registry","erp_audit_logs","finance_ledger_entries"].map(table=>[table,db.prepare("SELECT COUNT(*) n FROM "+table).get().n]));
const beforeStale=counts();
const stale=await pay(100,{expected_remaining_paisa:22500,reference:"stale-after-pending"});
assert.equal(stale.status,409,"A new pending collection invalidates the confirmed split before the API can write");
assert.match(stale.error,/Invoice balance changed/);
assert.deepEqual(counts(),beforeStale,"Stale entry must not reserve a reference or append a payment, audit or ledger row");
assert.equal((await pay(100,{expected_remaining_paisa:"0"})).status,409,"The optional snapshot is integer paisa, not a coercible string");
actorRole="manager";
for(const shape of [{payment_id:2},{payment_ids:[2]}]){
  for(const reason of [undefined,"   ",42,"r".repeat(501)])
    assert.equal((await post(approve,2,{...shape,decision:"reject",reason})).status,400);
  for(const decision of ["approve","reject"])
    assert.equal((await post(approve,1,{...shape,decision,reason:"Test"})).status,403,"Self-review forbidden");
  deniedPermission="payments.approve";
  assert.equal((await post(approve,2,{...shape,decision:"reject",reason:"Test"})).status,403);
  deniedPermission=undefined;
}
actorRole="admin";
assert.deepEqual(counts(),beforeStale,"Denied reviews cannot change pending entries or audit records");
assert.equal((await decide(2,"reject")).success,true);assert.equal(cash(),300);
assert.equal(db.prepare("SELECT payment_status FROM payments WHERE id=2").get().payment_status,"rejected");
assert.equal(JSON.parse(db.prepare("SELECT after_json FROM erp_audit_logs WHERE action='payment.rejected' AND entity_id='2'").get().after_json).reason,"Entered by mistake");
assert.equal((await decide(2,"reject")).status,409,"Cannot reject twice");
assert.deepEqual(split(await pay(300)),[225,75,0]);
assert.equal((await decide(3)).success,true);assert.equal(cash(),600);assert.equal(state(),"paid");
assert.equal((await decide(3)).status,409);assert.equal(cash(),600);
assert.deepEqual(split(await pay(12.50,{expected_remaining_paisa:0})),[0,12.50,0]);
assert.equal((await post(approve,2,{payment_id:4,decision:"approve"})).success,true);
assert.equal(cash(),612.50);
assert.equal((await pay(10,{discount_amount:1})).status,409);
assert.equal((await pay(1.999)).status,400);
assert.equal((await pay(10,{linked_customer_id:2})).status,409);
const rowContext={collection_entry_context:"web_row_receive_bill"};
const afterLegacy=counts();
for(const notes of [undefined,"","   "]){
 const result=await pay(25,{...rowContext,expected_remaining_paisa:0,reference:"row-advance-no-reason",notes});
 assert.equal(result.status,400);assert.match(result.error,/Enter a remark/);
}
assert.deepEqual(counts(),afterLegacy,"Missing advance reason does not create a payment, reference, audit or ledger row");
assert.deepEqual(split(await pay(25,{...rowContext,expected_remaining_paisa:0,notes:" Advance reason " })),[0,25,0]);
db.exec("INSERT INTO invoices VALUES(2,1,10.50,'unpaid',NULL,NULL)");
const againstSecond=(amount,extra={})=>pay(amount,{invoice_id:2,...rowContext,expected_remaining_paisa:1050,...extra});
const beforeValidation=counts();
for(const amount of [10.49,10.51])assert.equal((await againstSecond(amount,{reference:"row-short-or-surplus",notes:"  "})).status,400);
assert.equal((await againstSecond(10.499)).status,400);
const staleWithoutNote=await againstSecond(1,{expected_remaining_paisa:1,reference:"row-stale"});
assert.equal(staleWithoutNote.status,409);assert.match(staleWithoutNote.error,/Invoice balance changed/);
deniedPermission="payments.discount.apply";
assert.equal((await againstSecond(10,{discount_amount:.50})).status,403);
deniedPermission="payments.create";
assert.equal((await againstSecond(10,{notes:"Permission test"})).status,403);
deniedPermission=undefined;
assert.deepEqual(counts(),beforeValidation);
assert.equal((await againstSecond(10,{discount_amount:.50})).status,400,"Exact post-discount cash still requires a reason");
assert.deepEqual(counts(),beforeValidation);
assert.deepEqual(split(await againstSecond(10.50)),[10.50,0,0],"Exact issued cash without adjustment needs no note");
db.exec("INSERT INTO invoices VALUES(3,1,100,'unpaid',NULL,NULL)");
const prior=await pay(30,{invoice_id:3});assert.equal(prior.success,true);
const afterPartial=counts();
assert.equal((await pay(70,{invoice_id:3,...rowContext,expected_remaining_paisa:7000})).status,400,"A partial payment does not turn remaining into original issued bill");
assert.deepEqual(counts(),afterPartial);
assert.deepEqual(split(await pay(100,{invoice_id:3,...rowContext,expected_remaining_paisa:7000})),[70,30,0],"Exact issued cash remains optional after a prior payment, while actual split is preserved");
assert.deepEqual(split(await pay(525,{...rowContext,expected_remaining_paisa:0})),[0,525,0],"Exact issued cash remains optional for a fully paid advance");
const monthTags={referenced_months:["2026-12","2026-01","2026-12"]};
const beforeAdd=counts();
assert.equal((await pay(525,{...rowContext,...monthTags,expected_remaining_paisa:0})).status,409,"New metadata is rejected safely before additive schema is available");
assert.deepEqual(counts(),beforeAdd);
db.exec(readFileSync("migrations/0162_payment_referenced_months.sql","utf8"));
assert.equal(db.prepare("SELECT COUNT(*) n FROM payments WHERE referenced_months_json IS NOT NULL").get().n,0);
assert.throws(()=>db.exec("UPDATE payments SET referenced_months_json = 'broken'"),/CHECK constraint/);
const beforeTags=counts(), nextInvoice=db.prepare("SELECT * FROM invoices WHERE id=2").get();
for(const impossible of [ ["2026-00"],["2026-13"],["1999-01"],["2101-01"],Array(13).fill("2026-01"),"2026-01"])
  assert.equal((await pay(525,{...rowContext,referenced_months:impossible})).status,400);
assert.equal((await pay(525,{...rowContext,...monthTags,linked_customer_id:undefined})).status,400);
assert.equal((await pay(525,{...rowContext,...monthTags,linked_customer_id:2})).status,409);
assert.equal((await pay(525,{...rowContext,...monthTags,expected_remaining_paisa:1})).status,409);
assert.equal((await pay(100,{...rowContext,...monthTags,expected_remaining_paisa:0,notes:"   "})).status,400,"Month tags cannot satisfy mandatory human Remarks");
assert.deepEqual(counts(),beforeTags);
db.exec(`
 INSERT INTO erp_mikrotik_routers VALUES(42,1,60,61);
 UPDATE customers SET mikrotik_router_id=42 WHERE id=1;
 INSERT INTO staff_branch_scopes VALUES(9,60,62),(8,70,61);
`);
actorRole="staff";
for(const denied of [9,8]){
 const blocked=await post(receive,denied,{linked_customer_id:1,invoice_id:1,customer_code:"TEST",amount:525,payment_method:"cash",
  ...rowContext,...monthTags,reference:"outside-collection-scope",expected_remaining_paisa:0});
 assert.equal(blocked.status,404,"Exact invoice remains unavailable to wrong Branch or POP");
 assert.deepEqual(counts(),beforeTags);
}
actorRole="admin";
db.exec(`CREATE TRIGGER fixture_reject_month_update BEFORE UPDATE OF referenced_months_json ON payments
 WHEN NEW.referenced_months_json IS NOT NULL BEGIN SELECT RAISE(ABORT,'fixture metadata update failure'); END;`);
const rolledBack=await pay(525,{...rowContext,...monthTags,expected_remaining_paisa:0,reference:"metadata-update-failed"});
assert.equal(rolledBack.status,500);
assert.deepEqual(counts(),beforeTags,"Metadata update failure rolls back the payment and leaves no reference, audit or ledger entry");
db.exec("DROP TRIGGER fixture_reject_month_update");
const tagged=await pay(525,{...rowContext,...monthTags,expected_remaining_paisa:0,reference:"tagged-once"});
assert.equal(tagged.success,true);
assert.deepEqual(split(tagged),[0,525,0]);
const stored=db.prepare("SELECT invoice_id,notes,referenced_months_json FROM payments WHERE transaction_id=?").get(tagged.receipt_id);
assert.deepEqual({...stored},{invoice_id:1,notes:null,referenced_months_json:'["2026-01","2026-12"]'});
assert.equal(counts().payments,beforeTags.payments+1);
assert.equal(counts().payment_reference_registry,beforeTags.payment_reference_registry+1);
assert.equal(counts().erp_audit_logs,beforeTags.erp_audit_logs+1);
assert.equal(counts().finance_ledger_entries,beforeTags.finance_ledger_entries);
assert.deepEqual(db.prepare("SELECT * FROM invoices WHERE id=2").get(),nextInvoice,"Another invoice is untouched");
assert.equal((await pay(525,{...rowContext,...monthTags,expected_remaining_paisa:0,reference:"tagged-once"})).status,409);
db.exec("INSERT INTO invoices VALUES(4,1,525,'unpaid',NULL,NULL)");
assert.equal((await pay(300,{invoice_id:4})).success,true);
const priorId=db.prepare("SELECT MAX(id) id FROM payments WHERE invoice_id=4").get().id;
assert.equal((await decide(priorId)).success,true);
const beforeDiscountedTags=counts();
const printedBefore=cash();
const discountedTags=await pay(300,{invoice_id:4,discount_amount:25,expected_remaining_paisa:22500,
  ...rowContext,notes:"Reason for fixture discount",referenced_months:["2026-10","2026-12"]});
assert.equal(discountedTags.success,true);
assert.deepEqual(split(discountedTags),[200,100,0],"Discount and Advance still use the one authoritative invoice");
assert.equal(cash(),printedBefore,"Pending collection does not alter the independent approved cash ledger");
assert.equal(counts().payments,beforeDiscountedTags.payments+1);
const reloadTagged=db.prepare("SELECT invoice_id,payment_status,referenced_months_json FROM payments WHERE transaction_id=?").get(discountedTags.receipt_id);
assert.deepEqual({...reloadTagged},{invoice_id:4,payment_status:"pending",referenced_months_json:'["2026-10","2026-12"]'});
// Exact approved receipt loader: metadata is a read-only note after print and scope checks.
for(const column of ["name","username","phone","mobile_number","address"])db.exec("ALTER TABLE customers ADD COLUMN "+column);
db.exec(`
 ALTER TABLE invoices ADD COLUMN invoice_number;
 ALTER TABLE invoices ADD COLUMN billing_period;
 UPDATE invoices SET invoice_number='BASE-004',billing_period='2026-11' WHERE id=4;

`);
const receiptSource=readFileSync("app/routes/billing-payment-receipt.tsx","utf8").split("const money = ")[0]
 .replace(/^import .*;\s*$/gm,"").replace("export async function loader","async function loader");
const readReferencedMonths=vm.runInNewContext(stripTypeScriptTypes(metadataSource)+"\nreadReferencedMonths");
let inReceiptScope=true, canPrintReceipt=true, capabilityReads=0;
const receiptLoader=vm.runInNewContext(stripTypeScriptTypes(receiptSource)+"\nloader",{
 Request,Response,URL,readReferencedMonths,hasPermission:()=>true,getStaffSession:()=>({staffId:2,role:"admin"}),
 requirePrint:()=>{if(!canPrintReceipt)throw new Response("Denied",{status:403});},
 paymentReviewAllowed:(db,customerId,actor)=>inReceiptScope&&reviewScope.paymentReviewAllowed(db,customerId,actor),printedBrand:()=>({}),popBrands:async()=>({})
});
const receiptId=db.prepare("SELECT id FROM payments WHERE transaction_id=?").get(discountedTags.receipt_id).id;
const loadReceipt=()=>receiptLoader({request:new Request("https://fixture.invalid/receipt?payment_id="+receiptId),
 context:{cloudflare:{env:{DB:{prepare(sql){if(sql.includes("PRAGMA"))capabilityReads++;return statement(sql);}}}}}});
await assert.rejects(loadReceipt(),error=>error.status===404,"Pending tagged payment is not a receipt");
assert.equal((await decide(receiptId)).success,true);
inReceiptScope=false;
await assert.rejects(loadReceipt(),error=>error.status===403);
inReceiptScope=true;canPrintReceipt=false;
await assert.rejects(loadReceipt(),error=>error.status===403);
assert.equal(capabilityReads,0,"No metadata read before print and Branch/POP gates");
canPrintReceipt=true;
db.exec("INSERT INTO staff_branch_scopes VALUES(2,70,NULL)");
await assert.rejects(loadReceipt(),error=>error.status===403,"Scoped admin cannot print another branch's receipt");
db.exec("DELETE FROM staff_branch_scopes WHERE staff_id=2");
assert.equal(capabilityReads,0,"Scope denial occurs before receipt metadata");

canPrintReceipt=true;
const receipt=await (await loadReceipt()).json();
assert.equal(receipt.payment.billing_period,"2026-11","Official invoice month remains authoritative");
assert.deepEqual(receipt.payment.referenced_months,["2026-10","2026-12"]);
assert.equal(receipt.payment.referenced_months_json,undefined);
console.log("PASS partial, surplus, advance on fully paid bill, approval, rejection, replay and cash ledger reconciliation.");


// Reproduce the installed Daily Collection guards only in this in-memory DB.
db.exec("CREATE TABLE staff_role_assignments(staff_id,role_id); CREATE TABLE roles(id,role_key);");
db.exec(readFileSync("scripts/fixtures/daily-collection-review.sql","utf8"));
const createPending=(actor=1,receiver=actor)=>{
  const result=db.prepare(`INSERT INTO payments
    (invoice_id,customer_id,amount,advance_amount,discount_amount,payment_method,entry_by,received_by,payment_status)
    VALUES(1,1,0,1.5,0,'cash',?,?,'pending')`).run(actor,receiver);
  return result.lastInsertRowid;
};
const entry=id=>db.prepare("SELECT payment_status,approved_by,approved_at FROM payments WHERE id=?").get(id);
const reviewLog=id=>JSON.parse(db.prepare("SELECT after_json FROM erp_audit_logs WHERE entity_id=? AND action='payment.completed'").get(String(id)).after_json);
const clean=()=>assert.equal(db.prepare("SELECT COUNT(*) n FROM daily_collection_review_context").get().n,0,"review scope never leaks");
const setRole=role=>{
  actorRole=role;
  db.prepare("UPDATE staff SET role=?,is_active=1 WHERE id=1").run(role);
 db.exec("DELETE FROM staff_branch_scopes WHERE staff_id=1");
 if(role==="manager"||role==="staff")db.exec("INSERT INTO staff_branch_scopes VALUES(1,60,61)");
};
const review=(fields,decision="approve")=>post(approve,1,{...fields,decision,reason:"Fixture reason"});
for(const role of ["manager","staff","admin","super_admin"]){
  setRole(role);
  const mine=createPending(),other=createPending(2);
  const before=counts(),initialCash=cash();
  assert.throws(()=>db.prepare("UPDATE payments SET payment_status='completed',approved_by=1 WHERE id=?").run(mine),/receiver cannot approve/);
  for(const shape of [{payment_id:mine},{payment_ids:[other,mine]}]){
    assert.equal((await review(shape,"reject")).status,403,"Self-reject forbidden to "+role);
    if(role==="staff"||role==="manager")assert.equal((await review(shape)).status,403);
    deniedCustomer=1;
    assert.equal((await review(shape)).status,403);
    deniedCustomer=undefined;
    deniedPermission="payments.approve";
    assert.equal((await review(shape)).status,403);
    deniedPermission=undefined;
  }
  assert.equal(entry(other).payment_status,"pending");assert.equal(entry(mine).payment_status,"pending");
  assert.deepEqual(counts(),before);clean();
  assert.equal((await review({payment_id:other})).success,true,"Permitted independent reviewer "+role);
  assert.equal(reviewLog(other).selfApproval,false);
  if(role==="admin"||role==="super_admin"){
    assert.equal((await review({payment_id:mine})).success,true,role+" single own");
    assert.equal((await review({payment_id:mine})).status,409);
    assert.equal(entry(mine).approved_by,1);assert.ok(entry(mine).approved_at);clean();
    const a=createPending(2),b=createPending();
    assert.equal((await review({payment_ids:[a,b]})).success,true,role+" mixed bulk");
    assert.equal((await review({payment_ids:[a,b]})).status,409);
    assert.equal(cash(),initialCash+6);clean();
    assert.equal(reviewLog(mine).selfApproval,true);
    assert.equal(reviewLog(a).selfApproval,false);assert.equal(reviewLog(a).initiator,2);
    assert.equal(reviewLog(a).approval_operation,reviewLog(b).approval_operation);
    assert.equal(reviewLog(b).selfApproval,true);assert.equal(reviewLog(b).initiator,1);assert.equal(reviewLog(b).approver,1);
  }
}
setRole("admin");
for(const [creator,receiver] of [[2,1],[1,2],[1,null],[null,1]]){
 const id=createPending(creator,receiver),other=createPending(2);
 for(const shape of [{payment_id:id},{payment_ids:[other,id]}]){
   assert.equal((await review(shape)).status,403);
   assert.equal((await review(shape,"reject")).status,403);
 }
 assert.equal(entry(other).payment_status,"pending");assert.equal(entry(id).payment_status,"pending");clean();
}
const provider=createPending();
db.prepare("INSERT INTO payment_settlements VALUES(?,'pending')").run(provider);
assert.equal((await review({payment_id:provider})).status,403,"Self exception excludes settlement receipts");
for(const change of [
 id=>"UPDATE staff SET role='manager' WHERE id=1",
 id=>"UPDATE staff SET is_active=0 WHERE id=1",
 id=>"UPDATE payments SET advance_amount=10 WHERE id="+id,
 id=>"UPDATE payments SET received_by=2 WHERE id="+id,
 id=>"UPDATE finance_accounts SET status='inactive' WHERE id=1",
 id=>"UPDATE payments SET payment_status='rejected' WHERE id="+id
]){
  setRole("admin");db.exec("UPDATE finance_accounts SET status='active'");
  const p=createPending(),q=createPending(2),before=counts();
  beforeBatch=()=>db.exec(change(p));
  const attempt=await review({payment_ids:[p,q]});
  assert.equal(attempt.status,409,change(p));
  assert.equal(entry(q).payment_status,"pending");assert.equal(entry(p).approved_by,null);
  assert.deepEqual(counts(),before);clean();
}
// A scoped admin must never inherit the global bypass, even on a race.
setRole("admin");
db.exec("UPDATE finance_accounts SET status='active';INSERT INTO staff_branch_scopes VALUES(1,70,NULL)");
const wrongBranch=createPending(2),beforeScope=counts();
assert.equal((await review({payment_id:wrongBranch})).status,403);
assert.deepEqual(counts(),beforeScope);clean();
db.exec("DELETE FROM staff_branch_scopes WHERE staff_id=1;INSERT INTO staff_branch_scopes VALUES(1,60,61)");
const revoked=createPending(),revokedPeer=createPending(2),beforeRevoke=counts();
beforeBatch=()=>db.exec("UPDATE staff_branch_scopes SET pop_id=62 WHERE staff_id=1");
assert.equal((await review({payment_ids:[revoked,revokedPeer]})).status,409);
assert.equal(entry(revoked).payment_status,"pending");assert.equal(entry(revokedPeer).payment_status,"pending");
assert.deepEqual(counts(),beforeRevoke);clean();
db.exec("DELETE FROM staff_branch_scopes WHERE staff_id=1;");
db.exec("INSERT INTO erp_mikrotik_routers VALUES(43,1,NULL,63);UPDATE customers SET mikrotik_router_id=43 WHERE id=1;INSERT INTO staff_direct_pop_scopes(staff_id,pop_id) VALUES(1,63)");
assert.equal((await review({payment_id:createPending()})).success,true,"Direct POP administrator has only the exact mapped POP");
const directDenied=createPending(2);
db.exec("UPDATE staff_direct_pop_scopes SET pop_id=64 WHERE staff_id=1");
assert.equal((await review({payment_id:directDenied})).status,403);
db.exec("DELETE FROM staff_direct_pop_scopes WHERE staff_id=1;UPDATE customers SET mikrotik_router_id=42 WHERE id=1");
console.log("PASS scoped administrator denial, commit-time scope revocation rollback, direct POP approval and exact POP denial");

const failed=createPending(),beforeFailure=counts();
db.exec("CREATE TRIGGER reject_posting BEFORE INSERT ON finance_ledger_entries BEGIN SELECT RAISE(ABORT,'fixture ledger failure'); END");
assert.equal((await review({payment_id:failed})).status,500);
assert.deepEqual(counts(),beforeFailure);assert.equal(entry(failed).payment_status,"pending");clean();
db.exec("DROP TRIGGER reject_posting");
const hundred=Array.from({length:100},()=>createPending());
assert.equal((await review({payment_ids:hundred})).status,200);
assert.equal((await review({payment_ids:hundred})).status,409);clean();
console.log("PASS Daily Collection live trigger, independent approval, Admin and Super Admin single/mixed, role and receiver gates, rollback, replay and audit.");

// A fresh approval after Receive Cancel must replace the stored open balance.
// Use the same optional fields as the installed D1 reversal trigger.
db.exec(`
  ALTER TABLE invoices ADD COLUMN paid_amount REAL DEFAULT 0;
  ALTER TABLE invoices ADD COLUMN due_amount REAL DEFAULT 0;
  ALTER TABLE invoices ADD COLUMN advance_applied REAL DEFAULT 0;
  ALTER TABLE payments ADD COLUMN applied_amount REAL;
  INSERT INTO invoices(id,customer_id,amount,status,due_amount,advance_applied) VALUES(8,1,100.15,'unpaid',100.15,10);
  INSERT INTO payments(id,invoice_id,customer_id,amount,discount_amount,payment_method,entry_by,received_by,payment_status)
  VALUES (8001,8,1,20.05,0.10,'cash',1,1,'pending'),(8002,8,1,70,0,'cash',2,2,'pending');
`);
const storedInvoiceTotals=()=>({...db.prepare("SELECT paid_amount,due_amount,status FROM invoices WHERE id=8").get()});
assert.equal((await review({payment_id:8001})).success,true);
assert.deepEqual(storedInvoiceTotals(),{paid_amount:30.15,due_amount:70,status:"partial"});
assert.equal((await review({payment_id:8002})).success,true);
assert.deepEqual(storedInvoiceTotals(),{paid_amount:100.15,due_amount:0,status:"paid"});
console.log("PASS stored invoice totals after approval, including previous credit, decimals and discount.");

// Multi-month collection is atomic and retains normal approval semantics.
db.exec(`ALTER TABLE invoices ADD COLUMN issue_date TEXT;
 INSERT INTO invoices(id,customer_id,amount,status,billing_period) VALUES(901,1,300,'unpaid','2026-10'),(902,1,450,'unpaid','2026-11');`);
const months={intent:"collect_months",invoice_allocations:[{invoice_id:901,expected_remaining_paisa:30000},{invoice_id:902,expected_remaining_paisa:45000}]};
const beforeMonths=counts();
assert.equal((await pay(749,{...months,reference:"MONTHS-BAD"})).status,400);
assert.deepEqual(counts(),beforeMonths);
assert.equal((await pay(750,{...months,payment_method:"bkash"})).status,400);
assert.deepEqual(counts(),beforeMonths);
assert.equal((await pay(750,{...months,invoice_allocations:[{invoice_id:901,expected_remaining_paisa:30000},{invoice_id:901,expected_remaining_paisa:45000}]})).status,400);
assert.deepEqual(counts(),beforeMonths);
db.exec("CREATE TRIGGER multi_fail BEFORE INSERT ON payments WHEN NEW.invoice_id=902 BEGIN SELECT RAISE(ABORT,'simulated constraint'); END");
assert.equal((await pay(750,{...months,reference:"MONTHS-ROLLBACK"})).status,409);
assert.deepEqual(counts(),beforeMonths);
db.exec("DROP TRIGGER multi_fail");
const multi=await pay(750,{...months,reference:"MONTHS-OK"});
assert.equal(multi.status,201);assert.equal(multi.applied,750);assert.equal(multi.receipt_ids.length,2);
assert.deepEqual(db.prepare("SELECT invoice_id,amount,payment_status FROM payments WHERE invoice_id IN (901,902) ORDER BY invoice_id").all().map(x=>[x.invoice_id,x.amount,x.payment_status]),[[901,300,"pending"],[902,450,"pending"]]);
assert.equal(db.prepare("SELECT count(*) AS n FROM payment_reference_registry WHERE normalized_reference='months-ok'").get().n,1);
assert.equal((await pay(750,{...months})).status,409);
console.log("PASS atomic multi-month cash allocation, exact totals, duplicate rejection, pending approval and rollback.");

// Exercise the real approval API after upgrading only this known in-memory
// fixture. The Python review planner separately verifies exact schema adoption.
const knownGuard=db.prepare("SELECT sql FROM sqlite_schema WHERE name='trg_payment_no_self_approval'").get().sql;
assert.ok(readFileSync("scripts/fixtures/daily-collection-review.sql","utf8").includes(knownGuard),"The local fixture is the exact known predecessor");
assert.equal(db.prepare("SELECT COUNT(*) n FROM daily_collection_review_context").get().n,0);
db.exec("BEGIN; DROP TRIGGER trg_payment_no_self_approval;"+readFileSync("scripts/fixtures/daily-collection-review-v2.sql","utf8")+"\nCOMMIT;");
setRole("admin");
const upgraded=createPending(),upgradedPeer=createPending(2),beforeUpgradePosting=cash();
assert.equal((await review({payment_ids:[upgraded,upgradedPeer]})).success,true);
assert.equal(cash(),beforeUpgradePosting+3);clean();
assert.equal(reviewLog(upgraded).selfApproval,true);
const upgradedDeny=createPending();
assert.equal((await review({payment_id:upgradedDeny},"reject")).status,403);
assert.equal(entry(upgradedDeny).payment_status,"pending");clean();
console.log("PASS actual ordinary approval API with proposed v2 guard and mixed self/independent settlement, exact ledger and no context residue");

// The wrapper preserves the protected engine's original batch result indexes,
// and runs the scope assertion before any synthetic writer statement.
db.exec("CREATE TABLE fixture_settlement_effect(payment_id INTEGER,marker TEXT)");
const scopedId=createPending(2),scopeActor={staffId:1,role:"admin"};
db.exec("INSERT INTO staff_branch_scopes VALUES(1,60,61)");
const makeGuard=()=>reviewScope.guardStaffSettlement(env.DB,scopeActor,scopedId,1);
const sideEffect=()=>env.DB.prepare("INSERT INTO fixture_settlement_effect VALUES(?,?)").bind(scopedId,"fixture");
const deniedGuard=makeGuard();
beforeBatch=()=>db.exec("UPDATE staff_branch_scopes SET pop_id=62 WHERE staff_id=1");
await assert.rejects(deniedGuard.batch([sideEffect()]));
assert.equal(db.prepare("SELECT COUNT(*) n FROM fixture_settlement_effect").get().n,0);
await assert.rejects(deniedGuard.batch([sideEffect()]),/unavailable/);
assert.equal(db.prepare("SELECT COUNT(*) n FROM fixture_settlement_effect").get().n,0);
db.exec("UPDATE staff_branch_scopes SET pop_id=61 WHERE staff_id=1");
const guard=makeGuard(), guardedResult=await guard.batch([sideEffect()]);
assert.equal(guardedResult.length,1);assert.equal(guardedResult[0].meta.changes,1);
assert.equal(db.prepare("SELECT COUNT(*) n FROM fixture_settlement_effect").get().n,1);
db.exec("DELETE FROM staff_branch_scopes WHERE staff_id=1;DELETE FROM fixture_settlement_effect");
console.log("PASS staff settlement transaction wrapper denies a revoked POP before any writer and preserves engine result indexes");

// Actual manual settlement action and list with the protected engine replaced
// by an inert writer fixture. No provider, router, or real payment is used.
db.exec(`
 ALTER TABLE payments ADD COLUMN created_at TEXT;
 ALTER TABLE payment_settlements ADD COLUMN id INTEGER;
 ALTER TABLE payment_settlements ADD COLUMN sender_number TEXT;
 ALTER TABLE payment_settlements ADD COLUMN transaction_id TEXT;
 ALTER TABLE payment_settlements ADD COLUMN branch_id INTEGER;
 ALTER TABLE payment_settlements ADD COLUMN pop_id INTEGER;
 ALTER TABLE payment_settlements ADD COLUMN settlement_mode TEXT;
 ALTER TABLE pops ADD COLUMN name TEXT;
 CREATE TABLE branches(id INTEGER PRIMARY KEY,name TEXT);
 INSERT INTO branches VALUES(60,'Fixture branch');
 INSERT INTO pops(id,branch_id,name) VALUES(61,60,'Fixture POP');
`);
let engineCalls=0;
class FixtureSettlementError extends Error {}
const engine=async(guarded,paymentId)=>{
  engineCalls++;
  await guarded.batch([guarded.prepare("INSERT INTO fixture_settlement_effect VALUES(?,?)").bind(paymentId,"manual")]);
  return {payment_id:paymentId,status:"fixture"};
};
const manualSrc=readFileSync("app/routes/payment-settlements.tsx","utf8").split("const cell:")[0].replace(/^import .*;\s*$/gm,"").replaceAll("export async function","async function");
const manualRoute=vm.runInNewContext(stripTypeScriptTypes(manualSrc)+"\n({loader,action})",{
  Response,Request,URL,console,getStaffSession:()=>({staffId,role:actorRole}),hasPermission:()=>true,isSameOrigin:()=>true,canViewPaymentSettings:()=>true,
  executeFinalSettlement:engine,rejectManualSettlement:engine,SettlementError:FixtureSettlementError,...reviewScope
});
const manualPost=async(paymentId,operation="approve")=>manualRoute.action({context:{cloudflare:{env}},request:new Request("https://fixture.invalid/manual",{method:"POST",body:new URLSearchParams({payment_id:String(paymentId),operation})})});
const manualList=async()=>manualRoute.loader({context:{cloudflare:{env}},request:new Request("https://fixture.invalid/manual?tab=pending")});
staffId=1;actorRole="admin";
db.exec("INSERT INTO staff_branch_scopes VALUES(1,70,NULL)");
const wrongList=await (await manualList()).json();
assert.ok(!wrongList.rows.some(row=>row.customer_id===1),"Scoped admin settlement list cannot expose another branch");
assert.equal((await manualPost(scopedId)).status,403);assert.equal(engineCalls,0);
db.exec("UPDATE staff_branch_scopes SET branch_id=60,pop_id=61 WHERE staff_id=1");
assert.ok((await (await manualList()).json()).rows.some(row=>row.id===scopedId));
beforeBatch=()=>db.exec("UPDATE staff_branch_scopes SET pop_id=62 WHERE staff_id=1");
assert.equal((await manualPost(scopedId)).status,500);assert.equal(engineCalls,1);
assert.equal(db.prepare("SELECT COUNT(*) n FROM fixture_settlement_effect").get().n,0);
db.exec("UPDATE staff_branch_scopes SET pop_id=61 WHERE staff_id=1");
assert.equal((await manualPost(scopedId)).status,200);assert.equal(engineCalls,2);
assert.equal(db.prepare("SELECT COUNT(*) n FROM fixture_settlement_effect").get().n,1);
db.exec("DELETE FROM staff_branch_scopes WHERE staff_id=1");
console.log("PASS manual settlement list and action enforce scoped admin and atomic authorization without modifying protected gateway code");

// Reuse the ordinary receive and approval API and an isolated installation.
db.exec(`
 ALTER TABLE erp_audit_logs ADD COLUMN before_json;
 ALTER TABLE invoices ADD COLUMN due_date;
 ALTER TABLE finance_accounts ADD COLUMN branch_id;
 ALTER TABLE finance_accounts ADD COLUMN pop_id;
 ALTER TABLE finance_ledger_entries ADD COLUMN id;
 CREATE TABLE payment_change_history(payment_id,field_name,old_value,new_value,changed_by);
 CREATE TABLE tenant_installation_state(tenant_id);
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE);
 CREATE TABLE hrm_staff_permission_overrides(staff_id,permission_id,allowed,changed_by);
 CREATE TABLE accounting_vouchers(source_entry);
 CREATE TABLE collector_cash_handovers(payment_id);
 CREATE TABLE invoice_tariff_settlements(invoice_id,payment_id);
 CREATE TABLE wallet_unused_returns(invoice_id);
 CREATE TABLE branch_pop_ledger_entries(invoice_id);
 CREATE TABLE payment_checkout_attempts(invoice_id,status);
 ${matchingMigration.slice(matchingEnd,matchingMigration.indexOf("INSERT OR IGNORE INTO permissions",matchingEnd))}
 INSERT INTO staff VALUES(11,'Branch cashier','staff',1),(12,'Other reviewer','staff',1);
 INSERT INTO staff_branch_scopes VALUES(11,60,61),(12,60,61);
 INSERT INTO customers(id,client_code,name,mikrotik_router_id) VALUES(31,'P31','First',42),(32,'P32','Second',42);
 INSERT INTO finance_accounts(id,account_name,status,branch_id) VALUES(3,'branch','active',60),(4,'old','inactive',NULL);
 INSERT INTO invoices(id,customer_id,amount,status,paid_amount,due_amount,invoice_number)
   VALUES(930,32,240,'unpaid',0,240,'B-930');
 CREATE TABLE role_permissions(role_id,permission_id,allowed);
 CREATE TABLE hrm_staff_account_controls(staff_id,login_enabled,revoked_after_ms);
 INSERT INTO permissions VALUES(1,'payments.reassign.direct'),(2,'payments.reassign.request'),(3,'payments.reassign.approve'),
   (4,'payments.view'),(5,'billing.view'),(6,'customers.view'),(7,'payments.entry.edit'),(8,'payments.create');
 INSERT INTO hrm_staff_permission_overrides SELECT s.id,k.id,1,1 FROM staff s JOIN permissions k
   WHERE s.id IN (11,12) AND k.id>1;
 INSERT INTO hrm_staff_permission_overrides VALUES(11,1,0,1);
`);
function manualBill(id,method="cash"){
 db.prepare("INSERT INTO invoices(id,customer_id,amount,status,paid_amount,due_amount,invoice_number) VALUES(?,31,120,'unpaid',0,120,?)").run(id,"A-"+id);
 db.prepare(`INSERT INTO payments(id,invoice_id,customer_id,amount,advance_amount,discount_amount,payment_method,
   transaction_id,payment_date,payment_status,entry_by,received_by) VALUES(?,?,31,120,0,0,?,?,'2026-01-01','pending',1,1)`).run(id,id,method,"tx-"+id);
 db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) VALUES(1,'payment.created','payments','payment',?)").run("tx-"+id);
 return {...db.prepare("SELECT * FROM payments WHERE id=?").get(id)};
}
setRole("super_admin");
const currentEntry=manualBill(921,"other");
const choice={payment_ids:[921],decision:"approve",expected:currentEntry};
const prompt=await post(approve,1,choice);
assert.equal(prompt.status,409);
assert.deepEqual(prompt.accounts.map(a=>a.id),[1],"Only active installation-wide accounts are selectable");
assert.equal(entry(921).payment_status,"pending");
const credit={...choice,finance_account_id:1,reason:"Confirmed actual cash collection"};
assert.equal((await post(approve,1,{...credit,reason:" "})).status,400);
assert.equal((await post(approve,1,{...credit,finance_account_id:3})).status,409);
beforeBatch=()=>db.exec("UPDATE finance_accounts SET status='inactive' WHERE id=1");
assert.equal((await post(approve,1,credit)).status,409);
db.exec("UPDATE finance_accounts SET status='active' WHERE id=1");
assert.equal((await post(approve,1,credit)).status,200);
assert.equal(reviewLog(921).manual_account,true);
assert.equal(reviewLog(921).reason,credit.reason);
assert.equal((await post(approve,1,credit)).status,409);
setRole("admin");
const pendingEdit=manualBill(922);
const amend={intent:"update",payment_id:922,expected:pendingEdit,amount:95,discount_amount:5,payment_method:"bank"};
assert.equal((await post(receive,1,{...amend,amount:0.001})).status,400);
assert.equal((await post(receive,1,{...amend,amount:130})).status,409);
assert.equal((await post(receive,1,amend)).status,200);
assert.equal((await post(receive,1,amend)).status,409);
assert.equal((await post(approve,1,{payment_id:922,decision:"approve",expected:pendingEdit})).status,409);
const edited={...db.prepare("SELECT * FROM payments WHERE id=922").get()};
assert.equal(edited.amount,95);assert.equal(edited.discount_amount,5);assert.equal(edited.payment_method,"bank");
const cancel={payment_id:922,expected:edited,decision:"withdraw",reason:"Duplicate entry"};
assert.equal((await post(approve,1,{...cancel,reason:""})).status,400);
assert.equal((await post(approve,2,cancel)).status,403);
assert.equal((await post(approve,1,cancel)).status,200);
assert.equal(entry(922).payment_status,"rejected");assert.equal(entry(922).approved_by,null);
assert.equal((await post(approve,1,cancel)).status,409);
assert.equal(db.prepare("SELECT new_value FROM payment_change_history WHERE payment_id=922 AND field_name='withdrawal_reason'").get().new_value,cancel.reason);
assert.equal(db.prepare("SELECT count(*) n FROM finance_ledger_entries WHERE reference_id='922'").get().n,0);
assert.equal((await post(receive,1,{...amend,payment_id:921,expected:currentEntry})).status,409);
const linkedPayment=manualBill(923);
db.exec("INSERT INTO payment_settlements(payment_id,status) VALUES(923,'pending')");
assert.equal((await post(approve,1,{...cancel,payment_id:923,expected:linkedPayment})).status,403);
assert.equal((await post(receive,1,{...amend,payment_id:923,expected:linkedPayment})).status,409);
console.log("PASS missing receiving account, deliberate allocation, stale edits, withdrawal audit and settlement isolation");

const staffEntry=manualBill(925);
actorRole="staff";
const patchBill={intent:"update",payment_id:925,expected:staffEntry,amount:115};
deniedPermission="payments.entry.edit";
assert.equal((await post(receive,11,patchBill)).status,403);
deniedPermission=undefined;
beforeBatch=()=>db.exec("UPDATE hrm_staff_permission_overrides SET allowed=0 WHERE staff_id=11 AND permission_id=7");
assert.equal((await post(receive,11,patchBill)).status,409);
db.exec("UPDATE hrm_staff_permission_overrides SET allowed=1 WHERE staff_id=11 AND permission_id=7");
assert.equal((await post(receive,11,patchBill)).status,200);
assert.equal(db.prepare("SELECT amount FROM payments WHERE id=925").get().amount,115);
setRole("admin");
console.log("PASS scoped staff editing after explicit permission, denial and revocation");

const moveSource=readFileSync("app/lib/payment-reassignment.server.ts","utf8").replace(/^import .*;$/gm,"").replaceAll("export ","");
const identitySource=["app/lib/payment-tenant-policy.server.ts","app/lib/installation-identity.server.ts"]
 .map(p=>readFileSync(p,"utf8").replace(/^import .*;$/gm,"").replaceAll("export ","")).join("\n");
const actorCode=readFileSync("app/lib/invoice-editor.server.ts","utf8").match(/export function actorGuard\([^]*?^}/m)[0];
const actorGuard=vm.runInNewContext(stripTypeScriptTypes(actorCode.replace("export ",""))+"\nactorGuard",{STAFF_CUSTOMER_SCOPE_SQL});
let moveActor=11,revokedKey="";
const moves=vm.runInNewContext(stripTypeScriptTypes(identitySource+"\n"+moveSource)+"\n({transferAccess,previewMove,pendingMoves,movePayment})",{
 ...reviewScope,actorGuard,Request,Response,crypto,URL
});
const staffAccess={getStaffSession:async()=>({staffId:moveActor,role:"staff"}),hasPermission:(_,key)=>key!==revokedKey};
const moveRequest=(get=false)=>new Request("https://fixture.invalid/api/payment-reassignments",{
 method:get?"GET":"POST",headers:{"Content-Type":"application/json",Origin:"https://fixture.invalid"}
});
await assert.rejects(moves.transferAccess(env,new Request("https://fixture.invalid/api/payment-reassignments",{
 method:"POST",headers:{"Content-Type":"application/json"}
}),false,staffAccess),e=>e.status===403);
async function invokeMove(body,reviewing=false,preview=false){
 try{
  const context=await moves.transferAccess(env,moveRequest(preview),reviewing,staffAccess);
  if(preview)return await moves.previewMove(context,new URLSearchParams(body));
  return await moves.movePayment(context,body,reviewing);
 }catch(error){if(error instanceof Response)return error;throw error}
}
const move={payment_id:921,target_invoice_id:930,target_customer_id:32,client_code:"P32",source_customer_id:31,
  source_invoice_id:921,amount:120,discount_amount:0,mode:"request",reason:"Wrong customer ID"};
const balance=id=>db.prepare("SELECT due_amount FROM invoices WHERE id=?").get(id).due_amount;
const net=()=>db.prepare("SELECT SUM(CASE WHEN direction='in' THEN amount ELSE -amount END) total FROM finance_ledger_entries").get().total;
const originalNet=net();
const preview=await (await invokeMove(move,false,true)).json();
assert.equal(preview.direct,false);assert.equal(preview.invoices[0].id,930);
assert.equal((await invokeMove({...move,mode:"direct"})).status,409,"A client cannot promote a request to direct");
revokedKey="payments.reassign.request";assert.equal((await invokeMove(move)).status,403);revokedKey="";
db.exec("UPDATE staff_branch_scopes SET pop_id=62 WHERE staff_id=11");
assert.equal((await invokeMove(move)).status,409);
db.exec("UPDATE staff_branch_scopes SET pop_id=61 WHERE staff_id=11");
beforeBatch=()=>db.exec("UPDATE hrm_staff_permission_overrides SET allowed=0 WHERE staff_id=11 AND permission_id=2");
assert.equal((await invokeMove(move)).status,409,"Revoked transfer permission stops the request inside the write batch");
db.exec("UPDATE hrm_staff_permission_overrides SET allowed=1 WHERE staff_id=11 AND permission_id=2");
assert.equal((await invokeMove(move)).status,201);
assert.equal((await invokeMove(move)).status,409);
assert.equal(balance(921),0);assert.equal(balance(930),240);
const approveMove={decision:"approve",request_id:db.prepare("SELECT id FROM payment_reassignment_requests WHERE payment_id=921").get().id};
assert.equal((await invokeMove(approveMove,true)).status,403);
moveActor=12;
beforeBatch=()=>db.exec("UPDATE invoices SET amount=90 WHERE id=930");
assert.equal((await invokeMove(approveMove,true)).status,409);
assert.equal(entry(921).payment_status,"completed");assert.equal(net(),originalNet);
db.exec("UPDATE invoices SET amount=240 WHERE id=930");
assert.equal((await invokeMove(approveMove,true)).status,200);
assert.equal((await invokeMove(approveMove,true)).status,409);
assert.equal(entry(921).payment_status,"reversed");
assert.equal(balance(921),120);assert.equal(balance(930),120);assert.equal(net(),originalNet);
manualBill(924);
assert.equal((await post(approve,1,{payment_id:924,decision:"approve"})).status,200);
const direct={...move,payment_id:924,source_invoice_id:924,mode:"direct"};
moveActor=11;
db.exec("UPDATE hrm_staff_permission_overrides SET allowed=1 WHERE permission_id=1");
const beforeDirect=net();
assert.equal((await (await invokeMove(direct,false,true)).json()).direct,true);
beforeBatch=()=>db.exec("UPDATE hrm_staff_permission_overrides SET allowed=0 WHERE permission_id=1");
assert.equal((await invokeMove(direct)).status,409);
assert.equal(balance(924),0);assert.equal(balance(930),120);assert.equal(net(),beforeDirect);
db.exec("UPDATE hrm_staff_permission_overrides SET allowed=1 WHERE permission_id=1;INSERT INTO tenant_installation_state VALUES('other')");
const managed={...env,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"test",PAYMENT_POLICY_DB:{}};
await assert.rejects(moves.transferAccess(managed,moveRequest(true),false,staffAccess),e=>e.status===403);
assert.equal((await invokeMove(direct)).status,200);
assert.equal((await invokeMove(direct)).status,409);
assert.equal(net(),beforeDirect);assert.equal(balance(924),120);assert.equal(balance(930),0);
assert.equal(db.prepare("SELECT reviewed_by FROM payment_reassignment_requests WHERE payment_id=924").get().reviewed_by,null);
console.log("PASS per-staff direct and reviewed client transfers, invoice reconciliation, tenant and POP checks, revocation and replay");
