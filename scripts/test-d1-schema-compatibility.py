# Synthetic SQLite only: no production access, no provider calls.
import sqlite3
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# Exercise only the actual reviewed additive schema in isolated SQLite.
HISTORY_DDL = (ROOT / "migrations/2026-12-25-customer-connected-device-history.sql").read_text()

class SchemaCompatibility(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.executescript("""
        CREATE TABLE customers(id INTEGER PRIMARY KEY);
        INSERT INTO customers VALUES(1);
        CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY CHECK(singleton=1), tenant_id TEXT NOT NULL UNIQUE);
        INSERT INTO reseller_wallet_installation VALUES(1,'fixture-tenant');
        CREATE TABLE sms_logs(id INTEGER PRIMARY KEY,mobile TEXT,message TEXT);
        INSERT INTO sms_logs VALUES(1,'fixture','synthetic legacy row');
        CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
        CREATE TABLE staff_direct_pop_scopes(id INTEGER PRIMARY KEY,staff_id INTEGER,pop_id INTEGER);
        CREATE VIEW enterprise_staff_scopes AS SELECT rowid AS id,staff_id,branch_id,pop_id FROM staff_branch_scopes UNION ALL SELECT -id,staff_id,NULL,pop_id FROM staff_direct_pop_scopes;
        """)
    def tearDown(self):
        self.db.close()
    def test_additive_and_repeatable(self):
        before=self.db.execute("SELECT sql FROM sqlite_schema WHERE name='enterprise_staff_scopes'").fetchone()
        for _ in range(2):
            self.db.executescript((ROOT/"migrations/2026-12-24-sms-delivery-projection.sql").read_text())
            self.db.executescript(HISTORY_DDL)
        self.assertEqual(self.db.execute("SELECT * FROM sms_logs").fetchall(),[(1,"fixture","synthetic legacy row")])
        self.assertEqual(self.db.execute("SELECT sql FROM sqlite_schema WHERE name='enterprise_staff_scopes'").fetchone(),before)
        self.assertEqual(self.db.execute("SELECT count(*) FROM customer_connected_device_history").fetchone(),(0,))
        self.assertEqual(self.db.execute("SELECT count(*) FROM sms_delivery_projection").fetchone(),(0,))
        self.assertEqual(self.db.execute("SELECT count(*) FROM sqlite_schema WHERE name IN ('pop_wallet_balances','saas_module_grants')").fetchone(),(0,))
    def test_projection_selector_never_selects_legacy_history(self):
        # Exercise the exact production selection SQL, not a second implementation.
        source=(ROOT/"app/lib/sms-log.server.ts").read_text()
        sql=source.split("db.prepare(`",1)[1].split("`)",1)[0]
        self.assertIsNone(self.db.execute(sql).fetchone())
        self.db.executescript((ROOT/"migrations/2026-12-24-sms-delivery-projection.sql").read_text())
        self.assertEqual(self.db.execute(sql).fetchone(),("sms_delivery_projection",))
        # Separate synthetic fresh installation: the original projection schema
        # remains supported, while a partial/malformed schema must fail closed.
        fresh=sqlite3.connect(":memory:")
        try:
            fresh.executescript((ROOT/"migrations/2026-12-22-sms-logs.sql").read_text())
            self.assertEqual(fresh.execute(sql).fetchone(),("sms_logs",))
            fresh.executescript((ROOT/"migrations/2026-12-24-sms-delivery-projection.sql").read_text())
            self.assertEqual(fresh.execute(sql).fetchone(),("sms_delivery_projection",))
        finally:
            fresh.close()
        self.db.execute("DROP TABLE sms_delivery_projection")
        self.db.execute("CREATE TABLE sms_delivery_projection AS SELECT '' AS tenant_id,1 AS source_system_log_id,'' AS source,'' AS provider,'' AS recipient,'' AS status,200 AS provider_http_status,'' AS response_shape,1 AS counted,'' AS created_at")
        self.assertIsNone(self.db.execute(sql).fetchone(), "A projection without its unique identity inflates delivery counts")
        incomplete=sqlite3.connect(":memory:")
        try:
            incomplete.execute("CREATE TABLE sms_delivery_projection(tenant_id TEXT, source TEXT)")
            self.assertIsNone(incomplete.execute(sql).fetchone())
        finally:
            incomplete.close()

    def test_tenant_and_history_integrity(self):
        self.db.executescript(HISTORY_DDL)
        sql="INSERT INTO customer_connected_device_history(tenant_id,customer_id,event_type,source,snapshot_json) VALUES(?,?,?,?,?)"
        self.db.execute(sql,("fixture-tenant",1,"discovered","fixture","{}"))
        for row in [("foreign",1,"discovered","fixture","{}"),("fixture-tenant",2,"discovered","fixture","{}"),("fixture-tenant",1,"discovered","fixture","invalid")]:
            with self.assertRaises(sqlite3.IntegrityError):
                self.db.execute(sql,row)
        self.assertEqual(self.db.execute("SELECT count(*) FROM customer_connected_device_history WHERE tenant_id=?",("foreign",)).fetchone(),(0,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("DELETE FROM customers WHERE id=1")

if __name__=="__main__":
    unittest.main()
