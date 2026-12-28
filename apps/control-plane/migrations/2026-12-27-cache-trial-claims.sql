-- Standalone review-only claims; no credentials, resource allocations or ERP rows.
CREATE TABLE IF NOT EXISTS saas_cache_trial_claims (
 claim_id TEXT PRIMARY KEY CHECK(length(claim_id)=36),
 tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 node_id TEXT NOT NULL CHECK(length(node_id)=36 AND node_id NOT GLOB '*[^a-f0-9-]*' AND length(replace(node_id,'-',''))=32 AND substr(node_id,9,1)='-' AND substr(node_id,14,1)='-' AND substr(node_id,19,1)='-' AND substr(node_id,24,1)='-'),
 account_digest TEXT NOT NULL CHECK(length(account_digest)=64 AND account_digest NOT GLOB '*[^a-f0-9]*'),
 fingerprint_digest TEXT NOT NULL CHECK(length(fingerprint_digest)=64 AND fingerprint_digest NOT GLOB '*[^a-f0-9]*'),
 claim_digest TEXT NOT NULL UNIQUE CHECK(length(claim_digest)=64 AND claim_digest NOT GLOB '*[^a-f0-9]*'),
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','redeemed','cancelled')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
 requested_at_ms INTEGER NOT NULL CHECK(typeof(requested_at_ms)='integer' AND requested_at_ms>0),
 claim_expires_at_ms INTEGER NOT NULL CHECK(typeof(claim_expires_at_ms)='integer' AND claim_expires_at_ms>requested_at_ms),
 updated_at_ms INTEGER NOT NULL CHECK(typeof(updated_at_ms)='integer' AND updated_at_ms>=requested_at_ms),
 trial_started_at_ms INTEGER,
 trial_expires_at_ms INTEGER,
 approved_by TEXT CHECK(approved_by IS NULL OR length(trim(approved_by)) BETWEEN 1 AND 256),
 change_id TEXT UNIQUE NOT NULL CHECK(length(change_id)=36),
 CHECK((state='pending' AND approved_by IS NULL) OR state='cancelled' OR (state IN ('approved','redeemed') AND approved_by IS NOT NULL)),
 CHECK((state='redeemed' AND typeof(trial_started_at_ms)='integer' AND typeof(trial_expires_at_ms)='integer' AND trial_started_at_ms=updated_at_ms AND trial_expires_at_ms=trial_started_at_ms+2592000000) OR (state<>'redeemed' AND trial_started_at_ms IS NULL AND trial_expires_at_ms IS NULL))
);
-- Cancelled requests do not count as trials. Redeemed requests retain their
-- historical slot permanently; a changed hardware identifier is not fraud proof.
CREATE UNIQUE INDEX IF NOT EXISTS saas_cache_trial_account_device_slot
 ON saas_cache_trial_claims(account_digest,fingerprint_digest) WHERE state<>'cancelled';
CREATE UNIQUE INDEX IF NOT EXISTS saas_cache_trial_node_slot
 ON saas_cache_trial_claims(tenant_id,node_id) WHERE state<>'cancelled';
CREATE INDEX IF NOT EXISTS saas_cache_trial_tenant_idx ON saas_cache_trial_claims(tenant_id,updated_at_ms);
CREATE TRIGGER IF NOT EXISTS saas_cache_trial_insert_guard BEFORE INSERT ON saas_cache_trial_claims
WHEN NEW.state<>'pending' OR NEW.revision<>1 OR NEW.updated_at_ms<>NEW.requested_at_ms OR NOT EXISTS (
 SELECT 1 FROM saas_tenants t JOIN saas_resource_assignments a ON a.tenant_id=t.tenant_id AND a.kind='credential_scope' AND a.resource_id='cache-node.'||NEW.node_id
 JOIN saas_enterprise_controls c ON c.tenant_id=t.tenant_id AND c.control_key='feature.cache_server_module' AND c.policy='allow'
 WHERE t.tenant_id=NEW.tenant_id AND t.state='active'
)
BEGIN SELECT RAISE(ABORT,'cache trial admission denied'); END;
CREATE TRIGGER IF NOT EXISTS saas_cache_trial_change_guard BEFORE UPDATE ON saas_cache_trial_claims
WHEN NEW.claim_id<>OLD.claim_id OR NEW.tenant_id<>OLD.tenant_id OR NEW.node_id<>OLD.node_id OR NEW.account_digest<>OLD.account_digest
 OR NEW.fingerprint_digest<>OLD.fingerprint_digest OR NEW.claim_digest<>OLD.claim_digest OR NEW.requested_at_ms<>OLD.requested_at_ms
 OR NEW.claim_expires_at_ms<>OLD.claim_expires_at_ms OR NEW.change_id=OLD.change_id OR NEW.revision<>OLD.revision+1 OR NEW.updated_at_ms<OLD.updated_at_ms
 OR NOT ((OLD.state='pending' AND NEW.state IN ('approved','cancelled')) OR (OLD.state='approved' AND NEW.state IN ('redeemed','cancelled')))
 OR (OLD.approved_by IS NOT NULL AND NEW.approved_by IS NOT OLD.approved_by)
 OR (NEW.state IN ('approved','redeemed') AND (NEW.updated_at_ms>=NEW.claim_expires_at_ms OR NOT EXISTS (
 SELECT 1 FROM saas_tenants t JOIN saas_resource_assignments a ON a.tenant_id=t.tenant_id AND a.kind='credential_scope' AND a.resource_id='cache-node.'||NEW.node_id
 JOIN saas_enterprise_controls c ON c.tenant_id=t.tenant_id AND c.control_key='feature.cache_server_module' AND c.policy='allow'
 WHERE t.tenant_id=NEW.tenant_id AND t.state='active'
 )))
BEGIN SELECT RAISE(ABORT,'cache trial transition denied'); END;
CREATE TRIGGER IF NOT EXISTS saas_cache_trial_no_delete BEFORE DELETE ON saas_cache_trial_claims
BEGIN SELECT RAISE(ABORT,'cache trial history must not be deleted'); END;
CREATE TRIGGER IF NOT EXISTS saas_cache_trial_audit_insert AFTER INSERT ON saas_cache_trial_claims
BEGIN
 INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id)
 VALUES('cache-account:'||NEW.account_digest,NEW.tenant_id,'cache.trial.request',NEW.change_id);
END;
CREATE TRIGGER IF NOT EXISTS saas_cache_trial_audit_change AFTER UPDATE ON saas_cache_trial_claims
BEGIN
 INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id)
 VALUES(CASE WHEN NEW.state='approved' THEN NEW.approved_by ELSE 'cache-account:'||NEW.account_digest END,NEW.tenant_id,'cache.trial.'||NEW.state,NEW.change_id);
END;
