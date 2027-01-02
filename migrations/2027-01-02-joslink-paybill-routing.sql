-- JOSLink PayBill routing, host side (the owner installation only). Additive
-- only. bKash calls one of the owner's billers; the owner checks the call and
-- passes it on, signed, to the client ISP whose bill it is. Logins are stored
-- encrypted and never shown again after they are set.

-- The login bKash uses for one owner biller: 'shared' (one biller for every ISP
-- on "one shared" mode, found by client code) or a client ISP's account ID.
CREATE TABLE IF NOT EXISTS joslink_paybill_billers (
 biller_id TEXT PRIMARY KEY CHECK(length(biller_id) BETWEEN 2 AND 63 AND biller_id NOT GLOB '*[^a-z0-9-]*'),
 encrypted_credentials TEXT NOT NULL, encryption_iv TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN(0,1)),
 updated_at_ms INTEGER NOT NULL, updated_by INTEGER
);
-- Where one client ISP's own PayBill receiver is, and the login it gave for it.
CREATE TABLE IF NOT EXISTS joslink_paybill_isps (
 account_id TEXT PRIMARY KEY REFERENCES joslink_sms_accounts(account_id),
 origin TEXT NOT NULL CHECK(length(origin) BETWEEN 12 AND 200 AND origin GLOB 'https://*' AND origin NOT GLOB 'https://*/*'),
 encrypted_credentials TEXT NOT NULL, encryption_iv TEXT NOT NULL,
 updated_at_ms INTEGER NOT NULL, updated_by INTEGER
);
-- One row per bKash transaction passed on: which ISP it went to, and how it
-- ended. Money is recorded only in joslink_collection_ledger.
CREATE TABLE IF NOT EXISTS joslink_paybill_routes (
 trx_ref TEXT PRIMARY KEY CHECK(length(trx_ref) BETWEEN 4 AND 100 AND trx_ref NOT GLOB '*[^a-z0-9_-]*'),
 biller_id TEXT NOT NULL,
 account_id TEXT NOT NULL REFERENCES joslink_sms_accounts(account_id),
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
 state TEXT NOT NULL CHECK(state IN('sent','completed','failed','unknown')),
 created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS joslink_paybill_routes_open ON joslink_paybill_routes(state,updated_at_ms) WHERE state IN('sent','unknown');
