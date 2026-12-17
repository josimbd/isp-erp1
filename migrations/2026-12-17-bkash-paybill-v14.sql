-- Isolated, additive receiver credentials. Does not activate any gateway.
CREATE TABLE IF NOT EXISTS bkash_paybill_v14_profiles (
 tenant_id TEXT PRIMARY KEY,
 encrypted_credentials TEXT NOT NULL,
 encryption_iv TEXT NOT NULL,
 updated_ms INTEGER NOT NULL,
 updated_by INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bkash_paybill_v14_ingress_rate (
 tenant_id TEXT NOT NULL,
 bucket INTEGER NOT NULL,
 burst_count INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,bucket)
);
