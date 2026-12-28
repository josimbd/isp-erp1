-- Empty additive owner-only security state. No credential or grant seed.
CREATE TABLE IF NOT EXISTS system_hub_pin_credentials (
 tenant_id TEXT NOT NULL, staff_id INTEGER NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0),
 pin_hash TEXT NOT NULL CHECK(length(pin_hash)=64),
 salt TEXT NOT NULL CHECK(length(salt)=32),
 iterations INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,staff_id)
);
CREATE TABLE IF NOT EXISTS system_hub_unlock_grants (
 tenant_id TEXT NOT NULL, staff_id INTEGER NOT NULL,
 session_digest TEXT NOT NULL CHECK(length(session_digest)=64),
 grant_digest TEXT NOT NULL CHECK(length(grant_digest)=64),
 purpose TEXT NOT NULL CHECK(purpose IN ('enroll','reset','entry','audit-review')),
 pin_revision INTEGER NOT NULL CHECK(pin_revision>=0),
 account_fence TEXT NOT NULL CHECK(length(account_fence)=64),
 issued_at_ms INTEGER NOT NULL,
 expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms>issued_at_ms),
 consumed_at_ms INTEGER,
 PRIMARY KEY(tenant_id,staff_id,session_digest,grant_digest)
);
CREATE INDEX IF NOT EXISTS system_hub_grant_expiry ON system_hub_unlock_grants(tenant_id,staff_id,expires_at_ms);
