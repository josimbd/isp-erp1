-- Read-only historical evidence archive. Never used by checkout, refund,
-- token, callbacks, payment reference registry, billing or settlement.
CREATE TABLE IF NOT EXISTS bkash_v2_sandbox_history_archive (
 tenant_id TEXT NOT NULL,
 source TEXT NOT NULL CHECK(source='preview_sandbox'),
 kind TEXT NOT NULL CHECK(kind IN('transaction','api_log')),
 source_ref TEXT NOT NULL,
 record_json TEXT NOT NULL CHECK(json_valid(record_json) AND length(record_json)<=16384),
 created_at_ms INTEGER NOT NULL,
 imported_at_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,source,kind,source_ref)
);
