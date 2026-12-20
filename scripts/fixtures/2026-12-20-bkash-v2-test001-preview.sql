-- Additive staging-only migration. Seed the marker ONLY in the verified PR preview D1.
CREATE TABLE IF NOT EXISTS bkash_v2_stage_control (
 stage_id TEXT PRIMARY KEY CHECK(length(stage_id)=64),
 customer_id INTEGER NOT NULL UNIQUE REFERENCES customers(id),
 merchant_account_id INTEGER NOT NULL UNIQUE REFERENCES payment_merchant_accounts(id),
 branch_id INTEGER NOT NULL REFERENCES branches(id),
 package_id INTEGER NOT NULL REFERENCES packages(id),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 created_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bkash_v2_stage_orders (
 merchant_invoice_number TEXT PRIMARY KEY REFERENCES bkash_v2_transactions(merchant_invoice_number),
 stage_id TEXT NOT NULL REFERENCES bkash_v2_stage_control(stage_id),
 customer_id INTEGER NOT NULL REFERENCES customers(id),
 invoice_id INTEGER NOT NULL UNIQUE REFERENCES invoices(id),
 merchant_account_id INTEGER NOT NULL REFERENCES payment_merchant_accounts(id),
 created_at_ms INTEGER NOT NULL
);
