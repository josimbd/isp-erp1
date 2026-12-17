-- Additive. Apply only to a dedicated local/archive outbox binding, NOT ERP DB.
CREATE TABLE IF NOT EXISTS storage_dynamic_outbox_v1 (
 tenant_id TEXT NOT NULL, family TEXT NOT NULL CHECK(family IN ('backup','telemetry','snapshots','media')),
 object_id TEXT NOT NULL, logical_digest TEXT NOT NULL, record_json TEXT,
 created_at_ms INTEGER NOT NULL, next_ms INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','dispatching','review_required','verified')),
 claim_token TEXT, claim_until_ms INTEGER, provider_id TEXT, verified_key TEXT,
 PRIMARY KEY(tenant_id,family,object_id)
);
CREATE INDEX IF NOT EXISTS storage_dynamic_outbox_due ON storage_dynamic_outbox_v1(tenant_id,state,next_ms,created_at_ms);
CREATE TABLE IF NOT EXISTS storage_dynamic_lock_v1(tenant_id TEXT PRIMARY KEY,nonce TEXT NOT NULL,until_ms INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS storage_dynamic_spend_v1(
 tenant_id TEXT NOT NULL,provider_id TEXT NOT NULL,attempted_at_ms INTEGER NOT NULL,
 reserved_bytes INTEGER NOT NULL,PRIMARY KEY(tenant_id,provider_id)
);

-- Provision one installation identity explicitly before accepting any records.
CREATE TABLE IF NOT EXISTS storage_dynamic_installation_v1(tenant_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS storage_dynamic_group_v1(
 tenant_id TEXT NOT NULL,family TEXT NOT NULL,object_id TEXT NOT NULL,digest TEXT NOT NULL,
 receipt TEXT NOT NULL,created_at_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,family,object_id)
);
