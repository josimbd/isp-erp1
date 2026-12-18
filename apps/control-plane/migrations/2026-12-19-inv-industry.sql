CREATE TABLE IF NOT EXISTS inv_industry_presets (
  code TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  specification TEXT NOT NULL CHECK(json_valid(specification)),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1))
);
CREATE TABLE IF NOT EXISTS inv_tenant_licenses (
  tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES saas_tenants(tenant_id),
  assigned_industry_code TEXT NOT NULL REFERENCES inv_industry_presets(code),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);