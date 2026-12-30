-- Isolated JOSLink CONTROL_DB only. Never apply to an ERP installation DB.
CREATE TABLE IF NOT EXISTS joslink_licenses (
 installation_id TEXT PRIMARY KEY NOT NULL,
 tenant_id TEXT NOT NULL UNIQUE,
 domain_or_ip TEXT NOT NULL UNIQUE,
 key_verifier TEXT NOT NULL CHECK(length(key_verifier)=43),
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','active','suspended')),
 expires_at INTEGER,
 revision INTEGER NOT NULL DEFAULT 1,
 rate_window INTEGER NOT NULL DEFAULT 0,
 rate_count INTEGER NOT NULL DEFAULT 0,
 verified_by TEXT NOT NULL,
 verified_at INTEGER NOT NULL,
 CHECK(state!='active' OR expires_at IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS joslink_payment_requests (
 request_id TEXT PRIMARY KEY NOT NULL,
 installation_id TEXT NOT NULL REFERENCES joslink_licenses(installation_id),
 tenant_id TEXT NOT NULL,
 domain_or_ip TEXT NOT NULL,
 method TEXT NOT NULL CHECK(method IN ('bkash','nagad','gateway')),
 trx_digest TEXT NOT NULL UNIQUE,
 trx_id TEXT NOT NULL,
 contact TEXT NOT NULL,
 input_digest TEXT NOT NULL,
 submission_digest TEXT NOT NULL UNIQUE,
 license_revision INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 created_at INTEGER NOT NULL,
 reviewed_by TEXT,
 reviewed_at INTEGER,
 evidence_ref TEXT,
 CHECK(status='pending' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND evidence_ref IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS joslink_payment_requests_install ON joslink_payment_requests(installation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS joslink_payment_requests_pending ON joslink_payment_requests(status, created_at);
-- One table for owner configuration, short-lived replay fences and immutable audit.
-- Only nonce rows expire; never delete configuration, payment or audit evidence.
CREATE TABLE IF NOT EXISTS joslink_payment_settings (
 setting_key TEXT PRIMARY KEY NOT NULL,
 value_json TEXT NOT NULL CHECK(json_valid(value_json)),
 expires_at INTEGER,
 owner_installation TEXT,
 CHECK((substr(setting_key,1,6)='nonce/' AND expires_at IS NOT NULL AND owner_installation IS NOT NULL)
    OR (substr(setting_key,1,6)!='nonce/' AND expires_at IS NULL AND owner_installation IS NULL))
);
CREATE INDEX IF NOT EXISTS joslink_nonce_expiry ON joslink_payment_settings(owner_installation,expires_at) WHERE expires_at IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS joslink_audit_no_update BEFORE UPDATE ON joslink_payment_settings WHEN substr(OLD.setting_key,1,6)='audit/' BEGIN SELECT RAISE(ABORT,'immutable audit'); END;
CREATE TRIGGER IF NOT EXISTS joslink_audit_no_delete BEFORE DELETE ON joslink_payment_settings WHEN substr(OLD.setting_key,1,6)='audit/' BEGIN SELECT RAISE(ABORT,'immutable audit'); END;
CREATE TRIGGER IF NOT EXISTS joslink_payment_no_delete BEFORE DELETE ON joslink_payment_requests BEGIN SELECT RAISE(ABORT,'immutable payment request'); END;
CREATE TRIGGER IF NOT EXISTS joslink_payment_identity_immutable BEFORE UPDATE ON joslink_payment_requests
 WHEN NEW.request_id!=OLD.request_id OR NEW.installation_id!=OLD.installation_id OR NEW.tenant_id!=OLD.tenant_id OR NEW.domain_or_ip!=OLD.domain_or_ip OR NEW.method!=OLD.method OR NEW.trx_digest!=OLD.trx_digest OR NEW.trx_id!=OLD.trx_id OR NEW.contact!=OLD.contact OR NEW.input_digest!=OLD.input_digest OR NEW.submission_digest!=OLD.submission_digest OR NEW.license_revision!=OLD.license_revision OR NEW.created_at!=OLD.created_at OR OLD.status!='pending' OR NEW.status='pending'
 BEGIN SELECT RAISE(ABORT,'immutable payment request'); END;
INSERT OR IGNORE INTO joslink_payment_settings(setting_key,value_json)
 VALUES('identity','{"schema":"joslink-license-control-v1"}'),
 ('payment','{"revision":1,"bkash_number":"","nagad_number":"","gateway_url":"","hello_email":"hello@joslinkbd.com","support_email":"support@joslinkbd.com","support_phone":"+880 1782 776655"}');
