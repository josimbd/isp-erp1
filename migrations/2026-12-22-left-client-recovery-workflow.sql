-- Append-only history for Left Client team assignment and independently audited
-- recovery and status restoration. Existing customer/history rows stay intact.
CREATE TABLE IF NOT EXISTS customer_left_workflow_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  history_id INTEGER NOT NULL REFERENCES customer_left_history(id),
  actor_staff_id INTEGER NOT NULL REFERENCES staff(id),
  intent TEXT NOT NULL CHECK (intent IN ('assign','recover','reconnect')),
  staff_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(staff_ids_json) AND json_type(staff_ids_json)='array'),
  staff_names TEXT NOT NULL DEFAULT '',
  department TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (tenant_id,operation_id,history_id)
);
CREATE INDEX IF NOT EXISTS idx_customer_left_workflow_history
  ON customer_left_workflow_events(tenant_id,history_id,intent,id DESC);
