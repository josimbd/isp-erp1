-- JOSLink SMS resale, host side. Additive only: new tables, indexes and
-- guard triggers. Nothing existing is altered, rewritten or removed.
-- Apply only to the owner (host) installation database. Client ISPs never
-- receive the host's SMS gateway credentials; they hold only their own
-- account token and see their own balance, rates and report.
CREATE TABLE IF NOT EXISTS joslink_sms_accounts (
 account_id TEXT PRIMARY KEY CHECK(length(account_id) BETWEEN 2 AND 63 AND account_id NOT GLOB '*[^a-z0-9-]*'),
 label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 120),
 parent_account_id TEXT REFERENCES joslink_sms_accounts(account_id),
 token_digest TEXT NOT NULL UNIQUE CHECK(length(token_digest)=64),
 public_key TEXT CHECK(public_key IS NULL OR length(public_key)=43),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN(0,1)),
 low_balance_paisa INTEGER NOT NULL DEFAULT 0 CHECK(low_balance_paisa>=0),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
 created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL, updated_by INTEGER
);
CREATE TABLE IF NOT EXISTS joslink_sms_rates (
 account_id TEXT NOT NULL REFERENCES joslink_sms_accounts(account_id),
 sms_type TEXT NOT NULL CHECK(sms_type IN('masking','non_masking')),
 rate_paisa INTEGER NOT NULL CHECK(rate_paisa BETWEEN 1 AND 100000),
 updated_at_ms INTEGER NOT NULL, updated_by INTEGER,
 PRIMARY KEY(account_id,sms_type)
);
-- Append-only money ledger in paisa. Balance is the sum of amount_paisa.
CREATE TABLE IF NOT EXISTS joslink_sms_ledger (
 entry_id INTEGER PRIMARY KEY AUTOINCREMENT,
 account_id TEXT NOT NULL REFERENCES joslink_sms_accounts(account_id),
 kind TEXT NOT NULL CHECK(kind IN('topup','debit','refund','adjust')),
 amount_paisa INTEGER NOT NULL CHECK(amount_paisa<>0 AND (kind<>'topup' OR amount_paisa>0) AND (kind<>'debit' OR amount_paisa<0) AND (kind<>'refund' OR amount_paisa>0)),
 request_id TEXT CHECK(request_id IS NULL OR (length(request_id) BETWEEN 8 AND 150 AND request_id NOT GLOB '*[^A-Za-z0-9:._-]*')),
 reference TEXT CHECK(reference IS NULL OR length(reference) BETWEEN 1 AND 120),
 sms_type TEXT CHECK(sms_type IS NULL OR sms_type IN('masking','non_masking')),
 parts INTEGER CHECK(parts IS NULL OR parts BETWEEN 1 AND 20),
 recipient TEXT CHECK(recipient IS NULL OR (length(recipient)=7 AND recipient GLOB '[*][*][*][0-9][0-9][0-9][0-9]')),
 created_at_ms INTEGER NOT NULL,
 actor_staff_id INTEGER,
 CHECK((kind IN('debit','refund'))=(request_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS joslink_sms_ledger_account ON joslink_sms_ledger(account_id,entry_id);
CREATE UNIQUE INDEX IF NOT EXISTS joslink_sms_ledger_one_debit ON joslink_sms_ledger(account_id,request_id) WHERE kind='debit';
CREATE UNIQUE INDEX IF NOT EXISTS joslink_sms_ledger_one_refund ON joslink_sms_ledger(account_id,request_id) WHERE kind='refund';
CREATE UNIQUE INDEX IF NOT EXISTS joslink_sms_ledger_one_reference ON joslink_sms_ledger(reference) WHERE kind IN('topup','adjust');
CREATE TRIGGER IF NOT EXISTS joslink_sms_ledger_no_update BEFORE UPDATE ON joslink_sms_ledger BEGIN SELECT RAISE(ABORT,'ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS joslink_sms_ledger_no_delete BEFORE DELETE ON joslink_sms_ledger BEGIN SELECT RAISE(ABORT,'ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS joslink_sms_refund_needs_debit BEFORE INSERT ON joslink_sms_ledger WHEN NEW.kind='refund' BEGIN
 SELECT RAISE(ABORT,'refund needs a matching debit') WHERE NOT EXISTS(SELECT 1 FROM joslink_sms_ledger d WHERE d.account_id=NEW.account_id AND d.request_id=NEW.request_id AND d.kind='debit' AND -d.amount_paisa=NEW.amount_paisa);
END;
-- Delivery state per request; the only mutable record, never money.
CREATE TABLE IF NOT EXISTS joslink_sms_dispatch (
 account_id TEXT NOT NULL REFERENCES joslink_sms_accounts(account_id),
 request_id TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN('sending','accepted','rejected','unknown','refused')),
 provider_http_status INTEGER CHECK(provider_http_status IS NULL OR provider_http_status BETWEEN 100 AND 599),
 updated_at_ms INTEGER NOT NULL,
 PRIMARY KEY(account_id,request_id)
);
CREATE INDEX IF NOT EXISTS joslink_sms_dispatch_recent ON joslink_sms_dispatch(account_id,updated_at_ms);
-- Automatic top-up: completed ERP payments of one dedicated customer record
-- credit one account, once per payment. Only payments after linking count.
CREATE TABLE IF NOT EXISTS joslink_sms_topup_customers (
 account_id TEXT PRIMARY KEY REFERENCES joslink_sms_accounts(account_id),
 customer_id INTEGER NOT NULL UNIQUE CHECK(customer_id>0),
 start_payment_id INTEGER NOT NULL DEFAULT 0 CHECK(start_payment_id>=0),
 linked_at_ms INTEGER NOT NULL, linked_by INTEGER
);
