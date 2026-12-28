-- Review migration: apply only to the authorized installation database.
-- No existing table is altered. Module and all optional automation are OFF.
CREATE TABLE IF NOT EXISTS cache_module_settings(
 isp_id TEXT PRIMARY KEY NOT NULL CHECK(length(trim(isp_id))>0),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 emergency_paused INTEGER NOT NULL DEFAULT 0 CHECK(emergency_paused IN(0,1)),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS cache_nodes(
 isp_id TEXT NOT NULL REFERENCES cache_module_settings(isp_id),
 id TEXT NOT NULL,
 name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 120),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN(0,1)),
 is_paused INTEGER NOT NULL DEFAULT 0 CHECK(is_paused IN(0,1)),
 prefill_enabled INTEGER NOT NULL DEFAULT 0 CHECK(prefill_enabled IN(0,1)),
 prefill_start_time TEXT,
 prefill_end_time TEXT,
 prefill_speed_limit_mbps REAL CHECK(prefill_speed_limit_mbps IS NULL OR prefill_speed_limit_mbps>=0),
 auto_cleanup_percent REAL CHECK(auto_cleanup_percent IS NULL OR auto_cleanup_percent BETWEEN 0 AND 100),
 approved_dns_ipv4 TEXT,
 approved_router_id INTEGER CHECK(approved_router_id IS NULL OR approved_router_id>0),
 local_ip TEXT,
 local_dashboard_port INTEGER CHECK(local_dashboard_port IS NULL OR local_dashboard_port BETWEEN 1 AND 65535),
 os_type TEXT,
 storage_path TEXT,
 services_json TEXT,
 total_disk_gb REAL CHECK(total_disk_gb IS NULL OR total_disk_gb>=0),
 used_disk_gb REAL CHECK(used_disk_gb IS NULL OR used_disk_gb>=0),
 last_seen_at TEXT,
 last_accepted_sync_ms INTEGER CHECK(last_accepted_sync_ms IS NULL OR last_accepted_sync_ms>=0),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(isp_id,id),
 CHECK(used_disk_gb IS NULL OR total_disk_gb IS NULL OR used_disk_gb<=total_disk_gb)
);
CREATE INDEX IF NOT EXISTS cache_nodes_active ON cache_nodes(isp_id,enabled);
CREATE TABLE IF NOT EXISTS cache_licenses(
 isp_id TEXT NOT NULL,
 key_id TEXT NOT NULL,
 node_id TEXT NOT NULL,
 key_hash TEXT NOT NULL UNIQUE CHECK(length(key_hash)=64 AND key_hash NOT GLOB '*[^0-9a-f]*'),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 license_mode TEXT NOT NULL DEFAULT 'erp_addon' CHECK(license_mode IN('erp_addon','standalone')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms>0),
 issued_by INTEGER NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 revoked_at TEXT,
 PRIMARY KEY(isp_id,key_id),
 FOREIGN KEY(isp_id,node_id) REFERENCES cache_nodes(isp_id,id),
 CHECK(revoked_at IS NULL OR enabled=0)
);
CREATE UNIQUE INDEX IF NOT EXISTS cache_one_active_license ON cache_licenses(isp_id,node_id) WHERE enabled=1 AND revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS cache_service_rules(
 isp_id TEXT NOT NULL,
 id TEXT NOT NULL,
 node_id TEXT NOT NULL,
 pattern TEXT NOT NULL CHECK(length(trim(pattern)) BETWEEN 1 AND 180),
 action TEXT NOT NULL CHECK(action IN('CACHE','BYPASS','PREFILL')),
 service_name TEXT,
 service_category TEXT,
 speed_limit_mbps REAL CHECK(speed_limit_mbps IS NULL OR speed_limit_mbps>=0),
 is_blocked INTEGER NOT NULL DEFAULT 0 CHECK(is_blocked IN(0,1)),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 retired_at TEXT,
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(isp_id,id),
 FOREIGN KEY(isp_id,node_id) REFERENCES cache_nodes(isp_id,id),
 CHECK(retired_at IS NULL OR enabled=0)
);
CREATE UNIQUE INDEX IF NOT EXISTS cache_unique_rule ON cache_service_rules(isp_id,node_id,pattern,action) WHERE retired_at IS NULL;
CREATE TABLE IF NOT EXISTS cache_daily_metrics(
 isp_id TEXT NOT NULL,
 node_id TEXT NOT NULL,
 record_date TEXT NOT NULL CHECK(length(record_date)=10),
 total_hit_bytes INTEGER NOT NULL CHECK(typeof(total_hit_bytes)='integer' AND total_hit_bytes BETWEEN 0 AND 9007199254740991),
 total_miss_bytes INTEGER NOT NULL CHECK(typeof(total_miss_bytes)='integer' AND total_miss_bytes BETWEEN 0 AND 9007199254740991),
 total_requests INTEGER NOT NULL CHECK(typeof(total_requests)='integer' AND total_requests BETWEEN 0 AND 9007199254740991),
 peak_speed_mbps REAL NOT NULL CHECK(peak_speed_mbps>=0),
 total_disk_gb REAL NOT NULL CHECK(total_disk_gb>=0),
 used_disk_gb REAL NOT NULL CHECK(used_disk_gb BETWEEN 0 AND total_disk_gb),
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(isp_id,node_id,record_date),
 FOREIGN KEY(isp_id,node_id) REFERENCES cache_nodes(isp_id,id)
);
CREATE INDEX IF NOT EXISTS cache_stats_date ON cache_daily_metrics(isp_id,record_date);
CREATE TRIGGER IF NOT EXISTS cache_counter_monotonic BEFORE UPDATE ON cache_daily_metrics
 WHEN NEW.total_hit_bytes<OLD.total_hit_bytes OR NEW.total_miss_bytes<OLD.total_miss_bytes OR NEW.total_requests<OLD.total_requests OR NEW.peak_speed_mbps<OLD.peak_speed_mbps
 BEGIN SELECT RAISE(ABORT,'CACHE_COUNTER_REGRESSION'); END;
CREATE TABLE IF NOT EXISTS cache_sync_receipts(
 isp_id TEXT NOT NULL,
 node_id TEXT NOT NULL,
 request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 1 AND 120),
 license_key_id TEXT NOT NULL,
 license_authority TEXT NOT NULL DEFAULT 'LOCAL' CHECK(license_authority IN('LOCAL','CENTRAL')),
 local_license_key_id TEXT,
 payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB '*[^0-9a-f]*'),
 record_date TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(isp_id,node_id,request_id),
 FOREIGN KEY(isp_id,node_id) REFERENCES cache_nodes(isp_id,id),
 FOREIGN KEY(isp_id,local_license_key_id) REFERENCES cache_licenses(isp_id,key_id),
 CHECK((license_authority='LOCAL' AND local_license_key_id=license_key_id AND local_license_key_id IS NOT NULL) OR (license_authority='CENTRAL' AND local_license_key_id IS NULL))
);
CREATE INDEX IF NOT EXISTS cache_sync_receipts_date ON cache_sync_receipts(isp_id,node_id,record_date);
CREATE TABLE IF NOT EXISTS cache_bypass_clients(
 isp_id TEXT NOT NULL REFERENCES cache_module_settings(isp_id),
 client_id TEXT NOT NULL,
 desired_enabled INTEGER NOT NULL DEFAULT 0 CHECK(desired_enabled IN(0,1)),
 applied_enabled INTEGER CHECK(applied_enabled IS NULL OR applied_enabled IN(0,1)),
 state TEXT NOT NULL DEFAULT 'PENDING' CHECK(state IN('PENDING','APPLIED','FAILED','UNKNOWN')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 actor_staff_id INTEGER,
 actor_kind TEXT NOT NULL DEFAULT 'STAFF' CHECK(actor_kind IN('STAFF','CUSTOMER')),
 CHECK((actor_kind='STAFF' AND actor_staff_id IS NOT NULL AND actor_staff_id>0) OR (actor_kind='CUSTOMER' AND actor_staff_id IS NULL)),
 PRIMARY KEY(isp_id,client_id)
);
CREATE TABLE IF NOT EXISTS cache_system_logs(
 isp_id TEXT NOT NULL REFERENCES cache_module_settings(isp_id),
 id TEXT NOT NULL,
 node_id TEXT,
 event_type TEXT NOT NULL,
 actor_staff_id INTEGER,
 request_id TEXT,
 status TEXT NOT NULL,
 reason_code TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(isp_id,id),
 FOREIGN KEY(isp_id,node_id) REFERENCES cache_nodes(isp_id,id)
);
CREATE INDEX IF NOT EXISTS cache_logs_recent ON cache_system_logs(isp_id,created_at DESC);
