# Multi-Branch, POP and Branch Accounting Requirements

Status: approved requirements baseline; implementation must be delivered incrementally.
Scope: design and application behavior only. This document does not authorize production database changes or migrations.

## 1. Organization hierarchy

Support a company with multiple branches and multiple POPs assigned to branches.

- Company / Head Office
  - Branch
    - POP
      - Customers and network resources assigned to the appropriate operational location

A POP belongs to one branch at a time. A customer should have a clear servicing branch and optional POP assignment. Preserve the existing Zone -> Sub Zone -> Box hierarchy; it is a separate network geography hierarchy and must not be conflated with the financial branch/POP hierarchy.

Head Office can see consolidated reports across authorized branches. Branch users see only their branch and its POPs unless a specific cross-branch permission is granted.

## 2. Customer identifier rules

- Customer Code is mandatory and globally unique.
- PPPoE Username is mandatory and globally unique.
- Customer Code and PPPoE Username are separate fields and may contain the same value for the same customer.
- Each identifier must remain unique across customers; an identifier must not collide with another customer's Customer Code or PPPoE Username.
- Enforce validation on the server/database boundary, not only in the UI.
- Existing customer data must be audited before any enforcement migration. Do not silently rewrite identifiers.

## 3. Branch and POP ledgers

Each branch and POP needs its own financial view and ledger. Every financial transaction must carry a legal/operational owner (company, branch, or POP), transaction date, amount, currency, transaction type, reference, creator, approval status, approver, and immutable audit history.

Required views:
- Branch ledger and balance
- POP ledger and balance
- Opening balance and closing balance for selected period
- Income, expense, receivable, payable and transfer summaries
- Cash, bank and mobile wallet account balances
- Daily, monthly, yearly and custom-date reports
- Branch/POP comparison and consolidated Head Office reports

Never combine one branch's cash/balance with another branch's available balance. Consolidated reporting may aggregate them but must preserve the source branch/POP on every row.

## 4. Branch-to-POP operations

Support these transaction types as separate, traceable ledger events:

1. Fund allocation / transfer from a branch to its POP.
2. POP-to-branch return / settlement.
3. SMS credit sale from branch to POP, including quantity, unit price, total, delivered quantity, remaining credit and settlement status.
4. Credit sale / receivable where goods or services are supplied before payment.
5. Customer/POP refund with reason, original transaction reference, approval and reversal trail.
6. POP expenses (salary, rent, electricity, maintenance, transport, equipment and configurable categories).
7. Purchase and inventory issue/return between branch and POP.
8. Corrections through reversal plus replacement entry; never silently edit a posted ledger transaction.

Transfers must create linked debit and credit entries with a shared transfer reference. A transfer must not create or destroy company-wide money. Pending transfers must not be treated as available balance until approved/received according to the configured workflow.

## 5. SMS wallet / credit

- Maintain SMS provider wallet, company balance, branch allocation, POP allocation and consumption separately.
- Record SMS units, cost, selling price, margin, recipient scope, delivery result and provider reference.
- Support prepaid allocation and approved credit sale.
- Block sending when available units/credit are insufficient, unless an authorized override exists.
- Reconcile provider usage against internal SMS ledger.

## 6. Credit, receivables and refunds

- Track debtor, originating branch/POP, invoice/reference, due date, amount, paid amount, outstanding balance and ageing.
- Refunds require a reason and reference to the original payment/transaction.
- Refunds and write-offs require role-based approval and immutable audit events.
- Prevent duplicate refunds and duplicate settlement through idempotency/reference checks.

## 7. Salary and HRM

Employees are assigned to a branch and optionally a POP/cost centre. Payroll must include:
- Basic salary, allowance, overtime, bonus, deductions and advances
- Attendance/leave inputs and salary period
- Gross pay, net pay, payment method, payment date and approval
- Salary advance and recovery schedule
- Branch/POP payroll expense reports

Payroll visibility must be restricted to HR/Finance roles and authorized managers.

## 8. Roles and approval controls

Suggested permission groups (final names configurable):
- Head Office Super Admin
- Finance Admin
- Branch Manager
- Branch Accountant
- POP Manager
- POP Staff
- HR/Payroll Officer
- Auditor / Read-only

Apply server-side role-based access and branch/POP data scope on every read and write. Use maker-checker approval: a user who creates a payment, transfer, refund, payroll payment or expense cannot approve their own transaction unless a specifically authorized exception is configured and audited. Ordinary staff cannot delete posted transactions. Use reversal entries instead.

## 9. Audit and reconciliation

Maintain immutable audit events for create, submit, approve, reject, reverse, refund, transfer, receive, edit of draft, and permission changes. Record actor, timestamp, scope, before/after values where applicable, reason, source IP/session where available, and related transaction IDs.

Provide daily cash closing, branch-to-POP reconciliation, SMS provider reconciliation, bank/mobile wallet reconciliation and month-end lock/close workflow.

## 10. Safe implementation sequence

1. Inventory existing tables, routes, permissions and accounting behavior; map current records before designing migrations.
2. Implement organization/branch/POP master data and scoped RBAC.
3. Implement ledger primitives and opening-balance import with reconciliation.
4. Implement branch-to-POP transfer and settlement workflows.
5. Implement SMS wallet allocation/sale and credit receivables.
6. Implement expenses, purchase/inventory and refunds.
7. Implement payroll and HRM integration.
8. Add consolidated reports, reconciliation and audit exports.
9. Test with clearly labelled DEMO records in a non-production/local environment.

## 11. Production safety constraints

- Do not run database migrations or insert demo rows into production without explicit user approval.
- Do not create fake customer, invoice, payment, salary or opening-balance records.
- Any demo data must be visibly prefixed DEMO and isolated from real accounts/reports.
- Before migrations, provide a schema/data impact summary, backup plan, rollback strategy and explicit approval checkpoint.
- Keep the existing Zone -> Sub Zone -> Box network geography separate from Branch -> POP accounting ownership.

## Branch & POPs workspace

- Every reseller is a POP / Reseller. All of its pages and settings stay in Branch & POPs.
- A POP whose parent is another POP is a Sub-POP and stays in the parent's branch.
- A POP wallet starts prepaid with no credit. Only the ISP Super Admin sets a credit limit.
- A client price below the POP buy rate is refused. Only the ISP Super Admin can override it. An own POP is checked only when it has its own rate.
- A day renew charges the POP wallet by days. The parent POP earns the difference between the two buy rates.
- Own Branch cash moves to Head Office when Head Office receives the handover.
- Staff see only the Branch/POP assigned to them. A parent POP's staff need the Sub-POP assigned too.
- The new pages need `migrations/2026-12-31-branch-pop-suite.sql`. Until it is applied, they show that setup is pending.
