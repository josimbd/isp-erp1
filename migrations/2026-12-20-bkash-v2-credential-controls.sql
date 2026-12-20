-- V2-only additive encrypted settings. May be applied to a separately approved ERP environment.
-- Credential records are encrypted with a server-only key; no plaintext.
CREATE TABLE IF NOT EXISTS bkash_v2_credential_vault (
 tenant_id TEXT NOT NULL,
 environment TEXT NOT NULL CHECK(environment IN('sandbox','live')),
 ciphertext TEXT NOT NULL, iv TEXT NOT NULL, updated_at_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,environment)
);
CREATE TABLE IF NOT EXISTS bkash_v2_mode_control (
 tenant_id TEXT PRIMARY KEY, environment TEXT NOT NULL CHECK(environment IN('sandbox','live')),
 enabled INTEGER NOT NULL CHECK(enabled IN(0,1)), updated_at_ms INTEGER NOT NULL
);

-- Owner-confirmed existing ERP test cohort. No seeds or legacy schema changes.
CREATE TABLE IF NOT EXISTS bkash_v2_erp_test_control (
 tenant_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),
 approved_by INTEGER NOT NULL, approved_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bkash_v2_erp_test_customers (
 tenant_id TEXT NOT NULL REFERENCES bkash_v2_erp_test_control(tenant_id),
 customer_id INTEGER NOT NULL REFERENCES customers(id), client_code TEXT NOT NULL,
 PRIMARY KEY(tenant_id,customer_id)
);
CREATE TABLE IF NOT EXISTS bkash_v2_erp_test_orders (
 merchant_invoice_number TEXT PRIMARY KEY REFERENCES bkash_v2_transactions(merchant_invoice_number),
 tenant_id TEXT NOT NULL, customer_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL REFERENCES invoices(id),
 FOREIGN KEY(tenant_id,customer_id) REFERENCES bkash_v2_erp_test_customers(tenant_id,customer_id)
);
CREATE INDEX IF NOT EXISTS bkash_v2_erp_test_invoice ON bkash_v2_erp_test_orders(tenant_id,invoice_id);
