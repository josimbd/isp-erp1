-- Additive only. Nothing existing is changed or removed.
-- A POP with a row here is a Sub-POP of its parent. No row means Head Office / Branch.
CREATE TABLE IF NOT EXISTS pop_parents (
 pop_id INTEGER PRIMARY KEY REFERENCES pops(id),
 parent_pop_id INTEGER NOT NULL REFERENCES pops(id),
 assigned_by INTEGER REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK(pop_id<>parent_pop_id)
);
CREATE INDEX IF NOT EXISTS pop_parents_children ON pop_parents(parent_pop_id);
CREATE TRIGGER IF NOT EXISTS pop_parents_check_insert BEFORE INSERT ON pop_parents
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM pops child JOIN pops parent ON parent.id=NEW.parent_pop_id AND parent.status='active'
  WHERE child.id=NEW.pop_id AND child.branch_id IS parent.branch_id) THEN RAISE(ABORT,'parent POP must be active and in the same branch') END;
 SELECT CASE WHEN NEW.pop_id IN (WITH RECURSIVE above(id) AS (SELECT NEW.parent_pop_id UNION
  SELECT p.parent_pop_id FROM pop_parents p JOIN above ON p.pop_id=above.id) SELECT id FROM above)
  THEN RAISE(ABORT,'POP parent loop') END;
END;
CREATE TRIGGER IF NOT EXISTS pop_parents_check_update BEFORE UPDATE ON pop_parents
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM pops child JOIN pops parent ON parent.id=NEW.parent_pop_id AND parent.status='active'
  WHERE child.id=NEW.pop_id AND child.branch_id IS parent.branch_id) THEN RAISE(ABORT,'parent POP must be active and in the same branch') END;
 SELECT CASE WHEN NEW.pop_id IN (WITH RECURSIVE above(id) AS (SELECT NEW.parent_pop_id UNION
  SELECT p.parent_pop_id FROM pop_parents p JOIN above ON p.pop_id=above.id) SELECT id FROM above)
  THEN RAISE(ABORT,'POP parent loop') END;
END;
-- A linked POP cannot leave its branch until its parent link is cleared.
CREATE TRIGGER IF NOT EXISTS pop_parents_same_branch BEFORE UPDATE OF branch_id ON pops
WHEN OLD.branch_id IS NOT NEW.branch_id AND EXISTS(SELECT 1 FROM pop_parents WHERE pop_id=OLD.id OR parent_pop_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'clear the POP parent link first'); END;

CREATE TABLE IF NOT EXISTS customer_pop_transfers (
 id INTEGER PRIMARY KEY,
 reference TEXT NOT NULL UNIQUE,
 customer_id INTEGER NOT NULL REFERENCES customers(id),
 from_router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 to_router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 from_branch_id INTEGER, from_pop_id INTEGER,
 to_branch_id INTEGER, to_pop_id INTEGER NOT NULL REFERENCES pops(id),
 monthly_bill REAL NOT NULL,
 reason TEXT NOT NULL,
 actor_id INTEGER NOT NULL REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK(from_router_id<>to_router_id)
);
CREATE INDEX IF NOT EXISTS customer_pop_transfers_customer ON customer_pop_transfers(customer_id,id);
CREATE TRIGGER IF NOT EXISTS customer_pop_transfers_no_update BEFORE UPDATE ON customer_pop_transfers BEGIN SELECT RAISE(ABORT,'transfer history is fixed'); END;
CREATE TRIGGER IF NOT EXISTS customer_pop_transfers_no_delete BEFORE DELETE ON customer_pop_transfers BEGIN SELECT RAISE(ABORT,'transfer history is fixed'); END;

-- One row extends the client, charges the POP wallet and pays the parent POP together.
CREATE TABLE IF NOT EXISTS pop_day_renewals (
 id INTEGER PRIMARY KEY,
 reference TEXT NOT NULL UNIQUE,
 customer_id INTEGER NOT NULL REFERENCES customers(id),
 pop_id INTEGER NOT NULL REFERENCES pops(id),
 wallet_id INTEGER NOT NULL REFERENCES reseller_wallets(id),
 days INTEGER NOT NULL CHECK(days BETWEEN 1 AND 365),
 charge_minor INTEGER NOT NULL CHECK(charge_minor>0),
 parent_wallet_id INTEGER REFERENCES reseller_wallets(id),
 commission_minor INTEGER NOT NULL DEFAULT 0 CHECK(commission_minor BETWEEN 0 AND charge_minor),
 expiry_before TEXT, expiry_after TEXT NOT NULL,
 actor_id INTEGER NOT NULL REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK(commission_minor=0 OR parent_wallet_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS pop_day_renewals_pop ON pop_day_renewals(pop_id,id);
CREATE TRIGGER IF NOT EXISTS pop_day_renewals_post AFTER INSERT ON pop_day_renewals
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM reseller_wallets WHERE id=NEW.wallet_id AND enabled=1 AND scope='pop:'||NEW.pop_id)
  THEN RAISE(ABORT,'POP wallet unavailable') END;
 UPDATE customers SET expire_date=NEW.expiry_after,updated_at=strftime('%Y-%m-%d %H:%M:%f','now')
  WHERE id=NEW.customer_id AND expire_date IS NEW.expiry_before AND archived_at IS NULL;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'client expiry changed') END;
 INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,actor_id)
  VALUES(NEW.wallet_id,'day-renew:'||NEW.id,'charge',-NEW.charge_minor,NEW.actor_id);
 INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,actor_id)
  SELECT NEW.parent_wallet_id,'day-renew-commission:'||NEW.id,'commission',NEW.commission_minor,NEW.actor_id WHERE NEW.commission_minor>0;
END;
CREATE TRIGGER IF NOT EXISTS pop_day_renewals_no_update BEFORE UPDATE ON pop_day_renewals BEGIN SELECT RAISE(ABORT,'renewal history is fixed'); END;
CREATE TRIGGER IF NOT EXISTS pop_day_renewals_no_delete BEFORE DELETE ON pop_day_renewals BEGIN SELECT RAISE(ABORT,'renewal history is fixed'); END;

CREATE TABLE IF NOT EXISTS pop_sms_rates (
 scope TEXT PRIMARY KEY CHECK(scope='global' OR scope GLOB 'pop:[1-9]*'),
 rate_minor INTEGER NOT NULL CHECK(rate_minor BETWEEN 1 AND 100000),
 updated_by INTEGER REFERENCES staff(id),
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Units are SMS counts. A purchase charges the POP money wallet in the same write.
CREATE TABLE IF NOT EXISTS pop_sms_entries (
 id INTEGER PRIMARY KEY,
 pop_id INTEGER NOT NULL REFERENCES pops(id),
 ref TEXT NOT NULL UNIQUE,
 kind TEXT NOT NULL CHECK(kind IN('purchase','grant','usage')),
 units INTEGER NOT NULL CHECK((kind='usage' AND units<0) OR (kind<>'usage' AND units>0)),
 rate_minor INTEGER NOT NULL DEFAULT 0 CHECK(rate_minor>=0),
 wallet_id INTEGER REFERENCES reseller_wallets(id),
 note TEXT,
 actor_id INTEGER NOT NULL REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK((kind='purchase')=(wallet_id IS NOT NULL AND rate_minor>0))
);
CREATE INDEX IF NOT EXISTS pop_sms_entries_pop ON pop_sms_entries(pop_id,id);
CREATE TRIGGER IF NOT EXISTS pop_sms_entries_floor BEFORE INSERT ON pop_sms_entries
WHEN NEW.units<0 AND (SELECT COALESCE(SUM(units),0) FROM pop_sms_entries WHERE pop_id=NEW.pop_id)+NEW.units<0
BEGIN SELECT RAISE(ABORT,'SMS balance is too low'); END;
CREATE TRIGGER IF NOT EXISTS pop_sms_entries_charge AFTER INSERT ON pop_sms_entries WHEN NEW.kind='purchase'
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM reseller_wallets WHERE id=NEW.wallet_id AND enabled=1 AND scope='pop:'||NEW.pop_id)
  THEN RAISE(ABORT,'POP wallet unavailable') END;
 INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,actor_id)
  VALUES(NEW.wallet_id,'sms:'||NEW.id,'charge',-NEW.units*NEW.rate_minor,NEW.actor_id);
END;
CREATE TRIGGER IF NOT EXISTS pop_sms_entries_no_update BEFORE UPDATE ON pop_sms_entries BEGIN SELECT RAISE(ABORT,'SMS ledger is fixed'); END;
CREATE TRIGGER IF NOT EXISTS pop_sms_entries_no_delete BEFORE DELETE ON pop_sms_entries BEGIN SELECT RAISE(ABORT,'SMS ledger is fixed'); END;

-- Extra details from the Add POP form. The POP itself stays in pops.
CREATE TABLE IF NOT EXISTS pop_profiles (
 pop_id INTEGER PRIMARY KEY REFERENCES pops(id),
 email TEXT, other_phone TEXT, district TEXT, upazila TEXT,
 minimum_recharge_minor INTEGER NOT NULL DEFAULT 0 CHECK(typeof(minimum_recharge_minor)='integer' AND minimum_recharge_minor BETWEEN 0 AND 99999999999),
 username_prefix TEXT, logo_asset TEXT,
 nid_number_ciphertext TEXT, nid_front_key TEXT, nid_back_key TEXT,
 updated_by INTEGER REFERENCES staff(id),
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS pop_profiles_prefix ON pop_profiles(lower(username_prefix)) WHERE username_prefix IS NOT NULL;
-- Clients that a Branch / POP switch turned off. "On" restores only these.
-- version is the ON/OFF request that turned the client off; a newer request replaces it.
-- manual=1 means staff had already set this client by hand, so automatic OFF skipped it before too.
CREATE TABLE IF NOT EXISTS pop_client_switches (
 customer_id INTEGER NOT NULL REFERENCES customers(id),
 version INTEGER NOT NULL CHECK(version>0),
 scope TEXT NOT NULL CHECK(scope GLOB 'pop:[1-9]*' OR scope GLOB 'branch:[1-9]*'),
 manual INTEGER NOT NULL DEFAULT 0 CHECK(manual IN (0,1)),
 actor_id INTEGER NOT NULL REFERENCES staff(id),
 restored_by INTEGER REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(customer_id,version)
);
CREATE INDEX IF NOT EXISTS pop_client_switches_scope ON pop_client_switches(scope);
-- Marks requests made by the switch, so billing does not read them as a manual decision about one client.
-- Automatic ON after a payment is refused for a client with a staff OFF, so that OFF keeps its staff member in detail.
CREATE TRIGGER IF NOT EXISTS pop_client_switches_mark AFTER INSERT ON customer_connection_control_audit
WHEN NEW.action='requested' AND NEW.actor_staff_id IS NOT NULL AND EXISTS(SELECT 1 FROM pop_client_switches s WHERE s.customer_id=NEW.customer_id
 AND ((NEW.desired_state='off' AND s.version=NEW.version AND s.actor_id=NEW.actor_staff_id)
  OR (NEW.desired_state='on' AND s.version=NEW.version-1 AND s.restored_by=NEW.actor_staff_id AND s.manual=0)))
BEGIN UPDATE customer_connection_control_audit SET detail='branch switch by staff '||NEW.actor_staff_id,
 actor_staff_id=CASE NEW.desired_state WHEN 'off' THEN NULL ELSE NEW.actor_staff_id END WHERE id=NEW.id; END;

-- A Super Admin looking at the ERP as one POP. The session uses the POP's own login and limits.
CREATE TABLE IF NOT EXISTS pop_view_sessions (
 session_digest TEXT PRIMARY KEY CHECK(length(session_digest)=64),
 pop_id INTEGER NOT NULL REFERENCES pops(id),
 staff_id INTEGER NOT NULL REFERENCES staff(id),
 admin_id INTEGER NOT NULL REFERENCES staff(id),
 started_at_ms INTEGER NOT NULL,
 ended_at_ms INTEGER
);
