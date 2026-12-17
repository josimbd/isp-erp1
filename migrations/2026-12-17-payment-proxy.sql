-- Additive, no legacy merchant/settings migrations or activation.
CREATE TABLE IF NOT EXISTS payment_proxy_configs (
 tenant_id TEXT NOT NULL,
 slot TEXT NOT NULL CHECK (slot IN ('primary','backup')),
 label TEXT NOT NULL,
 endpoint TEXT NOT NULL DEFAULT '',
 port INTEGER CHECK(port BETWEEN 1 AND 65535),
 collector_id TEXT CHECK(slot='backup' OR collector_id IS NULL),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 revision TEXT NOT NULL,
 encrypted_credentials TEXT NOT NULL,
 encryption_iv TEXT NOT NULL,
 updated_ms INTEGER NOT NULL,
 updated_by INTEGER NOT NULL,
 PRIMARY KEY (tenant_id,slot),
 CHECK(enabled=0 OR endpoint <> '')
);
CREATE TABLE IF NOT EXISTS payment_proxy_preferences (
 tenant_id TEXT PRIMARY KEY,
 timeout_ms INTEGER NOT NULL CHECK(timeout_ms BETWEEN 500 AND 12000)
);
CREATE TABLE IF NOT EXISTS payment_proxy_events (
 tenant_id TEXT NOT NULL,
 slot TEXT NOT NULL CHECK(slot IN ('primary','backup')),
 revision TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('health_online','health_offline','health_probe','failover','outcome_unknown')),
 bucket INTEGER NOT NULL,
 occurred_ms INTEGER NOT NULL,
 latency_ms INTEGER,
 outbound_ip TEXT,
 PRIMARY KEY (tenant_id,slot,revision,kind,bucket)
);
CREATE INDEX IF NOT EXISTS payment_proxy_events_retention ON payment_proxy_events(tenant_id,occurred_ms);
