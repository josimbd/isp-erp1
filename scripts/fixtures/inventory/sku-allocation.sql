-- Optional additive schema, intentionally no provisioning or live application.
CREATE TABLE IF NOT EXISTS inv_sku_approved_prefixes (
  tenant_id TEXT NOT NULL REFERENCES inv_settings(tenant_id),
  category_id TEXT NOT NULL REFERENCES inv_categories(id),
  branch_id INTEGER NOT NULL REFERENCES jos_inventory_branches(id),
  category_code TEXT NOT NULL,
  brand_code TEXT NOT NULL,
  pop_code TEXT NOT NULL,
  PRIMARY KEY(tenant_id,category_id,branch_id,brand_code),
  UNIQUE(tenant_id,category_code,brand_code,pop_code),
  CHECK(length(category_code) BETWEEN 1 AND 12 AND category_code NOT GLOB '*[^A-Z0-9]*'),
  CHECK(length(brand_code) BETWEEN 1 AND 12 AND brand_code NOT GLOB '*[^A-Z0-9]*'),
  CHECK(length(pop_code) BETWEEN 1 AND 12 AND pop_code NOT GLOB '*[^A-Z0-9]*')
);
CREATE TABLE IF NOT EXISTS inv_sku_counters (
  tenant_id TEXT NOT NULL REFERENCES inv_settings(tenant_id),
  prefix TEXT NOT NULL,
  last_sequence INTEGER NOT NULL CHECK(last_sequence BETWEEN 1 AND 9999),
  PRIMARY KEY(tenant_id,prefix)
);
