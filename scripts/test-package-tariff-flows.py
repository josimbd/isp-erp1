from pathlib import Path
import sqlite3

db = sqlite3.connect(":memory:")
db.executescript("""
PRAGMA foreign_keys=ON;
CREATE TABLE customers(id INTEGER PRIMARY KEY);
CREATE TABLE staff(id INTEGER PRIMARY KEY);
CREATE TABLE packages(id INTEGER PRIMARY KEY);
CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id,status,archived_at);
CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id,customer_id,payment_status);
CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,package_id,amount);
CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,environment,status,branch_id,pop_id,provider);
CREATE TABLE payment_checkout_attempts(id INTEGER PRIMARY KEY,invoice_id,customer_id,gateway,provider_transaction_id,merchant_account_id,environment,status,verified_at,currency,amount_minor);
CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY,payment_id,invoice_id,customer_id,branch_id,pop_id,status,settlement_mode,currency,gateway,verified_at,verification_source,transaction_id,amount);
CREATE TABLE expired_portal_reseller_customers(tenant_id,customer_id,reseller_id);
INSERT INTO packages VALUES(1);
INSERT INTO invoices VALUES(1,1,1,100),(2,1,1,100),(3,1,1,100);
INSERT INTO payment_merchant_accounts VALUES(1,'live','verified',1,NULL,'BKASH_PAYBILL'),(2,'live','verified',1,2,'NAGAD_PAYBILL');
""")
# Match the live D1 limit before applying the actual migration.
db.setlimit(sqlite3.SQLITE_LIMIT_COLUMN, 100)
for n in range(99):
    db.execute(f"ALTER TABLE customers ADD COLUMN existing_{n} TEXT")
db.execute("INSERT INTO customers(id,existing_0) VALUES(17,'retained')")
for migration in ["2026-11-30-reseller-wallets.sql","2026-12-02-package-network-tariffs.sql"]:
    db.executescript((Path("migrations")/migration).read_text())
assert len(db.execute("PRAGMA table_info(customers)").fetchall()) == 100
assert db.execute("SELECT existing_0 FROM customers WHERE id=17").fetchone() == ("retained",)
create_source = Path("app/lib/db.ts").read_text(encoding="utf8")
edit_source = Path("app/routes/customers.$customerId.edit.tsx").read_text(encoding="utf8")
def profile_sql(source):
    return source.split("prepare(`INSERT INTO customer_network_profiles", 1)[1].split("`)", 1)[0]
create_profile = "INSERT INTO customer_network_profiles" + profile_sql(create_source)
edit_profile = "INSERT INTO customer_network_profiles" + profile_sql(edit_source)
read_profile = edit_source.split('db.prepare("SELECT pppoe_server,ip_pool ',1)[1].split('")',1)[0]
read_profile = "SELECT pppoe_server,ip_pool " + read_profile
assert db.execute(read_profile, ("17",)).fetchone() is None
db.execute("INSERT INTO customers(id) VALUES(29)")
db.execute(create_profile, ("access-a", "pool-a"))
assert db.execute("SELECT last_insert_rowid(), changes()").fetchone() == (29, 1)
assert db.execute(read_profile, ("29",)).fetchone() == ("access-a", "pool-a")
db.execute("INSERT INTO customers(id) SELECT 30 WHERE 0")
db.execute(create_profile, ("wrong", "wrong"))
assert db.execute(read_profile, ("29",)).fetchone() == ("access-a", "pool-a")
db.execute(edit_profile, ("17", "access-b", "pool-b"))
db.execute(edit_profile, ("17", None, "pool-c"))
assert db.execute(read_profile, ("17",)).fetchone() == (None, "pool-c")
print("PASS 100-column migration, legacy customer, creation batch identity, stale form and profile upsert")
db.executescript("""
INSERT INTO reseller_wallet_installation VALUES(1,'sample');
INSERT INTO reseller_wallets(id,tenant_id,scope,mode,rate_bps,credit_limit_minor,enabled) VALUES(1,'sample','pop:2','prepaid',1000,0,1);
INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(1,'opening','funding',10000);
INSERT INTO package_tariff_rates(package_id,scope,buy_minor,sell_minor,monthly_minor) VALUES(1,'global',8000,10000,10000),(1,'branch:1',7000,10000,10000),(1,'pop:2',6000,10000,10000);
INSERT INTO tariff_merchant_owners VALUES(1,'main'),(2,'local');
""")
def post(key, invoice, merchant, amount, pop=2,branch=1):
    provider = "bkash" if merchant==1 else "nagad"
    with db:
        db.execute("INSERT INTO payments VALUES(?,?,1,'completed')",(key,invoice))
        db.execute("INSERT INTO payment_checkout_attempts VALUES(?,?,1,?,?,?,'live','verified','utc','BDT',?)",(key,invoice,provider,str(key),merchant,amount))
        db.execute("""INSERT INTO payment_settlements VALUES(?,?,?,1,?,?,'auto_settled','auto','BDT',?,'utc','provider-server-verify:fixture',?,?)""",(key,key,invoice,branch,pop,provider,str(key),amount/100))
post(1,1,1,3333)
db.execute("UPDATE package_tariff_rates SET buy_minor=9000 WHERE scope='pop:2'")
post(2,1,1,6667)
assert db.execute("SELECT sum(delta_minor),sum(tenant_minor) FROM reseller_wallet_entries WHERE kind='commission'").fetchone()==(4000,6000)
post(3,2,2,10000)
assert db.execute("SELECT delta_minor,tenant_minor FROM reseller_wallet_entries WHERE kind='charge'").fetchall()==[(-9000,9000)]
for key, pop in [(4,3),(5,2)]:
    try: post(key,3,2,10000,pop)
    except sqlite3.IntegrityError: pass
    else: raise AssertionError("scope or wallet floor bypass")
assert db.execute("SELECT count(*) FROM payments").fetchone()==(3,)
try: post(1,1,1,3333)
except sqlite3.IntegrityError: pass
else: raise AssertionError("duplicate payment")
assert db.execute("SELECT count(*) FROM reseller_wallet_entries").fetchone()==(4,)
assert db.execute("SELECT sum(delta_minor) FROM reseller_wallet_entries").fetchone()==(5000,)
db.execute("UPDATE package_tariff_rates SET use_global=1 WHERE scope='pop:2'")
post(6,3,1,10000)
assert db.execute("SELECT wholesale_minor FROM invoice_tariff_settlements WHERE payment_id=6").fetchone()==(8000,)
db.executescript("""
INSERT INTO pops VALUES(7,NULL,'active',NULL);
INSERT INTO invoices VALUES(4,1,1,100);
INSERT INTO tariff_direct_pop_merchants VALUES(1,7);
INSERT INTO reseller_wallets(id,tenant_id,scope,mode,rate_bps,credit_limit_minor,enabled) VALUES(2,'sample','pop:7','prepaid',0,0,1);
""")
post(7,4,1,10000,7,None)
assert db.execute("SELECT wallet_id,wholesale_minor FROM invoice_tariff_settlements WHERE payment_id=7").fetchone()==(2,8000)
print("PASS main merchant commission, local merchant debit, override precedence, split rounding, frozen invoice rate, duplicate suppression, scope and atomic credit-floor rejection")

# Exercise the exact native wallet query's read-only reconciliation expression
# against real legacy and tariff settlement triggers, never another posting lane.
wallet_source=Path("app/routes/reseller-wallets.tsx").read_text(encoding="utf8")
review_sql=wallet_source.split("const reviewState=sourcesReady?`",1)[1].split("`:",1)[0]
def wallet_review(ref):
    return db.execute("SELECT "+review_sql+" FROM reseller_wallet_entries e JOIN reseller_wallets w ON w.id=e.wallet_id WHERE e.ref=? AND w.id=1",(ref,)).fetchone()[0]
assert wallet_review("tariff-payment:1")=="RECORDED"
assert wallet_review("tariff-payment:3")=="RECORDED"
snapshot=db.execute("SELECT id,ref,delta_minor,gross_minor,tenant_minor FROM reseller_wallet_entries ORDER BY id").fetchall()
db.execute("UPDATE payments SET payment_status='reversed' WHERE id=1")
assert wallet_review("tariff-payment:1")=="REVIEW_SOURCE_OR_REVERSAL"
assert db.execute("SELECT id,ref,delta_minor,gross_minor,tenant_minor FROM reseller_wallet_entries ORDER BY id").fetchall()==snapshot
db.executescript("""
INSERT INTO invoices VALUES(5,1,1,10.01);
INSERT INTO payments VALUES(80,5,1,'completed');
INSERT INTO payment_settlements VALUES(80,80,5,1,1,2,'auto_settled','auto','BDT','cash','utc','provider-server-verify:fixture','fixture-legacy',10.01);
""")
assert wallet_review("settlement:80")=="RECORDED"
db.execute("UPDATE payments SET payment_status='reversed' WHERE id=80")
assert wallet_review("settlement:80")=="REVIEW_SOURCE_OR_REVERSAL"
db.execute("INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(2,'settlement:80','commission',100)")
assert wallet_review("settlement:80")=="REVIEW_DUPLICATE"
print("PASS native reconciliation flags reversed or duplicate legacy/tariff evidence without changing original ledger")
