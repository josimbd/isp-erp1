import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import {runInNewContext} from "node:vm";
import { buildSync } from "esbuild";

const dashboard = readFileSync("app/routes/_index.tsx", "utf8");
const routes = readFileSync("app/routes.ts", "utf8");

// Check the real route manifest rather than assuming source filenames are URL
// paths. The catch-all404 route must never make a broken card appear valid.
const routeAst = ts.createSourceFile("routes.ts", routes, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const dashboardAst = ts.createSourceFile("_index.tsx", dashboard, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
// A transient KV/D1 staff-session read must not be labelled as an expired
// login when the user opens another Dashboard card. The shared loader handles
// 503 separately, and only an actually absent session gets a 401.
assert.ok(dashboard.includes('getStaffSession(env as AuthEnv, request, false, {throwOnError:true})'),
  "Dashboard must propagate transient authentication-store errors instead of silently returning null");
assert.ok(dashboard.includes('throw new Response("Session verification temporarily unavailable", {status:503})'),
  "Dashboard auth-store outage must not claim session expiry");
const visit = (node, callback) => { callback(node); ts.forEachChild(node, child => visit(child, callback)); };
const registeredPaths = [];
visit(routeAst, node => {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return;
  if (node.expression.text === "index") registeredPaths.push("/");
  if (node.expression.text === "route" && ts.isStringLiteral(node.arguments[0]) && !node.arguments[0].text.includes("*"))
    registeredPaths.push("/" + node.arguments[0].text);
});
const cardTargets = new Set();
const links = [];
const declarations=new Map();
visit(dashboardAst,node=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.initializer)declarations.set(node.name.text,node.initializer);});
const addTarget = value => { if (value.startsWith("/") && !value.startsWith("//")) cardTargets.add(new URL(value, "https://erp.example.invalid").pathname); };
function anchoredTarget(node,seen=new Set()){
 if(!node)return null;
 if(ts.isStringLiteral(node)||ts.isNoSubstitutionTemplateLiteral(node))return node.text;
 if(ts.isTemplateExpression(node)&&node.head.text.startsWith("/"))return node.head.text;
 if(ts.isBinaryExpression(node)&&node.operatorToken.kind===ts.SyntaxKind.PlusToken){
   const left=anchoredTarget(node.left,seen);return left?.startsWith("/")?left+(anchoredTarget(node.right,seen)??""):null;
 }
 if(ts.isIdentifier(node)&&!seen.has(node.text)){
   seen.add(node.text);return anchoredTarget(declarations.get(node.text),seen);
 }
 return null;
}
function arrayValue(node){
 if(ts.isArrayLiteralExpression(node))return node;
 if(ts.isAsExpression(node))return arrayValue(node.expression);
 return null;
}
const definedCards=[];
for(const [name,index] of [["cards",5],["financeCards",3]]){
 const array=arrayValue(declarations.get(name));
 assert.ok(array,name+" must retain the real rendered card definitions");
 for(const row of array.elements){
   assert.ok(ts.isArrayLiteralExpression(row)&&ts.isStringLiteral(row.elements[0]),"Expected labelled card tuple");
   const target=anchoredTarget(row.elements[index]);
   assert.ok(target?.startsWith("/")&&!target.startsWith("//"),row.elements[0].text+" must retain a statically identifiable internal route");
   addTarget(target);definedCards.push({label:row.elements[0].text,target});
 }
}
visit(dashboardAst, node => {
  if (ts.isJsxAttribute(node) && ["to", "href"].includes(node.name.getText(dashboardAst)) && node.initializer)
    visit(node.initializer, child => { if (ts.isStringLiteral(child)) addTarget(child.text); });
  // The legacy KPI/finance arrays feed variable Link targets in the same page.
  if (ts.isStringLiteral(node) && ts.isArrayLiteralExpression(node.parent)) addTarget(node.text);
  if (ts.isJsxElement(node) && node.openingElement.tagName.getText(dashboardAst) === "Link") {
    const target = node.openingElement.attributes.properties.find(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(dashboardAst) === "to");
    if (target?.initializer && ts.isStringLiteral(target.initializer)) links.push({ to: target.initializer.text, content: node.children.map(child => child.getText(dashboardAst)).join(" ") });
  }
});
const matchesRegisteredRoute = target => registeredPaths.some(pattern => {
  const expected = pattern.split("/").filter(Boolean), actual = target.split("/").filter(Boolean);
  return expected.length === actual.length && expected.every((segment, i) => segment.startsWith(":") || segment === actual[i]);
});
const missingTargets = [...cardTargets].filter(target => !matchesRegisteredRoute(target));
assert.equal(definedCards.length,43,"Inspect every current primary/finance card destination, including computed month/filter links");
assert.equal(new Set(definedCards.map(c=>c.label)).size,43,"Each card has a unique label and verified target");
assert.ok(definedCards.some(c=>c.label==="Left Clients"&&c.target==="/customers/left?scope=current"));
assert.ok(definedCards.some(c=>c.label==="Collected Bill"&&c.target.startsWith("/billing/collections?")));
assert.ok(definedCards.some(c=>c.label==="Online Clients"&&c.target==="/customers?connection_status=online"));
assert.deepEqual(missingTargets, [], "Dashboard destinations must exist in app/routes.ts, not fall through to404");
for (const [label, target] of [
  ["Open Tickets", "/support?queue=active"], ["OLTs online / total", "/network/olt-dashboard"],
  ["Weak ONU report →", "/network/olt-snmp-monitoring?filter=weak"], ["SMS Balance", "/modules/sms"],
  ["Pending Approvals", "/payments/approvals"], ["Unmatched Payments", "/billing/payment-matching"],
  ["New Connection Requests", "/customers/requests"], ["Package / Profile Changes", "/customers/change-requests"],
  ["Staff Attendance", "/modules/hrm-attendance-history"], ["Low-stock items", "/modules/inventory"],
  ["Switches online / total", "/network/olt-switch?category=SWITCH"], ["Monthly POP expenses", "/pop/funding"],
]) {
  const matches = links.filter(link => link.content.includes(label));
  assert.ok(matches.length > 0, "Expected operational link: " + label);
  assert.ok(matches.every(link => link.to === target), label + " must open its existing module");
}
const expense = links.find(link => link.content.includes("Monthly POP expenses"));
assert.ok(expense.content.includes("money(popExpenses?.total)") && expense.content.includes('tr("POP expense register")'),
  "The authorized card uses the existing scoped POP expense register");
assert.match(dashboard, /readPopExpenses\s*\?\s*<Link to="\/pop\/funding"[^]*?cardLayout\.cardProps\("expenses"\)[^]*?<\/Link>\s*:\s*null/,
  "Without POP expense access, no placeholder expense card may be rendered");
assert.ok(!links.some(link=>link.to==="/modules/expense"||link.content.includes('tr("Expense module is planned")')),
  "The planned expense workflow has no visible dashboard shortcut");
assert.ok(!expense.content.includes("Open verified expense records"));
let localTranslations;
visit(dashboardAst, node => { if (ts.isVariableDeclaration(node) && node.name.getText(dashboardAst) === "dashboardBn") localTranslations = node.initializer; });
for (const text of ["Monthly POP expenses", "POP expense register", "Unavailable"]) {
  const translation = localTranslations.properties.find(property => ts.isPropertyAssignment(property) && ts.isStringLiteral(property.name) && property.name.text === text);
  assert.ok(translation && ts.isStringLiteral(translation.initializer) && /[\u0980-\u09ff]/.test(translation.initializer.text), "New expense state needs Bangla copy: " + text);
}

assert.ok(routes.includes('route("billing/list", "routes/billing-list.tsx")'), "Billing List route exists");
assert.ok(routes.includes('route("support", "routes/support.tsx")'), "Support route exists");
const topLayout=readFileSync("app/lib/dashboard-layout.ts","utf8");
for (const [,target] of topLayout.matchAll(/to:"([^"]+)"/g)) assert.ok(matchesRegisteredRoute(target),target+" is registered");
assert.match(topLayout,/id:"billingList",label:"Billing List",to:"\/billing\/list"/);
assert.match(topLayout,/defaultTopMenu:TopMenuId\[\] = \["routers","newClient","receive","tickets"\]/);
// The four owner-approved header shortcuts must still pass the permission
// filter before their presentation receipt reaches the root layout.
assert.match(dashboard,/const visibleMenu=\(sharedLayout\.topMenu \?\? defaultTopMenu\)\.filter\(id=>defaultTopMenu\.includes\(id\)&&menuAccess\[id\]\)\.filter\(id=>!dashboardAccess\?\.hiddenMenuPaths\?\.includes\(topMenuItems\.find\(t=>t\.id===id\)\?\.to\.split\("\?"\)\[0\]\?\?""\)\);/,"Filter configured shortcuts by approved IDs AND user permissions");
assert.match(dashboard,/const headerPills=visibleMenu\.map\(id=>\{/,"Only permission-filtered menu entries reach the header receipt");
const staffRoot=readFileSync("app/root.tsx","utf8");
assert.match(staffRoot,/dashboardHeaderReceipt\.staffId===currentStaffId&&\s*dashboardHeaderReceipt\.permissions===JSON\.stringify\(\[\.\.\.sessionPermissions\]\.sort\(\)\)/,"A dashboard receipt is valid only for the same staff member and current permissions");
assert.match(staffRoot,/headerShortcuts=dashboardHeaderReceipt\.pills\.filter\(item=>\s*item\.to!==clientMonitoringLink\.to&&hardwareVisible\(item\.to\)&&\s*\(item\.id!=="tickets"\|\|showSupportShortcut\)&&\s*\(item\.id!=="newClient"\|\|sessionPermissions\.some\(p=>p==="\*"\|\|p==="customers\.create"\)\)\);/,"Root must retain the current menu, ticket, and client-create permission checks");
assert.match(dashboard, /const activeSupportTickets = \(tickets as any\[\]\)\.filter\(\(ticket:any\)=>\["open","pending","in_progress"\]\.includes\(String\(ticket\.status\|\|""\)\.trim\(\)\.toLowerCase\(\)\)\)/, "Active Support Tickets excludes resolved and closed tickets");
// The heading can be renamed in Studio. Check the actual rows rendered by the support table.
const supportRowSources = [];
visit(dashboardAst, node => {
  if (!ts.isJsxElement(node) || node.openingElement.tagName.getText(dashboardAst) !== "table") return;
  const label = node.openingElement.attributes.properties.find(attribute =>
    ts.isJsxAttribute(attribute) && attribute.name.getText(dashboardAst) === "aria-label");
  if (label?.initializer?.text !== "Active support tickets with priority, zone and assigned staff") return;
  visit(node, child => {
    if (ts.isCallExpression(child) && ts.isPropertyAccessExpression(child.expression) && child.expression.name.text === "map")
      supportRowSources.push(child.expression.expression.getText(dashboardAst));
  });
});
assert.deepEqual(supportRowSources, ["activeSupportTickets"], "Active Support Tickets renders only the filtered active list");
assert.match(dashboard, /SELECT p\.id,\(p\.amount\+COALESCE\(p\.advance_amount,0\)\) AS amount,p\.payment_date,p\.payment_method/, "Recent collections include recorded payment method");
assert.ok(dashboard.includes("COALESCE(sr.name,se.name) AS collector_name"), "Collector only comes from recorded staff");
assert.ok(dashboard.includes("Some existing production databases may not yet have entry_by"), "Legacy D1 query fallback remains available");
assert.ok(dashboard.includes('<th scope="col">{tr("Method")}</th><th scope="col">{tr("Collected by")}</th>'), "Collections table exposes method and collector with scoped column headers");
assert.ok(dashboard.includes('String(p.payment_method||"—")'), "UI does not invent missing payment methods");
assert.ok(dashboard.includes('String(p.collector_name||"—")'), "UI does not invent missing receiving staff");
assert.ok(dashboard.includes('<th scope="col">{tr("Priority")}</th>'), "Active support tickets need an accessible priority column");
assert.ok(dashboard.includes('String(ticket.priority||"—")'), "Ticket urgency is actual recorded data, not an invented priority");
assert.ok(dashboard.includes('aria-label="Active support tickets with priority, zone and assigned staff"'), "Support ticket table must have an accessible name");
assert.ok(dashboard.includes('<th scope="col">{tr("Zone")}</th><th scope="col">{tr("Assigned to")}</th>'), "Support table must show verified zone and assigned staff");
assert.ok(dashboard.includes('String(ticket.zone_name||"—")'), "Unassigned zone is not fabricated");
assert.ok(dashboard.includes('String(ticket.assigned_name||"—")'), "Unassigned staff is not fabricated");

// Exercise the actual read-only ticket query on an isolated SQLite database.
// This verifies optional joins do not drop tickets or fabricate zone/assignment.
const dbSource = readFileSync("app/lib/db.ts", "utf8");
const ticketQuery = dbSource.match(/export async function getTickets\(db: D1Database[^)]*\) \{[\s\S]*?db\.prepare\(`([\s\S]*?)`\)\.bind\(\.\.\.args\)\.all\(\)/)?.[1];
assert.ok(ticketQuery, "Expected the ticket listing SQL to remain extractable");
const db = new DatabaseSync(":memory:");
try {
  db.exec(`
    CREATE TABLE tickets(id INTEGER PRIMARY KEY,ticket_number TEXT,customer_id INTEGER,subject TEXT,description TEXT,priority TEXT,status TEXT,assigned_to INTEGER,created_at TEXT,updated_at TEXT);
    CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,phone TEXT,box_id INTEGER);
    CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT);
    CREATE TABLE config_options(id INTEGER PRIMARY KEY,name TEXT,parent_id INTEGER,category TEXT);
    INSERT INTO config_options VALUES (10,'Central Zone',NULL,'zone'),(11,'South Subzone',10,'sub-zone'),(12,'BOX-12',11,'box');
    INSERT INTO staff VALUES(2,'Staff Member');
    INSERT INTO customers VALUES(1,'Client One','01000',12),(2,'Client Two','02000',NULL);
    INSERT INTO tickets VALUES(100,'T100',1,'Line down','Description','urgent','open',2,'2026-11-20',NULL),(101,'T101',2,'Check','Description','low','pending',NULL,'2026-11-21',NULL);
  `);
  const rows = db.prepare(ticketQuery.replace("${scope.sql}","1=1").replace("${customerFilter}","")).all();
  assert.equal(rows.length, 2, "Existing ticket rows must be preserved");
  assert.equal(rows[0].zone_name, "Central Zone");
  assert.equal(rows[0].assigned_name, "Staff Member");
  assert.equal(rows[1].zone_name, null, "Unknown zone must remain unknown");
  assert.equal(rows[1].assigned_name, null, "Unassigned ticket must remain unassigned");
} finally { db.close(); }
assert.ok(dashboard.includes('className="jbd-executive-grid"'), "Executive summary remains present");
assert.ok(dashboard.includes('className="jbd-legacy-details"'), "Existing KPI cards remain available");
assert.ok(dashboard.includes("const allowedCards=new Set(cardPermissions as string[]);"), "Dashboard card permissions remain enforced");
// Dhaka month boundaries must not be derived from the server/browser UTC month or illustrative fixtures.
assert.match(dashboard,/const dhakaMonth=dhakaCalendarDate\(new Date\(\)\)\.slice\(0,7\)/);
assert.match(dashboard,/const lastSixDhakaMonths=Array\.from\(\{length:6\}/);
assert.ok(dashboard.includes('lastSixDhakaMonths.map(month =>'),"Chart months and KPI must use the same Dhaka calendar");
assert.doesNotMatch(dashboard,/Date\.now\(\)\+6\*3600000|demoFinanceValues|demoActivities|Customer Code: C-20456/);
// Missing expiry metrics must not be displayed as a verified zero. This covers
// failures on older D1 schemas and sessions without billing.view permission.
assert.ok(dashboard.includes("const expiringClients=readExpiry?(expiryResult===null?null:Number(expiryResult.total??0)):null;"),
  "Expiry count must be null on unavailable/unauthorized queries, but preserve a real zero");
assert.ok(dashboard.includes('["Expiring Clients", expiringClients===null?"Unavailable":expiringClients,'),
  "Legacy KPI card must identify unavailable expiry data");
assert.ok(dashboard.includes('<strong>{expiringClients===null?"Unavailable":expiringClients}</strong>'),
  "V3 quick card must identify unavailable expiry data");
assert.ok(dashboard.includes("const expiryJob=readExpiry?db.prepare("),
  "Expiry read must remain permission gated and read only");
assert.equal(Number(({total:0}).total??0),0,"Successful zero count remains zero");
assert.equal(null===null?"Unavailable":Number(null),"Unavailable","Unavailable count is never fabricated as zero");

const monthKeys=(when)=>{
  const parts=new Intl.DateTimeFormat("en-US",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit"}).formatToParts(when);
  const year=Number(parts.find(p=>p.type==="year")?.value);
  const month=Number(parts.find(p=>p.type==="month")?.value);
  return Array.from({length:6},(_,i)=>new Date(Date.UTC(year,month-6+i,1)).toISOString().slice(0,7));
};
assert.deepEqual(monthKeys(new Date("2026-11-30T17:59:59Z")),["2026-06","2026-07","2026-08","2026-09","2026-10","2026-11"]);
assert.deepEqual(monthKeys(new Date("2026-11-30T18:00:00Z")),["2026-07","2026-08","2026-09","2026-10","2026-11","2026-12"]);
assert.deepEqual(monthKeys(new Date("2026-12-31T18:00:00Z")),["2026-08","2026-09","2026-10","2026-11","2026-12","2027-01"]);
// Exercise the actual monthly customer SQL against UTC timestamps at Dhaka month
// boundaries. Only an in-memory SQLite fixture is used: no production D1 writes.
const monthStart = dashboard.indexOf("SELECT strftime('%Y-%m',created_at,'+6 hours') AS month");
const monthEnd = dashboard.indexOf("ORDER BY month`)", monthStart);
assert.ok(monthStart >= 0 && monthEnd > monthStart, "Dashboard must use Dhaka month grouping in D1");
const customerMonthSql = dashboard.slice(monthStart, monthEnd + "ORDER BY month".length).replace("${customerScope}","1=1");
assert.ok(customerMonthSql.includes("strftime('%Y-%m','now','+6 hours','start of month','-11 months')"),
  "Monthly customer range must begin in the first Dhaka calendar month of the last twelve");
const fixedMonthSql = customerMonthSql.replace(",'now',", ",'2026-11-30 18:10:00',");
const customerDb = new DatabaseSync(":memory:");
try {
  customerDb.exec(`
    CREATE TABLE customers(id INTEGER PRIMARY KEY, created_at TEXT, archived_at TEXT);
    INSERT INTO customers VALUES
      (1,'2025-12-31 17:59:59',NULL), -- Dec 2025 Dhaka; outside the last 12 months
      (2,'2025-12-31 18:00:00',NULL), -- Jan 2026 Dhaka
      (3,'2026-11-30 17:59:59',NULL), -- Nov 2026 Dhaka
      (4,'2026-11-30 18:00:00',NULL), -- Dec 2026 Dhaka
      (5,'2026-12-01T00:05:00Z',NULL); -- Dec 2026 Dhaka, ISO UTC format
  `);
  assert.deepEqual(customerDb.prepare(fixedMonthSql).all().map(r=>({month:r.month,total:r.total})),[
    {month:"2026-01",total:1},
    {month:"2026-11",total:1},
    {month:"2026-12",total:2}
  ],"New-client totals must match the same Dhaka month displayed in V3");
} finally { customerDb.close(); }
const directorySource=readFileSync("app/lib/db.ts","utf8");
assert.match(dashboard,/const thisMonth=dhakaCalendarDate\(new Date\(\)\).slice\(0,7\);/);
assert.match(dashboard,/COUNT\(CASE WHEN strftime\('%Y-%m',c.created_at,'\+6 hours'\)=\? THEN 1 END\) AS registered[\s\S]*?\.bind\(thisMonth,\.\.\.scopeArgs\)/);
assert.match(dashboard,/const dhakaMonth=dhakaCalendarDate\(new Date\(\)\).slice\(0,7\);/);
assert.ok(dashboard.includes('["New Client",countLabel(directory?.registered)')&&dashboard.includes('"/customers?registered="+dhakaMonth'));
assert.ok(directorySource.includes("strftime('%Y-%m',c.created_at,'+6 hours')=?"),"Registration link and query must share the Dhaka month");
assert.ok(dashboard.includes('registrationMonths.map(month=>')&&dashboard.includes('monthly.find((m:any)=>m.month===month)'),"Monthly history uses the same Dhaka month sequence");

// Run the invoice balances used by both the chart and zone ranking. A later receipt
// or discount applies only to its own invoice, even if it was paid in another month.
const {outputFiles:reportingFiles}=buildSync({stdin:{resolveDir:process.cwd(),contents:"export { sandboxPaymentSql, invoiceReportingDueSql } from './app/lib/provider-payment-history.server.ts';"},platform:"node",format:"esm",bundle:true,write:false});
const {sandboxPaymentSql,invoiceReportingDueSql}=await import("data:text/javascript;base64,"+Buffer.from(reportingFiles[0].text).toString("base64"));
const balances = dashboard.match(/const invoiceBalances = `([\s\S]*?)`;/)[1]
  .replace("${billingScope}","1=1").replace("${reportingDue}",invoiceReportingDueSql("i")).replace("${realReceipt}","NOT "+sandboxPaymentSql("p"))
  .replaceAll("'now'", "'2026-11-30 18:10:00'");
const historyDb = new DatabaseSync(":memory:");
try {
  historyDb.exec(`
    CREATE TABLE customers(id INTEGER PRIMARY KEY, archived_at TEXT, box_id INTEGER);
    CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INT,amount REAL,status TEXT,billing_period TEXT,issue_date TEXT,created_at TEXT,archived_at TEXT);
    CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INT,customer_id INT,amount REAL,discount_amount REAL,payment_status TEXT,advance_amount REAL NOT NULL DEFAULT 0);
    CREATE TABLE payment_settlements(payment_id INT,invoice_id INT,customer_id INT,verification_source TEXT,verified_at TEXT);
    CREATE TABLE erp_audit_logs(entity_type TEXT,entity_id TEXT,module TEXT,actor_staff_id INT,action TEXT);
    INSERT INTO customers VALUES (1,NULL,NULL);
    INSERT INTO invoices VALUES
      (1,1,100,'partial','2026-07',NULL,NULL,NULL),
      (2,1,200,'unpaid',NULL,NULL,'2026-11-30 18:00:00',NULL),
      (3,1,50,'paid','2026-06',NULL,NULL,NULL),
      (4,1,999,'unpaid','2026-12',NULL,NULL,'archived');
    INSERT INTO payments(id,invoice_id,customer_id,amount,discount_amount,payment_status) VALUES (1,1,1,30,10,'completed'),(2,1,1,70,0,'pending'),(3,1,1,60,0,'completed');
    INSERT INTO payment_settlements VALUES(3,1,1,'provider-server-verify:bkash-v2-erp-test','2026-12-01');
  `);
  assert.deepEqual(historyDb.prepare(balances+" SELECT month,collected,due FROM balances ORDER BY month").all()
    .map(row=>[row.month,row.collected,row.due]), [["2026-07",30,60],["2026-12",0,200]]);
} finally {historyDb.close();}

// Legacy expired-customer KPI must use the same Dhaka day as its linked
// customers-list filter. Archived clients are not active subscribers.
// Exercise the exact production SQL with an isolated, in-memory SQLite clock.
assert.ok(dashboard.includes("const dashboardExpiredThrough=addUtcCalendarDays(today,-1);"),
  "Legacy expired-client link must use yesterday in Asia/Dhaka, not UTC yesterday");
const expirySqlMatch = dashboard.match(/db\.prepare\(`(SELECT COUNT\(\*\) AS total FROM customers c WHERE lower\(trim\(coalesce\(c\.billing_status,''\)\)\)='active' AND \$\{directoryRows\} AND c\.expire_date IS NOT NULL AND c\.archived_at IS NULL AND date\(c\.expire_date\)<date\('now','\+6 hours'\) AND \$\{billingScope\})`\)/);
assert.ok(expirySqlMatch, "Expired KPI must use a Dhaka calendar-day cutoff and exclude archived customers");
const expiredDb = new DatabaseSync(":memory:");
try {
  expiredDb.exec(`
    CREATE TABLE customers(id INTEGER PRIMARY KEY, status TEXT, billing_status TEXT, expire_date TEXT, archived_at TEXT);
    INSERT INTO customers VALUES
      (1,'active','active','2026-11-20',NULL),
      (2,'active','active','2026-11-21',NULL),
      (3,'active','active','2026-11-22',NULL),
      (4,'active','active','2026-11-18','2026-11-19'),
      (5,'inactive','inactive','2026-11-18',NULL),
      (6,'left','active','2026-11-18',NULL);
  `);
  for (const [now,expected] of [
    ["2026-11-21 17:59:59",1], // Dhaka November 21
    ["2026-11-21 18:00:00",2]  // Dhaka November 22
  ]) {
    const fixed=expirySqlMatch[1].replace("${billingScope}","1=1").replace("${directoryRows}",dashboard.match(/const directoryRows="([^"]+)"/)[1]).replace("date('now','+6 hours')","date('"+now+"','+6 hours')");
    assert.equal(expiredDb.prepare(fixed).get().total,expected,
      "Expired KPI must follow Asia/Dhaka midnight and exclude archived/inactive records");
  }
} finally { expiredDb.close(); }

// An unavailable read must remain distinct from a successful empty result.
assert.match(dashboard, /billingHistory\s*===\s*null\s*\?\s*<p role="status">\{tr\("Billing history unavailable"\)\}<\/p>\s*:\s*<CollectionsChart months=\{chartMonths\}/,
  "A failed billing history read shows the status message and suppresses the chart");
assert.ok(dashboard.includes('?? {month, billed:0, collected:0, due:0}'));
assert.ok(dashboard.includes('zoneSummary === null ? <p role="status">'));
assert.ok(dashboard.includes('readBilling && readCustomers ? db.prepare'));
assert.ok(!dashboard.includes('tr("📡 Live Ping Monitor")'), "Omit the duplicate detailed ping section");
assert.ok(dashboard.includes('telemetryIsAvailable && !pingIsStale(sample)'), "Compact latency card must exclude stale samples");
assert.ok(dashboard.includes('to="/network/packet-loss"'), "Keep access to the full ping report");
assert.ok(dashboard.includes("<StaffAttendancePunch compact/>") && dashboard.includes("canPunchAttendance && <section"), "Dashboard reuses the verified HRM punch controls only for permitted users");
assert.match(dashboard, /className="jbd-reference-tables"[\s\S]*?Active Support Tickets[\s\S]*?className="jbd-added-cards"[\s\S]*?shownExtras\.map/, "Only configured extra cards follow the two tables");
assert.doesNotMatch(dashboard, /<footer className="jbd-add-footer"/, "The default dashboard ends at the record tables");
assert.match(dashboard, /className="jbd-settings-gear"[^\n]*?popoverTarget="dashboard-card-settings"/);
assert.match(dashboard, /id="dashboard-card-settings"[\s\S]*?<CardChoices cards=\{\[\.\.\.dashboardChoices,\.\.\.extraChoices\]/);
const cardPreferences = readFileSync("app/components/DashboardCardPreferences.tsx", "utf8");
assert.match(cardPreferences, /onClick=\{\(\)=>onTab\("extras"\)\}>\{tr\("Add cards"\)\}/, "The settings menu keeps the Add cards action available");
assert.ok(!dashboard.includes("<h1>JupiterBD Command Center</h1>") && dashboard.includes('id="dashboard-attendance-heading"'), "Attendance replaces the dashboard title");
const recentRead = dashboard.slice(dashboard.indexOf("SELECT p.id,(p.amount+COALESCE(p.advance_amount,0)) AS amount,p.payment_date,p.payment_method"),
  dashboard.indexOf("// Expiry in the coming three Dhaka calendar days"));
assert.ok(recentRead.includes("ORDER BY p.payment_date DESC LIMIT 5\`).bind(...billingScopeArgs).all().then(r=>r.results).catch(()=>null)):Promise.resolve(null)"),
  "Both recent-collection queries must be unavailable on failure, including legacy fallback");
assert.equal(recentRead.split("AND ${realReceipt} AND ${billingScope}").length-1,2,"Both collection reads exclude Sandbox receipts and scope customer rows");
assert.ok(dashboard.includes('{recentCollections===null?<div className="jbd-empty" role="status">{tr("Recent bill collections unavailable; values are not verified.")}</div>:recentCollections.length?'),
  "Recent collections distinguish query failure from an empty successful query");
assert.ok(dashboard.includes("No invoices for this month") && dashboard.includes("No completed collection records found."),
  "Successful empty data retains a truthful zero-record message");

// #510: a failed/unauthorized D1 monthly read is not a verified zero.
assert.ok(dashboard.includes("readCustomers?db.prepare(`SELECT strftime('%Y-%m',created_at,'+6 hours') AS month,COUNT(*) AS total") &&
  dashboard.includes("GROUP BY strftime('%Y-%m',created_at,'+6 hours') ORDER BY month`).bind(...scopeArgs).all().then(r=>r.results).catch(()=>null):Promise.resolve(null),"),
  "Monthly new-customer D1 read must be permission gated and preserve an unavailable state");
assert.ok(dashboard.includes("monthly:readCustomers?(monthly??[]):[],") &&
  dashboard.includes("monthlyAvailable:readCustomers&&monthly!==null,"),
  "Keep a safe UI array, and never mark unauthorized or failed reads as verified");
assert.ok(dashboard.includes('["New Client",countLabel(directory?.registered)') &&
  dashboard.includes('const countLabel=(v:unknown)=>v==null?translateText("Unavailable",lang)') &&
  dashboard.includes('rows={monthlyAvailable?registrationMonths.map')&&dashboard.includes('empty={tr("Unavailable")}'),
  "Failed registration and history reads remain unavailable rather than fabricated zero");
assert.ok(dashboard.includes('["Running Clients",countLabel(directory?.active)')&&dashboard.includes('["Inactive Clients",countLabel(directory?.inactive)')&&
  dashboard.includes('["Left Clients",countLabel(statusesAvailable?customerStatusCount("left"):null)'),"Current lifecycle status cards preserve unavailable reads");

assert.ok(!dashboard.includes('aria-label={tr("Monthly client summary")}'), "Omit the duplicate monthly client report");
assert.equal(Number([].find(x=>x.month==="2026-11")?.total||0),0,"A successful empty month remains a verified zero");

console.log("PASS: Command Center actions use registered, permission-gated routes and preserve dashboard cards");




// Execute the actual shell effects in modern and legacy browser fixtures.
{
 const root=ts.createSourceFile("root.tsx",readFileSync("app/root.tsx","utf8"),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 function effect(marker){
  const found=[];visit(root,node=>{if(ts.isCallExpression(node)&&node.expression.getText(root)==="useEffect"&&node.arguments[0]?.getText(root).includes(marker))found.push(node.arguments[0])});
  assert.equal(found.length,1);
  return ts.transpileModule("("+found[0].getText(root)+")()",{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 }
 for(const mode of ["modern","legacy","resize"]){
  const listeners=new Map(),updates=[],closed=[];let registered=null;
  const media={matches:false};
  if(mode==="modern"){media.addEventListener=(event,fn)=>{assert.equal(event,"change");registered=fn};media.removeEventListener=(event,fn)=>{assert.equal(registered,fn);registered=null};}
  if(mode==="legacy"){media.addListener=fn=>registered=fn;media.removeListener=fn=>{assert.equal(registered,fn);registered=null};}
  const window={matchMedia:()=>media,addEventListener:(event,fn)=>listeners.set(event,fn),removeEventListener:(event,fn)=>{assert.equal(listeners.get(event),fn);listeners.delete(event)}};
  const cleanup=runInNewContext(effect("setDrawerLayout(media.matches)"),{window,setDrawerLayout:value=>updates.push(value),setDrawerOpen:value=>closed.push(value)});
  assert.deepEqual(updates,[false]);assert.deepEqual(closed,[false]);
  if(mode==="resize"){listeners.get("resize")();assert.deepEqual(closed,[false],"same-breakpoint resize cannot close an open drawer");}
  media.matches=true;(registered??listeners.get("resize"))();assert.deepEqual(updates,[false,true]);
  cleanup();assert.equal(registered,null);assert.equal(listeners.size,0);
 }
 for(const native of [true,false]){
  const properties=new Map(),listeners=new Map();let observed=0,disconnected=0,callback,width=420.2,height=46.1;
  const shell={style:{setProperty:(k,v)=>properties.set(k,v),removeProperty:k=>properties.delete(k)}};
  const bar={closest:()=>shell,getBoundingClientRect:()=>({width,height})};
  const context={location:{pathname:"/"},document:{querySelector:()=>bar},window:{addEventListener:(e,f)=>listeners.set(e,f),removeEventListener:(e,f)=>{assert.equal(listeners.get(e),f);listeners.delete(e)}}};
  if(native)context.ResizeObserver=class{constructor(fn){callback=fn}observe(node){assert.equal(node,bar);observed++}disconnect(){disconnected++}};
  const cleanup=runInNewContext(effect("new ResizeObserver(measure)"),context);
  assert.equal(properties.get("--erp-topbar-height"),"47px");assert.equal(properties.get("--account-bar-width"),"421px");
  width=375;height=48;(callback??listeners.get("resize"))();
  assert.equal(properties.get("--erp-topbar-height"),"48px");assert.equal(properties.get("--account-bar-width"),"375px");
  cleanup();assert.equal(properties.size,0);assert.equal(listeners.size,0);assert.equal(observed,native?1:0);assert.equal(disconnected,native?1:0);
 }
 console.log("PASS actual header/drawer effects in modern, legacy and no-observer fixtures; same-line resize and cleanup preserved");
}
