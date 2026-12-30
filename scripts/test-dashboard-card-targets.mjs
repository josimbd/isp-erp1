import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { DatabaseSync } from "node:sqlite";

const source = readFileSync("app/routes/_index.tsx", "utf8");
const directory = readFileSync("app/routes/customers._index.tsx", "utf8");
const iconSource = readFileSync("app/components/DashboardMetricIcon.tsx", "utf8");
const definitions = source.slice(source.indexOf("  const cards=["), source.indexOf("  const visibleFinanceCards="));
const cards = new Map([...definitions.matchAll(/^    \["([^"]+)",(.+)\]/gm)].map(([,label,row])=>[label,row]));
const symbols = new Set([...iconSource.matchAll(/^  "([^"]+)":/gm)].map(match=>match[1]));
for (const label of ["Online Devices","Offline Clients","Unknown / Stale Clients"]) cards.delete(label);
assert.equal(cards.size,40);
for (const label of cards.keys()) assert.ok(symbols.has(label),label);
for (const [label,target] of Object.entries({
  "New Client":"/customers?registered=", "Left Clients":"/customers/left?scope=current",
  "Running Clients":"billing_status=active", "Enabled POP Clients":"pop_linked=1&internet_state=on",
  "Disabled POP Clients":"pop_linked=1&internet_state=off", "Total POP Clients":"pop_linked=1",
  "Paid Clients":'invoiceList+"paid"', "Partially Paid":'invoiceList+"partial"',
  "Billing Clients":'invoiceList+"billed"', "Unpaid Clients":'invoiceList+"unpaid"',
  "Discount":"discounted=1","Service Sales Invoice":"sales=service","Product Sales Invoice":"sales=product",
  "Bandwidth Provider Bill":"tab=bills","Bandwidth POP Bill":"tab=invoices"
})) assert.ok(cards.get(label)?.includes(target),label);
for (const key of ["registered","pop_linked","expiring"]) {
  assert.ok(directory.includes('clean("'+key+'")'));
  assert.ok(directory.includes('name="'+key+'"'));
}
for(const name of ["SMS Balance","Collected Bill","Total Due"])assert.ok(source.includes('!hasFinance("'+name+'")'));
assert.ok(source.includes('!hasSummary("Running Clients")'));
const db = new DatabaseSync(":memory:");
db.exec(`
CREATE TABLE customers(id INTEGER, billing_status TEXT, status TEXT, client_type TEXT, archived_at TEXT, branch INTEGER, created_at TEXT);
CREATE TABLE invoices(id INTEGER, customer_id INTEGER, amount REAL, status TEXT, archived_at TEXT, billing_period TEXT, issue_date TEXT);
CREATE TABLE payments(invoice_id INTEGER,customer_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT);
INSERT INTO customers VALUES
 (1,'active','active','home',NULL,1,'2026-11-30 18:01'),(2,'due','active','home',NULL,1,NULL),
 (3,'active','active','home',NULL,1,NULL),(4,'left','active','home',NULL,1,NULL),
 (5,'active','active','home',NULL,2,NULL),(6,'active','active','free',NULL,1,NULL),
 (7,'active','active','home','archived',1,NULL),(8,'active','active','home',NULL,1,NULL);
INSERT INTO invoices SELECT id,id,100,'unpaid',NULL,'2026-12',NULL FROM customers;
UPDATE invoices SET status='paid' WHERE id=1;
UPDATE invoices SET status='partial' WHERE id=2;
UPDATE invoices SET billing_period='2026-11' WHERE id=8;
INSERT INTO invoices VALUES(9,3,100,'paid',NULL,'2026-11',NULL),(10,8,100,'cancelled',NULL,'2026-12',NULL);
INSERT INTO payments VALUES(2,2,20,5,'completed'),(3,3,100,0,'pending'),(3,5,100,0,'completed');
`);
const monthly = source.match(/WITH monthly_clients AS \([\s\S]+?FROM monthly_clients/)[0].replace('$'+'{billingScope}','c.branch=?');
const counts = () => ({...db.prepare(monthly).get("2026-12",1)});
assert.deepEqual(counts(), {billingClients:3,paidClients:1,partialClients:1,unpaidClients:1});
db.exec("INSERT INTO payments VALUES(2,2,75,0,'completed')");
assert.deepEqual(counts(), {billingClients:3,paidClients:2,partialClients:0,unpaidClients:1});
const condition=source.match(/const directoryRows="([^"]+)"/)[1];
const sql=source.match(/SELECT COUNT\(\*\) AS total,\s+COUNT\(CASE WHEN lower\(trim\(coalesce\(c.billing_status[\s\S]*?\$\{customerScope\}/)[0]
 .replace('$'+'{directoryRows}',condition).replace('$'+'{customerScope}','c.branch=?');
assert.deepEqual({...db.prepare(sql).get('2026-12',1)},{total:5,active:4,inactive:0,registered:1});
// Exercise the current-left count and list against the actual filter and history join.
// History defaults to all records; the dashboard link counts each currently-left customer once.
const leftSource=readFileSync("app/routes/customers-left.tsx","utf8");
const queryFunction=leftSource.slice(leftSource.indexOf("function queryFor("),leftSource.indexOf("function filtersFrom("));
const queryFor=new Function(ts.transpileModule(queryFunction+"\nreturn queryFor;",{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText)();
const current=queryFor({scope:"current"}),history=queryFor({scope:""});
assert.ok(leftSource.includes('filters.scope==="current"?await unrestrictedDashboardScope(db,session):await leftGlobalAccess(db,session)'));
assert.ok(leftSource.includes('Object.entries({scope:d.filters.scope')&&leftSource.includes('name="scope" value="current"'));
db.exec(`CREATE TABLE customer_left_history(id INTEGER PRIMARY KEY,customer_id INTEGER);
INSERT INTO customers VALUES(9,'active','left','home',NULL,1,NULL),(10,'active','left','home',NULL,2,NULL),
 (11,'left','left','home','archived',1,NULL),(12,'active','active','home',NULL,1,NULL);
INSERT INTO customer_left_history VALUES(1,4),(2,4),(3,9),(4,12),(5,10),(6,11);`);
const join=leftSource.match(/LEFT JOIN customer_left_history h ON h.customer_id=c.id (\$\{filters.scope[\s\S]*?\}) LEFT JOIN packages/)[1];
const renderJoin=new Function("filters","return `"+join+"`;");
const scopeFilter="c.branch=1";
const list=f=>db.prepare("SELECT c.id FROM customers c LEFT JOIN customer_left_history h ON h.customer_id=c.id "+renderJoin({scope:f===current?"current":""})+" "+f.where+" AND "+scopeFilter+" AND (h.id IS NOT NULL OR NOT ("+condition+")) ORDER BY c.id").all().map(r=>r.id);
const countSql=source.match(/SELECT CASE WHEN \$\{directoryRows\} THEN lower\(trim\(c.status\)\) ELSE 'left' END AS status,[\s\S]*?GROUP BY 1/)[0].replace("${directoryRows}",condition).replace("${customerScope}",scopeFilter);
assert.equal(db.prepare(countSql).all().find(r=>r.status==="left").total,2);
assert.deepEqual(list(current),[4,9]);
assert.deepEqual(list(history),[4,4,9,12]);
db.close();
console.log("PASS: 40 primary icons, card targets, duplicate guards, monthly invoice states, branch scope and Dhaka registration boundary.");
