-- Additive: route and public IPv4 used by each outbound payment-gateway request.
-- No headers, bodies, tokens, amounts or customer details are stored.
CREATE TABLE IF NOT EXISTS payment_egress_log (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 tenant_id TEXT NOT NULL,
 provider TEXT NOT NULL CHECK(length(provider) BETWEEN 1 AND 40),
 environment TEXT NOT NULL CHECK(environment IN ('sandbox','live')),
 path TEXT NOT NULL CHECK(length(path) BETWEEN 1 AND 160),
 route TEXT NOT NULL CHECK(route IN ('direct','relay','proxy')),
 node_id TEXT,
 egress_ip TEXT,
 http_status INTEGER,
 outcome TEXT NOT NULL CHECK(length(outcome) BETWEEN 1 AND 64),
 duration_ms INTEGER,
 created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payment_egress_log_tenant ON payment_egress_log(tenant_id,id DESC);
