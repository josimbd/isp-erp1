-- Isolated Nagad synthetic sandbox only; no ERP invoices or merchant account mutation.
CREATE TABLE IF NOT EXISTS nagad_sandbox_profiles (
 tenant_id TEXT PRIMARY KEY,
 encrypted_credentials TEXT NOT NULL,
 encryption_iv TEXT NOT NULL,
 updated_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS nagad_sandbox_orders (
 tenant_id TEXT NOT NULL,
 order_id TEXT NOT NULL,
 merchant_id TEXT NOT NULL,
 amount_minor INTEGER NOT NULL CHECK(amount_minor BETWEEN 100 AND 100000),
 status TEXT NOT NULL,
 payment_ref TEXT,
 checkout_url TEXT,
 profile_updated_at_ms INTEGER NOT NULL,
 created_at_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,order_id)
);
CREATE INDEX IF NOT EXISTS nagad_sandbox_orders_recent ON nagad_sandbox_orders(tenant_id,created_at_ms DESC);
CREATE TABLE IF NOT EXISTS nagad_sandbox_api_logs (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 tenant_id TEXT NOT NULL,
 order_id TEXT NOT NULL,
 operation TEXT NOT NULL,
 request_json TEXT NOT NULL,
 response_json TEXT NOT NULL,
 http_status INTEGER,
 created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS nagad_sandbox_logs_recent ON nagad_sandbox_api_logs(tenant_id,order_id,id DESC);
