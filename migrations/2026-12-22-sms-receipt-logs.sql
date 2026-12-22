-- Additive delivery-attempt audit for payment confirmation events only.
-- Existing manual, invoice, outbox and probe audit trails remain canonical.
CREATE TABLE IF NOT EXISTS sms_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type='payment_confirmation'),
  payment_id INTEGER NOT NULL,
  provider TEXT NOT NULL,
  recipient TEXT NOT NULL CHECK(length(recipient)=7 AND recipient GLOB '[*][*][*][0-9][0-9][0-9][0-9]'),
  status TEXT NOT NULL CHECK(status IN ('sending','accepted','failed','review','queued','skipped_off')),
  provider_http_status INTEGER CHECK(provider_http_status IS NULL OR provider_http_status BETWEEN 100 AND 599),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_sms_logs_tenant_created ON sms_logs(tenant_id,created_at,id);
CREATE INDEX IF NOT EXISTS idx_sms_logs_tenant_provider ON sms_logs(tenant_id,provider,created_at);
CREATE INDEX IF NOT EXISTS idx_sms_logs_tenant_recipient ON sms_logs(tenant_id,recipient,created_at);
CREATE INDEX IF NOT EXISTS idx_sms_logs_tenant_status ON sms_logs(tenant_id,status,created_at);
