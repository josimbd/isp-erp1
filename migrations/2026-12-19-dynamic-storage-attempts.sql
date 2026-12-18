-- Additive ledger. Apply ONLY to the assigned isolated storage outbox,
-- after 2026-12-18-dynamic-storage-outbox.sql. No historical backfill.
CREATE TABLE IF NOT EXISTS storage_dynamic_attempt_v1 (
 tenant_id TEXT NOT NULL,
 family TEXT NOT NULL CHECK(family IN ('backup','telemetry','snapshots','media')),
 object_id TEXT NOT NULL,
 provider_id TEXT NOT NULL,
 provider_revision TEXT NOT NULL,
 claim_token TEXT NOT NULL,
 wire_digest TEXT NOT NULL CHECK(length(wire_digest)=64),
 wire_created_at_ms INTEGER NOT NULL CHECK(wire_created_at_ms>=0),
 wire_expires_at_ms INTEGER NOT NULL CHECK(wire_expires_at_ms>=0),
 PRIMARY KEY(tenant_id,family,object_id)
);
