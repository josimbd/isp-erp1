-- Additive link between a payroll draft and the salary advances it recovers.
-- Existing payroll, advance and receipt rows are not modified.
CREATE TABLE IF NOT EXISTS hrm_payroll_advance_deductions (
 tenant_id TEXT NOT NULL,
 payroll_id INTEGER NOT NULL REFERENCES payroll(id),
 advance_id TEXT NOT NULL,
 amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND amount_minor>0),
 created_by INTEGER NOT NULL REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 PRIMARY KEY(tenant_id,payroll_id,advance_id),
 FOREIGN KEY(tenant_id,advance_id) REFERENCES hrm_salary_advances(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS hrm_payroll_advance_ref ON hrm_payroll_advance_deductions(tenant_id,advance_id);
