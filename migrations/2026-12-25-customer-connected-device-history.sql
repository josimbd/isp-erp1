-- Additive, tenant-owned device history. No synthetic history, backfill,
-- alteration of customer records, or automatic device action.
CREATE TABLE IF NOT EXISTS customer_connected_device_history (
  id INTEGER PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES reseller_wallet_installation(tenant_id) ON DELETE RESTRICT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK(length(trim(event_type))>0),
  old_mac_address TEXT,
  new_mac_address TEXT,
  snapshot_json TEXT CHECK(snapshot_json IS NULL OR json_valid(snapshot_json)),
  source TEXT NOT NULL CHECK(length(trim(source))>0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS customer_connected_device_history_tenant_customer_time_idx
 ON customer_connected_device_history(tenant_id,customer_id,created_at DESC,id DESC);
