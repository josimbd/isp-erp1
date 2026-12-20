import sqlite3
from pathlib import Path
root=Path(__file__).resolve().parents[1]
db=sqlite3.connect(":memory:")
for file in ("2026-12-20-bkash-tokenized-v2.sql","2026-12-20-bkash-v2-credential-controls.sql"):
    db.executescript((root/"migrations"/file).read_text())
def put(order,status,invoice=1):
    db.execute("""INSERT INTO bkash_v2_transactions(merchant_invoice_number,tenant_id,environment,invoice_id,customer_id,merchant_account_id,payer_reference,amount_minor,callback_key,status,created_at_ms,updated_at_ms) VALUES(?, 'test','live',?,1,1,?,100,?,?,0,0)""",(order,invoice,order,order,status))
db.executescript((root/"migrations"/"2026-12-20-payment-suite.sql").read_text())
put("one","settled")
put("two","creating")
try:
    put("three","creating")
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Concurrent checkout allowed")
db.executescript((root/"migrations"/"2026-12-20-payment-suite.sql").read_text())
assert not db.execute("SELECT 1 FROM sqlite_schema WHERE name='bkash_v2_live_invoice_active'").fetchone()
assert db.execute("SELECT 1 FROM sqlite_schema WHERE name='bkash_v2_live_invoice_inflight'").fetchone()
print("PASS: repeat migration, prior settled order retained, concurrent active orders denied")

# Also exercise the canonical planner on an installation where V2 and suite
# are both pending in one release, then a repeat and a broken index readback.
import importlib.util
spec=importlib.util.spec_from_file_location("fixture_planner",root/"scripts/collector-release-plan.py")
planner=importlib.util.module_from_spec(spec)
spec.loader.exec_module(planner)
planner.RELEASE=(*planner.BKASH_V2,planner.PAYMENT_SUITE)
cx=sqlite3.connect(":memory:")
cx.executescript("CREATE TABLE customers(id INTEGER PRIMARY KEY);CREATE TABLE invoices(id INTEGER PRIMARY KEY);CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY);CREATE TABLE d1_migrations(name TEXT PRIMARY KEY);")
for statement in planner.plan_statements(cx):
    cx.execute(statement)
assert not planner.plan_statements(cx)
cx.execute("DROP INDEX bkash_v2_live_invoice_inflight")
try:
    planner.plan_statements(cx)
except ValueError:
    print("PASS: canonical planner replay and damaged replacement fails closed")
else:
    raise AssertionError("Missing replacement index accepted")
