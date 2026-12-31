import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {DatabaseSync} from "node:sqlite";
import vm from "node:vm";
const db=new DatabaseSync(":memory:");
db.exec(`
 CREATE TABLE customers(id INTEGER PRIMARY KEY,name,client_code,username,mobile_number,phone,address,package_id,mikrotik_router_id,archived_at);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,name,speed_mbps,mikrotik_router_id);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,invoice_number,amount,status,issue_date,due_date,billing_period,customer_id,package_id,archived_at,created_at);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id,customer_id,payment_status,payment_date,payment_method,amount,advance_amount,discount_amount);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id,pop_id,is_active);
 CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
  ${process.getBuiltinModule('fs').readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
 CREATE TABLE customer_network_devices(customer_id,router_id,status);
 INSERT INTO customers(id,name,client_code,mikrotik_router_id) VALUES(1,'Visible','A',1),(2,'Other','B',2);
 INSERT INTO erp_mikrotik_routers VALUES(1,5,1,1),(2,5,2,1);
 INSERT INTO staff_branch_scopes VALUES(8,5,1);
 INSERT INTO invoices VALUES
 (11,'OLD-DUE',500,'overdue','2026-10-01','2026-10-10','2026-10',1,NULL,NULL,'2026-10-01'),
 (12,'NEW-PAID',500,'paid','2026-11-01','2026-11-10','2026-11',1,NULL,NULL,'2026-11-01'),
 (13,'CANCELLED',500,'cancelled',NULL,NULL,'2026-12',1,NULL,NULL,'2026-12-01'),
 (14,'ARCHIVED',500,'unpaid',NULL,NULL,'2026-12',1,NULL,'2026-12-02','2026-12-01'),
 (15,'OTHER',500,'unpaid',NULL,NULL,'2026-11',2,NULL,NULL,'2026-11-01'),
 (16,'PARTIAL',500,'partial',NULL,NULL,'2026-11',1,NULL,NULL,'2026-11-01');
 INSERT INTO payments VALUES(1,11,1,'pending','2026-10-02','cash',500,0,0);
`);
const query=readFileSync("app/lib/invoice-presentation.ts","utf8").match(/export const printableInvoiceQuery = `([^]*?)`;/)[1];
const scope=vm.runInNewContext(stripTypeScriptTypes(readFileSync("app/lib/customer-branch-scope.server.ts","utf8").replace("export const ","const "))+"\nSTAFF_CUSTOMER_SCOPE_SQL");
const queryCode=readFileSync("app/lib/invoice-presentation.ts","utf8").split("export async function printableInvoiceQueryFor")[1];
const printableInvoiceQueryFor=vm.runInNewContext(stripTypeScriptTypes("async function printableInvoiceQueryFor"+queryCode)+"\nprintableInvoiceQueryFor",{printableInvoiceQuery:query});
const source=readFileSync("app/routes/billing-invoices-print.tsx","utf8").split("export default")[0].replace(/^import .*;\s*$/gm,"").replace("export async function loader","async function loader");
let actor={role:"staff",staffId:8,billing:true,print:true};
const loader=vm.runInNewContext(stripTypeScriptTypes(source)+"\nloader",{Request,URL,Response,
 printableInvoiceQueryFor,STAFF_CUSTOMER_SCOPE_SQL:scope,invoiceBrandPermission:"billing.brand",
 getStaffSession:()=>actor,hasPermission:(staff,permission)=>permission==="billing.view"&&staff.billing,
 requirePrint:(_db,staff)=>{if(!staff.print)throw new Response("Forbidden",{status:403});},printedBrand:()=>({}),popBrands:async()=>({})});
const read=search=>loader({request:new Request("https://fixture.invalid/billing/invoices/print?"+search),
 context:{cloudflare:{env:{DB:{prepare(sql){return {first:()=>db.prepare(sql).get(),bind(...args){return {first:()=>db.prepare(sql).get(...args),all:()=>({results:db.prepare(sql).all(...args)})};}};}}}}}});
for(const [id,status] of [[11,"overdue"],[12,"paid"],[16,"partial"]]){
 const result=await(await read("invoice_id="+id+"&customer_id=1")).json();
 assert.equal(result.exactInvoice,true);assert.deepEqual(result.invoices.map(x=>[x.id,x.status]),[[id,status]]);
}
assert.equal(JSON.parse((await(await read("invoice_id=11&customer_id=1")).json()).invoices[0].payments_json).length,0);
for(const pair of ["11&customer_id=2","13&customer_id=1","14&customer_id=1","15&customer_id=2"])
 await assert.rejects(read("invoice_id="+pair),e=>e.status===404);
await assert.rejects(read("invoice_id=11"),e=>e.status===400);
actor.billing=false;await assert.rejects(read("invoice_id=11&customer_id=1"),e=>e.status===403);
actor.billing=true;actor.print=false;await assert.rejects(read("invoice_id=11&customer_id=1"),e=>e.status===403);
actor.print=true;
const bulk=await(await read("customer_ids=1")).json();
assert.equal(bulk.exactInvoice,undefined);
assert.ok(bulk.invoices.length>1);
const sheet=readFileSync("app/components/InvoiceSheet.tsx","utf8");
assert.match(sheet,/usePersistedStatus\?\(persisted\[invoice.status.toLowerCase\(\)\]\|\|invoice.status\):balanceStatus/);
assert.match(sheet,/paid:"Paid",partial:"Partially paid",unpaid:"Due",overdue:"Overdue"/);
console.log("PASS authorized exact original invoice, preserved stored statuses, wrong customer/POP/canceled/archived denied, no pending settlement, old bulk unchanged");
