#!/usr/bin/env python3
"""Read-only source inventory and disposable SQLite query-plan comparison."""
import pathlib
import re
import sqlite3
import statistics
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
TARGETS = {"customers", "invoices", "payments", "system_logs", "sms_logs"}
INDEX = re.compile(r"CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)\s+ON\s+(\w+)\s*\([^;]+;", re.I)
indexes = {}
for path in [ROOT / "schema.sql", *sorted((ROOT / "migrations").rglob("*.sql"))]:
    for match in INDEX.finditer(path.read_text()):
        if match[2].lower() in TARGETS:
            indexes.setdefault(match[1], (match[2].lower(), match[0], path.relative_to(ROOT)))
print("Source-declared explicit indexes (not production inventory):")
for name, (table, statement, path) in sorted(indexes.items(), key=lambda item: (item[1][0], item[0])):
    print(f"  {table}: {name} ({path})")

db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE customers(id INTEGER PRIMARY KEY, status TEXT, archived_at TEXT);
CREATE TABLE invoices(id INTEGER PRIMARY KEY, customer_id INTEGER, billing_period TEXT, status TEXT);
CREATE TABLE payments(id INTEGER PRIMARY KEY, customer_id INTEGER, invoice_id INTEGER, payment_date TEXT, reference TEXT, entry_by INTEGER, received_by INTEGER);
CREATE TABLE system_logs(id INTEGER PRIMARY KEY, category TEXT, staff_id INTEGER, created_at TEXT, level TEXT);
""")
# Use the exact declarations relevant to these four simplified fixture tables.
for name in (
    "idx_customers_status",
    "idx_invoices_customer_billing_period",
    "idx_invoices_billing_period",
    "idx_invoices_customer",
    "idx_invoices_status",
    "idx_payments_date",
    "idx_payments_invoice_date",
    "idx_payments_reference_unique",
    "idx_payments_entry_by_date",
    "idx_payments_receiver_date",
    "idx_logs_level",
    "idx_logs_category",
):
    db.execute(indexes[name][1])
N = 100_000
db.executemany("INSERT INTO customers VALUES(?,?,?)", ((i, "Active" if i % 17 else "left", "2026-01-01" if i % 29 == 0 else None) for i in range(1, N + 1)))
db.executemany("INSERT INTO invoices VALUES(?,?,?,?)", ((i, i % 10_000, f"{2016 + i // 10_000}-01", "paid" if i % 5 else "unpaid") for i in range(1, N + 1)))
db.executemany("INSERT INTO payments VALUES(?,?,?,?,?,?,?)", ((i, i % 10_000, i, f"2026-12-{i % 28 + 1:02d} 12:{i % 60:02d}:01", None, i % 50, i % 50) for i in range(1, N + 1)))
db.executemany("INSERT INTO system_logs VALUES(?,?,?,?,?)", ((i, "sms" if i % 2 else "system", i % 50, f"2026-12-{i % 28 + 1:02d} 12:{i % 60:02d}:01", "info") for i in range(1, N + 1)))
db.execute("ANALYZE")

def run(sql, args):
    rows = db.execute(sql, args).fetchall()
    elapsed = []
    for _ in range(10):
        begin = time.perf_counter()
        db.execute(sql, args).fetchall()
        elapsed.append((time.perf_counter() - begin) * 1000)
    plan = " | ".join(str(p[-1]) for p in db.execute("EXPLAIN QUERY PLAN " + sql, args))
    return rows, statistics.median(elapsed), plan

def compare(name, sql, args, candidate):
    before, old_ms, old_plan = run(sql, args)
    db.execute(candidate)
    db.execute("ANALYZE")
    after, new_ms, new_plan = run(sql, args)
    assert before == after, name
    print(f"{name}: {len(after)} identical rows; synthetic median {old_ms:.3f} -> {new_ms:.3f} ms")
    print("  existing:", old_plan)
    print("  candidate:", new_plan)

billing = run("SELECT id FROM invoices WHERE billing_period=? AND status=?", ("2022-01", "unpaid"))
print("Invoice period/status: existing", billing[2])
assert "idx_invoices_billing_period" in billing[2]
compare(
    "Customer lifecycle filter",
    "SELECT id FROM customers WHERE archived_at IS NULL AND lower(trim(coalesce(status,'')))=? ORDER BY id DESC LIMIT ?",
    ("left", 100),
    "CREATE INDEX audit_candidate_customer_lifecycle ON customers(lower(trim(coalesce(status,''))),id DESC) WHERE archived_at IS NULL",
)
compare(
    "Customer payment history (profile WHERE/ORDER/LIMIT shape)",
    "SELECT id,payment_date FROM payments WHERE customer_id=? AND (? IS NULL OR date(payment_date)>=?) AND (? IS NULL OR date(payment_date)<=?) ORDER BY payment_date DESC,id DESC LIMIT 500",
    (37, None, None, None, None),
    "CREATE INDEX audit_candidate_payment_customer_date ON payments(customer_id,payment_date DESC,id DESC)",
)
compare(
    "SMS per-staff rate limit",
    "SELECT count(*) FROM system_logs WHERE category='sms' AND staff_id=? AND created_at>=?",
    (37, "2026-12-27 12:00:00"),
    "CREATE INDEX audit_candidate_log_staff_time ON system_logs(category,staff_id,created_at)",
)
print("PASS fixture rows unchanged. Candidate indexes exist only in memory; no migration or remote DB connection.")
