-- JOSLink shared channels, host side (the owner installation only).
-- Additive only: new tables, indexes and guard triggers. Nothing existing is
-- altered, rewritten or removed. Each client ISP is a top-level
-- joslink_sms_accounts row. Every option starts off and every ISP starts on
-- its own setup; only the owner turns anything on, from System Hub.

-- Owner switch per channel and option. No row means off.
CREATE TABLE IF NOT EXISTS joslink_channel_options (
 channel TEXT NOT NULL CHECK(channel IN('bkash_checkout','nagad_checkout','bkash_paybill','nagad_paybill','portal','sms','email','whatsapp','telegram')),
 option TEXT NOT NULL CHECK(option IN('separate','single')),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 updated_at_ms INTEGER NOT NULL, updated_by INTEGER,
 PRIMARY KEY(channel,option),
 -- One shared account that finds the ISP by client code is for payments only.
 CHECK(option='separate' OR channel IN('bkash_checkout','nagad_checkout','bkash_paybill','nagad_paybill','portal'))
);

-- Which setup one ISP uses on one channel. No row means its own setup.
CREATE TABLE IF NOT EXISTS joslink_channel_modes (
 account_id TEXT NOT NULL REFERENCES joslink_sms_accounts(account_id),
 channel TEXT NOT NULL CHECK(channel IN('bkash_checkout','nagad_checkout','bkash_paybill','nagad_paybill','portal','sms','email','whatsapp','telegram')),
 mode TEXT NOT NULL CHECK(mode IN('own','separate','single')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
 updated_at_ms INTEGER NOT NULL, updated_by INTEGER,
 PRIMARY KEY(account_id,channel),
 CHECK(mode<>'single' OR channel IN('bkash_checkout','nagad_checkout','bkash_paybill','nagad_paybill','portal'))
);

-- Charge on each payment collected through the owner's account for one ISP:
-- percent in basis points (100 = 1%) plus a fixed amount, both in paisa math.
-- fee_bearer says who carries the provider's own fee.
CREATE TABLE IF NOT EXISTS joslink_channel_charges (
 account_id TEXT NOT NULL REFERENCES joslink_sms_accounts(account_id),
 channel TEXT NOT NULL CHECK(channel IN('bkash_checkout','nagad_checkout','bkash_paybill','nagad_paybill','portal')),
 percent_bp INTEGER NOT NULL DEFAULT 0 CHECK(percent_bp BETWEEN 0 AND 10000),
 fixed_paisa INTEGER NOT NULL DEFAULT 0 CHECK(fixed_paisa BETWEEN 0 AND 10000000),
 fee_bearer TEXT NOT NULL DEFAULT 'isp' CHECK(fee_bearer IN('isp','owner')),
 updated_at_ms INTEGER NOT NULL, updated_by INTEGER,
 PRIMARY KEY(account_id,channel)
);

-- How often a payout is proposed. Every payout still needs the owner's approval.
CREATE TABLE IF NOT EXISTS joslink_payout_settings (
 account_id TEXT PRIMARY KEY REFERENCES joslink_sms_accounts(account_id),
 frequency TEXT NOT NULL DEFAULT 'manual' CHECK(frequency IN('manual','daily','weekly')),
 weekday INTEGER CHECK(weekday IS NULL OR weekday BETWEEN 0 AND 6),
 method TEXT NOT NULL DEFAULT 'bank' CHECK(method IN('bank','bkash','nagad')),
 destination_label TEXT CHECK(destination_label IS NULL OR length(destination_label) BETWEEN 1 AND 80),
 updated_at_ms INTEGER NOT NULL, updated_by INTEGER,
 CHECK((frequency='weekly')=(weekday IS NOT NULL))
);

-- Payout batches. Status only moves forward; money moves only in the ledger.
CREATE TABLE IF NOT EXISTS joslink_payout_batches (
 batch_id INTEGER PRIMARY KEY AUTOINCREMENT,
 account_id TEXT NOT NULL REFERENCES joslink_sms_accounts(account_id),
 amount_paisa INTEGER NOT NULL CHECK(amount_paisa>0),
 status TEXT NOT NULL DEFAULT 'proposed' CHECK(status IN('proposed','approved','paid','cancelled')),
 paid_reference TEXT CHECK(paid_reference IS NULL OR length(paid_reference) BETWEEN 4 AND 120),
 created_at_ms INTEGER NOT NULL, created_by INTEGER,
 approved_at_ms INTEGER, approved_by INTEGER,
 closed_at_ms INTEGER, closed_by INTEGER,
 CHECK((status='paid')=(paid_reference IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS joslink_payout_one_open ON joslink_payout_batches(account_id) WHERE status IN('proposed','approved');
CREATE UNIQUE INDEX IF NOT EXISTS joslink_payout_paid_reference ON joslink_payout_batches(paid_reference) WHERE paid_reference IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS joslink_payout_forward_only BEFORE UPDATE ON joslink_payout_batches
 WHEN NOT ((OLD.status='proposed' AND NEW.status IN('approved','cancelled')) OR (OLD.status='approved' AND NEW.status IN('paid','cancelled')))
  OR NEW.amount_paisa<>OLD.amount_paisa OR NEW.account_id<>OLD.account_id
BEGIN SELECT RAISE(ABORT,'payout status moves forward only'); END;
CREATE TRIGGER IF NOT EXISTS joslink_payout_no_delete BEFORE DELETE ON joslink_payout_batches BEGIN SELECT RAISE(ABORT,'payout batches are kept'); END;

-- Append-only money ledger per ISP, in paisa. What the owner owes the ISP is
-- the sum of amount_paisa. A collection is recorded once per channel and
-- provider transaction; its charge and fee rows share its collection_key.
-- A refund reverses the whole collection and returns the owner's charge; the
-- provider's own fee stays with whoever carried it.
CREATE TABLE IF NOT EXISTS joslink_collection_ledger (
 entry_id INTEGER PRIMARY KEY AUTOINCREMENT,
 account_id TEXT NOT NULL REFERENCES joslink_sms_accounts(account_id),
 channel TEXT CHECK(channel IS NULL OR channel IN('bkash_checkout','nagad_checkout','bkash_paybill','nagad_paybill','portal')),
 kind TEXT NOT NULL CHECK(kind IN('collection','charge','provider_fee','reversal','charge_refund','payout','adjust')),
 amount_paisa INTEGER NOT NULL CHECK(amount_paisa<>0 AND (kind NOT IN('collection','charge_refund') OR amount_paisa>0) AND (kind NOT IN('charge','provider_fee','reversal','payout') OR amount_paisa<0)),
 collection_key TEXT CHECK(collection_key IS NULL OR (length(collection_key) BETWEEN 8 AND 160 AND collection_key NOT GLOB '*[^A-Za-z0-9:._-]*')),
 percent_bp INTEGER CHECK(percent_bp IS NULL OR percent_bp BETWEEN 0 AND 10000),
 fixed_paisa INTEGER CHECK(fixed_paisa IS NULL OR fixed_paisa>=0),
 batch_id INTEGER REFERENCES joslink_payout_batches(batch_id),
 reference TEXT CHECK(reference IS NULL OR length(reference) BETWEEN 1 AND 120),
 created_at_ms INTEGER NOT NULL,
 actor_staff_id INTEGER,
 CHECK((kind IN('collection','charge','provider_fee','reversal','charge_refund'))=(collection_key IS NOT NULL AND channel IS NOT NULL)),
 CHECK((kind='payout')=(batch_id IS NOT NULL)),
 CHECK(kind<>'adjust' OR reference IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS joslink_collection_ledger_account ON joslink_collection_ledger(account_id,entry_id);
CREATE UNIQUE INDEX IF NOT EXISTS joslink_collection_once ON joslink_collection_ledger(collection_key,kind) WHERE kind IN('collection','charge','provider_fee','reversal','charge_refund');
CREATE UNIQUE INDEX IF NOT EXISTS joslink_payout_once ON joslink_collection_ledger(batch_id) WHERE kind='payout';
CREATE UNIQUE INDEX IF NOT EXISTS joslink_adjust_reference ON joslink_collection_ledger(reference) WHERE kind='adjust';
CREATE TRIGGER IF NOT EXISTS joslink_collection_no_update BEFORE UPDATE ON joslink_collection_ledger BEGIN SELECT RAISE(ABORT,'ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS joslink_collection_no_delete BEFORE DELETE ON joslink_collection_ledger BEGIN SELECT RAISE(ABORT,'ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS joslink_collection_rows_follow BEFORE INSERT ON joslink_collection_ledger WHEN NEW.kind IN('charge','provider_fee','reversal','charge_refund') BEGIN
 SELECT RAISE(ABORT,'needs the matching collection') WHERE NOT EXISTS(SELECT 1 FROM joslink_collection_ledger c WHERE c.collection_key=NEW.collection_key AND c.kind='collection' AND c.account_id=NEW.account_id AND c.channel=NEW.channel);
 SELECT RAISE(ABORT,'charge refund must equal the charge') WHERE NEW.kind='charge_refund' AND NOT EXISTS(SELECT 1 FROM joslink_collection_ledger c WHERE c.collection_key=NEW.collection_key AND c.kind='charge' AND c.amount_paisa=-NEW.amount_paisa);
 SELECT RAISE(ABORT,'reversal must equal the collection') WHERE NEW.kind='reversal' AND NOT EXISTS(SELECT 1 FROM joslink_collection_ledger c WHERE c.collection_key=NEW.collection_key AND c.kind='collection' AND c.amount_paisa=-NEW.amount_paisa);
END;
CREATE TRIGGER IF NOT EXISTS joslink_payout_needs_approval BEFORE INSERT ON joslink_collection_ledger WHEN NEW.kind='payout' BEGIN
 SELECT RAISE(ABORT,'payout needs an approved batch') WHERE NOT EXISTS(SELECT 1 FROM joslink_payout_batches b WHERE b.batch_id=NEW.batch_id AND b.account_id=NEW.account_id AND b.status='approved' AND b.amount_paisa=-NEW.amount_paisa);
END;
