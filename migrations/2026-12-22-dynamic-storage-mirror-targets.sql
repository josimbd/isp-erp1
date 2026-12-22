-- Additive; apply only to the dedicated STORAGE_DYNAMIC_OUTBOX archive queue.
-- Never apply this file to the operational ERP/customer/payment database.
CREATE TABLE IF NOT EXISTS storage_dynamic_mirror_targets_v1 (
 tenant_id TEXT NOT NULL,
 family TEXT NOT NULL CHECK(family IN ('backup','media')),
 object_id TEXT NOT NULL,
 source_id TEXT NOT NULL,
 target_provider_id TEXT NOT NULL,
 PRIMARY KEY(tenant_id,family,object_id)
);
CREATE INDEX IF NOT EXISTS storage_dynamic_mirror_provider_v1
 ON storage_dynamic_mirror_targets_v1(tenant_id,target_provider_id);
-- One latest observation per configured provider, no URLs, credentials or
-- payload, and no scanning disabled providers. Existing queue receipts remain.
CREATE TABLE IF NOT EXISTS storage_dynamic_provider_health_v1 (
 tenant_id TEXT NOT NULL, provider_id TEXT NOT NULL, revision TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('verified_read','unavailable','quota_blocked','write_review','verified_write')),
 checked_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,provider_id)
);
