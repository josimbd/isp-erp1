-- Alternate only for installations with the original customer SMS history.
-- No history copy or provider action. The masked projection is isolated.
CREATE TABLE IF NOT EXISTS sms_delivery_projection (
  tenant_id TEXT NOT NULL,
  source_system_log_id INTEGER NOT NULL CHECK(source_system_log_id>0),
  source TEXT NOT NULL CHECK(source IN ('manual','automatic_api')),
  provider TEXT CHECK(provider IS NULL OR (length(provider) BETWEEN 1 AND 64 AND provider NOT GLOB '*[^a-z0-9_-]*')),
  recipient TEXT CHECK(recipient IS NULL OR (length(recipient)=7 AND recipient GLOB '[*][*][*][0-9][0-9][0-9][0-9]')),
  status TEXT NOT NULL CHECK(status IN ('sending','accepted','rejected','unknown','skipped_off','invalid','failed','submitted','sent','delivered','not_configured')),
  provider_http_status INTEGER CHECK(provider_http_status IS NULL OR provider_http_status BETWEEN 100 AND 599),
  response_shape TEXT CHECK(response_shape IS NULL OR response_shape IN ('json_object','json_array','other')),
  counted INTEGER NOT NULL CHECK(counted IN (0,1)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id,source,source_system_log_id)
);
CREATE INDEX IF NOT EXISTS sms_delivery_projection_tenant_created_idx ON sms_delivery_projection(tenant_id,created_at);
CREATE INDEX IF NOT EXISTS sms_delivery_projection_provider_idx ON sms_delivery_projection(tenant_id,provider,created_at);
CREATE INDEX IF NOT EXISTS sms_delivery_projection_recipient_idx ON sms_delivery_projection(tenant_id,recipient,created_at);
CREATE INDEX IF NOT EXISTS sms_delivery_projection_status_idx ON sms_delivery_projection(tenant_id,status,created_at);
