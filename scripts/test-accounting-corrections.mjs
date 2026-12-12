// Real journal route and additive migrations against a disposable SQLite D1
// fixture. Run only in the approved self-hosted CI lane; no remote bindings.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {mock} from "node:test";
import ts from "typescript";

const db=new DatabaseSync(":memory:");
db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);
 CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,direction TEXT,amount REAL,currency TEXT,entry_type TEXT,reference_type TEXT,reference_id TEXT,created_at TEXT,
   UNIQUE(reference_type,reference_id,direction));
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
 CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT UNIQUE);
 CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER,PRIMARY KEY(role_id,permission_id));
 CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
 INSERT INTO staff VALUES(1,'Accounts reviewer');
 INSERT INTO roles VALUES(1,'accounts'),(2,'support_staff');
 INSERT INTO finance_ledger_entries VALUES(11,'in',115,'BDT','PAYMENT','payment','fixture-receipt','2026-10-01 12:00:00');
`);
db.exec(readFileSync("migrations/2026-11-30-accounting-journal.sql","utf8"));
// The old schema permitted missing return notes. Preserve and reverse that
// history without manufacturing a tax classification during migration.
db.exec(`INSERT INTO accounting_vouchers(tenant_id,reference,posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,actor_id)
 VALUES('tenant','LEGACY','2026-09-01','expense','Historical vendor',1000,150,0,1)`);
const legacyBefore=JSON.stringify(db.prepare("SELECT * FROM accounting_vouchers").all());
const oldPostings=JSON.stringify(db.prepare("SELECT * FROM accounting_postings ORDER BY voucher_id,account").all());
const migration=readFileSync("migrations/2026-12-04-accounting-immutable-corrections.sql","utf8");
db.exec(migration);db.exec(migration);
assert.equal(JSON.stringify(db.prepare("SELECT * FROM accounting_vouchers").all()),legacyBefore);
assert.equal(JSON.stringify(db.prepare("SELECT * FROM accounting_postings ORDER BY voucher_id,account").all()),oldPostings);
assert.equal(db.prepare("SELECT count(*) n FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE r.role_key='accounts' AND p.permission_key='finance.journal.correct'").get().n,1);
assert.equal(db.prepare("SELECT count(*) n FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE r.role_key='support_staff' AND p.permission_key='finance.journal.correct'").get().n,0);

function statement(sql,params=[]){return {
 bind(...values){return statement(sql,values)},
 async first(){return db.prepare(sql).get(...params)??null},
 async all(){return {results:db.prepare(sql).all(...params)}},
 async run(){const result=db.prepare(sql).run(...params);return {meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}}}
};}
let beforeBatch;
const DB={prepare:statement,async batch(ops){
 if(beforeBatch){const hook=beforeBatch;beforeBatch=undefined;await hook()}
 db.exec("BEGIN");try{const results=[];for(const op of ops)results.push(await op.run());db.exec("COMMIT");return results}catch(error){db.exec("ROLLBACK");throw error}
}};
let tenant="tenant",signedIn=true,manage=true,correct=true,exportAllowed=true;
const imports={
 "../lib/auth.server":{
  getStaffSession:async()=>signedIn?{staffId:1,role:"accounts"}:null,
  hasPermission:(_,key)=>key==="finance.journal.manage"?manage:key==="finance.journal.correct"?correct:false,
  isSameOrigin:request=>request.headers.get("Origin")===new URL(request.url).origin,
 },
 "../lib/installation-identity.server":{installationTenant:async()=>tenant},
 "../lib/enterprise-controls.server":{featureEnabled:async()=>false},
 "../lib/export-guard.server":{authorizeExport:async()=>{if(!exportAllowed)throw new Response("Export denied",{status:403});return "fixture-document"},markCsv:value=>value},
 "react-router":{},react:{},"react/jsx-runtime":{},"../components/expired-portal.css":{},
 "../components/StudioTable":{StudioTable:"table"},
};
const compiled=ts.transpileModule(readFileSync("app/routes/finance-journal.tsx","utf8"),{
 fileName:"finance-journal.tsx",reportDiagnostics:true,
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
});
assert.equal(compiled.diagnostics?.length||0,0);
const module={exports:{}};
new Function("exports","module","require",compiled.outputText)(module.exports,module,name=>{
 assert.ok(Object.hasOwn(imports,name),"Unexpected route dependency: "+name);return imports[name];
});
const {action,loader}=module.exports,context={cloudflare:{env:{DB}}};
const request=(fields,origin="https://erp.example.invalid")=>new Request("https://erp.example.invalid/finance-journal",{
 method:"POST",headers:{Origin:origin},body:new URLSearchParams(Object.entries(fields).map(([key,value])=>[key,String(value)])),
});
const change=fields=>action({context,request:request(fields)});
const denied=(fields,status)=>assert.rejects(change(fields),e=>e instanceof Response&&e.status===status);
const view=(month="2026-11",suffix="")=>loader({context,request:new Request("https://erp.example.invalid/finance-journal?month="+month+suffix)});
mock.timers.enable({apis:["Date"],now:new Date("2026-11-30T18:00:00Z")});
try {
 const journal=await loader({context,request:new Request("https://erp.example.invalid/finance-journal")});
 assert.equal(journal.today,"2026-12-01");
 assert.equal(journal.month,"2026-12");
 assert.equal((await view("2026-11")).month,"2026-11");
} finally { mock.timers.reset(); }
const row=ref=>db.prepare("SELECT * FROM accounting_journal_documents WHERE tenant_id=? AND reference=?").get(tenant,ref);
const auditCount=()=>db.prepare("SELECT count(*) n FROM erp_audit_logs").get().n;
const count=()=>db.prepare("SELECT count(*) n FROM accounting_vouchers").get().n;
const sale={kind:"income",ref:"SALE",date:"2026-10-01",party:"Fixture buyer",net:"100",vat:"15",sd:"0",note:"1",source:"11"};

signedIn=false;await denied(sale,401);signedIn=true;
manage=false;await denied(sale,403);manage=true;
db.exec("INSERT INTO staff_branch_scopes VALUES(1,7,NULL)");await denied(sale,403);db.exec("DELETE FROM staff_branch_scopes");
db.exec("INSERT INTO enterprise_staff_scopes VALUES(1)");await denied(sale,403);db.exec("DELETE FROM enterprise_staff_scopes");
await assert.rejects(action({context,request:request(sale,"https://other.example.invalid")}),e=>e.status===403);
await denied({...sale,source:"not-an-id"},400);
await denied({...sale,date:"2026-02-30"},400);
await change(sale);
const saleId=row("SALE").id,postedCount=count(),postedAudit=auditCount();
assert.match((await change(sale)).message,/already posted/);
assert.equal(count(),postedCount);assert.equal(auditCount(),postedAudit);
await denied({...sale,net:"101"},409);
await denied({...sale,ref:"REUSE-RECEIPT"},409);
const immutableSale=JSON.stringify(db.prepare("SELECT * FROM accounting_vouchers WHERE id=?").get(saleId));
const immutablePostings=JSON.stringify(db.prepare("SELECT * FROM accounting_postings WHERE voucher_id=? ORDER BY account").all(saleId));
for(const sql of [
 `UPDATE accounting_vouchers SET net_minor=1 WHERE id=${saleId}`,
 `DELETE FROM accounting_vouchers WHERE id=${saleId}`,
 `INSERT OR REPLACE INTO accounting_vouchers SELECT * FROM accounting_vouchers WHERE id=${saleId}`,
 `UPDATE accounting_postings SET amount_minor=0 WHERE voucher_id=${saleId}`,
 `DELETE FROM accounting_postings WHERE voucher_id=${saleId}`,
 `INSERT INTO accounting_postings VALUES(${saleId},'unreviewed',1)`,
 `INSERT OR REPLACE INTO accounting_postings VALUES(${saleId},'cash',0)`,
 `DELETE FROM accounting_journal_seals WHERE voucher_id=${saleId}`,
 `UPDATE accounting_journal_seals SET sealed_at='changed' WHERE voucher_id=${saleId}`,
 `INSERT OR REPLACE INTO accounting_journal_seals(voucher_id) VALUES(${saleId})`,
 "UPDATE finance_ledger_entries SET amount=1 WHERE id=11",
 "DELETE FROM finance_ledger_entries WHERE id=11",
 "INSERT OR REPLACE INTO finance_ledger_entries SELECT * FROM finance_ledger_entries WHERE id=11",
])assert.throws(()=>db.exec(sql),/immutable|already posted/);

const correction={intent:"correct",original:saleId,ref:"TAX-CORRECTION",date:"2026-11-02",reason:"Correct the source document tax split",party:"Fixture buyer",net:"102",vat:"13",sd:"0",note:"1"};
correct=false;await denied(correction,403);correct=true;
tenant="other";await denied(correction,404);tenant="tenant";
await denied({...correction,date:"2026-09-30"},400);
await denied({...correction,reason:""},400);
const beforeFailed=count(),auditBeforeFailed=auditCount();
await denied({...correction,ref:"BAD-GROSS",net:"103"},409);
assert.equal(count(),beforeFailed);assert.equal(auditCount(),auditBeforeFailed);
assert.equal(row("SALE").reversed_by_reference,null,"failed replacement must roll back its reversal");
assert.equal(row("BAD-GROSS:R"),undefined);
await change(correction);
const replacement=row("TAX-CORRECTION:C"),reversal=row("TAX-CORRECTION:R");
assert.equal(row("SALE").reversed_by_reference,"TAX-CORRECTION:R");
assert.equal(replacement.evidence_entry,11);assert.equal(replacement.source_entry,null);
assert.equal(replacement.corrects_reference,"SALE");assert.equal(reversal.reverses_reference,"SALE");
assert.equal(reversal.posting_sign,-1);
assert.equal(JSON.stringify(db.prepare("SELECT * FROM accounting_vouchers WHERE id=?").get(saleId)),immutableSale);
assert.equal(JSON.stringify(db.prepare("SELECT * FROM accounting_postings WHERE voucher_id=? ORDER BY account").all(saleId)),immutablePostings);
const correctedCount=count(),correctedAudit=auditCount();
assert.match((await change(correction)).message,/already recorded/);
assert.equal(count(),correctedCount);assert.equal(auditCount(),correctedAudit);
await denied({...correction,reason:"Changed replay payload"},409);
await denied({intent:"reverse",original:reversal.id,ref:"REVERSE-REVERSAL",date:"2026-11-03",reason:"Invalid chain"},404);
const october=await view("2026-10"),november=await view();
assert.equal(october.vat.find(v=>v.kind==="income").vat,1500);
assert.equal(november.vat.find(v=>v.kind==="income").vat,-200);
assert.equal(november.vat.find(v=>v.kind==="income").base,200);
assert.equal(november.vat.find(v=>v.kind==="income").reversals,1);
assert.equal(november.totals.find(v=>v.account==="cash").amount,0);
const exported=await view("2026-11","&format=csv");
assert.equal(exported.headers.get("Cache-Control"),"no-store");
assert.match(await exported.text(),/"-2"/);
exportAllowed=false;await assert.rejects(view("2026-11","&format=csv"),e=>e.status===403);exportAllowed=true;

// A second correction must carry the first receipt's lineage, including a
// rollback if the gross is altered later in that chain.
const chained={...correction,original:replacement.id,ref:"SECOND-CORRECTION",date:"2026-11-03",reason:"Second reviewed split",net:"103",vat:"12"};
await denied({...chained,net:"104"},409);
await change(chained);
assert.equal(row("SECOND-CORRECTION:C").evidence_entry,11);
assert.equal(db.prepare("SELECT count(*) n FROM accounting_vouchers WHERE source_entry=11").get().n,1);
assert.equal(db.prepare("SELECT count(*) n FROM accounting_journal_corrections WHERE evidence_entry=11").get().n,2);
for(const sql of [
 "UPDATE accounting_journal_reversals SET reason='erase'",
 "DELETE FROM accounting_journal_reversals",
 "INSERT OR REPLACE INTO accounting_journal_reversals SELECT * FROM accounting_journal_reversals LIMIT 1",
 "UPDATE accounting_journal_corrections SET reason='erase'",
 "DELETE FROM accounting_journal_corrections",
 "INSERT OR REPLACE INTO accounting_journal_corrections SELECT * FROM accounting_journal_corrections LIMIT 1",
])assert.throws(()=>db.exec(sql),/immutable|already posted/);
await change({intent:"reverse",original:row("SECOND-CORRECTION:C").id,ref:"FINAL-VOID",date:"2026-11-04",reason:"Receipt cancelled in the workpaper"});
assert.equal((await view()).vat.find(v=>v.kind==="income").vat,-1500);
assert.equal((await view("2026-10")).vat.find(v=>v.kind==="income").vat,1500);
await denied({...sale,ref:"REUSE-AFTER-REVERSAL"},409);

const invoice={kind:"vendor_invoice",ref:"VENDOR",date:"2026-11-05",party:"Fixture vendor",net:"400",vat:"60",note:"input"};
await change(invoice);const invoiceId=row("VENDOR").id;
const payment={kind:"vendor_payment",ref:"PARTIAL",date:"2026-11-06",party:"Fixture vendor",net:"300",invoice:invoiceId};
await change(payment);
assert.equal((await view()).payables.find(v=>v.id===invoiceId).balance,16000);
await denied({...payment,ref:"EXCESS",net:"160.01"},409);
tenant="other";await denied({...payment,ref:"CROSS-TENANT"},409);tenant="tenant";
const cancelInvoice={intent:"reverse",original:invoiceId,ref:"VOID-INVOICE",date:"2026-11-07",reason:"Void reviewed vendor invoice"};
await denied(cancelInvoice,409);
const cancelPayment={intent:"reverse",original:row("PARTIAL").id,ref:"VOID-PAYMENT",date:"2026-11-08",reason:"Void the related payment first"};
await change(cancelPayment);
assert.equal((await view()).payables.find(v=>v.id===invoiceId).balance,46000);
const reverseCount=count(),reverseAudit=auditCount();await change(cancelPayment);
assert.equal(count(),reverseCount);assert.equal(auditCount(),reverseAudit);
await denied(cancelInvoice,409,"invoice reversal must not precede payment reversals");
await change({...cancelInvoice,date:"2026-11-09"});
assert.ok(!(await view()).payables.some(v=>v.id===invoiceId));
await denied({...payment,ref:"PAY-CANCELLED-INVOICE",net:"1"},409);

// A voucher posted by a competing request between validation and batch start
// causes a complete rollback; the original is not left reversed.
await change({...invoice,ref:"RACING-ORIGINAL",vat:"0",note:""});
const racingOriginal=row("RACING-ORIGINAL").id;
beforeBatch=async()=>change({...invoice,ref:"RACING:C",net:"1",vat:"0",note:""});
await denied({intent:"correct",original:racingOriginal,ref:"RACING",date:"2026-11-10",reason:"Reviewed change",party:"Fixture vendor",net:"500"},409);
assert.equal(row("RACING-ORIGINAL").reversed_by_reference,null);
assert.equal(row("RACING:R"),undefined);
assert.equal(row("RACING:C").net_minor,100,"concurrent original is retained");

await change({intent:"reverse",original:row("LEGACY").id,ref:"LEGACY-VOID",date:"2026-11-11",reason:"Reverse unchanged historical document"});
assert.equal(row("LEGACY-VOID").return_note,null);
assert.equal(db.prepare("SELECT count(*) n FROM (SELECT voucher_id FROM accounting_postings GROUP BY voucher_id HAVING sum(amount_minor)<>0)").get().n,0);
assert.equal(db.prepare("SELECT count(*) n FROM accounting_vouchers v LEFT JOIN accounting_journal_seals s ON s.voucher_id=v.id WHERE s.voucher_id IS NULL").get().n,0);
assert.ok(db.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='finance.journal.correct' AND actor_staff_id=1 AND json_extract(after_json,'$.tenant_id')='tenant'").get().n>=2);
const otherViewTenant=tenant;tenant="other";
assert.equal((await view()).vouchers.length,0);
tenant=otherViewTenant;
assert.equal(db.prepare("SELECT amount FROM finance_ledger_entries WHERE id=11").get().amount,115);
db.close();
console.log("PASS append-only vouchers/postings/evidence, migration preservation, actual-route RBAC/CSRF/tenant isolation, exact retry, atomic correction rollback, chained evidence, signed VAT periods/export, vendor payables and concurrent reference conflicts");
