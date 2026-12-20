-- Additive only. Never alter, rewrite, seed or drop an existing ERP table.
CREATE TABLE IF NOT EXISTS bkash_v2_settings (
 tenant_id TEXT NOT NULL, environment TEXT NOT NULL CHECK(environment IN ('sandbox','live')),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 auto_settle INTEGER NOT NULL DEFAULT 0 CHECK(auto_settle IN (0,1)),
 merchant_account_id INTEGER REFERENCES payment_merchant_accounts(id),
 updated_by INTEGER, updated_at_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,environment),
 CHECK(environment='live' OR (auto_settle=0 AND merchant_account_id IS NULL))
);
-- Shared atomic D1 token coordinator. One scope per app key + environment/host.
CREATE TABLE IF NOT EXISTS bkash_v2_token (
 scope TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, expires_at_ms INTEGER NOT NULL DEFAULT 0,
 call_older_ms INTEGER NOT NULL DEFAULT 0, call_newer_ms INTEGER NOT NULL DEFAULT 0,
 lease_id TEXT, lease_until_ms INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bkash_v2_transactions (
 merchant_invoice_number TEXT PRIMARY KEY,
 tenant_id TEXT NOT NULL, environment TEXT NOT NULL CHECK(environment IN ('sandbox','live')),
 merchant_account_id INTEGER REFERENCES payment_merchant_accounts(id),
 customer_id INTEGER REFERENCES customers(id), invoice_id INTEGER REFERENCES invoices(id),
 sandbox_invoice TEXT, payer_reference TEXT NOT NULL,
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
 currency TEXT NOT NULL DEFAULT 'BDT' CHECK(currency='BDT'),
 payment_id TEXT, trx_id TEXT, checkout_url TEXT, signature_hash TEXT,
 callback_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL CHECK(status IN
 ('creating','create_unknown','initiated','executing','query_pending','cancel_review','retryable','mismatch','verified','settled')),
 max_refund_minor INTEGER, external_code TEXT, error_message_en TEXT,
 created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL,
 CHECK((environment='sandbox' AND merchant_account_id IS NULL AND customer_id IS NULL AND invoice_id IS NULL AND sandbox_invoice IS NOT NULL)
 OR (environment='live' AND merchant_account_id IS NOT NULL AND customer_id IS NOT NULL AND invoice_id IS NOT NULL AND sandbox_invoice IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS bkash_v2_provider_payment ON bkash_v2_transactions(tenant_id,environment,payment_id) WHERE payment_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS bkash_v2_provider_trx ON bkash_v2_transactions(tenant_id,environment,trx_id) WHERE trx_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS bkash_v2_live_invoice_active ON bkash_v2_transactions(tenant_id,invoice_id)
 WHERE environment='live' AND status<>'retryable';
CREATE UNIQUE INDEX IF NOT EXISTS bkash_v2_sandbox_invoice_active ON bkash_v2_transactions(tenant_id,sandbox_invoice)
 WHERE environment='sandbox' AND status<>'retryable';
CREATE INDEX IF NOT EXISTS bkash_v2_recover ON bkash_v2_transactions(tenant_id,environment,status,updated_at_ms);
CREATE TABLE IF NOT EXISTS bkash_v2_sandbox_invoices (
 tenant_id TEXT NOT NULL, invoice_number TEXT NOT NULL, customer_code TEXT NOT NULL CHECK(customer_code LIKE 'DEMO-%'),
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0), paid INTEGER NOT NULL DEFAULT 0 CHECK(paid IN (0,1)),
 PRIMARY KEY(tenant_id,invoice_number)
);
CREATE TABLE IF NOT EXISTS bkash_v2_refunds (
 approval_id TEXT PRIMARY KEY, merchant_invoice_number TEXT NOT NULL REFERENCES bkash_v2_transactions(merchant_invoice_number),
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0), prior_ids TEXT NOT NULL DEFAULT '[]',
 status TEXT NOT NULL CHECK(status IN ('sending','unknown','completed')), refund_trx_id TEXT UNIQUE,
 external_code TEXT, error_message_en TEXT, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS bkash_v2_one_pending_refund ON bkash_v2_refunds(merchant_invoice_number)
 WHERE status IN ('sending','unknown');
CREATE TRIGGER IF NOT EXISTS bkash_v2_refund_cap BEFORE INSERT ON bkash_v2_refunds
WHEN NOT EXISTS (
 SELECT 1 FROM bkash_v2_transactions p WHERE p.merchant_invoice_number=NEW.merchant_invoice_number
 AND p.environment='sandbox' AND p.status='settled' AND p.max_refund_minor IS NOT NULL
 AND NEW.amount_minor <= p.max_refund_minor-COALESCE((SELECT SUM(r.amount_minor) FROM bkash_v2_refunds r WHERE r.merchant_invoice_number=NEW.merchant_invoice_number),0)
 AND (SELECT COUNT(*) FROM bkash_v2_refunds r WHERE r.merchant_invoice_number=NEW.merchant_invoice_number)<10
 AND json_array_length(NEW.prior_ids)=(SELECT COUNT(*) FROM bkash_v2_refunds r WHERE r.merchant_invoice_number=NEW.merchant_invoice_number AND r.status='completed')
 AND NOT EXISTS(SELECT 1 FROM bkash_v2_refunds r WHERE r.merchant_invoice_number=NEW.merchant_invoice_number AND r.amount_minor=NEW.amount_minor AND r.created_at_ms>NEW.created_at_ms-600000)
) BEGIN SELECT RAISE(ABORT,'refund not eligible'); END;
-- Sanitized, bounded Sandbox-only evidence. No raw secrets or customer wallet data.
CREATE TABLE IF NOT EXISTS bkash_v2_api_logs (
 id INTEGER PRIMARY KEY, tenant_id TEXT NOT NULL, environment TEXT NOT NULL CHECK(environment='sandbox'),
 operation TEXT NOT NULL, request_json TEXT NOT NULL CHECK(json_valid(request_json) AND length(request_json)<=4096),
 response_json TEXT NOT NULL CHECK(json_valid(response_json) AND length(response_json)<=8192),
 http_status INTEGER, duration_ms INTEGER NOT NULL, created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bkash_v2_api_evidence ON bkash_v2_api_logs(tenant_id,id DESC);
