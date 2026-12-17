-- Callback review only. No payment reference is reserved by unverified input.
CREATE TABLE IF NOT EXISTS bkash_paybill_v14_review (
 evidence_key TEXT PRIMARY KEY NOT NULL,
 tenant_id TEXT NOT NULL,
 merchant_account_id INTEGER NOT NULL,
 trx_id TEXT NOT NULL,
 customer_id INTEGER NOT NULL,
 invoice_id INTEGER NOT NULL,
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
 billing_period TEXT NOT NULL,
 reason TEXT NOT NULL CHECK(reason IN ('verification_unavailable','verification_mismatch','settlement_not_confirmed')),
 received_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_bkash_paybill_v14_review_tenant_time
 ON bkash_paybill_v14_review (tenant_id,received_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bkash_paybill_v14_review_merchant_trx
 ON bkash_paybill_v14_review (tenant_id,merchant_account_id,lower(trim(trx_id)));
