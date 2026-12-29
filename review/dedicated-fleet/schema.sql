-- Apply only in a separately approved Fleet control-plane D1, never primary ERP.
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS fleet_control_identity (
  instance_id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK(purpose='dedicated-fleet-review')
);
CREATE TABLE IF NOT EXISTS fleet_installations (
  owner_tenant TEXT NOT NULL,
  install_id TEXT NOT NULL,
  request_key TEXT NOT NULL,
  company TEXT NOT NULL,
  domain TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL,
  zone_id TEXT NOT NULL,
  consent_ref TEXT NOT NULL,
  expires_on TEXT NOT NULL,
  module_limits TEXT NOT NULL CHECK(json_valid(module_limits)),
  auto_update INTEGER NOT NULL CHECK(auto_update IN (0,1)),
  request_digest TEXT NOT NULL,
  credential_state TEXT NOT NULL DEFAULT 'UNVERIFIED' CHECK(credential_state='UNVERIFIED'),
  registered_by INTEGER NOT NULL,
  created_ms INTEGER NOT NULL,
  PRIMARY KEY(owner_tenant,install_id),
  UNIQUE(owner_tenant,request_key)
);
CREATE TABLE IF NOT EXISTS fleet_vault (
  owner_tenant TEXT NOT NULL,
  install_id TEXT NOT NULL,
  iv TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  PRIMARY KEY(owner_tenant,install_id),
  FOREIGN KEY(owner_tenant,install_id) REFERENCES fleet_installations(owner_tenant,install_id)
);
CREATE TABLE IF NOT EXISTS fleet_plans (
  owner_tenant TEXT NOT NULL,
  install_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  source_sha TEXT NOT NULL,
  source_tree TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL,
  plan_digest TEXT NOT NULL,
  approved_by INTEGER,
  approved_ms INTEGER,
  status TEXT NOT NULL DEFAULT 'PREVIEW_HOLD'
    CHECK(status IN ('PREVIEW_HOLD','APPROVED_HOLD')),
  created_ms INTEGER NOT NULL,
  PRIMARY KEY(owner_tenant,install_id,plan_id),
  UNIQUE(owner_tenant,install_id,plan_digest),
  FOREIGN KEY(owner_tenant,install_id) REFERENCES fleet_installations(owner_tenant,install_id)
);
CREATE TABLE IF NOT EXISTS fleet_events (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_tenant TEXT NOT NULL,
  install_id TEXT NOT NULL,
  plan_id TEXT,
  stage TEXT NOT NULL CHECK(stage IN ('REGISTERED_UNVERIFIED','PREVIEW_HOLD','APPROVED_HOLD')),
  actor_id INTEGER,
  created_ms INTEGER NOT NULL,
  FOREIGN KEY(owner_tenant,install_id) REFERENCES fleet_installations(owner_tenant,install_id)
);
CREATE INDEX IF NOT EXISTS fleet_event_scope ON fleet_events(owner_tenant,install_id,event_id);
CREATE TRIGGER IF NOT EXISTS fleet_registered AFTER INSERT ON fleet_installations BEGIN
  INSERT INTO fleet_events(owner_tenant,install_id,stage,actor_id,created_ms)
  VALUES(NEW.owner_tenant,NEW.install_id,'REGISTERED_UNVERIFIED',NEW.registered_by,NEW.created_ms);
END;
CREATE TRIGGER IF NOT EXISTS fleet_plan_initial BEFORE INSERT ON fleet_plans
WHEN NEW.status<>'PREVIEW_HOLD' OR NEW.approved_by IS NOT NULL OR NEW.approved_ms IS NOT NULL
BEGIN SELECT RAISE(ABORT,'fleet starts at preview'); END;
CREATE TRIGGER IF NOT EXISTS fleet_previewed AFTER INSERT ON fleet_plans BEGIN
  INSERT INTO fleet_events(owner_tenant,install_id,plan_id,stage,created_ms)
  VALUES(NEW.owner_tenant,NEW.install_id,NEW.plan_id,'PREVIEW_HOLD',NEW.created_ms);
END;
CREATE TRIGGER IF NOT EXISTS fleet_approved AFTER UPDATE OF status ON fleet_plans
WHEN OLD.status='PREVIEW_HOLD' AND NEW.status='APPROVED_HOLD' BEGIN
  INSERT INTO fleet_events(owner_tenant,install_id,plan_id,stage,actor_id,created_ms)
  VALUES(NEW.owner_tenant,NEW.install_id,NEW.plan_id,'APPROVED_HOLD',NEW.approved_by,NEW.approved_ms);
END;
CREATE TRIGGER IF NOT EXISTS fleet_plan_immutable BEFORE UPDATE ON fleet_plans
WHEN NEW.owner_tenant<>OLD.owner_tenant OR NEW.install_id<>OLD.install_id OR NEW.plan_id<>OLD.plan_id
  OR NEW.source_sha<>OLD.source_sha OR NEW.source_tree<>OLD.source_tree
  OR NEW.manifest_sha256<>OLD.manifest_sha256 OR NEW.plan_digest<>OLD.plan_digest
  OR OLD.status<>'PREVIEW_HOLD' OR NEW.status<>'APPROVED_HOLD'
  OR NEW.approved_by IS NULL OR NEW.approved_ms IS NULL
BEGIN SELECT RAISE(ABORT,'immutable fleet plan'); END;
