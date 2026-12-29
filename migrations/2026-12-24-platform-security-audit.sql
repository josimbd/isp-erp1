CREATE TABLE IF NOT EXISTS platform_security_audit (
 tenant_id TEXT NOT NULL,
 provider TEXT NOT NULL CHECK(provider IN ('github','cloudflare')),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 revision INTEGER NOT NULL DEFAULT 1,
 config_cipher TEXT NOT NULL,
 config_iv TEXT NOT NULL,
 snapshot_cipher TEXT,
 snapshot_iv TEXT,
 baseline_cipher TEXT,
 baseline_iv TEXT,
 last_checked_ms INTEGER NOT NULL DEFAULT 0,
 lease_until_ms INTEGER NOT NULL DEFAULT 0,
 next_check_ms INTEGER NOT NULL DEFAULT 0,
 baseline_at_ms INTEGER NOT NULL DEFAULT 0,
 consecutive_failures INTEGER NOT NULL DEFAULT 0,
 last_alert_ms INTEGER NOT NULL DEFAULT 0,
 last_poll_alert_ms INTEGER NOT NULL DEFAULT 0,
 last_alert_fingerprint TEXT,
 last_alert_kind TEXT,
 PRIMARY KEY (tenant_id,provider)
);
CREATE TABLE IF NOT EXISTS platform_security_audit_webhook_receipts (
 tenant_id TEXT NOT NULL,
 provider TEXT NOT NULL CHECK(provider='github'),
 body_fingerprint TEXT NOT NULL,
 subject_fingerprint TEXT NOT NULL,
 event_kind TEXT NOT NULL CHECK(event_kind IN ('forks','collaborators')),
 received_at_ms INTEGER NOT NULL,
 alerted INTEGER NOT NULL DEFAULT 0 CHECK(alerted IN (0,1)),
 PRIMARY KEY(tenant_id,provider,body_fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_security_webhook_subject ON platform_security_audit_webhook_receipts(tenant_id,provider,event_kind,subject_fingerprint,received_at_ms);
