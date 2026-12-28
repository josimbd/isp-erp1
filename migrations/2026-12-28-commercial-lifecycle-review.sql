-- Additive owner-only System Hub review metadata. It is not a second license,
-- tenant, plan, receipt, payment, subscription or entitlement authority.
-- Existing commercial_licenses and central SaaS tables are never modified.
CREATE TABLE IF NOT EXISTS commercial_lifecycle_settings(
 owner_tenant_id TEXT PRIMARY KEY NOT NULL CHECK(length(trim(owner_tenant_id))>0),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 expiring_within_days INTEGER CHECK(expiring_within_days IS NULL OR expiring_within_days BETWEEN 0 AND 366),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms>0),
 updated_by INTEGER NOT NULL CHECK(updated_by>0)
);
CREATE TABLE IF NOT EXISTS commercial_lifecycle_preferences(
 owner_tenant_id TEXT NOT NULL REFERENCES commercial_lifecycle_settings(owner_tenant_id),
 domain TEXT NOT NULL REFERENCES commercial_licenses(domain),
 plan_reference TEXT CHECK(plan_reference IS NULL OR length(plan_reference) BETWEEN 1 AND 120),
 grace_days INTEGER NOT NULL DEFAULT 0 CHECK(grace_days BETWEEN 0 AND 366),
 reminder_offsets_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(reminder_offsets_json) AND json_type(reminder_offsets_json)='array' AND json_array_length(reminder_offsets_json)<=16 AND length(reminder_offsets_json)<=100),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms>0),
 updated_by INTEGER NOT NULL CHECK(updated_by>0),
 PRIMARY KEY(owner_tenant_id,domain)
);
-- Owner-attested evidence is not native technical verification. No
-- credentials, contact info, transaction ID, private URL or payload is stored.
CREATE TABLE IF NOT EXISTS commercial_lifecycle_evidence(
 owner_tenant_id TEXT NOT NULL REFERENCES commercial_lifecycle_settings(owner_tenant_id),
 domain TEXT NOT NULL REFERENCES commercial_licenses(domain),
 step TEXT NOT NULL CHECK(step IN('BRANDING','PACKAGE','MIKROTIK','PPPOE','PAYMENT','SMS','CREDENTIAL_HANDOVER','SETUP_ACCESS')),
 status TEXT NOT NULL CHECK(status IN('PENDING','OWNER_REPORTED','FAILED')),
 evidence_ref TEXT CHECK(evidence_ref IS NULL OR length(evidence_ref) BETWEEN 1 AND 120),
 observed_at_ms INTEGER CHECK(observed_at_ms IS NULL OR observed_at_ms>0),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms>0),
 updated_by INTEGER NOT NULL CHECK(updated_by>0),
 PRIMARY KEY(owner_tenant_id,domain,step),
 CHECK((status='PENDING' AND evidence_ref IS NULL AND observed_at_ms IS NULL) OR (status<>'PENDING' AND evidence_ref IS NOT NULL AND observed_at_ms IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS commercial_lifecycle_events(
 owner_tenant_id TEXT NOT NULL REFERENCES commercial_lifecycle_settings(owner_tenant_id),
 event_id TEXT NOT NULL,
 domain TEXT REFERENCES commercial_licenses(domain),
 actor_staff_id INTEGER NOT NULL CHECK(actor_staff_id>0),
 event_type TEXT NOT NULL CHECK(event_type IN('SETTINGS_REVIEW','PREFERENCES_REVIEW','EVIDENCE_REVIEW')),
 step TEXT,
 revision INTEGER NOT NULL CHECK(revision>0),
 created_at_ms INTEGER NOT NULL CHECK(created_at_ms>0),
 PRIMARY KEY(owner_tenant_id,event_id)
);
CREATE INDEX IF NOT EXISTS commercial_lifecycle_event_recent ON commercial_lifecycle_events(owner_tenant_id,created_at_ms DESC);
CREATE TRIGGER IF NOT EXISTS commercial_lifecycle_events_immutable_update BEFORE UPDATE ON commercial_lifecycle_events BEGIN SELECT RAISE(ABORT,'Commercial lifecycle review history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS commercial_lifecycle_events_immutable_delete BEFORE DELETE ON commercial_lifecycle_events BEGIN SELECT RAISE(ABORT,'Commercial lifecycle review history is append-only'); END;
