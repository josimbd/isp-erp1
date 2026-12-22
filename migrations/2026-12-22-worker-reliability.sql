-- Additive operational state only. No secrets, raw messages, balances or provider responses.
CREATE TABLE IF NOT EXISTS erp_reliability_state (
  tenant_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('router','olt','summary','receipt')),
  event_key TEXT NOT NULL,
  revision TEXT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0 CHECK(failures BETWEEN 0 AND 3),
  expires_ms INTEGER NOT NULL DEFAULT 0,
  data TEXT,
  PRIMARY KEY(tenant_id, kind, event_key)
) WITHOUT ROWID;

-- Pending retries share the same durable record as the terminal failure.
CREATE TABLE IF NOT EXISTS failed_jobs (
  tenant_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('receipt_sms','renewal','invoice_sms')),
  payment_id INTEGER,
  customer_id INTEGER,
  invoice_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('queued','running','done','failed','review')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 4),
  due_ms INTEGER NOT NULL,
  ticket TEXT NOT NULL,
  last_error TEXT,
  requested_by INTEGER,
  PRIMARY KEY(tenant_id,job_id),
  UNIQUE(tenant_id,status,due_ms,job_id)
) WITHOUT ROWID;
