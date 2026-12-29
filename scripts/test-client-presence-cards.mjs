// Run: node scripts/test-client-presence-cards.mjs
// Ensure Dashboard and Customer List cards use verified PPPoE state, never
// treat requested Internet ON/OFF or a stale Router Agent as client liveness.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const helper = readFileSync(new URL("../app/lib/customer-presence-summary.ts", import.meta.url), "utf8");
const tick = String.fromCharCode(96);
const marker = "const row = await db.prepare(" + tick;
const start = helper.indexOf(marker);
assert.ok(start >= 0, "central shared live presence aggregate must exist");
const close = helper.indexOf(tick + ").bind", start + marker.length);
assert.ok(close > start, "aggregate SQL must close");
const sql = helper.slice(start + marker.length, close).replace("${scope}","1=1");
assert.match(sql, /customer_connection_state cs/);
assert.match(sql, /datetime\(cs\.last_checked_at\)>=datetime\('now','-5 minutes'\)/);
assert.match(sql, /datetime\(cs\.last_checked_at\)<=datetime\('now','\+1 minute'\)/);
assert.match(sql, /c\.archived_at IS NULL/);
assert.match(helper, /unknown: total - online - offline/);
assert.match(helper, /available: false/);

const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE customers(id INTEGER PRIMARY KEY, archived_at TEXT)");
db.exec("CREATE TABLE customer_connection_state(customer_id INTEGER PRIMARY KEY, connection_status TEXT, last_checked_at TEXT)");
const customer = db.prepare("INSERT INTO customers(id,archived_at) VALUES (?,?)");
const state = db.prepare("INSERT INTO customer_connection_state(customer_id,connection_status,last_checked_at) VALUES(?,?,datetime('now',?))");
for (let id = 1; id <= 9; id++) customer.run(id, id === 5 ? "2026-11-14" : null);
state.run(1, "online", "-25 seconds");
state.run(2, "offline", "-45 seconds");
state.run(3, "offline", "-11 minutes");
state.run(5, "online", "-20 seconds"); // archived; never count
state.run(6, "online", "+10 minutes"); // clock skew; never count
state.run(7, "unknown", "-30 seconds");
state.run(8, "online", "-12 minutes");
state.run(9, "online", "-4 minutes");
const counts = db.prepare(sql).get();
assert.equal(counts.total, 8);
assert.equal(counts.online, 2);
assert.equal(counts.offline, 1);
assert.equal(counts.total - counts.online - counts.offline, 5);
db.exec("ALTER TABLE customers ADD COLUMN status TEXT; ALTER TABLE customers ADD COLUMN billing_status TEXT; UPDATE customers SET status='left' WHERE id=1; UPDATE customers SET billing_status='Left' WHERE id=2");
const rosterPredicate="lower(trim(COALESCE(c.status,'')))<>'left' AND lower(trim(COALESCE(c.billing_status,'')))<>'left'";
assert.ok(helper.includes(rosterPredicate),'ordinary roster presence uses both Left classifications');
const rosterCounts=db.prepare(sql.replace('AND 1=1','AND 1=1 AND '+rosterPredicate)).get();
assert.equal(rosterCounts.total,6);assert.equal(rosterCounts.online,1);assert.equal(rosterCounts.offline,0);
// Exercise the dedicated presence predicate with the same fresh/stale SQL.
const statusSource=readFileSync(new URL("../app/lib/billing-status.ts", import.meta.url),"utf8");
const dedicatedPredicate=statusSource.match(/export const INACTIVE_PENDING_CLIENT_BILLING_SQL = "([^"]+)";/)?.[1];
assert.ok(dedicatedPredicate, "dedicated presence uses the shared Billing Status predicate");
assert.match(helper,/inactivePendingOnly \? " AND "\s*\+INACTIVE_PENDING_CLIENT_BILLING_SQL/);
db.exec("UPDATE customers SET billing_status=' Pending ' WHERE id IN (1,3,5); UPDATE customers SET billing_status=' InAcTiVe ' WHERE id IN (4,9); UPDATE customers SET billing_status='active' WHERE id=7");
const dedicated=db.prepare(sql.replace('AND 1=1','AND 1=1 AND '+rosterPredicate+' AND '+dedicatedPredicate)).get();
assert.equal(dedicated.total,3,"include only Pending/Inactive, never archived or Left");
assert.equal(dedicated.online,1,"only a fresh verified Inactive session is online in this fixture");
assert.equal(dedicated.offline,0,"stale Pending is unknown, not offline");
assert.equal(dedicated.total-dedicated.online-dedicated.offline,2);
db.close();

const dashboard = readFileSync(new URL("../app/routes/_index.tsx", import.meta.url), "utf8");
const directory = readFileSync(new URL("../app/routes/customers._index.tsx", import.meta.url), "utf8");
const customerQueries = readFileSync(new URL("../app/lib/db.ts", import.meta.url), "utf8");
assert.match(dashboard, /getCustomerPresenceCounts\(db,\s*scopedSession,\s*true\)/, "dashboard presence must match the ordinary roster exclusions and preserve scoped session");
assert.match(directory, /getCustomerPresenceCounts\(db,\s*session,\s*true,\s*inactivePendingOnly\)/,
  "directory must preserve staff scope, Left exclusion and dedicated-list counts");
const dedicatedRoute=readFileSync(new URL("../app/routes/customers.inactive-pending.tsx",import.meta.url),"utf8");
assert.match(dedicatedRoute,/return loadCustomerDirectory\(args,\s*"pending-inactive"\)/);
assert.match(directory,/return loadCustomerDirectory\(args,\s*view\s*===\s*"pending-inactive"\)/);
assert.doesNotMatch(directory,/export\s+(?:async\s+)?function\s+loadCustomerDirectory\b/);
for (const page of [dashboard, directory]) {
  for (const label of ["Online Clients", "Offline Clients", "Unknown / Stale Clients"]) {
    assert.ok(page.includes(label), "missing client presence card: " + label);
  }
  for (const filter of ["online", "offline", "unknown"]) {
    assert.ok(page.includes("connection_status=" + filter), "missing clickable filter " + filter);
  }
}
assert.match(dashboard, /presence:readCustomers\?presence:/, "dashboard must not leak unauthorized customer totals");
// A hidden card is not a security boundary: loader JSON must redact every
// cross-module aggregate, including new stats added to the central helper.
const scopedStart = dashboard.indexOf("  const scopedStats={");
const scopedEnd = dashboard.indexOf("\n  };", scopedStart);
assert.ok(scopedStart >= 0 && scopedEnd > scopedStart, "Must preserve explicit scoped stats object");
const scopedBlock = dashboard.slice(scopedStart, scopedEnd);
assert.ok(scopedBlock, "Dashboard must have explicit scoped stat serializer");
assert.ok(!scopedBlock.includes("...stats") && !scopedBlock.includes("...(stats"), "Spreading global stats would expose hidden totals");
for (const [field,allowed] of [
  ["customers","readCustomers"],["activeCustomers","readCustomers"],
  ["invoices","readBilling"],["unpaidInvoices","readBilling"],["payments","readBilling"],
  ["openTickets","readSupport"],["devices","readNetwork"],["onlineDevices","readNetwork"],
  ["staff","readPayroll"]
]) {
  assert.ok(scopedBlock.includes(field+":"+allowed+"?stats?."+field+"??null:0"), "Missing RBAC-redaction or unknown-value handling for "+field);
}

const dashboardApi = readFileSync(new URL("../app/routes/api.dashboard.tsx", import.meta.url), "utf8");
assert.match(dashboardApi, /getStaffSession\(env,\s*request,\s*false,\s*\{\s*throwOnError:\s*true\s*\}\)/, "dashboard API must independently authenticate without touching the session and preserve dependency errors");
assert.match(dashboardApi, /hasPermission\(session, "dashboard.view"\)/, "dashboard API must enforce RBAC");
for (const key of ["customers", "activeCustomers", "invoices", "unpaidInvoices", "payments", "openTickets", "devices", "onlineDevices", "staff"]) {
  assert.match(dashboardApi, new RegExp(key + ": canRead\\("), "dashboard API must redact " + key);
}
assert.match(dashboardApi, /"Cache-Control": "no-store"/, "dashboard API must not be cached");

// Semantic colors must never depend on position, especially after permissions
// change the visible card grid. Stale telemetry must not be called offline.
for (const [label,tone] of [["Online Clients","green"],["Offline Clients","red"],["Unknown / Stale Clients","slate"],["Inactive Clients","red"],["Overdue Clients","amber"]]) {
  assert.ok(dashboard.includes('"' + label + '":"' + tone + '"'), "incorrect card tone for " + label);
}
assert.ok(dashboard.includes('data-tone={cardTones[String(label)]||"blue"}'));
assert.ok(dashboard.includes("telemetryRouters.filter(routerFresh).length") && !dashboard.includes("dashboardRouterOffline"), "The compact router count only treats fresh telemetry as online");
// The dashboard now renders all authorized cards rather than a fixed primary subset.
assert.match(dashboard, /const visibleCards=/);
assert.match(dashboard, /\.\.\.visibleCards,/);
assert.match(dashboard, /primaryCards\.filter\(/);
assert.ok(dashboard.includes("Customize Cards") && dashboard.includes("Show All"));
assert.ok(!dashboard.includes("visibleFinanceCards.slice(0,8)"), "do not cap authorized finance cards");
assert.match(directory, /stats\.presence\.available\?stats\.presence\.online/);
assert.match(directory, /stats\.presence\.available\?stats\.presence\.offline/);
assert.match(directory, /stats\.presence\.available\?stats\.presence\.unknown/);
const matched = customerQueries.match(/datetime\(ccs\.last_checked_at\)<=datetime\('now','\+1 minute'\)/g) || [];
assert.equal(matched.length, 2, "Client List filters and status must match card freshness");
console.log("PASS client Online / Offline / Unknown cards: fresh observations only, archive exclusion, RBAC, filters");

