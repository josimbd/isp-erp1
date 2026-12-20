-- V2-only additive encrypted settings. May be applied to a separately approved ERP environment.
-- Credential records are encrypted with a server-only key; no plaintext.
CREATE TABLE IF NOT EXISTS bkash_v2_credential_vault (
 tenant_id TEXT NOT NULL,
 environment TEXT NOT NULL CHECK(environment IN('sandbox','live')),
 ciphertext TEXT NOT NULL, iv TEXT NOT NULL, updated_at_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,environment)
);
CREATE TABLE IF NOT EXISTS bkash_v2_mode_control (
 tenant_id TEXT PRIMARY KEY, environment TEXT NOT NULL CHECK(environment IN('sandbox','live')),
 enabled INTEGER NOT NULL CHECK(enabled IN(0,1)), updated_at_ms INTEGER NOT NULL
);
