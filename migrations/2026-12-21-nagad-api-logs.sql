-- Additive owner-approved audit trail; no existing table or row is modified.
CREATE TABLE IF NOT EXISTS nagad_api_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  environment TEXT NOT NULL CHECK(environment IN ('sandbox','live')),
  operation TEXT NOT NULL CHECK(operation IN ('test_connection','initialize','complete','verify')),
  method TEXT NOT NULL CHECK(method IN ('POST','GET','PROBE')),
  http_status INTEGER,
  outcome TEXT NOT NULL,
  request_json TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nagad_api_logs_tenant_mode_time ON nagad_api_logs(tenant_id,environment,id DESC);
