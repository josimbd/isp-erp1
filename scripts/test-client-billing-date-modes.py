#!/usr/bin/env python3
"""Isolated regression checks for client billing dates and mode migration."""
from pathlib import Path
import sqlite3
import re
import unittest

ROOT = Path(__file__).resolve().parent.parent
MIGRATION = (ROOT / "migrations/0142_client_billing_date_modes.sql").read_text(encoding="utf-8")
GENERATOR = (ROOT / "app/lib/monthly-billing.server.ts").read_text(encoding="utf-8")
ELIGIBILITY = (ROOT / "app/lib/billing-eligibility.ts").read_text(encoding="utf-8")
ACTIVE_CUSTOMER = re.search(r"ACTIVE_BILLING_CUSTOMER_SQL = `([^`]+)`", ELIGIBILITY).group(1)
SETTINGS_API = (ROOT / "app/routes/api.monthly-billing-settings.tsx").read_text(encoding="utf-8")
MANUAL_API = (ROOT / "app/routes/api.billing-runs.tsx").read_text(encoding="utf-8")
BILLING_UI = (ROOT / "app/routes/billing-run.tsx").read_text(encoding="utf-8")
CUSTOMER_DB = (ROOT / "app/lib/db.ts").read_text(encoding="utf-8")
CUSTOMER_EDIT = (ROOT / "app/routes/customers.$customerId.edit.tsx").read_text(encoding="utf-8")
CUSTOMER_NEW = (ROOT / "app/routes/customers.new.tsx").read_text(encoding="utf-8")
CLIENT_WORKFLOW = (ROOT / "app/components/ClientWorkflow.tsx").read_text(encoding="utf-8")
DEPLOY = (ROOT / ".github/workflows/github-ubuntu-deploy.yml").read_text(encoding="utf-8")
EFFECTIVE_BILLING_DAY = re.search(r'const effectiveCustomerBillingDay = "([^"]+)";', GENERATOR).group(1)
CLIENT_ISSUE_DATE = re.search(r"const clientIssueDate = `([^`]+)`;", GENERATOR).group(1)
CLIENT_DUE_PERIOD = re.search(r"const clientDuePeriod = `([^`]+)`;", GENERATOR).group(1)
CLIENT_DUE_DATE = re.search(r"const clientDueDate = `([^`]+)`;", GENERATOR).group(1)
# The recurring-discount migration opts in by changing only the two marker
# projections before the actual INSERT bind. Keep this legacy-schema fixture
# executing the source SQL, and refuse any unreviewed transformation.
insert_match = re.search(
    r"db\.prepare\(`(\s*INSERT OR IGNORE INTO invoices\b[^`]*)`(?P<projection>[^\n`]*)\)\.bind\(input\.period",
    GENERATOR,
)
if insert_match is None:
    raise AssertionError("Monthly invoice INSERT template/bind not found")
expected_projection = (
    '.replace("billing_period, billing_run_id)",withDiscount?'
    '"billing_period, billing_run_id, permanent_discount_pending)":"billing_period, billing_run_id)")'
    '.replace("cycle.period, cycle.run_id",withDiscount?"cycle.period, cycle.run_id, 1":"cycle.period, cycle.run_id")'
)
if insert_match.group("projection") != expected_projection:
    raise AssertionError("Unexpected recurring invoice marker projection")
INSERT_TEMPLATE = insert_match.group(1)


def invoice_insert_sql(mode):
    effective_day = EFFECTIVE_BILLING_DAY
    issue_expr = CLIENT_ISSUE_DATE.replace("${effectiveCustomerBillingDay}", effective_day)
    due_period = CLIENT_DUE_PERIOD.replace("${effectiveCustomerBillingDay}", effective_day)
    due_expr = CLIENT_DUE_DATE.replace("${clientDuePeriod}", due_period)
    due_expr = due_expr.replace("${effectiveCustomerBillingDay}", effective_day)
    return INSERT_TEMPLATE.replace("${ACTIVE_BILLING_CUSTOMER_SQL}", ACTIVE_CUSTOMER).replace("${scope.sql}", "").replace("${amount}","round(c.monthly_bill, 2)").replace("${activationFilter}","").replace(
        "${billedOn}", issue_expr if mode == "client_billing_date" else "cycle.issue_date"
    ).replace(
        "${payableOn}", due_expr if mode == "client_billing_date" else "cycle.due_date"
    ).replace(
        "${clientDueFilter}",
        f"AND (c.billing_start_month IS NULL OR c.billing_start_month <= cycle.period) AND {issue_expr} <= ?"
        if mode == "client_billing_date" else "",
    )


def invoice_dates(period, billing_day, fallback_day, due_day):
    db = sqlite3.connect(":memory:")
    issue_expression = CLIENT_ISSUE_DATE.replace("${effectiveCustomerBillingDay}", EFFECTIVE_BILLING_DAY)
    due_expression = CLIENT_DUE_DATE
    due_expression = due_expression.replace("${clientDuePeriod}", CLIENT_DUE_PERIOD)
    due_expression = due_expression.replace("${effectiveCustomerBillingDay}", EFFECTIVE_BILLING_DAY)
    sql = f"""WITH cycle AS (SELECT ? AS period,? AS due_day,? AS fixed_billing_day),
      c AS (SELECT ? AS billing_day)
      SELECT {issue_expression},{due_expression} FROM c CROSS JOIN cycle"""
    return db.execute(sql, (period,due_day,fallback_day,billing_day)).fetchone()


class ClientBillingDateTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.executescript("""
          CREATE TABLE customers(id INTEGER PRIMARY KEY,expire_date TEXT,monthly_bill REAL,status TEXT,archived_at TEXT);
          CREATE TABLE monthly_billing_settings(
            id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL DEFAULT 0,
            billing_day INTEGER NOT NULL DEFAULT 1 CHECK(billing_day BETWEEN 1 AND 28),
            billing_hour INTEGER NOT NULL DEFAULT 8,billing_minute INTEGER NOT NULL DEFAULT 0,
            due_day INTEGER NOT NULL DEFAULT 10 CHECK(due_day BETWEEN 1 AND 28),
            notify_sms INTEGER NOT NULL DEFAULT 0,notify_email INTEGER NOT NULL DEFAULT 0,
            updated_by INTEGER,updated_by_name TEXT NOT NULL DEFAULT 'System');
          INSERT INTO monthly_billing_settings(id,enabled,billing_day,billing_hour,billing_minute,due_day,notify_sms)
            VALUES(1,1,17,9,25,24,1);
          INSERT INTO customers VALUES(1,'2026-11-05',500,'active',NULL);
          INSERT INTO customers VALUES(2,'2026-11-31',600,'active',NULL);
          INSERT INTO customers VALUES(3,NULL,700,'active',NULL);
          CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,billing_period TEXT);
          INSERT INTO invoices(customer_id,billing_period) VALUES(1,'2026-10');
        """)
        self.db.executescript(MIGRATION)

    def tearDown(self):
        self.db.close()

    def test_migration_preserves_saved_schedule_and_backfills_only_billing_days(self):
        self.assertEqual(self.db.execute(
            "SELECT enabled,billing_day,billing_hour,billing_minute,due_day,notify_sms,generation_mode,fixed_billing_day,invoice_due_day FROM monthly_billing_settings WHERE id=1"
        ).fetchone(), (1,17,9,25,24,1,"monthly_fixed_date",17,24))
        self.assertEqual(self.db.execute("SELECT id,billing_day FROM customers ORDER BY id").fetchall(),
                         [(1,5),(2,31),(3,None)])
        self.assertEqual(self.db.execute("SELECT customer_id,billing_period FROM invoices").fetchall(), [(1,"2026-10")])

    def test_billing_day_and_mode_constraints(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE customers SET billing_day=32 WHERE id=1")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE monthly_billing_settings SET generation_mode='unknown' WHERE id=1")
        self.db.execute("UPDATE customers SET billing_day=NULL WHERE id=1")
        self.db.execute("UPDATE monthly_billing_settings SET generation_mode='client_billing_date' WHERE id=1")
        self.assertEqual(self.db.execute("SELECT billing_day FROM customers WHERE id=1").fetchone()[0], None)

    def test_untouched_new_schedule_defaults_to_client_billing_mode(self):
        db = sqlite3.connect(":memory:")
        db.executescript("""
          CREATE TABLE customers(id INTEGER PRIMARY KEY,expire_date TEXT);
          CREATE TABLE monthly_billing_settings(
            id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL DEFAULT 0,
            billing_day INTEGER NOT NULL DEFAULT 1,billing_hour INTEGER NOT NULL DEFAULT 8,
            billing_minute INTEGER NOT NULL DEFAULT 0,due_day INTEGER NOT NULL DEFAULT 10,
            notify_sms INTEGER NOT NULL DEFAULT 0,notify_email INTEGER NOT NULL DEFAULT 0,
            updated_by INTEGER,updated_by_name TEXT NOT NULL DEFAULT 'System');
          INSERT INTO monthly_billing_settings(id) VALUES(1);
        """)
        db.executescript(MIGRATION)
        self.assertEqual(db.execute("SELECT generation_mode,fixed_billing_day,invoice_due_day FROM monthly_billing_settings WHERE id=1").fetchone(),
                         ("client_billing_date",1,10))
        db.close()

    def test_calendar_clamps_month_ends_and_leap_year(self):
        self.assertEqual(invoice_dates("2026-02",31,1,31), ("2026-02-28","2026-02-28"))
        self.assertEqual(invoice_dates("2024-02",31,1,31), ("2024-02-29","2024-02-29"))
        self.assertEqual(invoice_dates("2026-04",30,1,30), ("2026-04-30","2026-04-30"))
        self.assertEqual(invoice_dates("2026-01",5,1,10), ("2026-01-05","2026-01-10"))
        self.assertEqual(invoice_dates("2026-01",None,15,20), ("2026-01-15","2026-01-20"))

    def test_due_date_follows_invoice_even_when_due_day_is_earlier(self):
        self.assertEqual(invoice_dates("2026-11",25,1,10), ("2026-11-25","2026-12-10"))
        self.assertEqual(invoice_dates("2026-11",10,1,10), ("2026-11-10","2026-11-10"))
        self.assertEqual(invoice_dates("2026-02",31,1,31), ("2026-02-28","2026-02-28"))
        self.assertEqual(invoice_dates("2024-02",31,1,31), ("2024-02-29","2024-02-29"))

    def test_existing_invoice_period_remains_unique_and_idempotent(self):
        self.db.execute("CREATE UNIQUE INDEX uq_client_period ON invoices(customer_id,billing_period)")
        with self.db:
            self.db.execute("INSERT OR IGNORE INTO invoices(customer_id,billing_period) VALUES(1,'2026-10')")
            self.db.execute("INSERT OR IGNORE INTO invoices(customer_id,billing_period) VALUES(1,'2026-11')")
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM invoices WHERE customer_id=1").fetchone()[0],2)

    def test_actual_client_mode_insert_filters_early_and_ineligible_customers(self):
        db = sqlite3.connect(":memory:")
        db.executescript("""
          CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id INTEGER,monthly_bill REAL,status TEXT,archived_at TEXT,billing_day INTEGER,billing_start_month TEXT,billing_status TEXT NOT NULL DEFAULT 'active',client_type TEXT);
          CREATE TABLE invoices(invoice_number TEXT UNIQUE,customer_id INTEGER,package_id INTEGER,amount REAL,status TEXT,issue_date TEXT,due_date TEXT,notes TEXT,billing_period TEXT,billing_run_id TEXT,UNIQUE(customer_id,billing_period));
          INSERT INTO customers(id,package_id,monthly_bill,status,archived_at,billing_day,billing_start_month) VALUES
            (1,1,100,'active',NULL,5,'2026-11'),
            (2,1,200,'active',NULL,15,'2026-11'),
            (3,1,300,'active',NULL,25,'2026-11'),
            (4,1,400,'active',NULL,NULL,'2026-11'),
            (5,1,500,'active',NULL,10,'2026-12'),
            (6,1,600,'inactive',NULL,5,'2026-11'),
            (7,1,700,'active','2026-11-01',5,'2026-11');
          INSERT INTO customers VALUES
            (8,1,800,'active',NULL,5,'2026-11','Pending','Regular'),
            (9,1,900,'active',NULL,5,'2026-11','active',' Free '),
            (10,1,1000,'active',NULL,5,'2026-11','active','PERSONAL'),
            (11,1,1100,'left',NULL,5,'2026-11','active','Regular');
        """)
        sql = invoice_insert_sql("client_billing_date")
        args = ("2026-11","2026-11-01","2026-11-30","run-1",10,10,"2026-11-14")
        db.execute(sql,args)
        self.assertEqual(db.execute("SELECT customer_id,issue_date,due_date FROM invoices ORDER BY customer_id").fetchall(),
                         [(1,"2026-11-05","2026-11-10"),(4,"2026-11-10","2026-11-10")])
        db.execute(sql,("2026-11","2026-11-01","2026-11-30","run-2",10,10,"2026-11-25"))
        self.assertEqual(db.execute("SELECT customer_id,issue_date,due_date FROM invoices ORDER BY customer_id").fetchall(),
                         [(1,"2026-11-05","2026-11-10"),(2,"2026-11-15","2026-12-10"),
                          (3,"2026-11-25","2026-12-10"),(4,"2026-11-10","2026-11-10")])
        db.close()

    def test_fixed_mode_keeps_eligible_legacy_dates_and_excludes_ineligible_customers(self):
        db = sqlite3.connect(":memory:")
        db.executescript("""
          CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id INTEGER,monthly_bill REAL,status TEXT,archived_at TEXT,billing_day INTEGER,billing_start_month TEXT,billing_status TEXT NOT NULL DEFAULT 'active',client_type TEXT);
          CREATE TABLE invoices(invoice_number TEXT UNIQUE,customer_id INTEGER,package_id INTEGER,amount REAL,status TEXT,issue_date TEXT,due_date TEXT,notes TEXT,billing_period TEXT,billing_run_id TEXT,UNIQUE(customer_id,billing_period));
          INSERT INTO customers VALUES
            (1,1,100,'active',NULL,31,'2026-12',' Active ','Regular'),
            (2,1,200,'inactive',NULL,5,'2026-11','active','Regular'),
            (3,1,300,'active',NULL,5,'2026-11','Inactive','Regular'),
            (4,1,400,'active',NULL,5,'2026-11','active','Free'),
            (5,1,500,'active',NULL,5,'2026-11','active','Personal');
        """)
        db.execute(invoice_insert_sql("monthly_fixed_date"),
                   ("2026-11","2026-11-01","2026-11-30","fixed-1",10,1))
        self.assertEqual(db.execute("SELECT customer_id,issue_date,due_date FROM invoices").fetchall(),
                         [(1,"2026-11-01","2026-11-30")])
        db.close()

    def test_fixed_mode_issue_date_is_configured_and_month_end_clamped(self):
        # Guard against stamping every fixed-date invoice as the first of month.
        self.assertIn('const fixedIssueDay = Math.min(Math.max(1, Math.trunc(input.fixedBillingDay)), monthLastDay)', GENERATOR)
        self.assertIn('String(fixedIssueDay).padStart(2, "0")', GENERATOR)
        for period, day, expected in [("2026-02",31,"2026-02-28"),("2024-02",31,"2024-02-29"),("2026-04",30,"2026-04-30"),("2026-11",15,"2026-11-15")]:
            year, month = map(int, period.split("-"))
            import calendar
            self.assertEqual(f"{period}-{min(day, calendar.monthrange(year,month)[1]):02d}", expected)

    def test_manual_fixed_date_due_date_guard_is_before_generation(self):
        self.assertIn('Due date cannot be before the fixed billing issue date', MANUAL_API)
        self.assertIn('if (body.due_date < fixedIssueDate)', MANUAL_API)
        self.assertLess(MANUAL_API.index('if (body.due_date < fixedIssueDate)'),
                        MANUAL_API.index('const result = await generateMonthlyInvoices'))
        import calendar
        for period, day, due, expected in [
            ("2026-02",31,"2026-02-27",False),
            ("2024-02",31,"2024-02-29",True),
            ("2026-11",25,"2026-11-24",False),
            ("2026-11",25,"2026-12-01",True),
        ]:
            year, month = map(int, period.split("-"))
            issue_date = f"{period}-{min(day, calendar.monthrange(year,month)[1]):02d}"
            self.assertEqual(due >= issue_date, expected)

    def test_server_paths_enforce_due_dates_and_audit_mode_changes(self):
        self.assertIn("WHERE ${ACTIVE_BILLING_CUSTOMER_SQL}", GENERATOR)
        self.assertIn("WHERE ${ACTIVE_BILLING_CUSTOMER_SQL}", BILLING_UI)
        self.assertIn("lower(trim(coalesce(c.status,'')))='active'", ACTIVE_CUSTOMER)
        self.assertIn("lower(trim(coalesce(c.billing_status,'')))='active'", ACTIVE_CUSTOMER)
        self.assertIn("INSERT OR IGNORE INTO invoices", GENERATOR)
        self.assertIn("existing.billing_period = cycle.period", GENERATOR)
        self.assertIn("coalesce(c.billing_day, cycle.fixed_billing_day)", GENERATOR)
        self.assertIn("c.billing_start_month IS NULL OR c.billing_start_month <= cycle.period", GENERATOR)
        self.assertNotIn("c.billing_day IS NOT NULL", GENERATOR)
        self.assertIn("clientIssueDate} <= ?", GENERATOR)
        self.assertIn("dhakaCalendarParts(new Date())", MANUAL_API)
        self.assertIn("hasPermission(session, \"billing.create_invoice\")", SETTINGS_API)
        self.assertIn("monthly_billing_settings.updated", SETTINGS_API)
        self.assertIn("erp_audit_logs", SETTINGS_API)
        self.assertIn('"billing_day"', CUSTOMER_DB)
        # Both routes mount the same controlled Billing Day field.
        for route, source in (("new", CUSTOMER_NEW), ("edit", CUSTOMER_EDIT)):
            with self.subTest(route=route):
                self.assertRegex(source, r'import\s*\{[^}]*\bCycle\b[^}]*\}\s*from\s*"\.\./components/ClientWorkflow"')
                field = re.search(r'\bbilling_day\s*:\s*<Cycle\b(.*?)/>', source, re.S)
                self.assertIsNotNone(field, "Missing Billing Day control")
                self.assertIn('required={required("billing_day")}', field.group(1))
                if route == "edit":
                    self.assertRegex(field.group(1), r'initial=\{String\(c\.billing_day\s*\?\?\s*""\)\}')
        cycle = CLIENT_WORKFLOW.split("export function Cycle(", 1)[1].split("\nexport ", 1)[0]
        control = re.search(r'<select\b[^>]*\bname="billing_day"[^>]*>', cycle)
        self.assertIsNotNone(control, "Cycle must submit billing_day")
        self.assertIn('required={required}', control.group(0))
        self.assertIn('value={day}', control.group(0))
        self.assertIn('value={generationMode}', BILLING_UI)
        self.assertTrue(
            "[client-billing-modes-only]" in DEPLOY
            or "Production D1 migrations require separate explicit manual approval" in DEPLOY,
            "Billing migration must be narrowly gated or require manual approval",
        )


if __name__ == "__main__":
    unittest.main()
