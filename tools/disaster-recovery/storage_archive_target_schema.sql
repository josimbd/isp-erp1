-- Dedicated OFFLINE archive target schema only; not an ERP production migration.
-- Provision only on a separately authorized new backup resource.
CREATE TABLE IF NOT EXISTS erp_storage_archive_config_v1 (
 tenant_id TEXT PRIMARY KEY NOT NULL,
 purpose TEXT NOT NULL CHECK(purpose='encrypted_backup')
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS erp_storage_archive_v1 (
 tenant_id TEXT NOT NULL REFERENCES erp_storage_archive_config_v1(tenant_id),
 object_key TEXT NOT NULL,
 payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB))<=262144 AND json_valid(payload)),
 PRIMARY KEY(tenant_id,object_key)
) WITHOUT ROWID;
-- No tenant seed, no automatic remote apply, no UPDATE/DELETE of existing data.
