#!/usr/bin/env python3
"""Exercise actual additive migration against a database with historical data."""
import sqlite3, unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parent.parent
class PermanentDiscountTests(unittest.TestCase):
    def setUp(self):
        self.db=sqlite3.connect(":memory:")
        self.db.executescript("""
        CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id INTEGER,monthly_bill REAL);
        CREATE TABLE package_configuration_details(package_id INTEGER PRIMARY KEY,vat_percent REAL NOT NULL);
        CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,package_id INTEGER,billing_period TEXT,amount REAL,status TEXT);
        CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
        CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT); INSERT INTO reseller_wallet_installation VALUES(1,'fixture');
        CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
        INSERT INTO package_configuration_details VALUES(1,5),(2,7.5);
        INSERT INTO customers VALUES(1,1,500),(2,2,765.25);
        INSERT INTO invoices VALUES(1,1,1,'2026-01',500,'paid');
        """)
        for i in range(3,100):
            self.db.execute(f"ALTER TABLE customers ADD COLUMN fixture_{i} TEXT")
        self.db.executescript((ROOT/"migrations/2026-12-22-customer-staff-identity.sql").read_text())
        self.db.executescript((ROOT/"migrations/2026-12-27-permanent-monthly-discount.sql").read_text())
    def test_full_d1_customer_schema_unchanged(self):
        # Model D1's 100-column cap without adding any real customer data.
        cols=len(self.db.execute("PRAGMA table_info(customers)").fetchall())
        for i in range(cols,100):
            self.db.execute(f"ALTER TABLE customers ADD COLUMN fixture_{i} TEXT")
        self.db.execute("UPDATE customers SET fixture_99='retained' WHERE id=1")
        before=self.db.execute("SELECT * FROM customers ORDER BY id").fetchall()
        self.set_discount('fixed',25,1)
        self.assertEqual(len(self.db.execute("PRAGMA table_info(customers)").fetchall()),100)
        self.assertEqual(self.db.execute("SELECT * FROM customers ORDER BY id").fetchall(),before)
        self.assertEqual(self.invoice(),(500,25,475,23.75,5,498.75,'unpaid'))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO customer_release_fields(customer_id,tenant_id) VALUES(2,'foreign')")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE customer_release_fields SET tenant_id='foreign' WHERE customer_id=1")
        self.assertEqual(self.db.execute("SELECT count(*) FROM customer_release_fields").fetchone()[0],1)
    def set_discount(self,typ,val,vat=0,customer=1):
        self.db.execute("INSERT INTO customer_release_fields(customer_id,tenant_id,discount_type,discount_value,vat_enabled) VALUES(?,'fixture',?,?,?) ON CONFLICT(customer_id) DO UPDATE SET discount_type=excluded.discount_type,discount_value=excluded.discount_value,vat_enabled=excluded.vat_enabled",(customer,typ,val,vat))
    def invoice(self,customer=1,base=500,month="2026-02",package=1):
        row=self.db.execute("INSERT INTO invoices(customer_id,package_id,billing_period,amount,status,permanent_discount_pending) VALUES(?,?,?,?,'unpaid',?)",(customer,package,month,base,1 if month else 0))
        return self.db.execute("SELECT base_amount,discount_amount,net_amount,vat_amount,vat_rate,amount,status FROM invoices WHERE id=?",(row.lastrowid,)).fetchone()
    def test_historical_and_defaults(self):
        self.assertEqual(self.db.execute("SELECT amount,base_amount,net_amount,status FROM invoices WHERE id=1").fetchone(),(500,None,None,"paid"))
        self.assertEqual(self.invoice(),(500,0,500,0,0,500,"unpaid"))
    def test_fixed_with_vat(self):
        self.set_discount("fixed",100,1)
        self.assertEqual(self.invoice(),(500,100,400,20,5,420,"unpaid"))
        self.set_discount("fixed",200,1)
        self.assertEqual(self.db.execute("SELECT amount,discount_amount FROM invoices WHERE id=2").fetchone(),(420,100))
    def test_percent_clamp_and_half_paisa(self):
        self.set_discount("percent",12.5,1)
        self.assertEqual(self.invoice(base=10.04),(10.04,1.26,8.78,.44,5,9.22,"unpaid"))
        self.set_discount("fixed",800)
        self.assertEqual(self.invoice(),(500,500,0,0,0,0,"paid"))
    def test_tenant_local_and_non_recurring(self):
        self.set_discount("fixed",100,1)
        self.assertEqual(self.invoice(customer=2,base=765.25,package=2),(765.25,0,765.25,0,0,765.25,"unpaid"))
        self.assertEqual(self.invoice(month=None),(None,0,None,None,None,500,"unpaid"))
    def test_restore_without_explicit_marker_never_recalculates(self):
        self.set_discount("fixed",100,1)
        self.db.execute("INSERT INTO invoices(customer_id,package_id,billing_period,amount,status) VALUES(1,1,'2025-01',500,'paid')")
        self.assertEqual(self.db.execute("SELECT amount,base_amount,permanent_discount_pending FROM invoices WHERE id=2").fetchone(),(500,None,0))
    def test_invalid_discount_constraints(self):
        for typ,val in [("unknown",10),("fixed",-1),("percent",101)]:
            with self.assertRaises(sqlite3.IntegrityError):self.set_discount(typ,val)

class VatPresetTests(unittest.TestCase):
    def setUp(self):
        PermanentDiscountTests.setUp(self)
        self.db.execute("ALTER TABLE invoices ADD COLUMN billing_run_id TEXT")
        self.db.execute("CREATE UNIQUE INDEX fixture_invoice_period ON invoices(customer_id,billing_period)")
        self.old_invoice=self.db.execute("SELECT * FROM invoices WHERE id=1").fetchone()
        self.before_customers=self.db.execute("PRAGMA table_info(customers)").fetchall()
        for filename in ["2026-12-28-activation-discount-compatibility.sql","2026-12-29-vat-preset-review.sql"]:
            self.db.executescript((ROOT/"migrations"/filename).read_text())
        self.db.execute("INSERT INTO customer_release_fields(customer_id,tenant_id,discount_type,discount_value,vat_enabled) VALUES(1,'fixture','fixed',100,1)")
        self.db.execute("CREATE TABLE payments(invoice_id INTEGER,amount REAL)")
        self.db.execute("INSERT INTO payments VALUES(1,500)")
        self.db.execute("INSERT INTO invoices(customer_id,package_id,billing_period,amount,status) VALUES(2,2,'2026-01',300,'unpaid')")
    def issue(self,month,amount=500,activation=False):
        row=self.db.execute("INSERT INTO invoices(customer_id,package_id,billing_period,billing_run_id,amount,status,permanent_discount_pending) VALUES(1,1,?,?,?,?,?)",(month,"activation-unique" if activation else "manual",amount,"unpaid",0 if activation else 1))
        return self.db.execute("SELECT base_amount,discount_amount,net_amount,vat_amount,vat_rate,vat_mode,amount,status FROM invoices WHERE id=?",(row.lastrowid,)).fetchone()
    def test_policy_precedence_and_historical(self):
        self.assertEqual(self.issue("2026-02"),(500,100,400,20,5,"excluded",420,"unpaid"))
        self.db.execute("UPDATE package_configuration_details SET vat_mode='included' WHERE package_id=1")
        self.assertEqual(self.issue("2026-03"),(500,100,380.95,19.05,5,"included",400,"unpaid"))
        self.db.execute("UPDATE customer_release_fields SET vat_rate_override=7.5,vat_mode_override='excluded' WHERE customer_id=1")
        self.assertEqual(self.issue("2026-04",activation=True),(500,100,400,30,7.5,"excluded",430,"unpaid"))
        self.db.execute("UPDATE customer_release_fields SET vat_rate_override=0,vat_mode_override='included' WHERE customer_id=1")
        self.assertEqual(self.issue("2026-05"),(500,100,400,0,0,"included",400,"unpaid"))
        self.db.execute("UPDATE customer_release_fields SET vat_enabled=0 WHERE customer_id=1")
        self.assertEqual(self.issue("2026-06"),(500,100,400,0,0,None,400,"unpaid"))
        self.assertEqual(self.db.execute("SELECT * FROM invoices WHERE id=1").fetchone(),self.old_invoice+(None,))
        self.assertEqual(self.db.execute("SELECT amount FROM payments WHERE invoice_id=1").fetchone(),(500,))
        self.assertEqual(self.db.execute("SELECT amount,status,vat_amount FROM invoices WHERE customer_id=2 AND billing_period='2026-01'").fetchone(),(300,"unpaid",None))
        self.assertEqual(self.db.execute("SELECT amount,vat_amount FROM invoices WHERE customer_id=1 AND billing_period='2026-02'").fetchone(),(420,20))
        self.assertEqual(self.db.execute("PRAGMA table_info(customers)").fetchall(),self.before_customers)
        for table in ["customers","invoices","customer_release_fields","package_configuration_details"]:
            self.assertLessEqual(len(self.db.execute("PRAGMA table_info("+table+")").fetchall()),100)
    def test_rounding_duplicate_and_foreign_tenant(self):
        self.db.execute("UPDATE customer_release_fields SET discount_value=0,vat_rate_override=5,vat_mode_override='included' WHERE customer_id=1")
        self.assertEqual(self.issue("2026-02",amount=.10,activation=True),(.10,0,.10,0,5,"included",.10,"unpaid"))
        self.assertEqual(self.issue("2026-03",amount=.11),(.11,0,.10,.01,5,"included",.11,"unpaid"))
        with self.assertRaises(sqlite3.IntegrityError):self.issue("2026-03",amount=500,activation=True)
        self.assertEqual(self.db.execute("SELECT count(*) FROM invoices WHERE customer_id=1 AND billing_period='2026-03'").fetchone(),(1,))
        with self.assertRaises(sqlite3.IntegrityError):self.db.execute("UPDATE customer_release_fields SET tenant_id='foreign' WHERE customer_id=1")
        with self.assertRaises(sqlite3.IntegrityError):self.db.execute("UPDATE customer_release_fields SET vat_rate_override=101 WHERE customer_id=1")
        self.assertEqual(self.db.execute("SELECT vat_rate_override FROM customer_release_fields WHERE customer_id=1").fetchone(),(5,))
if __name__=="__main__":unittest.main()
