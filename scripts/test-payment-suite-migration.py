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
