-- New catalog entries, plus matching grants so no role or staff member loses what they see today.
-- No existing row is changed and no staff assignment is added.
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
('billing.single.view','billing','single_view','View a single assigned client bill without ledger access'),
('billing.summary.view','billing','summary_view','View financial totals on the billing list'),
('customers.type.view','customers','type_view','View client type'),
('branches.type.view','branches','type_view','View POP type including MAC and bandwidth'),
('payments.wallet.view','payments','wallet_view','View scoped wallet balances'),
('payments.wallet.mode.view','payments','wallet_mode_view','View prepaid and postpaid wallet mode'),
('payments.wallet.credit.view','payments','wallet_credit_view','View credit limits and available credit'),
('payments.wallet.commission.view','payments','wallet_commission_view','View wallet commission rates'),
('payments.wallet.recharge','payments','wallet_recharge','Recharge an authorized wallet'),
('payments.wallet.terms','payments','wallet_terms','Change wallet terms'),
('payments.wallet.return','payments','wallet_return','Request a wallet return or recover funds'),
('payments.wallet.return.approve','payments','wallet_return_approve','Approve returns or reverse a recovery'),
('payments.wallet.history.view','payments','wallet_history_view','View wallet transaction history'),
('payments.wallet.bills.view','payments','wallet_bills_view','View monthly POP bills');
-- Keep current access: every role or individual grant that showed these fields
-- before the split receives the matching new view or action permission. Existing
-- rows, including later revocations (allowed=0), are never overwritten.
WITH m(source,target) AS (VALUES
('customers.view','customers.type.view'),
('branches.view','branches.type.view'),('branches.manage','branches.type.view'),
('billing.view','billing.summary.view'),
('payments.settlement.settings','payments.wallet.view'),('payments.branch_ledger.view','payments.wallet.view'),
('payments.settlement.settings','payments.wallet.mode.view'),('payments.branch_ledger.view','payments.wallet.mode.view'),
('payments.settlement.settings','payments.wallet.credit.view'),('payments.branch_ledger.view','payments.wallet.credit.view'),
('payments.settlement.settings','payments.wallet.commission.view'),('payments.branch_ledger.view','payments.wallet.commission.view'),
('payments.settlement.settings','payments.wallet.history.view'),('payments.branch_ledger.view','payments.wallet.history.view'),
('payments.settlement.settings','payments.wallet.bills.view'),('payments.branch_ledger.view','payments.wallet.bills.view'),
('payments.settlement.settings','payments.wallet.recharge'),('payments.settlement.settings','payments.wallet.terms'),
('payments.settlement.settings','payments.wallet.return'),('payments.settlement.settings','payments.wallet.return.approve'))
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT DISTINCT rp.role_id,t.id,1 FROM m
JOIN permissions s ON s.permission_key=m.source JOIN role_permissions rp ON rp.permission_id=s.id AND rp.allowed=1
JOIN permissions t ON t.permission_key=m.target
WHERE rp.role_id NOT IN (SELECT id FROM roles WHERE role_key='client_billing_operator');
WITH m(source,target) AS (VALUES
('customers.view','customers.type.view'),
('branches.view','branches.type.view'),('branches.manage','branches.type.view'),
('billing.view','billing.summary.view'),
('payments.settlement.settings','payments.wallet.view'),('payments.branch_ledger.view','payments.wallet.view'),
('payments.settlement.settings','payments.wallet.mode.view'),('payments.branch_ledger.view','payments.wallet.mode.view'),
('payments.settlement.settings','payments.wallet.credit.view'),('payments.branch_ledger.view','payments.wallet.credit.view'),
('payments.settlement.settings','payments.wallet.commission.view'),('payments.branch_ledger.view','payments.wallet.commission.view'),
('payments.settlement.settings','payments.wallet.history.view'),('payments.branch_ledger.view','payments.wallet.history.view'),
('payments.settlement.settings','payments.wallet.bills.view'),('payments.branch_ledger.view','payments.wallet.bills.view'),
('payments.settlement.settings','payments.wallet.recharge'),('payments.settlement.settings','payments.wallet.terms'),
('payments.settlement.settings','payments.wallet.return'),('payments.settlement.settings','payments.wallet.return.approve'))
INSERT OR IGNORE INTO hrm_staff_permission_overrides(staff_id,permission_id,allowed,changed_by)
SELECT o.staff_id,t.id,1,MIN(o.changed_by) FROM m
JOIN permissions s ON s.permission_key=m.source JOIN hrm_staff_permission_overrides o ON o.permission_id=s.id AND o.allowed=1
JOIN permissions t ON t.permission_key=m.target
GROUP BY o.staff_id,t.id;
-- Seed once. A rerun must not restore revoked permissions or touch an existing role.
INSERT OR IGNORE INTO roles(role_key,role_name,description,is_system)
VALUES('client_billing_operator','Client Billing Operator','Assigned clients only. Grant payment creation separately.',0);
INSERT INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
WHERE changes()=1 AND r.role_key='client_billing_operator'
AND p.permission_key IN ('customers.view','billing.single.view');
