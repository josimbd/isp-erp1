CREATE TABLE IF NOT EXISTS inv_settings (
  tenant_id TEXT PRIMARY KEY NOT NULL,
  business_name TEXT NOT NULL CHECK(length(business_name) BETWEEN 1 AND 140),
  currency_symbol TEXT NOT NULL CHECK(length(currency_symbol) BETWEEN 1 AND 12),
  timezone TEXT NOT NULL,
  enable_pos_profile INTEGER NOT NULL CHECK(enable_pos_profile IN (0,1)),
  revision INTEGER NOT NULL CHECK(revision >= 1),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS inv_master_lists (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES inv_settings(tenant_id),
  list_type TEXT NOT NULL CHECK(list_type IN ('BRAND','UNIT','WAREHOUSE_BRANCH','ASSIGN_MODE','GIFT_REASON','CLEARANCE_REASON','PAYMENT_METHOD','EXPENSE_HEAD')),
  label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 140),
  status INTEGER NOT NULL CHECK(status IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id,list_type,label)
);

CREATE TABLE IF NOT EXISTS inv_vendors (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES inv_settings(tenant_id),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 140),
  phone TEXT NOT NULL CHECK(length(phone)<=40),
  email TEXT NOT NULL CHECK(length(email)<=254),
  status INTEGER NOT NULL CHECK(status IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id,name)
);

CREATE TABLE IF NOT EXISTS inv_warranty_policies (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES inv_settings(tenant_id),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 140),
  duration_days INTEGER NOT NULL CHECK(typeof(duration_days)='integer' AND duration_days BETWEEN 1 AND 36525),
  terms TEXT NOT NULL CHECK(length(terms)<=4000),
  status INTEGER NOT NULL CHECK(status IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,name)
);

CREATE TABLE IF NOT EXISTS inv_categories (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES inv_settings(tenant_id),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 140),
  is_serialized INTEGER NOT NULL CHECK(is_serialized IN (0,1)),
  default_warranty_policy_id TEXT,
  status INTEGER NOT NULL CHECK(status IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(tenant_id,default_warranty_policy_id) REFERENCES inv_warranty_policies(tenant_id,id),
  UNIQUE(tenant_id,name)
);

CREATE TABLE IF NOT EXISTS inv_audit_logs (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES inv_settings(tenant_id),
  user_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  revision INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id,entity_type,revision)
);

CREATE INDEX IF NOT EXISTS inv_audit_by_tenant ON inv_audit_logs(tenant_id,created_at);