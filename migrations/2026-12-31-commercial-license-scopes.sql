-- What an issued licence is bound to besides its domain and key. Additive only:
-- a licence without a row keeps working, with every module and no client limit.
CREATE TABLE IF NOT EXISTS commercial_license_scopes (
  domain TEXT PRIMARY KEY NOT NULL REFERENCES commercial_licenses(domain),
  tenant_id TEXT NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 63 AND tenant_id NOT GLOB '*[^a-z0-9-]*' AND tenant_id NOT GLOB '-*' AND tenant_id NOT GLOB '*-'),
  modules_json TEXT CHECK(modules_json IS NULL OR (json_valid(modules_json) AND json_type(modules_json)='array')),
  client_limit INTEGER CHECK(client_limit IS NULL OR (typeof(client_limit)='integer' AND client_limit BETWEEN 1 AND 1000000)),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
