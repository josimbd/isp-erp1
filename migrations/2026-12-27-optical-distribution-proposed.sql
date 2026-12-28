-- PROPOSAL ONLY. Review before adding to repository migration manifest.
-- Additive D1/SQLite schema. No existing-table DDL, data backfill, credential,
-- transport, endpoint, or policy mutations. Apply only after separate approval.
-- D1 enforces foreign keys; all application statements must bind tenant from
-- installationTenant(env) and enforce RBAC + branch/POP/device scope.
-- This SQL cannot enforce authenticated user identity by itself.

-- Feature default OFF; new UI and endpoints must use tenant module/RBAC checks.
CREATE TABLE IF NOT EXISTS optical_workspace_settings (
  tenant_id TEXT PRIMARY KEY NOT NULL CHECK(length(trim(tenant_id))>0),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  auto_sync_enabled INTEGER NOT NULL DEFAULT 0 CHECK(auto_sync_enabled IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Physical field asset. photo_url is an optional opaque application-managed
-- reference, never a public storage URL, never arbitrary URL input from a client.
-- Capture/serve via an authorized existing storage service; no new bucket.
CREATE TABLE IF NOT EXISTS optical_tj_boxes (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL CHECK(length(trim(tenant_id))>0),
  box_code TEXT NOT NULL CHECK(length(trim(box_code))>0),
  box_name TEXT NOT NULL CHECK(length(trim(box_name))>0),
  area_zone TEXT,
  branch_id INTEGER,
  pop_id INTEGER,
  pole_number TEXT,
  latitude REAL,
  longitude REAL,
  gps_accuracy_m REAL CHECK(gps_accuracy_m IS NULL OR gps_accuracy_m>=0),
  photo_url TEXT,
  incoming_cable_info TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','DAMAGED','MAINTENANCE','FAULT')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK(branch_id IS NOT NULL OR pop_id IS NOT NULL),
  CHECK((latitude IS NULL AND longitude IS NULL) OR
    (latitude IS NOT NULL AND longitude IS NOT NULL AND latitude>=-90 AND latitude<=90 AND longitude>=-180 AND longitude<=180)),
  CHECK(photo_url IS NULL OR (photo_url LIKE 'optical/tj/%' AND length(photo_url)>length('optical/tj/') AND photo_url NOT LIKE '%..%' AND photo_url NOT LIKE '%://%')),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,box_code)
);
CREATE INDEX IF NOT EXISTS idx_optical_tj_scope ON optical_tj_boxes(tenant_id,branch_id,pop_id,status);

-- Owner-configurable manufacturer ratio/loss profiles. No seeded guessed
-- optical loss. Per-port JSON is validated against total_outputs in the service.
CREATE TABLE IF NOT EXISTS optical_splitter_profiles (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL CHECK(length(trim(tenant_id))>0),
  name TEXT NOT NULL CHECK(length(trim(name))>0),
  manufacturer TEXT,
  split_ratio TEXT NOT NULL,
  custom_ratio_label TEXT,
  total_outputs INTEGER NOT NULL CHECK(typeof(total_outputs)='integer' AND total_outputs>0),
  default_loss_db REAL CHECK(default_loss_db IS NULL OR default_loss_db>=0),
  per_output_loss_json TEXT CHECK(per_output_loss_json IS NULL OR json_valid(per_output_loss_json)),
  loss_evidence TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK((split_ratio='CUSTOM' AND length(trim(coalesce(custom_ratio_label,'')))>0)
      OR (split_ratio=('1:'||total_outputs) AND custom_ratio_label IS NULL)),
  CHECK((default_loss_db IS NULL AND per_output_loss_json IS NULL) OR length(trim(coalesce(loss_evidence,'')))>0),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,name)
);

-- Switch uplinks are separate physical/evidence records, not invented ONUs.
-- User's Unassigned Pool can render a separate switch/uplink group from here.
CREATE TABLE IF NOT EXISTS optical_switch_uplinks (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL CHECK(length(trim(tenant_id))>0),
  switch_id TEXT NOT NULL CHECK(length(trim(switch_id))>0),
  switch_port_key TEXT NOT NULL CHECK(length(trim(switch_port_key))>0),
  vlan_key TEXT NOT NULL DEFAULT '',
  olt_id TEXT,
  olt_uplink_port TEXT,
  evidence_status TEXT NOT NULL DEFAULT 'UNVERIFIED' CHECK(evidence_status IN ('UNVERIFIED','VERIFIED','AMBIGUOUS')),
  evidence_ref TEXT,
  sync_source TEXT NOT NULL CHECK(sync_source IN ('SWITCH_SNMP','ORACLE_COLLECTOR','MIKROTIK_API','EXISTING_TELEMETRY','MANUAL')),
  last_seen_at TEXT,
  CHECK(last_seen_at IS NULL OR julianday(last_seen_at) IS NOT NULL),
  CHECK(evidence_status<>'VERIFIED' OR (length(trim(coalesce(olt_id,'')))>0 AND length(trim(coalesce(olt_uplink_port,'')))>0 AND length(trim(coalesce(evidence_ref,'')))>0)),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,switch_id,switch_port_key,vlan_key)
);
CREATE INDEX IF NOT EXISTS idx_optical_switch_correlation ON optical_switch_uplinks(tenant_id,olt_id,evidence_status);

-- Verified port identity and owner-entered manufacturer/optics parameters.
-- Canonical OLT refs are namespaced, not assumed equal across inventories.
CREATE TABLE IF NOT EXISTS optical_pon_profiles (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL CHECK(length(trim(tenant_id))>0),
  olt_id TEXT NOT NULL CHECK(length(trim(olt_id))>0),
  pon_port TEXT NOT NULL CHECK(length(trim(pon_port))>0),
  max_onus INTEGER CHECK(max_onus IS NULL OR (typeof(max_onus)='integer' AND max_onus>0)),
  max_splitter_outputs INTEGER NOT NULL CHECK(typeof(max_splitter_outputs)='integer' AND max_splitter_outputs>0),
  capacity_evidence TEXT,
  olt_sfp_tx_dbm REAL,
  fiber_loss_db_per_km REAL CHECK(fiber_loss_db_per_km IS NULL OR fiber_loss_db_per_km>=0),
  connector_loss_db REAL CHECK(connector_loss_db IS NULL OR connector_loss_db>=0),
  warning_rx_dbm REAL,
  critical_rx_dbm REAL,
  optical_config_evidence TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK((warning_rx_dbm IS NULL AND critical_rx_dbm IS NULL)
      OR (warning_rx_dbm IS NOT NULL AND critical_rx_dbm IS NOT NULL AND warning_rx_dbm>critical_rx_dbm)),
  CHECK(max_onus IS NULL OR length(trim(coalesce(capacity_evidence,'')))>0),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,olt_id,pon_port)
);

CREATE TABLE IF NOT EXISTS optical_splitters (
  id TEXT PRIMARY KEY NOT NULL CHECK(length(trim(id))>0),
  tenant_id TEXT NOT NULL CHECK(length(trim(tenant_id))>0),
  olt_id TEXT NOT NULL,
  pon_port TEXT NOT NULL,
  tj_box_id TEXT,
  profile_id TEXT,
  parent_type TEXT NOT NULL CHECK(parent_type IN ('PON_PORT','SPLITTER_OUTPUT')),
  parent_id TEXT NOT NULL CHECK(length(trim(parent_id))>0),
  name TEXT NOT NULL CHECK(length(trim(name))>0),
  split_ratio TEXT NOT NULL,
  custom_ratio_label TEXT,
  total_outputs INTEGER NOT NULL CHECK(typeof(total_outputs)='integer' AND total_outputs>0),
  insertion_loss_db REAL NOT NULL DEFAULT 0.0 CHECK(insertion_loss_db>=0),
  -- DEFAULT 0 in the requested schema is not a measured zero; gate estimation.
  loss_configured INTEGER NOT NULL DEFAULT 0 CHECK(loss_configured IN (0,1)),
  loss_evidence TEXT,
  cable_core_info TEXT,
  incoming_core_color TEXT,
  location_note TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','FAULT','MAINTENANCE')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK((split_ratio='CUSTOM' AND length(trim(coalesce(custom_ratio_label,'')))>0)
      OR (split_ratio=('1:'||total_outputs) AND custom_ratio_label IS NULL)),
  CHECK(loss_configured=0 OR length(trim(coalesce(loss_evidence,'')))>0),
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,olt_id,pon_port) REFERENCES optical_pon_profiles(tenant_id,olt_id,pon_port),
  FOREIGN KEY(tenant_id,tj_box_id) REFERENCES optical_tj_boxes(tenant_id,id),
  FOREIGN KEY(tenant_id,profile_id) REFERENCES optical_splitter_profiles(tenant_id,id)
);
-- One physical root per PON port; add a physical optical splitter if branching.
CREATE UNIQUE INDEX IF NOT EXISTS idx_optical_one_root
  ON optical_splitters(tenant_id,olt_id,pon_port) WHERE parent_type='PON_PORT';
-- A parent splitter output can feed only one downstream splitter.
CREATE UNIQUE INDEX IF NOT EXISTS idx_optical_one_child
  ON optical_splitters(tenant_id,parent_id) WHERE parent_type='SPLITTER_OUTPUT';
CREATE INDEX IF NOT EXISTS idx_optical_splitter_tree
  ON optical_splitters(tenant_id,olt_id,pon_port,parent_type,parent_id);

CREATE TABLE IF NOT EXISTS optical_unassigned_pool (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL CHECK(length(trim(tenant_id))>0),
  olt_id TEXT,
  pon_port TEXT,
  switch_uplink_id TEXT,
  switch_id TEXT,
  switch_port_vlan TEXT,
  suggested_tj_box_id TEXT,
  onu_index TEXT,
  onu_mac_or_sn TEXT NOT NULL CHECK(length(trim(onu_mac_or_sn))>0),
  rx_power_dbm REAL,
  tx_power_dbm REAL,
  fiber_distance_m INTEGER CHECK(fiber_distance_m IS NULL OR (typeof(fiber_distance_m)='integer' AND fiber_distance_m>=0)),
  onu_status TEXT CHECK(onu_status IS NULL OR onu_status IN ('ONLINE','LOS','DYING_GASP','OFFLINE','UNKNOWN','STALE')),
  matched_pppoe_username TEXT,
  matched_client_id TEXT,
  match_confidence TEXT NOT NULL DEFAULT 'UNVERIFIED'
    CHECK(match_confidence IN ('UNVERIFIED','VERIFIED_AUTO','VERIFIED_MANUAL','AMBIGUOUS')),
  sync_source TEXT NOT NULL CHECK(sync_source IN ('OLT_SNMP','ORACLE_COLLECTOR','MIKROTIK_API','SWITCH_SNMP','MANUAL','EXISTING_TELEMETRY')),
  source_namespace TEXT NOT NULL CHECK(length(trim(source_namespace))>0),
  source_record_id TEXT NOT NULL CHECK(length(trim(source_record_id))>0),
  -- Stable physical ONU identity only after an authoritative, unique proof.
  -- Multiple transports for the same physical device converge on this key.
  canonical_onu_key TEXT,
  identity_verified INTEGER NOT NULL DEFAULT 0 CHECK(identity_verified IN (0,1)),
  is_mapped INTEGER NOT NULL DEFAULT 0 CHECK(is_mapped IN (0,1)),
  first_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at TEXT,
  acknowledged_at TEXT,
  CHECK(last_seen_at IS NULL OR julianday(last_seen_at) IS NOT NULL),
  CHECK(acknowledged_at IS NULL OR julianday(acknowledged_at) IS NOT NULL),
  CHECK((olt_id IS NULL AND pon_port IS NULL) OR (olt_id IS NOT NULL AND pon_port IS NOT NULL)),
  CHECK(identity_verified=0 OR length(trim(coalesce(canonical_onu_key,'')))>0),
  CHECK((match_confidence IN ('VERIFIED_AUTO','VERIFIED_MANUAL')
       AND identity_verified=1 AND length(trim(coalesce(matched_client_id,'')))>0
       AND length(trim(coalesce(matched_pppoe_username,'')))>0)
       OR (match_confidence IN ('UNVERIFIED','AMBIGUOUS') AND matched_client_id IS NULL AND matched_pppoe_username IS NULL)),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,source_namespace,source_record_id),
  FOREIGN KEY(tenant_id,olt_id,pon_port) REFERENCES optical_pon_profiles(tenant_id,olt_id,pon_port),
  FOREIGN KEY(tenant_id,switch_uplink_id) REFERENCES optical_switch_uplinks(tenant_id,id),
  FOREIGN KEY(tenant_id,suggested_tj_box_id) REFERENCES optical_tj_boxes(tenant_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_optical_verified_onu
  ON optical_unassigned_pool(tenant_id,canonical_onu_key) WHERE identity_verified=1;
CREATE INDEX IF NOT EXISTS idx_optical_pool_group
  ON optical_unassigned_pool(tenant_id,olt_id,pon_port,is_mapped,last_seen_at);

CREATE TABLE IF NOT EXISTS optical_splitter_outputs (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL CHECK(length(trim(tenant_id))>0),
  splitter_id TEXT NOT NULL,
  output_port_no INTEGER NOT NULL CHECK(typeof(output_port_no)='integer' AND output_port_no>0),
  allocation_type TEXT NOT NULL DEFAULT 'FREE'
    CHECK(allocation_type IN ('FREE','CHILD_SPLITTER','CLIENT_ONU','RESERVED')),
  allocated_id TEXT,
  core_color TEXT,
  custom_loss_db REAL CHECK(custom_loss_db IS NULL OR custom_loss_db>=0),
  custom_loss_evidence TEXT,
  status TEXT NOT NULL DEFAULT 'OK' CHECK(status IN ('OK','FAULT')),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK((allocation_type IN ('FREE','RESERVED') AND allocated_id IS NULL)
      OR (allocation_type IN ('CHILD_SPLITTER','CLIENT_ONU') AND length(trim(coalesce(allocated_id,'')))>0)),
  CHECK(custom_loss_db IS NULL OR length(trim(coalesce(custom_loss_evidence,'')))>0),
  UNIQUE(tenant_id,id),
  UNIQUE(splitter_id,output_port_no),
  FOREIGN KEY(tenant_id,splitter_id) REFERENCES optical_splitters(tenant_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_optical_one_allocated_target
  ON optical_splitter_outputs(tenant_id,allocation_type,allocated_id)
  WHERE allocation_type IN ('CHILD_SPLITTER','CLIENT_ONU');
CREATE INDEX IF NOT EXISTS idx_optical_free_outputs
  ON optical_splitter_outputs(tenant_id,splitter_id,allocation_type,output_port_no);

-- No untrusted body tokens or personal details in these receipt/audit records.
CREATE TABLE IF NOT EXISTS optical_sync_receipts (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL CHECK(length(trim(tenant_id))>0),
  source_namespace TEXT NOT NULL,
  source_event_id TEXT NOT NULL,
  payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND lower(payload_digest) NOT GLOB '*[^0-9a-f]*'),
  staged_count INTEGER NOT NULL DEFAULT 0 CHECK(staged_count>=0),
  unresolved_count INTEGER NOT NULL DEFAULT 0 CHECK(unresolved_count>=0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id,source_namespace,source_event_id)
);
CREATE TABLE IF NOT EXISTS optical_audit_events (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL CHECK(length(trim(tenant_id))>0),
  actor_ref TEXT NOT NULL,
  operation TEXT NOT NULL,
  entity_ref TEXT NOT NULL,
  request_id TEXT NOT NULL,
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND lower(request_digest) NOT GLOB '*[^0-9a-f]*'),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id,request_id)
);
CREATE INDEX IF NOT EXISTS idx_optical_audit_time ON optical_audit_events(tenant_id,created_at);

-- Protect new-table identity and configured limits.
CREATE TRIGGER IF NOT EXISTS trg_optical_pon_identity
BEFORE UPDATE ON optical_pon_profiles
BEGIN
  SELECT CASE WHEN NEW.id<>OLD.id OR NEW.tenant_id<>OLD.tenant_id OR NEW.olt_id<>OLD.olt_id OR NEW.pon_port<>OLD.pon_port
    THEN RAISE(ABORT,'PON identity immutable') END;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM optical_splitters s WHERE s.tenant_id=OLD.tenant_id AND s.olt_id=OLD.olt_id AND s.pon_port=OLD.pon_port AND s.total_outputs>NEW.max_splitter_outputs)
    THEN RAISE(ABORT,'Splitter profile limit below existing boxes') END;
  SELECT CASE WHEN NEW.max_onus IS NOT NULL AND NEW.max_onus<
    (SELECT COUNT(*) FROM optical_splitter_outputs o JOIN optical_splitters s ON s.tenant_id=o.tenant_id AND s.id=o.splitter_id
      WHERE s.tenant_id=OLD.tenant_id AND s.olt_id=OLD.olt_id AND s.pon_port=OLD.pon_port AND o.allocation_type='CLIENT_ONU')
    THEN RAISE(ABORT,'PON limit below mapped ONU count') END;
END;

CREATE TRIGGER IF NOT EXISTS trg_optical_splitter_insert_guard
BEFORE INSERT ON optical_splitters
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM optical_pon_profiles p WHERE p.tenant_id=NEW.tenant_id AND p.olt_id=NEW.olt_id AND p.pon_port=NEW.pon_port AND p.max_splitter_outputs>=NEW.total_outputs)
    THEN RAISE(ABORT,'PON profile or output capacity unavailable') END;
  SELECT CASE WHEN NEW.profile_id IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM optical_splitter_profiles r WHERE r.tenant_id=NEW.tenant_id AND r.id=NEW.profile_id
       AND r.total_outputs=NEW.total_outputs AND r.split_ratio=NEW.split_ratio AND r.custom_ratio_label IS NEW.custom_ratio_label)
    THEN RAISE(ABORT,'Splitter profile/tenant mismatch') END;
  SELECT CASE WHEN NEW.parent_type='PON_PORT' AND NOT EXISTS(SELECT 1 FROM optical_pon_profiles p WHERE p.tenant_id=NEW.tenant_id AND p.id=NEW.parent_id AND p.olt_id=NEW.olt_id AND p.pon_port=NEW.pon_port)
    THEN RAISE(ABORT,'Root PON mismatch') END;
  SELECT CASE WHEN NEW.parent_type='SPLITTER_OUTPUT' AND NOT EXISTS(
    SELECT 1 FROM optical_splitter_outputs o JOIN optical_splitters s ON s.id=o.splitter_id AND s.tenant_id=o.tenant_id
    WHERE o.id=NEW.parent_id AND o.tenant_id=NEW.tenant_id AND s.olt_id=NEW.olt_id AND s.pon_port=NEW.pon_port
      AND s.status='ACTIVE' AND o.status='OK' AND o.allocation_type='FREE'
      AND (s.tj_box_id IS NULL OR EXISTS(SELECT 1 FROM optical_tj_boxes b WHERE b.tenant_id=s.tenant_id AND b.id=s.tj_box_id AND b.status='ACTIVE')))
    THEN RAISE(ABORT,'Parent output unavailable') END;
END;

CREATE TRIGGER IF NOT EXISTS trg_optical_splitter_insert_ports
AFTER INSERT ON optical_splitters
BEGIN
  -- One SQLite statement; no 512 separate parameterized network requests.
  -- max_splitter_outputs above is an owner-configured supported limit.
  INSERT INTO optical_splitter_outputs(id,tenant_id,splitter_id,output_port_no)
    SELECT NEW.id||':out:'||n,NEW.tenant_id,NEW.id,n
    FROM (WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<NEW.total_outputs) SELECT n FROM seq);
  UPDATE optical_splitter_outputs SET allocation_type='CHILD_SPLITTER',allocated_id=NEW.id,updated_at=CURRENT_TIMESTAMP
    WHERE tenant_id=NEW.tenant_id AND id=NEW.parent_id AND NEW.parent_type='SPLITTER_OUTPUT';
END;

CREATE TRIGGER IF NOT EXISTS trg_optical_splitter_update_guard
BEFORE UPDATE ON optical_splitters
BEGIN
  -- Do not resize a recorded physical box in place. Create a verified replacement under
  -- a separately reviewed workflow, preserving historical allocation and audit.
  SELECT CASE WHEN NEW.id<>OLD.id OR NEW.tenant_id<>OLD.tenant_id OR NEW.olt_id<>OLD.olt_id
    OR NEW.pon_port<>OLD.pon_port OR NEW.total_outputs<>OLD.total_outputs
    THEN RAISE(ABORT,'Splitter identity/physical output count immutable') END;
  SELECT CASE WHEN NEW.profile_id IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM optical_splitter_profiles r WHERE r.tenant_id=NEW.tenant_id AND r.id=NEW.profile_id
       AND r.total_outputs=NEW.total_outputs AND r.split_ratio=NEW.split_ratio AND r.custom_ratio_label IS NEW.custom_ratio_label)
    THEN RAISE(ABORT,'Splitter profile/tenant mismatch') END;
  SELECT CASE WHEN NEW.parent_type='PON_PORT' AND NOT EXISTS(SELECT 1 FROM optical_pon_profiles p WHERE p.tenant_id=NEW.tenant_id AND p.id=NEW.parent_id AND p.olt_id=NEW.olt_id AND p.pon_port=NEW.pon_port)
    THEN RAISE(ABORT,'Root PON mismatch') END;
  SELECT CASE WHEN (NEW.parent_type<>OLD.parent_type OR NEW.parent_id<>OLD.parent_id) AND NEW.parent_type='SPLITTER_OUTPUT' AND NOT EXISTS(
    SELECT 1 FROM optical_splitter_outputs o JOIN optical_splitters s ON s.id=o.splitter_id AND s.tenant_id=o.tenant_id
    WHERE o.id=NEW.parent_id AND o.tenant_id=NEW.tenant_id AND s.olt_id=NEW.olt_id AND s.pon_port=NEW.pon_port
      AND s.status='ACTIVE' AND o.status='OK' AND o.allocation_type='FREE'
      AND (s.tj_box_id IS NULL OR EXISTS(SELECT 1 FROM optical_tj_boxes b WHERE b.tenant_id=s.tenant_id AND b.id=s.tj_box_id AND b.status='ACTIVE')))
    THEN RAISE(ABORT,'Move target output unavailable') END;
  -- Walk ancestors from the proposed parent. UNION (not UNION ALL) prevents
  -- nontermination if an unexpected pre-existing loop is encountered.
  SELECT CASE WHEN NEW.parent_type='SPLITTER_OUTPUT' AND EXISTS(
    WITH RECURSIVE ancestors(id) AS (
      SELECT o.splitter_id FROM optical_splitter_outputs o WHERE o.tenant_id=NEW.tenant_id AND o.id=NEW.parent_id
      UNION
      SELECT o.splitter_id FROM ancestors a
      JOIN optical_splitters s ON s.tenant_id=NEW.tenant_id AND s.id=a.id AND s.parent_type='SPLITTER_OUTPUT'
      JOIN optical_splitter_outputs o ON o.tenant_id=s.tenant_id AND o.id=s.parent_id
    ) SELECT 1 FROM ancestors WHERE id=NEW.id)
    THEN RAISE(ABORT,'Splitter cycle rejected') END;
END;
CREATE TRIGGER IF NOT EXISTS trg_optical_splitter_move
AFTER UPDATE OF parent_type,parent_id ON optical_splitters
WHEN NEW.parent_type<>OLD.parent_type OR NEW.parent_id<>OLD.parent_id
BEGIN
  UPDATE optical_splitter_outputs SET allocation_type='FREE',allocated_id=NULL,updated_at=CURRENT_TIMESTAMP
    WHERE tenant_id=OLD.tenant_id AND id=OLD.parent_id AND OLD.parent_type='SPLITTER_OUTPUT' AND allocation_type='CHILD_SPLITTER' AND allocated_id=OLD.id;
  UPDATE optical_splitter_outputs SET allocation_type='CHILD_SPLITTER',allocated_id=NEW.id,updated_at=CURRENT_TIMESTAMP
    WHERE tenant_id=NEW.tenant_id AND id=NEW.parent_id AND NEW.parent_type='SPLITTER_OUTPUT' AND allocation_type='FREE';
END;

CREATE TRIGGER IF NOT EXISTS trg_optical_output_insert_guard
BEFORE INSERT ON optical_splitter_outputs
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM optical_splitters s WHERE s.tenant_id=NEW.tenant_id AND s.id=NEW.splitter_id AND NEW.output_port_no BETWEEN 1 AND s.total_outputs)
    THEN RAISE(ABORT,'Output number outside configured profile') END;
  SELECT CASE WHEN NEW.allocation_type<>'FREE' OR NEW.allocated_id IS NOT NULL
    THEN RAISE(ABORT,'Create outputs free, then map') END;
END;
CREATE TRIGGER IF NOT EXISTS trg_optical_output_identity
BEFORE UPDATE ON optical_splitter_outputs
BEGIN
  SELECT CASE WHEN NEW.id<>OLD.id OR NEW.tenant_id<>OLD.tenant_id OR NEW.splitter_id<>OLD.splitter_id OR NEW.output_port_no<>OLD.output_port_no
    THEN RAISE(ABORT,'Output identity immutable') END;
END;
CREATE TRIGGER IF NOT EXISTS trg_optical_output_allocate
BEFORE UPDATE OF allocation_type,allocated_id ON optical_splitter_outputs
WHEN NEW.allocation_type<>OLD.allocation_type OR NEW.allocated_id IS NOT OLD.allocated_id
BEGIN
  SELECT CASE WHEN OLD.allocation_type<>'FREE' AND NEW.allocation_type<>'FREE'
    THEN RAISE(ABORT,'Unmap existing allocation first') END;
  SELECT CASE WHEN NEW.allocation_type<>'FREE' AND NOT EXISTS(SELECT 1 FROM optical_splitters s WHERE s.id=NEW.splitter_id AND s.tenant_id=NEW.tenant_id AND s.status='ACTIVE' AND NEW.status='OK'
      AND (s.tj_box_id IS NULL OR EXISTS(SELECT 1 FROM optical_tj_boxes b WHERE b.tenant_id=s.tenant_id AND b.id=s.tj_box_id AND b.status='ACTIVE')))
    THEN RAISE(ABORT,'Box or output unavailable') END;
  SELECT CASE WHEN OLD.allocation_type='CHILD_SPLITTER' AND EXISTS(
    SELECT 1 FROM optical_splitters c WHERE c.tenant_id=OLD.tenant_id AND c.id=OLD.allocated_id
      AND c.parent_type='SPLITTER_OUTPUT' AND c.parent_id=OLD.id)
    THEN RAISE(ABORT,'Move child atomically before releasing parent port') END;
  SELECT CASE WHEN NEW.allocation_type='CHILD_SPLITTER' AND NOT EXISTS(
    SELECT 1 FROM optical_splitters c JOIN optical_splitters s ON s.tenant_id=c.tenant_id AND s.id=NEW.splitter_id
    WHERE c.tenant_id=NEW.tenant_id AND c.id=NEW.allocated_id AND c.parent_type='SPLITTER_OUTPUT' AND c.parent_id=NEW.id
       AND c.olt_id=s.olt_id AND c.pon_port=s.pon_port)
    THEN RAISE(ABORT,'Child parent/tenant/PON mismatch') END;
  SELECT CASE WHEN NEW.allocation_type='CLIENT_ONU' AND NOT EXISTS(
    SELECT 1 FROM optical_unassigned_pool u JOIN optical_splitters s ON s.tenant_id=u.tenant_id AND s.id=NEW.splitter_id
    WHERE u.tenant_id=NEW.tenant_id AND u.id=NEW.allocated_id AND u.identity_verified=1 AND u.is_mapped=0
       AND u.olt_id=s.olt_id AND u.pon_port=s.pon_port)
    THEN RAISE(ABORT,'ONU unverified, assigned or outside PON') END;
  SELECT CASE WHEN NEW.allocation_type='CLIENT_ONU' AND NOT EXISTS(
    SELECT 1 FROM optical_splitters s JOIN optical_pon_profiles p ON p.tenant_id=s.tenant_id AND p.olt_id=s.olt_id AND p.pon_port=s.pon_port
    WHERE s.tenant_id=NEW.tenant_id AND s.id=NEW.splitter_id AND p.max_onus IS NOT NULL AND p.max_onus>(
      SELECT COUNT(*) FROM optical_splitter_outputs o JOIN optical_splitters child ON child.tenant_id=o.tenant_id AND child.id=o.splitter_id
      WHERE child.tenant_id=s.tenant_id AND child.olt_id=s.olt_id AND child.pon_port=s.pon_port AND o.allocation_type='CLIENT_ONU'))
    THEN RAISE(ABORT,'Verified PON capacity absent or exceeded') END;
END;
CREATE TRIGGER IF NOT EXISTS trg_optical_output_mapping_projection
AFTER UPDATE OF allocation_type,allocated_id ON optical_splitter_outputs
WHEN NEW.allocation_type<>OLD.allocation_type OR NEW.allocated_id IS NOT OLD.allocated_id
BEGIN
  UPDATE optical_unassigned_pool SET is_mapped=0
    WHERE tenant_id=OLD.tenant_id AND id=OLD.allocated_id AND OLD.allocation_type='CLIENT_ONU';
  UPDATE optical_unassigned_pool SET is_mapped=1
    WHERE tenant_id=NEW.tenant_id AND id=NEW.allocated_id AND NEW.allocation_type='CLIENT_ONU';
END;

CREATE TRIGGER IF NOT EXISTS trg_optical_pool_insert_guard
BEFORE INSERT ON optical_unassigned_pool
BEGIN
  SELECT CASE WHEN NEW.is_mapped<>0 THEN RAISE(ABORT,'Stage discovery unassigned') END;
  SELECT CASE WHEN NEW.switch_uplink_id IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM optical_switch_uplinks u WHERE u.tenant_id=NEW.tenant_id AND u.id=NEW.switch_uplink_id
       AND u.evidence_status='VERIFIED' AND u.switch_id=NEW.switch_id AND u.olt_id=NEW.olt_id)
    THEN RAISE(ABORT,'Switch uplink observation not verified for ONU OLT') END;
END;
CREATE TRIGGER IF NOT EXISTS trg_optical_pool_update_guard
BEFORE UPDATE ON optical_unassigned_pool
BEGIN
  SELECT CASE WHEN NEW.switch_uplink_id IS NOT NULL AND
    (NEW.switch_uplink_id IS NOT OLD.switch_uplink_id OR NEW.switch_id IS NOT OLD.switch_id OR NEW.olt_id IS NOT OLD.olt_id)
    AND NOT EXISTS(
    SELECT 1 FROM optical_switch_uplinks u WHERE u.tenant_id=NEW.tenant_id AND u.id=NEW.switch_uplink_id
       AND u.evidence_status='VERIFIED' AND u.switch_id=NEW.switch_id AND u.olt_id=NEW.olt_id)
    THEN RAISE(ABORT,'Switch uplink observation not verified for ONU OLT') END;
  SELECT CASE WHEN NEW.tenant_id<>OLD.tenant_id OR NEW.id<>OLD.id OR NEW.source_namespace<>OLD.source_namespace OR NEW.source_record_id<>OLD.source_record_id
    THEN RAISE(ABORT,'Observation identity immutable') END;
  SELECT CASE WHEN OLD.is_mapped=1 AND (NEW.olt_id IS NOT OLD.olt_id OR NEW.pon_port IS NOT OLD.pon_port
      OR NEW.canonical_onu_key IS NOT OLD.canonical_onu_key OR NEW.identity_verified<>OLD.identity_verified)
    THEN RAISE(ABORT,'Unmap and review device identity change') END;
  SELECT CASE WHEN OLD.last_seen_at IS NOT NULL AND (NEW.last_seen_at IS NULL OR julianday(NEW.last_seen_at)<julianday(OLD.last_seen_at))
    THEN RAISE(ABORT,'Stale optical observation') END;
  SELECT CASE WHEN NEW.is_mapped<>(EXISTS(SELECT 1 FROM optical_splitter_outputs o
      WHERE o.tenant_id=NEW.tenant_id AND o.allocation_type='CLIENT_ONU' AND o.allocated_id=NEW.id))
    THEN RAISE(ABORT,'Mapping projection is maintained by output allocation') END;
END;

-- Preserve created records; reviewed lifecycle/archival operations must be
-- additive and audited. No cascading delete or legacy data rewrites.
CREATE TRIGGER IF NOT EXISTS trg_optical_no_delete_profile BEFORE DELETE ON optical_pon_profiles
BEGIN SELECT RAISE(ABORT,'Preserve optical profile history'); END;
CREATE TRIGGER IF NOT EXISTS trg_optical_no_delete_splitter BEFORE DELETE ON optical_splitters
BEGIN SELECT RAISE(ABORT,'Preserve splitter history'); END;
CREATE TRIGGER IF NOT EXISTS trg_optical_no_delete_output BEFORE DELETE ON optical_splitter_outputs
BEGIN SELECT RAISE(ABORT,'Preserve output history'); END;
CREATE TRIGGER IF NOT EXISTS trg_optical_no_delete_pool BEFORE DELETE ON optical_unassigned_pool
BEGIN SELECT RAISE(ABORT,'Preserve observation history'); END;
CREATE TRIGGER IF NOT EXISTS trg_optical_no_modify_audit BEFORE UPDATE ON optical_audit_events
BEGIN SELECT RAISE(ABORT,'Append-only optical audit'); END;
CREATE TRIGGER IF NOT EXISTS trg_optical_no_delete_audit BEFORE DELETE ON optical_audit_events
BEGIN SELECT RAISE(ABORT,'Append-only optical audit'); END;


CREATE TRIGGER IF NOT EXISTS trg_optical_tj_identity BEFORE UPDATE ON optical_tj_boxes
BEGIN SELECT CASE WHEN NEW.id<>OLD.id OR NEW.tenant_id<>OLD.tenant_id OR NEW.branch_id IS NOT OLD.branch_id OR NEW.pop_id IS NOT OLD.pop_id
  THEN RAISE(ABORT,'TJ scope/identity immutable in ordinary edit') END; END;
CREATE TRIGGER IF NOT EXISTS trg_optical_no_delete_tj BEFORE DELETE ON optical_tj_boxes
BEGIN SELECT RAISE(ABORT,'Preserve TJ history'); END;
CREATE TRIGGER IF NOT EXISTS trg_optical_no_delete_loss_profile BEFORE DELETE ON optical_splitter_profiles
BEGIN SELECT RAISE(ABORT,'Preserve loss profile history'); END;
CREATE TRIGGER IF NOT EXISTS trg_optical_loss_profile_identity BEFORE UPDATE ON optical_splitter_profiles
BEGIN SELECT CASE WHEN NEW.tenant_id<>OLD.tenant_id OR NEW.id<>OLD.id OR NEW.total_outputs<>OLD.total_outputs
  OR NEW.split_ratio<>OLD.split_ratio OR NEW.custom_ratio_label IS NOT OLD.custom_ratio_label
  THEN RAISE(ABORT,'Create a new manufacturer ratio profile instead') END; END;
CREATE TRIGGER IF NOT EXISTS trg_optical_switch_identity BEFORE UPDATE ON optical_switch_uplinks
BEGIN SELECT CASE WHEN NEW.tenant_id<>OLD.tenant_id OR NEW.id<>OLD.id OR NEW.switch_id<>OLD.switch_id OR NEW.switch_port_key<>OLD.switch_port_key OR NEW.vlan_key<>OLD.vlan_key
  THEN RAISE(ABORT,'Switch port evidence identity immutable') END;
SELECT CASE WHEN OLD.last_seen_at IS NOT NULL AND (NEW.last_seen_at IS NULL OR julianday(NEW.last_seen_at)<julianday(OLD.last_seen_at))
  THEN RAISE(ABORT,'Stale switch observation') END; END;
CREATE TRIGGER IF NOT EXISTS trg_optical_no_delete_switch BEFORE DELETE ON optical_switch_uplinks
BEGIN SELECT RAISE(ABORT,'Preserve switch evidence history'); END;

CREATE TRIGGER IF NOT EXISTS trg_optical_no_modify_receipt BEFORE UPDATE ON optical_sync_receipts
BEGIN SELECT RAISE(ABORT,'Append-only optical receipt'); END;
CREATE TRIGGER IF NOT EXISTS trg_optical_no_delete_receipt BEFORE DELETE ON optical_sync_receipts
BEGIN SELECT RAISE(ABORT,'Preserve optical sync receipt'); END;
