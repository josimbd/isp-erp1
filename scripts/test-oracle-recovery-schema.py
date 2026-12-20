#!/usr/bin/env python3
"""Read-only, synthetic regression tests for the one-use schema reconciliation."""
import importlib.util
from pathlib import Path
import sqlite3
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("oracle_recovery_preflight", ROOT / "scripts/oracle-deploy/preflight.py")
preflight = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preflight)


class RecoveryReadbackTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.row_factory = sqlite3.Row
        self.addCleanup(self.db.close)
        self.db.execute("CREATE TABLE permissions(permission_key TEXT PRIMARY KEY,module TEXT,action TEXT,description TEXT)")
        for path in preflight.RECOVERY_SCHEMA_SOURCES:
            self.db.executescript((ROOT / path).read_text(encoding="utf-8"))
        self.calls = []

    def blob(self, command):
        self.assertEqual(command[-2], "blob")
        return (ROOT / command[-1].split(":", 1)[1]).read_bytes()

    def query(self, path, sql):
        self.assertEqual(path, "/fixture")
        self.assertTrue(sql.startswith("SELECT "))
        self.calls.append(sql)
        return [{"results": [dict(row) for row in self.db.execute(sql)]}]

    def verify(self):
        with patch.object(preflight.subprocess, "check_output", self.blob), patch.object(preflight, "request", self.query):
            preflight.verify_recovery_schema("/fixture", ["git"], "candidate")

    def test_exact_existing_definitions_adopted_without_ledger_writes(self):
        self.verify()
        self.assertEqual(len(self.calls), 2)
        self.assertFalse(any("d1_migrations" in sql for sql in self.calls))
        self.assertFalse(any("storage_dynamic" in sql for sql in self.calls))

    def test_missing_trigger_fails_closed(self):
        self.db.execute("DROP TRIGGER inv_customer_sale_total")
        with self.assertRaisesRegex(ValueError, "schema differs"):
            self.verify()

    def test_wrong_column_fails_closed(self):
        self.db.execute("ALTER TABLE inv_settings ADD COLUMN unexpected_code TEXT")
        with self.assertRaisesRegex(ValueError, "schema differs"):
            self.verify()

    def test_missing_permission_fails_closed(self):
        self.db.execute("DELETE FROM permissions")
        with self.assertRaisesRegex(ValueError, "permission differs"):
            self.verify()

    def test_changed_source_bytes_fail_closed(self):
        with patch.object(preflight.subprocess, "check_output", return_value=b"changed"):
            with self.assertRaisesRegex(ValueError, "digest differs"):
                preflight.verify_recovery_schema("/fixture", ["git"], "candidate")

    def test_outbox_scope_pins_exact_source(self):
        with patch.object(preflight.subprocess, "check_output", self.blob):
            source = preflight.checked_recovery_source(["git"], "candidate", preflight.RECOVERY_OUTBOX_PATH, preflight.RECOVERY_OUTBOX_SHA256)
        self.assertIn("NOT ERP DB", source)
        self.assertNotIn(preflight.RECOVERY_OUTBOX_PATH, preflight.RECOVERY_SCHEMA_SOURCES)
        self.assertNotIn(Path(preflight.RECOVERY_OUTBOX_PATH).name, preflight.REVIEWED)


if __name__ == "__main__":
    unittest.main()
