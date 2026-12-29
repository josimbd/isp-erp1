-- A separate row keeps existing customers, network inventory and assignments intact.
CREATE TABLE IF NOT EXISTS customer_fiber_traces (
  tenant_id TEXT NOT NULL,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  source_label TEXT NOT NULL DEFAULT '',
  upstream_cores INTEGER CHECK (upstream_cores IN (1,2,4,6,12,24)),
  splitter_ratio INTEGER CHECK (splitter_ratio IN (2,4,8,16)),
  splitter_name TEXT NOT NULL DEFAULT '',
  splitter_port INTEGER CHECK (splitter_port BETWEEN 1 AND splitter_ratio AND splitter_ratio IS NOT NULL),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY(tenant_id,customer_id)
) WITHOUT ROWID;

-- Keep encrypted defaults out of general-purpose settings exports.
CREATE TABLE IF NOT EXISTS client_form_presets (
  tenant_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL CHECK (revision>0),
  config_json TEXT NOT NULL CHECK(json_valid(config_json)),
  secret_ciphertext TEXT,
  updated_by INTEGER NOT NULL
) WITHOUT ROWID;
