/* Accounting ledger against the real schema and migrations, with synthetic rows.
 * Covers the additive migration, idempotent ISP/POS mirroring, manual entries,
 * daily balances, dashboard aggregates and access isolation. No live data. */
import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";

const bundle=(await build({stdin:{resolveDir:process.cwd(),contents:`
 export * as page from "./app/routes/accounting";
 export {readDashboardAccounting,syncAccountingEntries} from "./app/lib/accounting-entries.server";
 export {parseTaka} from "./app/lib/accounting-entries";
 export {cascade} from "./app/lib/cascade.server";
`},bundle:true,write:false,platform:"node",format:"cjs",jsx:"automatic",loader:{".css":"empty"},external:["react","react/*","react-router"],
plugins:[{name:"synthetic-session",setup(b){
 b.onResolve({filter:/\/(auth|installation-identity)\.server$/},a=>({path:a.path.split("/").pop(),namespace:"synthetic"}));
 b.onLoad({filter:/.*/,namespace:"synthetic"},a=>({contents:a.path==="auth.server"?
  `export const getStaffSession=async env=>env.actor;export const isSameOrigin=request=>request.headers.get("origin")===new URL(request.url).origin;
   export const hasPermission=(actor,p)=>!!actor&&(actor.permissions.includes("*")||actor.permissions.includes(p));`:
  `export const installationTenant=async()=>"synthetic";`}));
}}]})).outputFiles[0].text;
const loaded={exports:{}};new Function("module","exports","require",bundle)(loaded,loaded.exports,createRequire(import.meta.url));
const app=loaded.exports;

const sql=new DatabaseSync(":memory:");
sql.exec(fs.readFileSync("schema.sql","utf8"));
// Columns that older installations added outside the migration files.
for(const column of ["expire_date TEXT","client_code TEXT","username TEXT","billing_status TEXT","mikrotik_router_id INTEGER","client_type TEXT","billing_start_month TEXT","protocol_type TEXT"])try{sql.exec("ALTER TABLE customers ADD COLUMN "+column);}catch{/* already in schema */}
// Live installations also have pops.archived_at, added outside the migration files.
const addPopArchive=()=>{try{sql.exec("ALTER TABLE pops ADD COLUMN archived_at TEXT");}catch{/* already there */}};
for(const file of fs.readdirSync("migrations").filter(f=>f.endsWith(".sql")).sort())
 try{addPopArchive();sql.exec(fs.readFileSync("migrations/"+file,"utf8"));}catch(error){if(/accounting-(entries|units)/.test(file))throw error;}
const migration=fs.readFileSync("migrations/2027-01-01-accounting-entries.sql","utf8");
sql.exec(migration);sql.exec(migration); // safe to apply twice
assert.equal(sql.prepare("SELECT count(*) n FROM accounting_entries").get().n,0,"No demo rows");
assert.doesNotMatch(migration,/\b(DROP|ALTER|DELETE\s+FROM|UPDATE\s+\w+\s+SET)\b/i,"Migration stays additive");

const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const yesterday=new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
const at=(day,hour="06:00:00")=>day+" "+hour; // UTC; +6h stays on the same Dhaka date
sql.exec(`
INSERT INTO staff(id,name,email,role) VALUES(1,'Owner','owner@example.invalid','super_admin'),(2,'Viewer','viewer@example.invalid','staff'),(3,'Branch staff','branch@example.invalid','staff');
INSERT INTO customers(id,name,phone,status) VALUES(101,'Client A','0100','active');
INSERT INTO invoices(id,invoice_number,customer_id,amount,status) VALUES(1,'INV-1',101,5000,'paid');
INSERT INTO branches(id,branch_code,name,status) VALUES(10,'NORTH','North','active');
INSERT INTO staff_branch_scopes(staff_id,branch_id,pop_id,assigned_by) VALUES(3,10,NULL,1);
`);
const pay=sql.prepare("INSERT INTO payments(id,invoice_id,customer_id,amount,payment_method,payment_status,payment_date,received_by) VALUES(?,1,101,?,?,?,?,1)");
pay.run(1,500,"cash","completed",at(today));
pay.run(2,300.5,"bkash","completed",at(today));
pay.run(3,200,"nagad","pending",at(today));
pay.run(4,700,"cash","completed",at("2020-01-05"));

const DB={
 prepare(query){let args=[];const run=()=>sql.prepare(query);
  return {bind(...values){args=values;return this;},first:async key=>{const row=run().get(...args)??null;return row&&key?row[key]:row;},all:async()=>({results:run().all(...args)}),run:async()=>({success:true,meta:run().run(...args)})};},
 async batch(items){sql.exec("BEGIN");try{const out=[];for(const item of items)out.push(await item.run());sql.exec("COMMIT");return out;}catch(error){sql.exec("ROLLBACK");throw error;}}
};
const owner={staffId:1,role:"super_admin",permissions:["*"]};
const viewer={staffId:2,role:"staff",permissions:["dashboard.finance.view"]};
const scoped={staffId:3,role:"staff",permissions:["finance.journal.manage","dashboard.finance.view"]};
const origin="https://fixture.invalid",context=actor=>({cloudflare:{env:{DB,actor}}});
const load=(path,actor,search="")=>app.page.loader({context:context(actor),params:{},request:new Request(origin+path+search)});
const post=(path,actor,fields,from=origin)=>app.page.action({context:context(actor),params:{},request:new Request(origin+path,{method:"POST",
 headers:{origin:from,"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams(Object.entries(fields).map(([k,v])=>[k,String(v)])).toString()})});
const status=code=>error=>error instanceof Response&&error.status===code;
const entries=(type)=>sql.prepare("SELECT reference_type,reference_id,account_head,amount,voided_at FROM accounting_entries WHERE reference_type=? ORDER BY id").all(type);
const resync=()=>sql.exec("UPDATE accounting_sync_state SET synced_at_ms=0");

// 1. Paise parsing never accepts zero, negatives or more than two decimals.
assert.equal(app.parseTaka("1,250.5"),125050);
for(const bad of ["0","-5","1.234","1e3","","abc"])assert.equal(app.parseTaka(bad),null,bad);

// 2. Completed, real ISP payments from the start date are mirrored once.
{
 const d=await load("/modules/income",owner);
 assert.equal(d.page,"income");assert.equal(d.startDate,today);
 assert.deepEqual(entries("isp_payment").map(e=>[e.reference_id,e.account_head,e.amount]),[["1","Cash",50000],["2","bKash",30050]]);
 assert.equal(d.totals.income,80050);
 resync();await load("/modules/income",owner);await load("/modules/daily-account",owner);
 assert.equal(entries("isp_payment").length,2,"Replaying the sync never duplicates entries");
}

// 3. A reversed payment is voided, and restored when it completes again.
{
 sql.exec("UPDATE payments SET payment_status='reversed' WHERE id=2");resync();await load("/modules/income",owner);
 assert.ok(entries("isp_payment").find(e=>e.reference_id==="2").voided_at);
 sql.exec("UPDATE payments SET payment_status='completed',amount=310 WHERE id=2");resync();await load("/modules/income",owner);
 const row=entries("isp_payment").find(e=>e.reference_id==="2");
 assert.equal(row.voided_at,null);assert.equal(row.amount,31000);
}

// 4. Manual entries are idempotent per form submission.
{
 const fields={intent:"entry.create",request_id:"6f1c1e3a-1b2c-4d5e-8f90-123456789abc",entry_type:"EXPENSE",category:"Office Rent",account_head:"Cash",amount:"150",entry_date:today,note:"January"};
 assert.match((await post("/modules/expense",owner,fields)).message,/saved/i);
 assert.match((await post("/modules/expense",owner,fields)).message,/Already saved/);
 assert.equal(entries("manual").length,1);
 assert.match((await post("/modules/expense",owner,{...fields,amount:"151"})).error,/already used/);
 assert.match((await post("/modules/expense",owner,{...fields,request_id:crypto.randomUUID(),amount:"0"})).error,/valid amount/);
 const future=new Date(Date.parse(today)+2*86400000).toISOString().slice(0,10);
 assert.match((await post("/modules/expense",owner,{...fields,request_id:crypto.randomUUID(),entry_date:future})).error,/future/);
 await assert.rejects(post("/modules/expense",owner,{...fields,request_id:crypto.randomUUID()},"https://evil.invalid"),status(403));
}

// 5. Daily cashbook: opening, today's income and expense, closing per account.
{
 assert.match((await post("/modules/daily-account",owner,{intent:"opening.create",request_id:crypto.randomUUID(),account_head:"Cash",amount:"1000",entry_date:yesterday})).message,/Opening/);
 const d=await load("/modules/daily-account",owner);
 const cash=d.heads.find(h=>h.account_head==="Cash"),bkash=d.heads.find(h=>h.account_head==="bKash");
 assert.deepEqual([cash.opening,cash.income,cash.expense,cash.closing],[100000,50000,15000,135000]);
 assert.deepEqual([bkash.opening,bkash.income,bkash.closing],[0,31000,31000]);
 const before=await load("/modules/daily-account",owner,"?date="+yesterday);
 assert.equal(before.heads.find(h=>h.account_head==="Cash").closing,100000,"Opening balance counts on its own date");
 const overview=await load("/modules/accounting",owner);
 assert.equal(overview.totals.income,81000,"Opening balance is not income");assert.equal(overview.totals.expense,15000);
}

// 6. Dashboard cards read the same ledger and stay empty without access.
{
 const rights=await app.cascade({DB,actor:owner},owner);
 const cards=await app.readDashboardAccounting({DB},owner,rights);
 assert.deepEqual([cards.income,cards.expense,cards.cash],[81000,15000,135000]);
 assert.equal(cards.href.income,"/modules/income?month="+today.slice(0,7));
 const own=await app.readDashboardAccounting({DB},scoped,await app.cascade({DB,actor:scoped},scoped));
 assert.ok(!own||[own.income,own.expense,own.cash].every(v=>v===null),"Branch-scoped staff never see Head Office balances");
}

// 7. Only manual rows can be voided; mirrored rows follow their source.
{
 const manual=sql.prepare("SELECT id FROM accounting_entries WHERE reference_type='manual'").get().id;
 const auto=sql.prepare("SELECT id FROM accounting_entries WHERE reference_type='isp_payment' LIMIT 1").get().id;
 assert.match((await post("/modules/expense",owner,{intent:"entry.void",id:auto,reason:"test"})).error,/original record/);
 assert.match((await post("/modules/expense",owner,{intent:"entry.void",id:manual,reason:"Typed twice"})).message,/voided/);
 assert.throws(()=>sql.exec("UPDATE accounting_entries SET voided_at=NULL WHERE id="+manual),/immutable/);
 assert.throws(()=>sql.exec("DELETE FROM accounting_entries WHERE id="+manual),/void/);
 assert.equal((await load("/modules/expense",owner)).totals.expense,0);
}

// 8. Moving the start date earlier backfills older receipts once.
{
 assert.match((await post("/modules/accounting",owner,{intent:"start.update",start_date:"2020-01-01"})).message,/start date/);
 assert.deepEqual(entries("isp_payment").map(e=>e.reference_id),["1","2","4"]);
 resync();await load("/modules/accounting",owner);
 assert.equal(entries("isp_payment").length,3);
}

// 9. Access: viewers read but cannot write; scoped staff and unknown pages are refused.
{
 const d=await load("/modules/income",viewer);assert.equal(d.canManage,false);
 await assert.rejects(post("/modules/income",viewer,{intent:"entry.create",request_id:crypto.randomUUID(),entry_type:"INCOME",category:"Other",account_head:"Cash",amount:"5",entry_date:today}),status(403));
 const own=await load("/modules/income",scoped);
 assert.deepEqual([own.headOffice,own.units.map(u=>u.key),own.entries.length,own.totals.income],[false,["b:10"],0,0],"Branch staff see only their Branch");
 await assert.rejects(load("/modules/income",{staffId:2,role:"staff",permissions:["dashboard.view"]}),status(403));
 await assert.rejects(load("/modules/income-x",owner),status(404));
}
// 10. POS cash receipts mirror through the pos_recorded_cash contract
// (document_id, tenant_id, id, posted_on, reference, actor_id, amount).
{
 sql.exec(`DROP VIEW IF EXISTS pos_recorded_cash;CREATE TABLE pos_cash_fixture(document_id INTEGER,tenant_id TEXT,id INTEGER,posted_on TEXT,reference TEXT,actor_id INTEGER,amount INTEGER);
  CREATE VIEW pos_recorded_cash AS SELECT * FROM pos_cash_fixture;
  INSERT INTO pos_cash_fixture VALUES(7,'synthetic',900,'${today}','POS-R1',1,25000),(8,'other-tenant',901,'${today}','POS-R2',1,99900);`);
 resync();await load("/modules/income",owner);
 assert.deepEqual(entries("pos_receipt").map(e=>[e.reference_id,e.account_head,e.amount,e.voided_at]),[["900","Cash",25000,null]],"Only this tenant's receipt is mirrored");
 sql.exec("DELETE FROM pos_cash_fixture WHERE id=900");resync();await load("/modules/income",owner);
 assert.ok(entries("pos_receipt")[0].voided_at,"A corrected-away receipt is voided");
}
const reseller12={staffId:4,role:"staff",permissions:["finance.journal.manage","dashboard.finance.view"]};
// 11. Every office keeps its own book; a reseller POP's book is private to it.
{
 sql.exec(`INSERT INTO pops(id,pop_code,name,branch_id,pop_mode) VALUES(5,'OWN5','Own POP',10,'own'),(6,'RES6','Reseller POP',10,'mac_reseller');
  INSERT INTO staff(id,name,email,role) VALUES(4,'Reseller','reseller@example.invalid','staff');
  INSERT INTO staff_branch_scopes(staff_id,branch_id,pop_id,assigned_by) VALUES(4,10,6,1);`);
 const reseller={staffId:4,role:"staff",permissions:["finance.journal.manage","dashboard.finance.view"]};
 const add=(actor,unit,amount)=>post("/modules/expense",actor,{intent:"entry.create",request_id:crypto.randomUUID(),entry_type:"EXPENSE",category:"Staff Salary",account_head:"Cash",amount,entry_date:today,...(unit&&{unit})});
 assert.match((await add(scoped,"","10")).message,/saved/i);
 assert.match((await add(reseller,"","20")).message,/saved/i);
 assert.match((await add(owner,"p:5","30")).message,/saved/i);
 for(const [actor,unit] of [[owner,"p:6"],[scoped,"head"],[scoped,"p:6"],[reseller,"b:10"]])await assert.rejects(add(actor,unit,"1"),status(403));
 const head=await load("/modules/expense",owner),branch=await load("/modules/expense",scoped),res=await load("/modules/expense",reseller);
 assert.deepEqual(head.units.map(u=>u.key),["head","b:10","p:5"]);
 assert.equal(head.totals.expense,4000,"Head Office totals its own offices, not the reseller");
 assert.deepEqual(branch.units.map(u=>u.key),["b:10","p:5"]);assert.equal(branch.totals.expense,4000);
 assert.deepEqual(res.units.map(u=>u.key),["p:6"]);assert.equal(res.totals.expense,2000);
 await assert.rejects(load("/modules/expense",owner,"?unit=p:6"),status(403));
 await assert.rejects(load("/modules/expense",scoped,"?unit=head"),status(403));
 const hidden=sql.prepare("SELECT id FROM accounting_entries WHERE unit='p:6'").get().id;
 assert.match((await post("/modules/expense",owner,{intent:"entry.void",id:hidden,reason:"x"})).error,/not found/);
 await assert.rejects(post("/modules/accounting",scoped,{intent:"start.update",start_date:today}),status(403));
 sql.exec("INSERT INTO payments(id,invoice_id,customer_id,amount,payment_method,payment_status,payment_date,received_by) VALUES(9,1,101,40,'cash','completed','"+at(today)+"',4)");
 resync();
 assert.equal((await load("/modules/income",reseller)).totals.income,4000,"A collection stays with the office that collected it");
 assert.throws(()=>sql.exec("UPDATE accounting_entries SET unit='head' WHERE unit='p:6'"),/immutable/);
}
// 12. Salary, advances, bandwidth and stock payments come from their own records.
{
 const book=async(actor,search="")=>{const d=await load("/modules/expense",actor,search);return Object.fromEntries(d.byCategory.map(c=>[c.category,c.amount]));};
 const before=await book(owner),beforeBranch=await book(scoped),beforeReseller=await book(reseller12);
 sql.exec("PRAGMA foreign_keys=OFF");
 const pay2=sql.prepare("INSERT INTO hrm_payroll_disbursements(payroll_id,staff_id,amount,payment_method,payment_reference,payment_date,recorded_by) VALUES(?,?,?,?,?,?,1)");
 pay2.run(801,1,100.5,"cash","REF-801",today);pay2.run(802,2,200,"cash","REF-802",today);pay2.run(803,3,300,"bank_transfer","REF-803",today);pay2.run(804,4,400,"cash","REF-804",today);pay2.run(805,1,999,"cash","REF-805","2019-12-31");
 const d=await load("/modules/expense",owner),rows=d.entries.filter(e=>e.reference_type==="payroll");
 assert.deepEqual(rows.map(r=>[r.unit,r.account_head,r.amount]).sort(),[["b:10","Bank",30000],["head","Cash",30050]],"Daily office totals, without the reseller or dates before the book starts");
 assert.ok(rows.every(r=>!/Owner|Viewer|Branch staff/.test(JSON.stringify(r))),"No employee names");
 assert.equal((await book(scoped))["Staff Salary"]-(beforeBranch["Staff Salary"]??0),30000);assert.equal((await book(reseller12))["Staff Salary"]-(beforeReseller["Staff Salary"]??0),40000);
 sql.exec("INSERT INTO hrm_salary_advances(tenant_id,id,staff_id,amount_minor,reason,state,created_by) VALUES('synthetic','adv1',3,5000,'Need','pending',1)");
 const receipt=sql.prepare("INSERT INTO hrm_salary_advance_receipts(tenant_id,id,advance_id,kind,amount_minor,payment_method,payment_reference,payment_date,recorded_by) VALUES('synthetic',?,'adv1',?,?,'cash',?,?,1)");
 receipt.run("r1","disbursement",5000,"ADV-0001",today);receipt.run("r2","repayment",2000,"ADV-0002",today);
 assert.equal((await book(owner))["Salary Advance"],5000);
 assert.equal((await load("/modules/income",scoped)).byCategory.find(c=>c.category==="Salary Advance Returned").amount,2000);
 // Vendor payments: an invoice, its payment, then a reversal through the real journal tables.
 const voucher=sql.prepare("INSERT INTO accounting_vouchers(id,tenant_id,reference,posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,vendor_invoice,actor_id) VALUES(?,?,?,?,?,'Fixture Vendor',?,0,0,?,?)");
 voucher.run(7001,"synthetic","INV-7001",today,"vendor_invoice",90000,null,1);voucher.run(7002,"synthetic","PAY-7002",today,"vendor_payment",25000,7001,1);voucher.run(7003,"other-tenant","INV-7003",today,"vendor_invoice",90000,null,1);voucher.run(7004,"other-tenant","PAY-7004",today,"vendor_payment",25000,7003,1);
 assert.equal((await book(owner))["Vendor Payment"],25000,"Only paid money, only this installation");
 for(const f of fs.readdirSync("migrations/enterprise").sort())try{sql.exec(fs.readFileSync("migrations/enterprise/"+f,"utf8"));}catch{/* only the vendor link table matters here, and it is checked below */}
 sql.exec("PRAGMA foreign_keys=OFF");
 const linkTriggers=sql.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name IN ('inv_vendor_purchase_links','inventory_pos_documents')").all();for(const t of linkTriggers)sql.exec('DROP TRIGGER "'+t.name+'"');
 const linked=!!sql.prepare("SELECT 1 FROM sqlite_master WHERE name='inv_vendor_purchase_links'").get();assert.ok(linked,"Vendor purchase table is present");
 sql.exec("INSERT INTO jos_inventory_branches(id,name,code) VALUES(910,'Own POP store','erp:pop:5');INSERT INTO inventory_pos_documents(id,tenant_id,branch_id,ref,kind,counterparty,actor_id,digest) VALUES(920,'synthetic',910,'PO-920','purchase','Fixture Vendor',1,'x');INSERT INTO inv_vendor_purchase_links(tenant_id,vendor_id,purchase_id,payable_id) VALUES('synthetic','v1',920,7001)");
 const stock=await load("/modules/expense",owner,"?unit=p:5");assert.equal(stock.byCategory.find(c=>c.category==="Inventory Purchase").amount,25000,"Stock cost sits with the office that received it");
 assert.equal((await book(owner))["Vendor Payment"],undefined);
 const reversal=sql.prepare("SELECT group_concat(name) c FROM pragma_table_info('accounting_journal_reversals')").get().c.split(",");
 for(const t of sql.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name IN ('accounting_journal_reversals','accounting_vouchers')").all())sql.exec('DROP TRIGGER "'+t.name+'"');
 const fill={tenant_id:"synthetic",original_voucher_id:7002,reference:"REV-7002",reason:"Wrong amount",actor_id:1,created_by:1,posted_on:today,reversed_on:today,created_at:today};
 sql.prepare(`INSERT INTO accounting_journal_reversals(${reversal.join(",")}) VALUES(${reversal.map(()=>"?").join(",")})`).run(...reversal.map(c=>c==="id"?1:fill[c]??"x"));
 assert.equal((await book(owner))["Inventory Purchase"],undefined,"A reversed payment leaves the book by itself");
 sql.exec("DELETE FROM accounting_journal_reversals");
 const all=await load("/modules/accounting",owner);assert.equal(all.byUnit.reduce((n,u)=>n+u.expense,0),all.totals.expense,"Office totals add up to the whole");
 assert.match((await post("/modules/expense",owner,{intent:"entry.void",id:rows[0].id,reason:"x"})).error,/Invalid entry/,"Source records are corrected at their source");
 assert.equal(sql.prepare("SELECT count(*) n FROM accounting_entries WHERE reference_type NOT IN ('manual','opening','isp_payment','pos_receipt')").get().n,0,"Nothing is copied");
}
console.log("accounting entries: ok");
