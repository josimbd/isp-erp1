"""Fail-closed read-scope regression for Daily Collection, no production DB access."""
from pathlib import Path
import re
import sqlite3

route = Path("app/routes/daily-collection.tsx").read_text("utf8")
helper = Path("app/lib/customer-branch-scope.server.ts").read_text("utf8")
assert 'import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";' in route
assert "const staffCustomerScopeSql=STAFF_CUSTOMER_SCOPE_SQL;" in route
match = re.search(r"export const STAFF_CUSTOMER_SCOPE_SQL = \x60(EXISTS\(.*?\))\x60;", helper, re.S)
assert match, "expected a parameterized staff/customer scope predicate"
predicate = match.group(1)
assert "scoped_staff.staff_id=?" in predicate
assert "enterprise_staff_scopes scoped_staff" in predicate
assert "scoped_staff.pop_id IS NULL OR scoped_staff.pop_id=scoped_router.pop_id" in predicate
assert "scoped_router.is_active=1" in predicate
assert "scoped_c.archived_at IS NULL" in predicate
assert "customer_network_devices" in predicate
assert "conflicting_device.router_id<>scoped_router.id" in predicate

# All collection/invoice/payment reads must apply the same predicate before aggregation.
assert "const scopedWhere=[...where,...(adminScope?[]:[staffCustomerScopeSql])]" in route
assert "const scopedArgs=[...args,...scopeArgs]" in route
assert route.count("$" + "{clause}") == 3, "page rows, summary count and grouped channel/method totals"
assert "const dueStatement=" in route and '" AND "+staffCustomerScopeSql' in route
assert 'const invoices:unknown[]=[]' in route and 'view")==="transfer-invoices"' in Path("app/routes/api.payments.tsx").read_text("utf8")
assert "bind(initialCustomerId,...scopeArgs)" in route
assert "staffStatement.bind(...scopeArgs)" in route and "zonesStatement.bind(...scopeArgs)" in route
assert "const scopeArgs=adminScope?[]:[session.staffId]" in route

db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE customers(id INTEGER PRIMARY KEY, package_id INTEGER, mikrotik_router_id INTEGER, archived_at TEXT);
CREATE TABLE packages(id INTEGER PRIMARY KEY, mikrotik_router_id INTEGER);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY, branch_id INTEGER, pop_id INTEGER, is_active INTEGER);
CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
INSERT INTO packages VALUES(1,30),(2,10);
INSERT INTO erp_mikrotik_routers VALUES(10,1,100,1),(20,2,200,1),(30,1,101,1),(40,1,101,0);
INSERT INTO staff_branch_scopes VALUES(7,1,NULL),(8,1,100),(9,2,200);
INSERT INTO customers VALUES(1,NULL,10,NULL),(2,NULL,20,NULL),(3,1,NULL,NULL),
 (4,NULL,NULL,NULL),(5,NULL,10,'2026-01-01'),(6,NULL,40,NULL),(7,2,0,NULL),
 (8,NULL,NULL,NULL),(9,NULL,NULL,NULL),(10,NULL,10,NULL),(11,NULL,NULL,NULL),(12,NULL,10,NULL);
INSERT INTO customer_network_devices VALUES(8,10,'active'),(9,10,'active'),(9,20,'active'),
 (10,20,'active'),(11,40,'retired'),(12,20,'retired');
""")
db.executescript(Path("migrations/2026-12-02-direct-pop-scopes.sql").read_text())
sql = "SELECT c.id FROM customers c WHERE " + predicate + " ORDER BY c.id"
def visible(staff):
    return [row[0] for row in db.execute(sql,(staff,)).fetchall()]

assert visible(7) == [1,3,7,8,12], visible(7)
assert visible(8) == [1,7,8,12], visible(8)
assert visible(9) == [2], visible(9)
assert visible(10) == [], visible(10)
assert visible(0) == [], visible(0)
db.executescript("""
INSERT INTO staff_direct_pop_scopes(staff_id,pop_id) VALUES(11,300);
INSERT INTO erp_mikrotik_routers VALUES(50,NULL,300,1),(51,NULL,301,1),(52,2,300,1);
INSERT INTO customers VALUES(13,NULL,50,NULL),(14,NULL,51,NULL),(15,NULL,52,NULL);
""")
assert visible(11) == [13], visible(11)
assert visible(7) == [1,3,7,8,12], visible(7)
db.execute("DELETE FROM customers WHERE id IN (13,14,15)")
print("PASS: collection row/aggregate scope wiring and isolated Branch/POP, unmapped and archive predicates")

# Dashboard expiry KPI must use the SAME verified customer/Branch/POP mapping as
# Daily Collection; never serialize a company-wide count to branch-limited staff.
dashboard = Path("app/routes/_index.tsx").read_text("utf8")
assert 'import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";' in dashboard
assert 'const scopeAdmin=await unrestrictedDashboardScope(db,session);' in dashboard
assert 'const expiryAdmin=scopeAdmin;' in dashboard
assert 'const expiryScope=expiryAdmin?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL;' in dashboard
assert '${expiryScope}' in dashboard
assert '...(expiryAdmin?[]:[session?.staffId??0])' in dashboard
db.executescript("""
ALTER TABLE customers ADD COLUMN expire_date TEXT;
ALTER TABLE customers ADD COLUMN status TEXT;
ALTER TABLE customers ADD COLUMN protocol_type TEXT;
ALTER TABLE customers ADD COLUMN is_vip INTEGER DEFAULT 0;
UPDATE customers SET expire_date='2026-11-23',status='active',protocol_type='pppoe';
UPDATE customers SET is_vip=1 WHERE id=3;
UPDATE customers SET protocol_type='ipoe' WHERE id=7;
UPDATE customers SET expire_date='2026-11-26' WHERE id=12;
""")
expiry_sql = """SELECT c.id FROM customers c
 WHERE c.archived_at IS NULL AND lower(trim(coalesce(c.status,'')))='active'
 AND lower(trim(coalesce(c.protocol_type,'')))='pppoe' AND coalesce(c.is_vip,0)=0
 AND substr(coalesce(c.expire_date,''),1,10) BETWEEN ? AND ?
 AND """ + predicate + " ORDER BY c.id"
def expiry(staff):
    return [row[0] for row in db.execute(expiry_sql,("2026-11-22","2026-11-25",staff))]
assert expiry(7)==[1,8], expiry(7)
assert expiry(8)==[1,8], expiry(8)
assert expiry(9)==[2], expiry(9)
assert expiry(10)==[], expiry(10)
print("PASS: dashboard expiry read uses branch/POP scope and excludes VIP/unmapped/archived/other branches")


# Dashboard zone-summary must be Branch/POP scoped BEFORE aggregation, not
# filtered client-side after company-wide totals were serialized.
assert 'const scopeAdmin=await unrestrictedDashboardScope(db,session);' in dashboard
scope_guard=Path("src/core/cacheLayer.ts").read_text("utf8").split("export async function unrestrictedDashboardScope",1)[1].split("export async function dashboardCounters",1)[0]
assert '["admin","super_admin"].includes(actor.role)' in scope_guard
for scope_table in ("enterprise_staff_scopes","staff_branch_scopes","staff_direct_pop_scopes"):
    assert scope_table in scope_guard
assert "catch{return false}" in scope_guard
assert 'const customerScope=scopeAdmin?"1=1":STAFF_CUSTOMER_SCOPE_SQL;' in dashboard
assert 'const scopeArgs=scopeAdmin?[]:[session.staffId];' in dashboard
zone_marker = "readBilling && readCustomers ? db.prepare("
assert dashboard.count(zone_marker) == 1
balances = dashboard.split("const invoiceBalances = `", 1)[1].split("`;", 1)[0]
reporting = Path("app/lib/provider-payment-history.server.ts").read_text("utf8")
sandbox_template = reporting.split("export function sandboxPaymentSql",1)[1].split("return `",1)[1].split("`;",1)[0]
due_template = reporting.split("export function invoiceReportingDueSql",1)[1].split("return `",1)[1].split("`;",1)[0]
sandbox_for = lambda alias: sandbox_template.replace("${alias}",alias)
real_due = due_template.replace("${invoice}","i").replace('${sandboxPaymentSql("proof")}',sandbox_for("proof")).replace('${sandboxPaymentSql("real")}',sandbox_for("real"))
balances = balances.replace("${reportingDue}",real_due).replace("${realReceipt}","NOT "+sandbox_for("p"))

zone_call = dashboard.split(zone_marker, 1)[1]
zone_sql = zone_call.split(chr(96), 2)[1].replace("${invoiceBalances}", balances)
scope_placeholder = "${billingScope}"
assert zone_sql.count(scope_placeholder) == 1
assert "bind(...billingScopeArgs)" in zone_call.split(".all<", 1)[0]

db.executescript("""
ALTER TABLE customers ADD COLUMN box_id INTEGER;
CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT,billing_period TEXT,issue_date TEXT,created_at TEXT,archived_at TEXT);
CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT);
CREATE TABLE payment_settlements(payment_id INTEGER,invoice_id INTEGER,customer_id INTEGER,verification_source TEXT,verified_at TEXT);
CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT);
INSERT INTO invoices SELECT id,id,100,'partial',strftime('%Y-%m','now','+6 hours'),NULL,NULL,NULL FROM customers;
INSERT INTO payments SELECT id,id,customer_id,25,0,'completed' FROM invoices;
ALTER TABLE payments ADD COLUMN advance_amount REAL NOT NULL DEFAULT 0;
CREATE TABLE config_options(id INTEGER PRIMARY KEY,name TEXT,category TEXT,parent_id INTEGER);
INSERT INTO config_options VALUES
 (10,'North','zone',NULL),(11,'North sub','sub-zone',10),(12,'North box','box',11),
 (20,'South','zone',NULL),(21,'South sub','sub-zone',20),(22,'South box','box',21);
UPDATE customers SET box_id=12 WHERE id IN (1,3,5,6,7,8,12);
UPDATE customers SET box_id=22 WHERE id IN (2,9,10);
""")
staff_zone_sql = zone_sql.replace(scope_placeholder, predicate)
admin_zone_sql = zone_sql.replace(scope_placeholder, "1=1")
def zones(staff):
    return [(row[1], row[2], row[3]) for row in db.execute(staff_zone_sql, (staff,))]

assert zones(7) == [("North", 500, 125)], zones(7)
assert zones(8) == [("North", 400, 100)], zones(8)
assert zones(9) == [("South", 100, 25)], zones(9)
assert zones(10) == [], zones(10)
assert zones(0) == [], zones(0)
admin_zones = {row[1]: (row[2], row[3]) for row in db.execute(admin_zone_sql)}
assert admin_zones == {"North": (600,150), "South": (300,75), "Unassigned": (200,50)}, admin_zones
scoped_admin_sql = zone_sql.replace(scope_placeholder,"(NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=?) OR "+predicate+")")
assert [(row[1], row[2], row[3]) for row in db.execute(scoped_admin_sql,(7,7,7,7))] == zones(7)
assert {row[1]:(row[2],row[3]) for row in db.execute(scoped_admin_sql,(0,0,0,0))} == admin_zones
print("PASS: billed and collected zone totals respect Branch/POP scope and archive status")
