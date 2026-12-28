-- Additive storage governance; default OFF. Canonical execution logs and
-- approved learning remain outside retention. No network writes in migration.
CREATE TABLE IF NOT EXISTS ai_storage_profiles (
 tenant_id TEXT NOT NULL REFERENCES ai_command_settings(tenant_id),
 profile_id TEXT NOT NULL, display_name TEXT NOT NULL,
 adapter_kind TEXT NOT NULL CHECK(adapter_kind IN ('D1_COMPACT','R2_NATIVE','S3_COMPATIBLE','CUSTOM_HTTPS','ORACLE_COLLECTOR')),
 destination_ref TEXT, endpoint_url TEXT, bucket_name TEXT, region TEXT,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 verification_state TEXT NOT NULL DEFAULT 'UNVERIFIED' CHECK(verification_state IN ('UNVERIFIED','VERIFIED')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 retired_at TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,profile_id),
 CHECK(adapter_kind NOT IN ('R2_NATIVE','ORACLE_COLLECTOR') OR length(trim(coalesce(destination_ref,'')))>0),
 CHECK(adapter_kind NOT IN ('S3_COMPATIBLE','CUSTOM_HTTPS') OR length(trim(coalesce(endpoint_url,'')))>0),
 CHECK(adapter_kind<>'S3_COMPATIBLE' OR length(trim(coalesce(bucket_name,'')))>0),
 CHECK(retired_at IS NULL OR enabled=0)
);
CREATE TABLE IF NOT EXISTS ai_storage_settings (
 tenant_id TEXT PRIMARY KEY REFERENCES ai_command_settings(tenant_id),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 retention_days INTEGER CHECK(retention_days IS NULL OR retention_days>0),
 max_summary_rows INTEGER CHECK(max_summary_rows IS NULL OR max_summary_rows>0),
 max_summary_mb INTEGER CHECK(max_summary_mb IS NULL OR max_summary_mb>0),
 archive_profile_id TEXT,
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(tenant_id,archive_profile_id) REFERENCES ai_storage_profiles(tenant_id,profile_id)
);
CREATE TABLE IF NOT EXISTS ai_storage_credentials (
 tenant_id TEXT NOT NULL, profile_id TEXT NOT NULL,
 credential_version INTEGER NOT NULL CHECK(credential_version>0),
 encrypted_credentials TEXT NOT NULL, encryption_iv TEXT NOT NULL, scope_digest TEXT NOT NULL CHECK(length(scope_digest)=64 AND scope_digest NOT GLOB '*[^0-9a-f]*'),
 profile_revision INTEGER NOT NULL CHECK(profile_revision>0),
 stored_actor_ref TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 revoked_at TEXT,
 PRIMARY KEY(tenant_id,profile_id,credential_version),
 FOREIGN KEY(tenant_id,profile_id) REFERENCES ai_storage_profiles(tenant_id,profile_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_storage_one_live_credential ON ai_storage_credentials(tenant_id,profile_id) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS ai_storage_summary_cache (
 tenant_id TEXT NOT NULL,
 request_id TEXT NOT NULL,
 event_no INTEGER NOT NULL,
 summary_json TEXT NOT NULL,
 content_digest TEXT NOT NULL CHECK(length(content_digest)=64 AND content_digest NOT GLOB '*[^0-9a-f]*'),
 byte_count INTEGER NOT NULL CHECK(byte_count>0),
 created_at TEXT NOT NULL,
 PRIMARY KEY(tenant_id,request_id,event_no),
 FOREIGN KEY(tenant_id,request_id,event_no) REFERENCES ai_execution_logs(tenant_id,request_id,event_no)
);
CREATE INDEX IF NOT EXISTS ai_storage_cache_fifo ON ai_storage_summary_cache(tenant_id,created_at,request_id,event_no);
-- Only trusted archive workers may create a receipt. Archive writer must
-- obtain conditional immutable creation and read back exact verified bytes.
-- No HTTP endpoint accepts receipts or directly invokes retention deletion.
CREATE TABLE IF NOT EXISTS ai_storage_archive_receipts (
 tenant_id TEXT NOT NULL, request_id TEXT NOT NULL, event_no INTEGER NOT NULL,
 profile_id TEXT NOT NULL, profile_revision INTEGER NOT NULL CHECK(profile_revision>0),
 immutable_object_ref TEXT NOT NULL,
 content_digest TEXT NOT NULL CHECK(length(content_digest)=64 AND content_digest NOT GLOB '*[^0-9a-f]*'),
 wire_digest TEXT NOT NULL CHECK(length(wire_digest)=64 AND wire_digest NOT GLOB '*[^0-9a-f]*'),
 verified_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,request_id,event_no,profile_id,profile_revision),
 FOREIGN KEY(tenant_id,request_id,event_no) REFERENCES ai_execution_logs(tenant_id,request_id,event_no),
 FOREIGN KEY(tenant_id,profile_id) REFERENCES ai_storage_profiles(tenant_id,profile_id),
 UNIQUE(tenant_id,profile_id,immutable_object_ref)
);
CREATE TRIGGER IF NOT EXISTS ai_storage_receipt_immutable_update BEFORE UPDATE ON ai_storage_archive_receipts BEGIN SELECT RAISE(ABORT,'Archive receipt immutable'); END;
CREATE TRIGGER IF NOT EXISTS ai_storage_receipt_immutable_delete BEFORE DELETE ON ai_storage_archive_receipts BEGIN SELECT RAISE(ABORT,'Archive receipt immutable'); END;
CREATE TRIGGER IF NOT EXISTS ai_storage_cache_immutable_update BEFORE UPDATE ON ai_storage_summary_cache BEGIN SELECT RAISE(ABORT,'Compact summary immutable'); END;
CREATE TRIGGER IF NOT EXISTS ai_storage_cache_requires_verified_archive BEFORE DELETE ON ai_storage_summary_cache
 WHEN NOT EXISTS(
 SELECT 1 FROM ai_storage_archive_receipts r JOIN ai_storage_settings s ON s.tenant_id=r.tenant_id AND s.archive_profile_id=r.profile_id
 JOIN ai_storage_profiles p ON p.tenant_id=r.tenant_id AND p.profile_id=r.profile_id AND p.revision=r.profile_revision
 WHERE r.tenant_id=OLD.tenant_id AND r.request_id=OLD.request_id AND r.event_no=OLD.event_no AND r.content_digest=OLD.content_digest
 AND s.enabled=1 AND p.enabled=1 AND p.retired_at IS NULL AND p.verification_state='VERIFIED' AND p.adapter_kind<>'D1_COMPACT'
 )
 BEGIN SELECT RAISE(ABORT,'Verified immutable archive required'); END;
