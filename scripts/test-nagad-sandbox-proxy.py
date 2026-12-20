import importlib.util
import json
import sqlite3
from pathlib import Path
root=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("nagad_sandbox",root/"containers/payment-backup/nagad_sandbox.py")
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
def req(**data):
    return m.nagad_sandbox_forward(json.dumps(data).encode())
origin="http://sandbox.mynagad.com:10080"
for wrong in ("https://api.mynagad.com","http://localhost:10080",origin+"/","http://sandbox.mynagad.com:80"):
    assert req(apiOrigin=wrong,operation="health")[0]==400
assert req(apiOrigin=origin,operation="health")[0]==200
assert req(apiOrigin=origin,operation="unsupported",apiVersion="v-0.2.0",clientIp="1.1.1.1")[0]==400
db=sqlite3.connect(":memory:")
db.executescript("CREATE TABLE invoices(id INTEGER PRIMARY KEY,status TEXT);INSERT INTO invoices VALUES(1,'unpaid');")
sql=(root/"migrations/2026-12-21-nagad-sandbox.sql").read_text()
db.executescript(sql);db.executescript(sql)
assert db.execute("SELECT status FROM invoices").fetchone()==("unpaid",)
assert len(db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'nagad_sandbox_%'").fetchall())==3
print("PASS Nagad sandbox-only proxy destination, operation scope, additive migration; no provider network")
