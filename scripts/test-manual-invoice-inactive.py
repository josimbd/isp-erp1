#!/usr/bin/env python3
"""Isolated manual invoice lifecycle, audit rollback and history safety tests.

No production credentials, remote database, or live payments are used.
"""
import pathlib
import json
import re
import sqlite3
import subprocess
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
SOURCE = (ROOT / "app/routes/api.invoices.tsx").read_text(encoding="utf-8")
# Keep the stable statement-shape assertion, but execute the complete prepared
# SQL emitted by the real route, including actor/source/scope/month predicates.
INVOICE_SQL_MATCH = re.search(
    r"INSERT INTO invoices \(invoice_number, customer_id, package_id, amount, status, due_date, notes, billing_period\)"
    r"\s*SELECT \?, c\.id, \?, \?, 'unpaid', \?, \?, \?\s*FROM customers c\s*"
    r"WHERE c\.id=\? AND c\.archived_at IS NULL AND lower\(trim\(c\.status\)\)='active'",
    SOURCE, re.S)
AUDIT_SQL_MATCH = re.search(
    r"INSERT INTO erp_audit_logs\(actor_staff_id,action,module,entity_type,entity_id,after_json\)"
    r"\s*SELECT \?, 'invoice\.manual\.create', 'billing', 'invoice', CAST\(i\.id AS TEXT\), json_set\(\?, '\$\.amount', i\.amount\)\s*"
    r"FROM invoices i WHERE i\.invoice_number=\?",
    SOURCE, re.S)


class InvoiceLifecycleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not INVOICE_SQL_MATCH or not AUDIT_SQL_MATCH:
            raise AssertionError("Server-side conditional INSERT or atomic manual-invoice audit SQL missing")
        if "await env.DB.batch([" not in SOURCE:
            raise AssertionError("Expected invoice INSERT and audit to be D1 batch atomic")
        result = subprocess.run(
            ["node", "scripts/test-invoice-editor.mjs", "--manual-create-sql"],
            cwd=ROOT, check=True, text=True, capture_output=True)
        cls.prepared = json.loads(result.stdout)
        cls.invoice_sql = cls.prepared["invoice"]["sql"]
        cls.audit_sql = cls.prepared["audit"]["sql"]
        for guard in ["actor.is_active=1", "revoked_after_ms", "enterprise_staff_scopes",
                      "erp_ui_publication", "billing_period"]:
            if guard not in cls.invoice_sql:
                raise AssertionError("Prepared invoice guard missing: " + guard)

    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        for table in self.prepared["tables"]:
            self.db.execute(table["sql"])
            if table["rows"]:
                columns = ",".join('"' + name + '"' for name in table["columns"])
                marks = ",".join("?" for _ in table["columns"])
                self.db.executemany(
                    'INSERT INTO "' + table["name"] + '" (' + columns + ') VALUES (' + marks + ')',
                    table["rows"])
        self.db.executescript("""
          CREATE TABLE customers (
            id INTEGER PRIMARY KEY, status TEXT NOT NULL, archived_at TEXT,
            mikrotik_router_id INTEGER DEFAULT 10, package_id INTEGER DEFAULT 1);
          CREATE TABLE invoices (
            id INTEGER PRIMARY KEY, invoice_number TEXT NOT NULL UNIQUE,
            customer_id INTEGER, package_id INTEGER, amount REAL, status TEXT,
            due_date TEXT, notes TEXT, billing_period TEXT,
            issue_date TEXT DEFAULT CURRENT_TIMESTAMP);
          CREATE TABLE erp_audit_logs (
            id INTEGER PRIMARY KEY, actor_staff_id INTEGER, action TEXT,
            module TEXT, entity_type TEXT, entity_id TEXT, after_json TEXT);
          INSERT INTO customers(id,status,archived_at) VALUES
            (1,'active',NULL),(2,'inactive',NULL),(3,'blocked',NULL),
            (4,'active','2026-11-10 00:00:00'),(5,' Active ',NULL);
          INSERT INTO invoices(invoice_number,customer_id,amount,status)
            VALUES ('EXISTING-OLD',2,300,'unpaid');
        """)
        self.db.executescript((ROOT / "migrations/2026-12-02-direct-pop-scopes.sql").read_text(encoding="utf-8"))
        self.db.commit()

    def tearDown(self):
        self.db.close()

    def create_invoice(self, customer_id, invoice_number):
        with self.db:
            invoice_args = list(self.prepared["invoice"]["args"])
            invoice_args[0], invoice_args[6] = invoice_number, customer_id
            audit_args = list(self.prepared["audit"]["args"])
            audit_args[-1] = invoice_number
            invoice = self.db.execute(self.invoice_sql, invoice_args)
            audit = self.db.execute(self.audit_sql, audit_args)
            return invoice.rowcount, audit.rowcount

    def test_active_and_case_whitespace_normalization(self):
        for customer, number in [(1, "NEW-1"), (5, "NEW-5")]:
            self.assertEqual(self.create_invoice(customer, number), (1, 1))
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM invoices").fetchone()[0], 3)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM erp_audit_logs").fetchone()[0], 2)

    def test_inactive_blocked_and_archived_not_invoiced(self):
        for customer, number in [(2, "INACTIVE"), (3, "BLOCKED"), (4, "ARCHIVED")]:
            self.assertEqual(self.create_invoice(customer, number), (0, 0))
        self.assertEqual(self.db.execute("SELECT invoice_number FROM invoices").fetchall(),
                         [("EXISTING-OLD",)])
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM erp_audit_logs").fetchone()[0], 0)

    def test_state_change_after_preflight_prevents_creation(self):
        # Simulate a lifecycle change after an earlier (valid) customer SELECT.
        self.db.execute("UPDATE customers SET status='inactive' WHERE id=1")
        self.db.commit()
        self.assertEqual(self.create_invoice(1, "RACE-SAFE"), (0, 0))

    def test_current_actor_permission_guard_blocks_creation(self):
        self.db.execute("INSERT INTO hrm_staff_permission_overrides VALUES(100,3,0)")
        self.db.commit()
        self.assertEqual(self.create_invoice(1, "REVOKED"), (0, 0))

    def test_published_source_policy_guard_blocks_creation(self):
        self.db.execute("UPDATE erp_ui_revisions SET config_json='{}' WHERE id=1")
        self.db.commit()
        self.assertEqual(self.create_invoice(1, "POLICY-CHANGED"), (0, 0))

    def test_reactivation_resumes_future_invoices_without_backbilling(self):
        self.assertEqual(self.create_invoice(2, "PRE-REACTIVATE"), (0, 0))
        self.db.execute("UPDATE customers SET status='active' WHERE id=2")
        self.db.commit()
        self.assertEqual(self.create_invoice(2, "POST-REACTIVATE"), (1, 1))
        existing = self.db.execute("SELECT amount,status FROM invoices WHERE invoice_number='EXISTING-OLD'").fetchone()
        self.assertEqual(existing, (300, "unpaid"))

    def test_audit_failure_rolls_back_invoice_and_preserves_history(self):
        self.db.execute("""
          CREATE TRIGGER fail_audit BEFORE INSERT ON erp_audit_logs
          BEGIN SELECT RAISE(ABORT,'test audit unavailable'); END;
        """)
        self.db.commit()
        with self.assertRaisesRegex(sqlite3.IntegrityError, "test audit unavailable"):
            self.create_invoice(1, "NO-ORPHAN")
        self.assertEqual(self.db.execute(
            "SELECT COUNT(*) FROM invoices WHERE invoice_number='NO-ORPHAN'").fetchone()[0], 0)
        self.assertEqual(self.db.execute(
            "SELECT COUNT(*) FROM invoices WHERE invoice_number='EXISTING-OLD'").fetchone()[0], 1)


    def test_postcommit_invoice_link_failure_cannot_erase_invoice_or_audit(self):
        self.assertEqual(self.create_invoice(1, "LINK-COMMITTED"), (1, 1))
        self.db.execute("ALTER TABLE invoices ADD COLUMN access_token_hash TEXT")
        self.db.execute("""
          CREATE TRIGGER reject_link BEFORE UPDATE OF access_token_hash ON invoices
          BEGIN SELECT RAISE(ABORT, 'simulated token persistence outage'); END;
        """)
        self.db.commit()
        with self.assertRaisesRegex(sqlite3.IntegrityError, "simulated token persistence outage"):
            self.db.execute(
                "UPDATE invoices SET access_token_hash=? WHERE invoice_number=?",
                ("test-hash", "LINK-COMMITTED"))
        self.assertEqual(self.db.execute(
            "SELECT COUNT(*) FROM invoices WHERE invoice_number='LINK-COMMITTED'").fetchone()[0], 1)
        self.assertEqual(self.db.execute(
            "SELECT COUNT(*) FROM erp_audit_logs WHERE action='invoice.manual.create'").fetchone()[0], 1)

    def test_postcommit_link_is_guarded_and_notifications_fail_closed(self):
        # A source regression guard complements the isolated committed-invoice test.
        # The response must still be 201 even if token persistence fails.
        self.assertIn("let invoiceUrl: string | null = null", SOURCE)
        self.assertRegex(SOURCE, re.compile(
            r"try\s*\{[\s\S]*?UPDATE invoices SET access_token_hash="
            r"[\s\S]*?\} catch \{[\s\S]*?Manual invoice link unavailable after commit",
            re.S))
        self.assertIn("if (customer.phone && invoiceUrl)", SOURCE)
        self.assertIn("if (customer.email && invoiceUrl)", SOURCE)
        self.assertIn("invoice_link_ready: !!invoiceUrl", SOURCE)
        self.assertIn('message: "Invoice created"', SOURCE)
        self.assertIn("{ status: 201, headers:", SOURCE)


if __name__ == "__main__":
    unittest.main()
