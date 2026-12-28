-- Review only. Requires add_cache_server_module.sql on the authorized local
-- installation. No production activation, new secret binding or public signup.
CREATE TABLE IF NOT EXISTS cache_enrollment_intents(
 isp_id TEXT NOT NULL,
 intent_id TEXT NOT NULL,
 node_id TEXT NOT NULL,
 grant_hash TEXT NOT NULL UNIQUE CHECK(length(grant_hash)=64 AND grant_hash NOT GLOB '*[^0-9a-f]*'),
 license_mode TEXT NOT NULL CHECK(license_mode IN('erp_addon','standalone')),
 issued_by INTEGER NOT NULL CHECK(issued_by>0),
 created_at_ms INTEGER NOT NULL CHECK(created_at_ms>0),
 expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms>created_at_ms),
 license_expires_at_ms INTEGER NOT NULL CHECK(license_expires_at_ms>expires_at_ms),
 consumed_at_ms INTEGER,
 fingerprint_digest TEXT CHECK(fingerprint_digest IS NULL OR (length(fingerprint_digest)=64 AND fingerprint_digest NOT GLOB '*[^0-9a-f]*')),
 stage_key_id TEXT,
 revoked_at_ms INTEGER,
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 PRIMARY KEY(isp_id,intent_id),
 FOREIGN KEY(isp_id,node_id) REFERENCES cache_nodes(isp_id,id),
 FOREIGN KEY(isp_id,stage_key_id) REFERENCES cache_licenses(isp_id,key_id),
 CHECK(expires_at_ms-created_at_ms<=900000),
 CHECK((consumed_at_ms IS NULL AND fingerprint_digest IS NULL AND stage_key_id IS NULL) OR
       (consumed_at_ms IS NOT NULL AND consumed_at_ms>=created_at_ms AND consumed_at_ms<expires_at_ms AND fingerprint_digest IS NOT NULL AND stage_key_id IS NOT NULL AND revoked_at_ms IS NULL)),
 CHECK(revoked_at_ms IS NULL OR (consumed_at_ms IS NULL AND revoked_at_ms>=created_at_ms))
);
CREATE UNIQUE INDEX IF NOT EXISTS cache_one_open_enrollment ON cache_enrollment_intents(isp_id,node_id) WHERE consumed_at_ms IS NULL AND revoked_at_ms IS NULL;
CREATE INDEX IF NOT EXISTS cache_enrollment_recent ON cache_enrollment_intents(isp_id,node_id,created_at_ms);
-- Fingerprint is a scoped hash of a random client installation identifier.
-- It is a duplicate-account hint only, NOT an immutable device ID, proof of
-- account ownership, trial eligibility, or authorization credential.
CREATE INDEX IF NOT EXISTS cache_enrollment_fingerprint_hint ON cache_enrollment_intents(isp_id,fingerprint_digest) WHERE fingerprint_digest IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS cache_enrollment_immutable_identity BEFORE UPDATE ON cache_enrollment_intents
WHEN NEW.isp_id<>OLD.isp_id OR NEW.intent_id<>OLD.intent_id OR NEW.node_id<>OLD.node_id
 OR NEW.grant_hash<>OLD.grant_hash OR NEW.license_mode<>OLD.license_mode OR NEW.issued_by<>OLD.issued_by
 OR NEW.created_at_ms<>OLD.created_at_ms OR NEW.expires_at_ms<>OLD.expires_at_ms OR NEW.license_expires_at_ms<>OLD.license_expires_at_ms
 OR NEW.revision<>OLD.revision+1 OR OLD.consumed_at_ms IS NOT NULL OR OLD.revoked_at_ms IS NOT NULL
BEGIN SELECT RAISE(ABORT,'Enrollment identity or terminal state cannot change'); END;
CREATE TRIGGER IF NOT EXISTS cache_enrollment_no_delete BEFORE DELETE ON cache_enrollment_intents
BEGIN SELECT RAISE(ABORT,'Enrollment audit history must be preserved'); END;
