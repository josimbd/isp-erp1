-- Additive: one-time codes for password recovery by staff, Branch, POP and client
-- accounts. Only hashes are stored, never the code or the request key.
CREATE TABLE IF NOT EXISTS account_recovery_codes(
 request_hash TEXT PRIMARY KEY CHECK(length(request_hash)=64),
 account_kind TEXT NOT NULL CHECK(account_kind IN ('staff','client')),
 account_id INTEGER NOT NULL CHECK(account_id>0),
 channel TEXT NOT NULL CHECK(channel IN ('sms','email')),
 code_hash TEXT NOT NULL CHECK(length(code_hash)=64),
 attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
 expires_at TEXT NOT NULL,
 used_at TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS account_recovery_codes_by_account ON account_recovery_codes(account_kind,account_id,created_at);
