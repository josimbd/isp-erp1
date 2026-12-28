-- Additive review-only staff advance evidence; no payroll, customer or finance rows are modified.
CREATE TABLE IF NOT EXISTS hrm_salary_advances (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  staff_id INTEGER NOT NULL REFERENCES staff(id),
  amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND amount_minor BETWEEN 1 AND 100000000000),
  reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','rejected')),
  created_by INTEGER NOT NULL REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_by INTEGER REFERENCES staff(id),
  reviewed_at TEXT,
  review_note TEXT CHECK(length(review_note)<=500),
  CHECK((state='pending' AND reviewed_by IS NULL AND reviewed_at IS NULL) OR
        (state IN ('approved','rejected') AND reviewed_by IS NOT NULL AND reviewed_by<>created_by AND reviewed_by<>staff_id AND reviewed_at IS NOT NULL AND review_note IS NOT NULL AND length(review_note)>=1)),
  PRIMARY KEY(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS hrm_salary_advance_staff ON hrm_salary_advances(tenant_id,staff_id,created_at,id);
CREATE TABLE IF NOT EXISTS hrm_salary_advance_receipts (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  advance_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('disbursement','repayment')),
  amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND amount_minor BETWEEN 1 AND 100000000000),
  payment_method TEXT NOT NULL CHECK(payment_method IN ('bank_transfer','cash','bkash','nagad','cheque','other')),
  payment_reference TEXT NOT NULL COLLATE NOCASE CHECK(length(payment_reference) BETWEEN 4 AND 120),
  payment_date TEXT NOT NULL,
  recorded_by INTEGER NOT NULL REFERENCES staff(id),
  recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(tenant_id,id),
  FOREIGN KEY(tenant_id,advance_id) REFERENCES hrm_salary_advances(tenant_id,id),
  UNIQUE(tenant_id,payment_method,payment_reference)
);
CREATE UNIQUE INDEX IF NOT EXISTS hrm_salary_advance_disbursement ON hrm_salary_advance_receipts(tenant_id,advance_id) WHERE kind='disbursement';
CREATE INDEX IF NOT EXISTS hrm_salary_advance_receipts_ref ON hrm_salary_advance_receipts(tenant_id,advance_id,kind);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.payroll.advance.view','hrm','salary_advance_view','View authorized staff salary advance records'),
 ('hrm.payroll.advance.create','hrm','salary_advance_create','Create a staff salary advance request'),
 ('hrm.payroll.advance.approve','hrm','salary_advance_approve','Independently approve or reject staff salary advance requests'),
 ('hrm.payroll.advance.record','hrm','salary_advance_record','Record external disbursement and repayment evidence');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
 SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
 WHERE r.role_key IN ('admin','super_admin') AND p.permission_key IN ('hrm.payroll.advance.view','hrm.payroll.advance.create','hrm.payroll.advance.approve','hrm.payroll.advance.record');
