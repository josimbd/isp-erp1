-- What an ISP pays JOSLink for its software, through a payment gateway. Central database only.
CREATE TABLE IF NOT EXISTS saas_software_payments (
 order_id TEXT PRIMARY KEY NOT NULL CHECK(length(order_id) BETWEEN 10 AND 64),
 tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 gateway TEXT NOT NULL CHECK(length(gateway) BETWEEN 2 AND 30),
 months INTEGER NOT NULL CHECK(months BETWEEN 1 AND 120),
 amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND amount_minor>0),
 -- Where the browser goes back to after paying.
 return_to TEXT NOT NULL DEFAULT 'erp' CHECK(return_to IN ('erp','portal')),
 callback_key TEXT NOT NULL UNIQUE CHECK(length(callback_key)=64),
 payment_id TEXT UNIQUE,
 signature_hash TEXT,
 checkout_url TEXT,
 trx_id TEXT,
 status TEXT NOT NULL CHECK(status IN ('creating','initiated','paid','settled','failed')),
 created_at_ms INTEGER NOT NULL,
 updated_at_ms INTEGER NOT NULL,
 UNIQUE(gateway,trx_id)
);
CREATE INDEX IF NOT EXISTS saas_software_payments_open ON saas_software_payments(status,updated_at_ms);
-- The billing portal at crm.<base domain>. No row means on; the issuer's row is the switch for everyone.
CREATE TABLE IF NOT EXISTS saas_portal_access (
 tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
);
