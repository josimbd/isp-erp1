import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import ts from "typescript";

const require=createRequire(import.meta.url);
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
const sqlSource=readFileSync("app/routes/daily-collection.tsx","utf8");
const source=ts.transpileModule(sqlSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const metadataSource=readFileSync("app/lib/payment-referenced-months.ts","utf8");
const metadataExports={};
vm.runInNewContext(ts.transpileModule(metadataSource,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:metadataExports});
const directoryExports={};
vm.runInNewContext(ts.transpileModule(readFileSync("app/lib/payment-staff.server.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:directoryExports});
const readCollectionModule=(path,dependencies={})=>{
 const exports={};
 const code=ts.transpileModule(readFileSync(path,"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 vm.runInNewContext(code,{exports,Response,require(id){if(Object.hasOwn(dependencies,id))return dependencies[id];throw Error("Unexpected dependency "+id);}});
 return exports;
};
const displayFormat=readCollectionModule("app/lib/display-format.ts");
const branchScope=readCollectionModule("app/lib/customer-branch-scope.server.ts");
const providerHistory=readCollectionModule("app/lib/provider-payment-history.server.ts",{"./customer-branch-scope.server":branchScope});
let data;
const exports={};
const staff={role:"admin",staffId:1,name:"Cashier",permissions:["*"]};
vm.runInNewContext(source,{exports,Request,Response,URL,URLSearchParams,Intl,Date,console,
 require(id){
   if(id.endsWith(".css"))return {};
   if(id==="react"||id==="react/jsx-runtime")return require(id);
   if(id==="react-router")return {Form:props=>React.createElement("form",props),Link:({to,children})=>React.createElement("a",{href:to},children),useLoaderData:()=>data,useNavigate:()=>()=>{},useNavigation:()=>({state:"idle"}),useRevalidator:()=>({})};
   if(id==="../lib/transfer-access")return {authorizedExport:()=>{throw Error("No export during SSR");}};
   if(id==="../lib/cascade.server")return {cascade:require("./fixtures/cascade-route-fixture.cjs").fixtureCascade};
   if(id.endsWith("auth.server"))return {getStaffSession:async()=>staff,hasPermission:(session,permission)=>session.permissions.includes("*")||session.permissions.includes(permission)};
   if(id.endsWith("use-ui-language"))return {useUiLanguage:()=>({t:value=>value,word:()=>undefined,language:"en"})};
   if(id==="../components/use-preference-menu")return {usePreferenceMenu:()=>({ref:{current:null},close(){}})};
   if(id==="../locales")return {translateText:value=>value};
   if(id==="../lib/payment-staff.server")return directoryExports;
   if(id==="../lib/provider-payment-history.server")return providerHistory;
   if(id==="../lib/display-format")return displayFormat;
   if(id==="../lib/billing-discount")return readCollectionModule("app/lib/billing-discount.ts");
   if(id.endsWith("ui-settings.server"))return {requirePrint:async()=>{}};
   if(id==="../components/use-staff-list-refresh")return {useStaffListRefresh:()=>{}};
   if(id.endsWith("customer-updates"))return {publishCustomerUpdate(){}};
   if(id.endsWith("payment-referenced-months"))return metadataExports;
   if(id.endsWith("BillingStatusAction"))return {QuickCollectDialog:props=>React.createElement("span",{"data-shared-customer":props.customerId})};
   if(id.endsWith("customer-branch-scope.server"))return {};
   // Isolate the unrelated administrative Nagad sandbox UI; never load its
   // provider interactions while testing the real collection ledger and prefill.
   if(id==="../components/NagadSandboxRunner")return {SandboxCollectionHistory:()=>React.createElement("span",{"data-sandbox-history":"fixture"})};
   if(id.endsWith("/UnifiedSearchBar"))return require("./unified-search-fixture.cjs");
      throw Error("Unexpected dependency "+id);
 }});
const load=id=>exports.loader({request:new Request("https://erp.test/billing/collections?customer_id="+id),context:{cloudflare:{env:{DB:{prepare:statement}}}}});
data=await load(2);
assert.equal(data.initialCustomer.id,2);
assert.deepEqual(Array.from(data.invoices,x=>x.id),[502]);
assert.equal(data.invoices[0].billing_period,'2025-12','Legacy invoice month follows its issue date, not its later due date');
db.exec("UPDATE invoices SET billing_period='2026-01' WHERE id=502");
assert.equal((await load(2)).invoices[0].billing_period,'2026-01','An explicit billing period remains authoritative');
db.exec('UPDATE invoices SET billing_period=NULL WHERE id=502');
const linked=renderToStaticMarkup(React.createElement(exports.default));
assert.match(linked,/Second account/);
assert.match(linked,/data-shared-customer="2"/);
assert.match(linked,/TWO/);
assert.doesNotMatch(linked,/First account|Collection Ledger|receive-form|data-sandbox-history/i);
staff.permissions=["payments.view"];
data=await load(2);
const viewer=renderToStaticMarkup(React.createElement(exports.default));
assert.doesNotMatch(viewer,/data-shared-customer|class="receive-form"|data-sandbox-history/);
staff.permissions=["*"];
data=await load(3);
const paid=renderToStaticMarkup(React.createElement(exports.default));
assert.match(paid,/Third account/);
assert.match(paid,/data-shared-customer="3"/);
assert.match(paid,/\/customers\/3\?tab=payments/);
assert.doesNotMatch(paid,/<button type="submit"|Second account/);
for(const id of [0,4,999])await assert.rejects(load(id),error=>error.status===404);
console.log("PASS selected customer, exact outstanding invoice beyond 500 rows, pending discounts, no due, archived and invalid customer.");

// Exercise the unlinked ledger too: toolbar GET forms previously sent an empty
// customer_id (404) and dropped the selected period/zone. Use actual rendering
// and resubmit its fields through the real loader, with only fixture SQLite.
// Apply the canonical settlement schema to the isolated ledger fixture only.
// Slice the table/index DDL from the real migration; RBAC seeds are outside this fixture.
const settlementMigration=readFileSync("migrations/0137_payment_settlement_migration.sql","utf8");
const settlementStart=settlementMigration.indexOf("CREATE TABLE IF NOT EXISTS payment_settlements (");
const settlementEnd=settlementMigration.indexOf("-- All legacy payments remain untouched",settlementStart);
assert.ok(settlementStart>=0&&settlementEnd>settlementStart,"Canonical settlement DDL must exist");
db.exec("CREATE TABLE branches(id INTEGER PRIMARY KEY); CREATE TABLE pops(id INTEGER PRIMARY KEY);");
db.exec(settlementMigration.slice(settlementStart,settlementEnd));
db.exec("CREATE TABLE IF NOT EXISTS erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT)");
db.exec("ALTER TABLE payments ADD COLUMN payer_phone TEXT");
for(const column of ['customer_id','received_by','entry_by','approved_by','advance_amount','payment_method','transaction_id','reference','payment_date','approved_at','notes','created_at'])db.exec('ALTER TABLE payments ADD COLUMN '+column);
db.exec(`
 ALTER TABLE config_options ADD COLUMN category;
 ALTER TABLE config_options ADD COLUMN status;
 CREATE TABLE payment_change_history(id INTEGER PRIMARY KEY,payment_id,field_name,old_value,new_value,created_at,changed_by);
 INSERT INTO config_options VALUES(10,'North zone',NULL,'zone','active'),(20,'North subzone',10,'sub-zone','active'),(30,'North box',20,'box','active');
 UPDATE customers SET box_id=30,username='second-pppoe' WHERE id=2;
 UPDATE payments SET customer_id=2,received_by=1,entry_by=1,approved_by=1,advance_amount=0,payment_method='cash',payment_date='2026-11-14',notes='Fixture collection' WHERE id=1;
`);
const ledger=query=>exports.loader({request:new Request('https://erp.test/billing/collections?'+query),context:{cloudflare:{env:{DB:{prepare:statement}}}}});
const formInputs=form=>{
 const values=new URLSearchParams();
 for(const [input] of form.matchAll(/<input\b[^>]*>/g)){
  const name=input.match(/\bname="([^"]*)"/)?.[1],value=input.match(/\bvalue="([^"]*)"/)?.[1]??'';
  if(name)values.append(name,value);
 }
 return values;
};
for(const [period,periodValue,from,to] of [['daily','2026-11-14','2026-11-14','2026-11-14'],['monthly','2026-11','2026-11-01','2026-11-30'],['yearly','2026','2026-01-01','2026-12-31']]){
 const filters=new URLSearchParams({period,period_value:periodValue,zone:'10',q:'Second',username:'second-pppoe',received_by:'1',approved_by:'1',entry_by:'1',method:'cash',status:'completed',limit:'25',page:'5'});
 data=await ledger(filters);
 assert.equal(data.initialCustomer,null);assert.equal(data.total,1);
 assert.equal(data.sourceTotals.find(row=>row.payment_source==='cash_manual')?.transactions,1);
 assert.equal(data.sourceTotals.reduce((total,row)=>total+Number(row.received),0),Number(data.summary.received),'Channel summary matches filtered completed collection');
 assert.equal(data.invoices.length,0,'No global unpaid invoice preload; exact selected customer loader retains issue-date fallback');
 const html=renderToStaticMarkup(React.createElement(exports.default));
 assert.equal(data.canViewSandbox,true,"Authorized unlinked admin may view sandbox history");
 assert.match(html,/data-sandbox-history="fixture"/);
 if(period==="daily"){
  const authorized=data;
  staff.permissions=["payments.view"];
  try{
   data=await ledger(filters);
   assert.equal(data.canViewSandbox,false,"Admin without configure and settlement settings permissions cannot view sandbox history");
   assert.doesNotMatch(renderToStaticMarkup(React.createElement(exports.default)),/data-sandbox-history/);
  }finally{staff.permissions=["*"];data=authorized;}
 }
 const forms=Array.from(html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g),match=>match[0]);
 const localForms=forms.filter(form=>/type="search"/.test(form));
 assert.equal(localForms.length,1);
 const search=localForms[0];
 assert.match(search,/<form[^>]*method="get"/);assert.match(search,/<form[^>]*action="\/billing\/collections"/);
 assert.equal((search.match(/name="q"/g)||[]).length,1);
 assert.equal((search.match(/<button[^>]*type="submit"/g)||[]).length,1,'Daily collection retains exactly one local search submit');
 const pageSize=forms.find(form=>/<select[^>]*name="limit"/.test(form));
 assert.ok(pageSize,'Page-size form remains available');
 for(const form of [search,pageSize]){
  const submitted=formInputs(form);
  for(const key of ['period','period_value','zone','q','username','received_by','approved_by','entry_by','method','status'])assert.equal(submitted.get(key),filters.get(key),'Toolbar retains '+key);
  assert.equal(submitted.has('customer_id'),false,'Normal ledger must never submit an empty linked-customer ID');
  assert.equal(submitted.has('page'),false,'Search/page-size change resets old pagination');
  submitted.set('limit',form===pageSize?'50':submitted.get('limit'));
  submitted.set('q','Second account');
  const result=await ledger(submitted);
  assert.equal(result.total,1);assert.equal(result.page,1);assert.equal(result.from,from);assert.equal(result.to,to);assert.equal(result.zone,'10');
 }
 assert.ok(forms.every(form=>!formInputs(form).has('customer_id')),'Main filter also omits an absent linked-customer ID');
}
await assert.rejects(ledger('customer_id='),error=>error.status===404,'Invalid explicit customer IDs still fail closed');
db.exec(readFileSync("migrations/0162_payment_referenced_months.sql","utf8"));
db.prepare("UPDATE payments SET referenced_months_json=? WHERE id=1").run('["2026-10","2026-12"]');
data=await ledger("period=daily&period_value=2026-11-14");
assert.equal(data.referencedMonthsAvailable,true);
const savedTagRow=db.prepare("SELECT referenced_months_json FROM payments WHERE id=1").get();
assert.equal(savedTagRow.referenced_months_json,'["2026-10","2026-12"]');
assert.deepEqual(Array.from(metadataExports.readReferencedMonths(savedTagRow.referenced_months_json)),["2026-10","2026-12"]);
const publicTaggedPayment=data.payments.find(payment=>payment.id===1);
assert.ok(publicTaggedPayment,"Expected the fixture's exact authorized payment in the scoped ledger");
assert.deepEqual(Array.from(publicTaggedPayment.referenced_months),["2026-10","2026-12"]);
assert.equal(publicTaggedPayment.referenced_months_json,undefined,"Only sanitized tags are exposed");
assert.match(renderToStaticMarkup(React.createElement(exports.default)),/Referenced months: 2026-10, 2026-12 · Not separate invoice payments/);
db.exec(`
 UPDATE payments SET approved_at='2026-11-15' WHERE id=1;
 UPDATE payments SET customer_id=2,received_by=1,entry_by=1,advance_amount=0,payment_method='cash',
     payment_date='2026-11-14',notes='Pending collection' WHERE id=2;
`);
const pendingQuery="period=custom&filter_customer_id=2&status=pending&month=2025-12";
for(const query of ["filter_customer_id=", "filter_customer_id=0", "filter_customer_id=1&filter_customer_id=2",
  "filter_customer_id=2&customer_id=1","month=2026-13","payment_id=2","filter_customer_id=2&payment_id=0"]){
  await assert.rejects(ledger(query),error=>error.status===400,query);
}
assert.equal((await ledger(pendingQuery.replace("2025-12","2026-11"))).total,0,"Original invoice month rather than payment day");
assert.equal((await ledger(pendingQuery.replace("id=2","id=1"))).total,0);
assert.equal((await ledger(pendingQuery+"&payment_id=1")).total,0);
data=await ledger("period=custom&filter_customer_id=2");
assert.equal(data.total,2);
assert.equal(data.summary.received,40);assert.equal(data.summary.discount,5);
assert.equal(data.summary.pending_amount,5);assert.equal(data.summary.pending_transactions,1);
assert.equal(data.due.due,55,"A pending payment cannot lower the approved balance");
const both=renderToStaticMarkup(React.createElement(exports.default));
assert.match(both,/entry-approved/);assert.match(both,/payment-receipt\?payment_id=1/);
assert.doesNotMatch(both,/payment-receipt\?payment_id=2/);
data=await ledger(pendingQuery+"&payment_id=2");
assert.equal(data.total,1);assert.equal(data.summary.received,0);
assert.equal(data.canSelfApprove,true);
const mine=renderToStaticMarkup(React.createElement(exports.default));
assert.match(mine,/Bill entered · Pending approval #2 · Created by Cashier · Received By Cashier/);
assert.match(mine,/daily-approve-entry/);assert.doesNotMatch(mine,/daily-delete-entry/);
assert.match(mine,/filter_customer_id=2&amp;month=2025-12&amp;payment_id=2/);
for(const [name,value] of [["filter_customer_id",2],["month","2025-12"],["payment_id",2]]){
 const hits=mine.match(new RegExp('name="'+name+'" value="'+value+'"','g'));
 assert.ok(hits&&hits.length>=3,name+" retained by each filter form");
}
data.canSelfApprove=false;
assert.doesNotMatch(renderToStaticMarkup(React.createElement(exports.default)),/daily-approve-entry|daily-delete-entry/);
data.staffId=2;
const other=renderToStaticMarkup(React.createElement(exports.default));
assert.match(other,/daily-approve-entry/);assert.match(other,/daily-delete-entry/);
db.exec(`
 UPDATE payments SET payment_status='reversed',transaction_id='RECEIPT-ID',reference='BANK-REFERENCE' WHERE id=1;
 INSERT INTO payment_change_history(id,payment_id,field_name,old_value,new_value,changed_by)
 VALUES(1,1,'payment_status','completed','reversed',1);
`);
const reversalQuery="period=custom&filter_customer_id=2&status=reversed";
data=await ledger(reversalQuery);
assert.equal(data.total,1);assert.equal(data.payments[0].id,1);
assert.equal(data.summary.received,0);assert.equal(data.summary.discount,0);
assert.equal(data.payments[0].balance_due,100,"Reversed receipt no longer reduces invoice due");
const reversed=renderToStaticMarkup(React.createElement(exports.default));
assert.match(reversed,/data-entry-state="reversed"/);
assert.match(reversed,/৳ 0\.00 <s[^>]*>৳ 40\.00<\/s>/);
assert.match(reversed,/৳ 0\.00 <s[^>]*>৳ 5\.00<\/s>/);
assert.match(reversed,/RECEIPT-ID/);assert.match(reversed,/BANK-REFERENCE/);
assert.match(reversed,/History/);
assert.doesNotMatch(reversed,/Edit \/ history|data-collection-row-receive|payment-receipt\?|daily-approve-entry|daily-delete-entry/);
db.exec("UPDATE invoices SET status='cancelled' WHERE id=502");
data=await ledger(reversalQuery);
assert.equal(data.total,1,"Retain reversed collections on cancelled invoices");
assert.equal(data.payments[0].balance_due,null);assert.equal(data.due.due,0);
assert.equal((await ledger(pendingQuery)).total,0);
console.log("PASS retained reversed entries, zero net receipts and discounts, distinct reference, history only and cancelled invoice due.");
// A real receipt with a discount and unapplied advance shares an invoice
// with the two separately proven synthetic payments; default and scoped
// reporting excludes both Sandbox sources BEFORE pagination.
db.exec(`
  INSERT INTO invoices(id,invoice_number,customer_id,amount,status,billing_period,due_date,issue_date)
    VALUES(503,'MIXED-AUDIT',2,1000,'paid','2026-11','2026-11-30','2026-11-01');
  INSERT INTO payments(id,invoice_id,customer_id,amount,discount_amount,payment_status,payment_date,payment_method,advance_amount,reference)
    VALUES(301,503,2,200,10,'completed','2026-11-14','cash',20,'UPAY-SANDBOX-looking-but-real'),
      (302,503,2,400,0,'completed','2026-11-14','bkash',0,'actual-uat'),
      (303,503,2,390,0,'completed','2026-11-14','upay',0,'actual-uat-2');
  INSERT INTO payment_settlements(payment_id,invoice_id,customer_id,gateway,amount,settlement_mode,verification_source,verified_at)
    VALUES(302,503,2,'bkash',400,'auto','provider-server-verify:bkash-v2-erp-test',datetime('now'));
  INSERT INTO erp_audit_logs VALUES(NULL,'payment.upay_sandbox.auto_settled','payments','payment','303');
`);
const mixedQuery="period=monthly&period_value=2026-11&filter_customer_id=2&month=2026-11";
const mixed=await ledger(mixedQuery);
assert.equal(mixed.total,1);
assert.equal(mixed.summary.received,220);
assert.equal(mixed.summary.discount,10);
assert.equal(mixed.due.due,790);
assert.deepEqual(Array.from(mixed.payments,p=>p.id),[301]);
assert.equal(mixed.payments[0].balance_due,790);
const synthetic=await ledger(mixedQuery+"&source=sandbox");
assert.deepEqual(Array.from(synthetic.payments,p=>p.id),[303,302]);
assert.equal(synthetic.summary.received,0,"Explicit Sandbox audit cannot inflate real cash totals");
assert.equal(synthetic.due.due,790);
assert.equal(db.prepare("SELECT count(*) AS n FROM payments WHERE id IN (302,303)").get().n,2);
console.log("PASS real Daily Collection totals and scope, payment provenance, Sandbox-paid debt, no mutation");
db.close();
console.log('PASS exact pending customer, payment and invoice period, approved receipts, split totals, independent and own review controls.');
console.log('PASS actual Daily Collection GET forms: native local submit, historical daily/monthly/yearly periods and zone/staff filters retained, no empty customer_id, real loader round trips.');
