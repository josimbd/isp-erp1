-- Additive only: new indexes. No table, column, row or existing index is changed or removed.
-- Audit history looked up by action and record, newest first.
CREATE INDEX IF NOT EXISTS idx_erp_audit_action_entity ON erp_audit_logs(action,entity_id);
-- System log lists, and the per-staff limits checked before SMS and storage actions.
CREATE INDEX IF NOT EXISTS idx_system_logs_created ON system_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_system_logs_category_staff_time ON system_logs(category,staff_id,created_at);
-- Collector release reports check for an earlier report of the same action.
CREATE INDEX IF NOT EXISTS idx_collector_host_audit_action ON collector_host_audit(tenant_id,node_id,action_id);
-- Client and invoice filters. Phone, join date and due date had no index.
CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
CREATE INDEX IF NOT EXISTS idx_customers_created ON customers(created_at);
CREATE INDEX IF NOT EXISTS idx_invoices_due ON invoices(due_date);
CREATE INDEX IF NOT EXISTS idx_invoices_created ON invoices(created_at);
