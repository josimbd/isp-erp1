-- Isolated portable raw forensic requests. Raw query/result are encrypted
-- using a scope-bound existing installation vault. No historical data changes.
CREATE TABLE IF NOT EXISTS portable_forensic_jobs (
 tenant_id TEXT NOT NULL,
 id TEXT NOT NULL,
 node_id TEXT NOT NULL,
 node_token_digest TEXT NOT NULL,
 staff_id INTEGER NOT NULL,
 created_ms INTEGER NOT NULL,
 expires_ms INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','claimed','ready','failed')),
 lease TEXT,
 query_envelope TEXT NOT NULL,
 result_envelope TEXT,
 result_digest TEXT,
 PRIMARY KEY(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS portable_forensic_node_status ON portable_forensic_jobs(tenant_id,node_id,status,expires_ms,created_ms);
CREATE INDEX IF NOT EXISTS portable_forensic_staff_expiry ON portable_forensic_jobs(tenant_id,staff_id,expires_ms);
