from pathlib import Path
import sqlite3
db=sqlite3.connect(":memory:")
db.executescript((Path(__file__).resolve().parents[1]/"review/dedicated-fleet/schema.sql").read_text())
def insert(owner, installation, request, domain):
    db.execute("INSERT INTO fleet_installations(owner_tenant,install_id,request_key,company,domain,account_id,zone_id,consent_ref,expires_on,module_limits,auto_update,request_digest,registered_by,created_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
               (owner,installation,request,"Synthetic",domain,"a"*32,"b"*32,"case","2099-01-01","{}",0,"c"*64,1,1))
insert("owner-a","id-a","req-a","isp.example.invalid")
assert db.execute("SELECT count(*) FROM fleet_events").fetchone()==(1,)
try: insert("owner-a","id-b","req-a","other.example.invalid")
except sqlite3.IntegrityError: pass
else: raise AssertionError("duplicate request")
try: insert("owner-b","id-c","req-c","isp.example.invalid")
except sqlite3.IntegrityError: pass
else: raise AssertionError("duplicate domain")
db.execute("INSERT INTO fleet_vault VALUES(?,?,?,?)",("owner-a","id-a","fixture-iv","ciphertext-only"))
try: db.execute("INSERT INTO fleet_vault VALUES(?,?,?,?)",("owner-b","id-a","iv","cipher"))
except sqlite3.IntegrityError: pass
else: raise AssertionError("cross owner vault")
db.execute("INSERT INTO fleet_plans(owner_tenant,install_id,plan_id,source_sha,source_tree,manifest_sha256,plan_digest,created_ms) VALUES(?,?,?,?,?,?,?,?)",("owner-a","id-a","plan","a"*40,"b"*40,"c"*64,"d"*64,2))
assert db.execute("UPDATE fleet_plans SET status='APPROVED_HOLD',approved_by=2,approved_ms=3 WHERE owner_tenant=? AND install_id=? AND plan_id=? AND status='PREVIEW_HOLD'",("owner-b","id-a","plan")).rowcount==0
assert db.execute("UPDATE fleet_plans SET status='APPROVED_HOLD',approved_by=2,approved_ms=3 WHERE owner_tenant=? AND install_id=? AND plan_id=? AND status='PREVIEW_HOLD'",("owner-a","id-a","plan")).rowcount==1
assert db.execute("UPDATE fleet_plans SET status='APPROVED_HOLD',approved_by=2,approved_ms=3 WHERE owner_tenant=? AND install_id=? AND plan_id=? AND status='PREVIEW_HOLD'",("owner-a","id-a","plan")).rowcount==0
assert db.execute("SELECT stage FROM fleet_events ORDER BY event_id").fetchall()==[("REGISTERED_UNVERIFIED",),("PREVIEW_HOLD",),("APPROVED_HOLD",)]
for sql in ["UPDATE fleet_plans SET status='DEPLOYED'","UPDATE fleet_plans SET source_sha='wrong'"]:
    try: db.execute(sql)
    except sqlite3.IntegrityError: pass
    else: raise AssertionError("illegal transition")
print("PASS isolated SQLite registration, scope, idempotency and durable HOLD ledger (10 assertions)")
