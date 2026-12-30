from pathlib import Path
import sqlite3
db=sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY,customer_id,pop_id,status,settlement_mode,verified_at,verification_source,transaction_id,currency,amount);
CREATE TABLE expired_portal_reseller_customers(tenant_id,customer_id,reseller_id);
CREATE TABLE staff(id INTEGER PRIMARY KEY);
""")
db.executescript(Path("migrations/2026-11-30-reseller-wallets.sql").read_text())
db.executescript("""
INSERT INTO reseller_wallet_installation VALUES(1,'tenant');
INSERT INTO reseller_wallets(tenant_id,scope,mode,rate_bps,credit_limit_minor,enabled) VALUES('tenant','pop:1','prepaid',1500,0,1),('tenant','reseller:5','postpaid',2000,3000,1);
INSERT INTO expired_portal_reseller_customers VALUES('tenant',2,5);
INSERT INTO payment_settlements VALUES(1,1,1,'pending','auto',NULL,NULL,'tx-1','BDT',100.01);
INSERT INTO payment_settlements VALUES(2,2,1,'auto_settled','auto','today','verified','tx-2','BDT',123.45);
UPDATE payment_settlements SET status='auto_settled',verified_at='today',verification_source='verified' WHERE id=1;
UPDATE payment_settlements SET status='auto_settled' WHERE id=1;
""")
assert db.execute("SELECT scope,delta_minor,tenant_minor FROM reseller_wallet_entries JOIN reseller_wallets ON wallet_id=reseller_wallets.id ORDER BY scope").fetchall()==[("pop:1",1500,8501),("reseller:5",2469,9876)]
db.execute("INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(2,'charge','charge',-5469)")
for wallet,delta in [(1,-1501),(2,-1)]:
    try:db.execute("INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(?,'extra','charge',?)",(wallet,delta))
    except sqlite3.IntegrityError:pass
    else:raise AssertionError("credit floor")
db.execute("UPDATE reseller_wallets SET enabled=0 WHERE id=2")
db.execute("INSERT INTO payment_settlements VALUES(3,2,1,'auto_settled','auto','today','verified','tx-3','BDT',12.00)")
db.execute("INSERT INTO payment_settlements VALUES(4,1,1,'auto_settled','auto',NULL,NULL,'tx-4','BDT',12.00)")
assert db.execute("SELECT count(*) FROM reseller_wallet_entries WHERE kind='commission'").fetchone()==(2,)
print("Verified settlement split, rounding, reseller priority, retry, disabled wallet and credit floor passed")
db.executescript("""
ALTER TABLE staff ADD COLUMN is_active INTEGER;
ALTER TABLE staff ADD COLUMN role TEXT;
CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
CREATE TABLE finance_accounts(id INTEGER PRIMARY KEY,account_name TEXT,branch_id INTEGER,pop_id INTEGER,status TEXT);
CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by,created_at,branch_id,pop_id);
INSERT INTO staff VALUES(10,1,'admin'),(11,1,'admin');
INSERT INTO staff_branch_scopes VALUES(11,1,NULL);
INSERT INTO finance_accounts VALUES(2,'Main',NULL,NULL,'active'),(3,'Branch',1,NULL,'active');
""")
db.executescript(Path("migrations/2026-12-01-wallet-credit-returns.sql").read_text())
def claw(ref,amount,actor=10,account=2,tenant="tenant"):
    db.execute("""INSERT INTO reseller_wallet_clawbacks(tenant_id,wallet_id,reference,amount_minor,account_id,actor_id,reason)
      VALUES(?,1,?,?,?,?, 'Unused funds') ON CONFLICT(tenant_id,reference) DO NOTHING""",(tenant,ref,amount,account,actor))
claw("return",1000)
claw("return",1000)
assert db.execute("SELECT amount,entry_type FROM finance_ledger_entries").fetchall()==[(10,"BALANCE_CLAWBACK")]
assert db.execute("SELECT sum(delta_minor) FROM reseller_wallet_entries WHERE wallet_id=1").fetchone()==(500,)
for args in [("excess",501),("scoped",1,11),("branch",1,10,3),("other",1,10,2,"other-tenant")]:
    try:claw(*args)
    except sqlite3.IntegrityError:pass
    else:raise AssertionError(args)
for sql in ["DELETE FROM reseller_wallet_clawbacks","UPDATE reseller_wallet_clawbacks SET reason='changed'",
            "UPDATE finance_ledger_entries SET amount=1","DELETE FROM reseller_wallet_entries WHERE ref LIKE 'clawback:%'"]:
    try:db.execute(sql)
    except sqlite3.IntegrityError:pass
    else:raise AssertionError(sql)
db.execute("UPDATE reseller_wallets SET credit_limit_minor=0 WHERE id=2")
assert db.execute("SELECT sum(delta_minor) FROM reseller_wallet_entries WHERE wallet_id=2").fetchone()==(-3000,)
db.execute("UPDATE reseller_wallets SET enabled=1,credit_limit_minor=100000,credit_expires_ms=1 WHERE id=2")
try:db.execute("INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(2,'expired','charge',-1)")
except sqlite3.IntegrityError:pass
else:raise AssertionError("expired credit")
print("Clawback replay, positive balance ceiling, ISP posting, immutable reason, tenant/branch checks and credit expiry passed")

db.execute("CREATE TABLE enterprise_staff_scopes(staff_id INTEGER)")
migration = Path("migrations/2026-12-03-clawback-reversals.sql").read_text()
db.executescript(migration)
db.executescript(migration)
for tenant,actor in [("other",10),("tenant",11)]:
    try:db.execute("INSERT INTO reseller_wallet_clawback_reversals VALUES(1,?,?,'correction',CURRENT_TIMESTAMP)",(tenant,actor))
    except sqlite3.IntegrityError:pass
    else:raise AssertionError("reversal scope")
for _ in range(2):
    db.execute("INSERT INTO reseller_wallet_clawback_reversals(clawback_id,tenant_id,actor_id,reason) VALUES(1,'tenant',10,'correction') ON CONFLICT DO NOTHING")
assert db.execute("SELECT SUM(delta_minor) FROM reseller_wallet_entries WHERE wallet_id=1").fetchone()==(1500,)
assert db.execute("SELECT direction,amount FROM finance_ledger_entries ORDER BY id").fetchall()==[('in',10),('out',10)]
for sql in ["DELETE FROM reseller_wallet_clawback_reversals","DELETE FROM reseller_wallet_entries WHERE ref='clawback-reversal:1'","DELETE FROM finance_ledger_entries WHERE direction='out'"]:
    try:db.execute(sql)
    except sqlite3.IntegrityError:pass
    else:raise AssertionError(sql)
print("Atomic clawback reversal, replay, tenant scope and immutable ledger passed")

# Use the actual immutable wallet and expiry gates in a separate synthetic DB.
from tempfile import TemporaryDirectory
from concurrent.futures import ThreadPoolExecutor

def service_fixture(path):
    connection=sqlite3.connect(path,timeout=10)
    connection.executescript("""
    PRAGMA foreign_keys=ON;
    CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY,customer_id,pop_id,status,settlement_mode,verified_at,verification_source,transaction_id,currency,amount);
    CREATE TABLE expired_portal_reseller_customers(tenant_id,customer_id,reseller_id);
    CREATE TABLE staff(id INTEGER PRIMARY KEY,is_active,role);
    CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
    CREATE TABLE finance_accounts(id INTEGER PRIMARY KEY,account_name,branch_id,pop_id,status);
    CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by,created_at,branch_id,pop_id);
    CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);
    CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER,pop_id INTEGER);
    CREATE TABLE customers(id INTEGER PRIMARY KEY,status,billing_status,client_type,monthly_bill,is_vip,expire_date,connection_date,package_id,mikrotik_router_id,archived_at);
    CREATE TABLE packages(id INTEGER PRIMARY KEY,duration_days,is_active,mikrotik_router_id);
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id,pop_id,is_active);
    CREATE TABLE customer_network_devices(customer_id,router_id,status);
    CREATE TABLE mikrotik_managed_routers(router_id,tenant_id);
    CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id,status,archived_at);
    CREATE TABLE bw_resellers(id INTEGER PRIMARY KEY,status);
    CREATE TABLE tariff_merchant_owners(merchant_id INTEGER PRIMARY KEY,owner);
    CREATE TABLE wallet_service_permissions(tenant_id,scope,minus_create,minus_renew);
    CREATE TABLE invoice_tariff_settlements(invoice_id);
    CREATE TABLE invoices(id PRIMARY KEY,customer_id);
    CREATE TABLE package_tariff_rates(package_id,scope,buy_minor,sell_minor,use_global,PRIMARY KEY(package_id,scope));
    INSERT INTO staff VALUES(10,1,'admin');
    INSERT INTO packages VALUES(1,30,1,11),(2,30,1,22),(3,30,1,11);
    INSERT INTO pops VALUES(1,1,'active',NULL),(2,2,'active',NULL);
    INSERT INTO bw_resellers VALUES(5,'active');
    INSERT INTO erp_mikrotik_routers VALUES(11,1,1,1),(22,2,2,1);
    INSERT INTO package_tariff_rates VALUES(1,'global',500,1000,0),(1,'pop:1',300,1001,0),(2,'global',600,1200,0),(1,'branch:1',400,1000,0);
    """)
    for file in ['2026-11-30-reseller-wallets.sql','2026-12-01-wallet-credit-returns.sql','2026-12-03-clawback-reversals.sql','2026-12-03-wallet-unused-returns.sql','2026-12-29-wallet-service-debits-review.sql']:
        connection.executescript(Path('migrations',file).read_text())
    connection.executescript("""
    INSERT INTO reseller_wallet_installation VALUES(1,'tenant-a');
    INSERT INTO reseller_wallets(id,tenant_id,scope,mode,rate_bps,credit_limit_minor,enabled) VALUES
    (1,'tenant-a','pop:1','prepaid',0,0,1),(2,'tenant-a','pop:2','postpaid',0,500,1),(3,'tenant-a','reseller:5','prepaid',0,0,1);
    INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,actor_id) VALUES(1,'operator:opening','funding',1000,10),(2,'operator:opening','funding',100,10),(3,'operator:opening','funding',500,10);
    """)
    return connection

def service_activate(connection,customer,package=1,state='active',billing='active',vip=0):
    connection.execute("""INSERT INTO customers VALUES(?,?,?,'regular',100,?,date('now','+6 hours','+30 days'),date('now','+6 hours'),?,NULL,NULL)""",
                       (customer,state,billing,vip,package))

def balance(connection,wallet=1):
    return connection.execute("SELECT coalesce(sum(delta_minor),0) FROM reseller_wallet_entries WHERE wallet_id=?",(wallet,)).fetchone()[0]

def reject(connection,sql,values=()):
    try:
        connection.execute(sql,values)
    except sqlite3.IntegrityError:
        return
    raise AssertionError(sql)

with TemporaryDirectory() as temp:
    path=Path(temp,'wallet.db')
    svc=service_fixture(path)
    service_activate(svc,1)
    assert balance(svc)==1000, 'OFF must not post'
    # OFF does not expand the existing ledger mutation semantics. Synthetic
    # throwaway ordinary rows only; never a production data-cleanup operation.
    svc.execute("SAVEPOINT legacy_compatibility")
    svc.execute("UPDATE reseller_wallets SET rate_bps=1000 WHERE id=1")
    svc.execute("INSERT INTO payment_settlements VALUES(77,1,1,'auto_settled','auto','today','verified','fixture-77','BDT',10.00)")
    svc.execute("INSERT OR IGNORE INTO payment_settlements VALUES(77,1,1,'auto_settled','auto','today','verified','fixture-77','BDT',10.00)")
    assert svc.execute("SELECT delta_minor,tenant_minor FROM reseller_wallet_entries WHERE ref='settlement:77'").fetchall()==[(100,900)]
    svc.execute("INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(1,'operator:compat','funding',7)")
    svc.execute("INSERT OR IGNORE INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(1,'operator:compat','funding',99)")
    assert svc.execute("SELECT delta_minor FROM reseller_wallet_entries WHERE ref='operator:compat'").fetchone()==(7,)
    svc.execute("UPDATE reseller_wallet_entries SET delta_minor=8 WHERE ref='operator:compat'")
    reject(svc,"UPDATE reseller_wallet_entries SET ref='service-cycle:99:1:2099-01-01' WHERE ref='operator:compat'")
    svc.execute("INSERT OR REPLACE INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(1,'operator:compat','funding',9)")
    assert svc.execute("SELECT delta_minor FROM reseller_wallet_entries WHERE ref='operator:compat'").fetchone()==(9,)
    svc.execute("DELETE FROM reseller_wallet_entries WHERE ref='operator:compat'")
    assert svc.execute("SELECT count(*) FROM reseller_wallet_entries WHERE ref='operator:compat'").fetchone()==(0,)
    for protected in ('clawback:fixture','clawback-reversal:fixture','unused-return:fixture'):
        svc.execute("INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(1,?,'funding',1)",(protected,))
        reject(svc,"UPDATE reseller_wallet_entries SET delta_minor=2 WHERE ref=?",(protected,))
        reject(svc,"DELETE FROM reseller_wallet_entries WHERE ref=?",(protected,))
    svc.execute("ROLLBACK TO legacy_compatibility")
    svc.execute("RELEASE legacy_compatibility")
    assert balance(svc)==1000

    reject(svc,"INSERT INTO wallet_service_debit_policy(wallet_id,tenant_id,enabled,revision,updated_by) VALUES(1,'wrong-tenant',1,1,10)")
    svc.execute("INSERT INTO staff VALUES(12,1,'staff')")
    reject(svc,"INSERT INTO wallet_service_debit_policy(wallet_id,tenant_id,enabled,revision,updated_by) VALUES(1,'tenant-a',1,1,12)")
    svc.execute("INSERT INTO wallet_service_debit_policy(wallet_id,tenant_id,enabled,revision,updated_by) VALUES(1,'tenant-a',1,1,10)")
    service_activate(svc,2,state='active',billing='pending')
    assert balance(svc)==1000
    svc.execute("UPDATE customers SET billing_status='active' WHERE id=2")
    assert balance(svc)==700
    svc.execute("UPDATE customers SET status='inactive' WHERE id=2")
    svc.execute("UPDATE customers SET status='active' WHERE id=2")
    assert balance(svc)==700,'same service period must not debit twice'
    service_activate(svc,3,vip=1)
    assert balance(svc)==700
    # Staff renewal is an update plus one service request in the same transaction.
    before=svc.execute("SELECT expire_date FROM customers WHERE id=2").fetchone()[0]
    svc.commit()
    with svc:
        svc.execute("UPDATE customers SET expire_date=date(expire_date,'+30 days') WHERE id=2")
        svc.execute("INSERT INTO wallet_service_debit_request VALUES(2,?,10)",(before,))
    assert balance(svc)==400
    renewed=svc.execute("SELECT expire_date FROM customers WHERE id=2").fetchone()[0]
    svc.execute("INSERT INTO wallet_service_debit_request VALUES(2,?,10)",(before,))
    assert balance(svc)==400
    reject(svc,"UPDATE reseller_wallet_entries SET delta_minor=0 WHERE ref LIKE 'service-cycle:%'")
    reject(svc,"DELETE FROM reseller_wallet_entries WHERE ref LIKE 'service-cycle:%'")
    reject(svc,"INSERT INTO tariff_merchant_owners VALUES(1,'local')")
    # A failed renewal rolls back the expiry change too.
    svc.commit()
    try:
        with svc:
            svc.execute("UPDATE customers SET expire_date=date(expire_date,'+60 days') WHERE id=2")
            svc.execute("INSERT INTO wallet_service_debit_request VALUES(2,?,10)",(renewed,))
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("unreviewed term")
    assert svc.execute("SELECT expire_date FROM customers WHERE id=2").fetchone()==(renewed,)
    assert balance(svc)==400
    # Only one of two concurrent 300-paisa charges fits a 400-paisa balance.
    svc.commit()
    def contender(customer):
        session=sqlite3.connect(path,timeout=10)
        try:
            with session:
                service_activate(session,customer)
            return True
        except sqlite3.IntegrityError:
            return False
        finally:
            session.close()
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(contender,[4,5]))==[False,True]
    assert balance(svc)==100
    assert svc.execute("SELECT count(*) FROM customers WHERE id IN(4,5)").fetchone()==(1,)
    reject(svc,"UPDATE customers SET status='active',billing_status='active',is_vip=0 WHERE id=3")
    # Credit limit and expiry use the existing ledger triggers, not a second balance.
    svc.execute("INSERT INTO wallet_service_debit_policy(wallet_id,tenant_id,enabled,revision,updated_by) VALUES(2,'tenant-a',1,1,10)")
    svc.execute("INSERT INTO wallet_service_permissions VALUES('tenant-a','pop:2',0,1)")
    try:service_activate(svc,6,2)
    except sqlite3.IntegrityError:pass
    else:raise AssertionError("legacy minus-create prohibition ignored")
    svc.execute("UPDATE wallet_service_permissions SET minus_create=1 WHERE scope='pop:2'")
    service_activate(svc,6,2)
    assert balance(svc,2)==-500
    reject(svc,"UPDATE wallet_service_debit_policy SET tenant_id='tenant-b',revision=2 WHERE wallet_id=2")
    svc.execute("UPDATE reseller_wallets SET credit_expires_ms=1,credit_limit_minor=5000 WHERE id=2")
    try:service_activate(svc,7,2)
    except sqlite3.IntegrityError:pass
    else:raise AssertionError("expired credit bypass")
    # Explicit reseller identity takes priority rather than charging both owners.
    svc.execute("INSERT INTO wallet_service_debit_policy(wallet_id,tenant_id,enabled,revision,updated_by) VALUES(3,'tenant-a',1,1,10)")
    service_activate(svc,8,state='active',billing='pending')
    svc.execute("INSERT INTO expired_portal_reseller_customers VALUES('tenant-a',8,5)")
    svc.execute("UPDATE customers SET billing_status='active' WHERE id=8")
    assert balance(svc,3)==200 and balance(svc)==100
    # Unmapped package tariff, mismatched device and foreign ownership fail closed.
    service_activate(svc,9,3,state='active',billing='pending')
    reject(svc,"UPDATE customers SET billing_status='active' WHERE id=9")
    service_activate(svc,10,state='active',billing='pending')
    svc.execute("INSERT INTO customer_network_devices VALUES(10,22,'active')")
    reject(svc,"UPDATE customers SET billing_status='active' WHERE id=10")
    svc.execute("UPDATE reseller_wallets SET enabled=0 WHERE id=1")
    assert svc.execute("SELECT enabled FROM wallet_service_debit_policy WHERE wallet_id=1").fetchone()==(0,)
    service_activate(svc,11)
    assert balance(svc)==100
    svc.execute("UPDATE wallet_service_debit_policy SET enabled=0,revision=revision+1 WHERE enabled=1")
    svc.execute("INSERT INTO tariff_merchant_owners VALUES(1,'local')")
    svc.execute("UPDATE reseller_wallets SET enabled=1 WHERE id=1")
    reject(svc,"UPDATE wallet_service_debit_policy SET enabled=1,revision=revision+1 WHERE wallet_id=1")
    svc.close()

print("PASS service debit OFF, pending/activation, tariff precedence, renewal replay/rollback, parallel credit race, ownership, credit expiry, immutable ledger and provider conflict")

with TemporaryDirectory() as temp:
    svc=service_fixture(Path(temp,'price.db'))
    svc.execute("INSERT INTO staff VALUES(11,1,'admin')")
    svc.execute("INSERT INTO staff_direct_pop_scopes VALUES(11,1)")
    reject(svc,"INSERT INTO wallet_service_debit_policy(wallet_id,tenant_id,enabled,revision,updated_by) VALUES(1,'tenant-a',1,1,11)")
    svc.execute("INSERT INTO wallet_service_debit_policy(wallet_id,tenant_id,enabled,updated_by,buy_mode,buy_value) VALUES(1,'tenant-a',1,10,'percent',5000)")
    service_activate(svc,101)
    assert balance(svc)==499, '50% of 1001 sell rounds 501 paisa'
    row=svc.execute("SELECT buy_mode,buy_value,sell_minor,charged_minor FROM wallet_service_debit_evidence WHERE customer_id=101").fetchone()
    assert row==('percent',5000,1001,501)
    svc.execute("UPDATE wallet_service_debit_policy SET buy_mode='fixed',buy_value=250,revision=revision+1 WHERE wallet_id=1")
    service_activate(svc,102)
    assert balance(svc)==249
    assert svc.execute("SELECT charged_minor FROM wallet_service_debit_evidence WHERE customer_id=101").fetchone()==(501,)
    assert svc.execute("SELECT buy_mode,buy_value,sell_minor,charged_minor FROM wallet_service_debit_evidence WHERE customer_id=102").fetchone()==('fixed',250,1001,250)
    reject(svc,"UPDATE wallet_service_debit_evidence SET charged_minor=1")
    reject(svc,"DELETE FROM wallet_service_debit_evidence WHERE customer_id=101")
    # SQLite's REPLACE may skip DELETE triggers when recursive triggers are OFF.
    # Test both modes, same key, explicit ID/rowid collision and second wallet.
    entry=svc.execute("SELECT e.id,e.wallet_id,e.ref FROM reseller_wallet_entries e JOIN wallet_service_debit_evidence v ON v.wallet_id=e.wallet_id AND v.ref=e.ref WHERE v.customer_id=101").fetchone()
    original_entries=svc.execute("SELECT * FROM reseller_wallet_entries ORDER BY id").fetchall()
    original_evidence=svc.execute("SELECT rowid,* FROM wallet_service_debit_evidence ORDER BY rowid").fetchall()
    def immutable_reject(sql,values=()):
        try: svc.execute(sql,values)
        except sqlite3.IntegrityError as error:
            assert 'immutable service debit' in str(error),str(error)
        else: raise AssertionError(sql)

    for recursive in (0,1):
        svc.execute(f"PRAGMA recursive_triggers={recursive}")
        assert svc.execute("PRAGMA recursive_triggers").fetchone()==(recursive,)
        immutable_reject("INSERT OR REPLACE INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(?,?,'charge',-1)",entry[1:])
        immutable_reject("INSERT OR REPLACE INTO reseller_wallet_entries(id,wallet_id,ref,kind,delta_minor) VALUES(?,?,'operator:collision','funding',1)",entry[:2])
        immutable_reject("INSERT OR REPLACE INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(3,?,'charge',-1)",(entry[2],))
        immutable_reject("INSERT OR REPLACE INTO wallet_service_debit_evidence(wallet_id,ref,tenant_id,customer_id,package_id,expires_on,buy_mode,buy_value,sell_minor,charged_minor) SELECT wallet_id,ref,tenant_id,customer_id,package_id,expires_on,buy_mode,buy_value,sell_minor,1 FROM wallet_service_debit_evidence WHERE customer_id=101")
        # A fresh composite key with a valid parent isolates rowid-only REPLACE.
        svc.execute("SAVEPOINT evidence_rowid_collision")
        svc.execute("INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(1,'service-cycle:999:1:2099-01-01','charge',-1)")
        immutable_reject("INSERT OR REPLACE INTO wallet_service_debit_evidence(rowid,wallet_id,ref,tenant_id,customer_id,package_id,expires_on,buy_mode,buy_value,sell_minor,charged_minor) SELECT rowid,1,'service-cycle:999:1:2099-01-01',tenant_id,999,1,'2099-01-01','fixed',1,200,1 FROM wallet_service_debit_evidence WHERE customer_id=101")
        svc.execute("ROLLBACK TO evidence_rowid_collision")
        svc.execute("RELEASE evidence_rowid_collision")
        assert svc.execute("SELECT * FROM reseller_wallet_entries ORDER BY id").fetchall()==original_entries
        assert svc.execute("SELECT rowid,* FROM wallet_service_debit_evidence ORDER BY rowid").fetchall()==original_evidence
    # Native repeated entitlement uses its NOT EXISTS fence, rather than a
    # conflicting direct insert; legacy INSERT OR IGNORE retry above remains valid.
    svc.execute("UPDATE customers SET status='inactive' WHERE id=101")
    svc.execute("UPDATE customers SET status='active' WHERE id=101")
    assert svc.execute("SELECT * FROM reseller_wallet_entries ORDER BY id").fetchall()==original_entries
    assert svc.execute("SELECT rowid,* FROM wallet_service_debit_evidence ORDER BY rowid").fetchall()==original_evidence

    # A transferred customer cannot charge another wallet for the same entitlement.
    svc.execute("INSERT INTO wallet_service_debit_policy(wallet_id,tenant_id,enabled,updated_by) VALUES(3,'tenant-a',1,10)")
    svc.execute("INSERT INTO expired_portal_reseller_customers VALUES('tenant-a',101,5)")
    svc.execute("UPDATE customers SET status='inactive' WHERE id=101")
    reject(svc,"UPDATE customers SET status='active' WHERE id=101")
    assert balance(svc,3)==500
    assert svc.execute("SELECT count(*) FROM wallet_service_debit_evidence WHERE customer_id=101").fetchone()==(1,)
    # New fixed terms above the actual package sell rate abort, no debit/customer created.
    svc.execute("UPDATE wallet_service_debit_policy SET buy_value=1100,revision=revision+1 WHERE wallet_id=1")
    try: service_activate(svc,103)
    except sqlite3.IntegrityError: pass
    else: raise AssertionError('buy exceeds sell')
    assert svc.execute("SELECT count(*) FROM customers WHERE id=103").fetchone()==(0,)
    assert balance(svc)==249
    svc.execute("UPDATE wallet_service_debit_policy SET enabled=0,revision=revision+1 WHERE wallet_id=1")
    service_activate(svc,104)
    assert balance(svc)==249
    svc.close()
print("PASS fixed/percent integer paisa rounding, price snapshots, scoped service-cycle/evidence immutability including REPLACE (both trigger modes), legacy retry/mutation compatibility, direct-scope denial, cross-wallet replay and OFF")

# Exact-owner precedence and fallback must work on Python 3.13 / SQLite 3.46
# as well as newer SQLite. A decoy reseller and unrelated POP cannot win.
with TemporaryDirectory() as temp:
    svc=service_fixture(Path(temp,'scope-precedence.db'))
    svc.execute("INSERT INTO bw_resellers VALUES(6,'active')")
    svc.execute("INSERT INTO reseller_wallets(id,tenant_id,scope,mode,rate_bps,credit_limit_minor,enabled) VALUES(4,'tenant-a','reseller:6','prepaid',0,0,1)")
    svc.execute("INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(4,'operator:opening','funding',1000)")
    for wallet in (1,3,4):
        svc.execute("INSERT INTO wallet_service_debit_policy(wallet_id,tenant_id,enabled,updated_by) VALUES(?,'tenant-a',1,10)",(wallet,))
    def activate_reseller(customer):
        service_activate(svc,customer,state='active',billing='pending')
        svc.execute("INSERT INTO expired_portal_reseller_customers VALUES('tenant-a',?,5)",(customer,))
        svc.execute("UPDATE customers SET billing_status='active' WHERE id=?",(customer,))
    def chosen(customer):
        return svc.execute("SELECT wallet_id,sell_minor,charged_minor FROM wallet_service_debit_evidence WHERE customer_id=?",(customer,)).fetchall()
    activate_reseller(201)
    assert chosen(201)==[(3,1001,300)]
    assert [balance(svc,i) for i in (1,2,3,4)]==[1000,100,200,1000]
    svc.execute("UPDATE wallet_service_debit_policy SET enabled=0,revision=revision+1 WHERE wallet_id=3")
    activate_reseller(202)
    assert chosen(202)==[(1,1001,300)]
    svc.execute("UPDATE wallet_service_debit_policy SET enabled=1,revision=revision+1 WHERE wallet_id=3")
    svc.execute("UPDATE reseller_wallets SET enabled=0 WHERE id=3")
    activate_reseller(203)
    assert chosen(203)==[(1,1001,300)]
    svc.execute("UPDATE wallet_service_debit_policy SET enabled=0,revision=revision+1 WHERE wallet_id=1")
    activate_reseller(204)
    assert chosen(204)==[]
    assert [balance(svc,i) for i in (1,2,3,4)]==[400,100,200,1000]
    svc.close()
print("PASS exact reseller precedence, disabled policy/wallet POP fallback, unrelated reseller/POP exclusion, OFF and tariff identity on SQLite",sqlite3.sqlite_version)
