-- Review-only additive storage inventory and desired selection metadata.
-- Depends on cache_nodes from add_cache_server_module.sql.
-- No OS operation, disk move, mount, format, delete, reload or existing-table change.
CREATE TABLE IF NOT EXISTS cache_storage_inventory(
 isp_id TEXT NOT NULL,
 node_id TEXT NOT NULL,
 inventory_json TEXT NOT NULL CHECK(length(inventory_json)<=32768 AND json_valid(inventory_json) AND json_type(inventory_json)='array' AND json_array_length(inventory_json)<=32),
 observed_at_ms INTEGER NOT NULL CHECK(typeof(observed_at_ms)='integer' AND observed_at_ms>0),
 request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 1 AND 120),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 PRIMARY KEY(isp_id,node_id),
 FOREIGN KEY(isp_id,node_id) REFERENCES cache_nodes(isp_id,id)
);
-- One bounded current snapshot per node; no per-heartbeat history growth.
CREATE TABLE IF NOT EXISTS cache_storage_selection(
 isp_id TEXT NOT NULL,
 node_id TEXT NOT NULL,
 desired_disk_ids_json TEXT NOT NULL CHECK(length(desired_disk_ids_json)<=4096 AND json_valid(desired_disk_ids_json) AND json_type(desired_disk_ids_json)='array' AND json_array_length(desired_disk_ids_json)<=32),
 inventory_revision INTEGER NOT NULL CHECK(inventory_revision>=0),
 revision INTEGER NOT NULL CHECK(revision>0),
 updated_at_ms INTEGER NOT NULL CHECK(typeof(updated_at_ms)='integer' AND updated_at_ms>0),
 updated_by INTEGER NOT NULL CHECK(updated_by>0),
 PRIMARY KEY(isp_id,node_id),
 FOREIGN KEY(isp_id,node_id) REFERENCES cache_nodes(isp_id,id)
);
-- Selected IDs are desired preference only; no applied root, physical identity
-- proof or storage operation is asserted. Agent observations remain unverified.
