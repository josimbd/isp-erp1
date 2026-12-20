-- Standalone Payments control plane. No seeds, legacy table changes or gateway activation.
CREATE TABLE IF NOT EXISTS payment_suite_settings (
 tenant_id TEXT PRIMARY KEY,
 scope_enabled INTEGER NOT NULL DEFAULT 0 CHECK(scope_enabled IN(0,1)),
 routing_enabled INTEGER NOT NULL DEFAULT 0 CHECK(routing_enabled IN(0,1)),
 failover_enabled INTEGER NOT NULL DEFAULT 0 CHECK(failover_enabled IN(0,1)),
 primary_proxy TEXT, secondary_proxy TEXT,
 expired_enabled INTEGER NOT NULL DEFAULT 0 CHECK(expired_enabled IN(0,1)),
 partial_enabled INTEGER NOT NULL DEFAULT 0 CHECK(partial_enabled IN(0,1)),
 min_minor INTEGER NOT NULL DEFAULT 100 CHECK(min_minor>0),
 max_minor INTEGER NOT NULL DEFAULT 10000000 CHECK(max_minor>=min_minor),
 notice TEXT NOT NULL DEFAULT '',
 webhook_enabled INTEGER NOT NULL DEFAULT 0 CHECK(webhook_enabled IN(0,1)),
 webhook_mode TEXT NOT NULL DEFAULT 'manual' CHECK(webhook_mode IN('auto','manual')),
 webhook_secret_cipher TEXT, webhook_secret_iv TEXT,
 updated_at_ms INTEGER NOT NULL DEFAULT 0,
 CHECK(primary_proxy IS NULL OR primary_proxy<>secondary_proxy)
);
CREATE TABLE IF NOT EXISTS payment_suite_access (
 tenant_id TEXT NOT NULL, scope_kind TEXT NOT NULL CHECK(scope_kind IN('branch','pop','reseller')),
 scope_id INTEGER NOT NULL CHECK(scope_id>0),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 paybill INTEGER NOT NULL DEFAULT 0 CHECK(paybill IN(0,1)),
 checkout INTEGER NOT NULL DEFAULT 0 CHECK(checkout IN(0,1)),
 webhook INTEGER NOT NULL DEFAULT 0 CHECK(webhook IN(0,1)),
 expired INTEGER NOT NULL DEFAULT 0 CHECK(expired IN(0,1)),
 PRIMARY KEY(tenant_id,scope_kind,scope_id)
);
CREATE TABLE IF NOT EXISTS payment_suite_proxies (
 tenant_id TEXT NOT NULL, node_id TEXT NOT NULL, name TEXT NOT NULL, origin TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 secret_cipher TEXT NOT NULL, secret_iv TEXT NOT NULL,
 enrollment_hash TEXT, enrollment_until INTEGER,
 heartbeat_ms INTEGER, exit_ip TEXT, latency_ms INTEGER, last_error TEXT,
 total_hits INTEGER NOT NULL DEFAULT 0, success_hits INTEGER NOT NULL DEFAULT 0, failed_hits INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant_id,node_id), UNIQUE(tenant_id,origin)
);
CREATE TABLE IF NOT EXISTS paybill_routing_log (
 tenant_id TEXT NOT NULL, trx_ref TEXT NOT NULL, destination TEXT NOT NULL CHECK(destination IN('local','legacy')),
 customer_hash TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN('reserved','sent','completed','unknown')),
 created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,trx_ref)
);
CREATE TABLE IF NOT EXISTS payment_suite_webhook_queue (
 tenant_id TEXT NOT NULL, trx_ref TEXT NOT NULL, trx_id TEXT NOT NULL,
 merchant_id INTEGER NOT NULL, customer_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL, amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
 customer_code TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN('received','pending','settled','review')),
 detail TEXT NOT NULL, created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,trx_ref)
);
CREATE INDEX IF NOT EXISTS payment_suite_webhook_recent ON payment_suite_webhook_queue(tenant_id,updated_ms DESC);
-- Strengthen live in-flight invoice exclusion while allowing a second payment ONLY after durable settlement.
-- The new index is built before removing the old V2-only index. Sandbox index and provider TrxID uniqueness unchanged.
CREATE UNIQUE INDEX IF NOT EXISTS bkash_v2_live_invoice_inflight ON bkash_v2_transactions(tenant_id,invoice_id)
 WHERE environment='live' AND status NOT IN ('retryable','settled');
DROP INDEX IF EXISTS bkash_v2_live_invoice_active;
